// Leitura da referência SEM IA: mede no próprio vídeo o que acontece em cada corte.
// - zoom in/out: compara o começo e o fim do corte testando escalas
// - tremor: mede o deslocamento entre quadros seguidos e quanto ele troca de direção
// - slowed: câmera lenta repete quadros (ou quase não muda de um quadro pro outro)
// - preto e branco: saturação média muito baixa no vídeo todo
import type { EffectId, Slot } from '../types';
import { loadVideo } from './analyze';

const W = 54, H = 96; // pequeno e em pé: rápido e suficiente pra medir movimento

type Gray = Float32Array;

function seek(v: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { v.removeEventListener('seeked', done); resolve(); };
    v.addEventListener('seeked', done);
    v.currentTime = Math.min(Math.max(0, t), Math.max(0, v.duration - 0.03));
  });
}

/** Diferença média entre duas imagens, comparando só o miolo (sem as bordas). */
function sad(a: Gray, b: Gray, dx = 0, dy = 0) {
  let s = 0, n = 0;
  const m = 6;
  for (let y = m; y < H - m; y++) {
    for (let x = m; x < W - m; x++) {
      const yb = y + dy, xb = x + dx;
      s += Math.abs(a[y * W + x] - b[yb * W + xb]);
      n++;
    }
  }
  return s / n;
}

export type RefRead = { effect: EffectId; speed: 'auto' | number; smooth?: boolean }[];

export async function readReferenceLocal(url: string, slots: Slot[], onProgress: (p: number) => void):
  Promise<{ perSlot: RefRead; bw: boolean; summary: { zoom: number; shake: number; slow: number } }> {
  const v = await loadVideo(url);
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  const scaled = document.createElement('canvas');
  scaled.width = W; scaled.height = H;
  const sctx = scaled.getContext('2d', { willReadFrequently: true })!;
  let satSum = 0, satN = 0;

  const toGray = (data: Uint8ClampedArray, keepSat = false): Gray => {
    const g = new Float32Array(W * H);
    for (let i = 0, j = 0; i < data.length; i += 4, j++) {
      const r = data[i], gg = data[i + 1], b = data[i + 2];
      g[j] = 0.299 * r + 0.587 * gg + 0.114 * b;
      if (keepSat) { const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b); satSum += mx ? (mx - mn) / mx : 0; satN++; }
    }
    return g;
  };
  const grab = async (t: number, keepSat = false) => {
    await seek(v, t);
    ctx.drawImage(v, 0, 0, W, H);
    return toGray(ctx.getImageData(0, 0, W, H).data, keepSat);
  };
  /** O quadro em t, ampliado `s` vezes a partir do centro (pra testar zoom). */
  const scaledGray = (s: number) => {
    sctx.clearRect(0, 0, W, H);
    sctx.drawImage(c, (W - W * s) / 2, (H - H * s) / 2, W * s, H * s);
    return toGray(sctx.getImageData(0, 0, W, H).data);
  };

  const out: RefRead = [];
  let zoomN = 0, shakeN = 0, slowN = 0;
  for (let k = 0; k < slots.length; k++) {
    const s = slots[k];
    const d = s.end - s.start;
    let effect: EffectId = 'none';
    let speed: 'auto' | number = 'auto';
    let smooth = false;
    if (d >= 0.3) {
      // --- zoom: começo do corte ampliado em várias escalas, qual bate melhor com o fim?
      const t0 = s.start + d * 0.1, t1 = s.start + d * 0.9;
      const last = await grab(t1, true);
      await grab(t0, true); // deixa o começo desenhado em `c`
      let best = 1, bestErr = Infinity;
      for (const sc of [0.82, 0.88, 0.94, 1, 1.07, 1.14, 1.22]) {
        const e = sc >= 1 ? sad(scaledGray(sc), last) : sad(scaledGray(sc), last) * 1.08; // reduzir cria borda: penaliza um pouco
        if (e < bestErr) { bestErr = e; best = sc; }
      }
      const same = sad(scaledGray(1), last);
      const gain = (same - bestErr) / Math.max(1, same);
      if (best >= 1.07 && gain > 0.12) effect = 'zoom_in';
      else if (best <= 0.94 && gain > 0.12) effect = 'zoom_out';

      // --- quadros seguidos no meio do corte: tremor e slowed
      const n = Math.min(14, Math.max(6, Math.floor(d * 30) - 2));
      const mid = s.start + d / 2 - n / 60;
      const seq: Gray[] = [];
      for (let i = 0; i < n; i++) seq.push(await grab(mid + (i + 0.5) / 30));
      const diffs: number[] = [];
      const shifts: { x: number; y: number }[] = [];
      for (let i = 1; i < seq.length; i++) {
        diffs.push(sad(seq[i], seq[i - 1]));
        let bx = 0, by = 0, be = Infinity;
        for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
          const e = sad(seq[i], seq[i - 1], dx, dy);
          if (e < be) { be = e; bx = dx; by = dy; }
        }
        shifts.push({ x: bx, y: by });
      }
      const peak = Math.max(...diffs);
      const moving = diffs.filter((x) => x > Math.max(0.5, peak * 0.4)).length;
      const repeated = diffs.filter((x) => x < Math.min(0.3, peak * 0.12)).length;
      // slowed: a imagem anda, mas muitos quadros seguidos se repetem (o vídeo foi esticado)
      if (peak > 0.8 && moving >= 2 && repeated / diffs.length >= 0.4) { speed = 0.5; smooth = true; }
      // tremor: deslocamento que vai e volta (troca de direção) com força
      let flips = 0, mag = 0;
      for (let i = 1; i < shifts.length; i++) {
        const a = shifts[i - 1], b = shifts[i];
        if (a.x * b.x < 0 || a.y * b.y < 0) flips++;
        mag += Math.abs(b.x) + Math.abs(b.y);
      }
      if (effect === 'none' && shifts.length > 3 && flips / (shifts.length - 1) > 0.45 && mag / shifts.length > 1.2) effect = 'shake';
    }
    if (effect === 'zoom_in' || effect === 'zoom_out') zoomN++;
    if (effect === 'shake') shakeN++;
    if (speed === 0.5) slowN++;
    out.push({ effect, speed, smooth });
    onProgress((k + 1) / slots.length);
  }
  v.src = '';
  const bw = satN > 0 && satSum / satN < 0.06;
  return { perSlot: out, bw, summary: { zoom: zoomN, shake: shakeN, slow: slowN } };
}
