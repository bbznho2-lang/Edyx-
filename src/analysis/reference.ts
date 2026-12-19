// Leitura da referência SEM IA: mede no próprio vídeo o que acontece em cada corte.
// - zoom in/out: compara o começo e o fim do corte testando escalas
// - tremor: mede o deslocamento entre quadros seguidos e quanto ele troca de direção
// - slowed: câmera lenta repete quadros (ou quase não muda de um quadro pro outro)
// - preto e branco: saturação média muito baixa no vídeo todo
import type { EffectId, Slot, TransitionId } from '../types';
import { framesAt } from './analyze';

const W = 54, H = 96; // pequeno e em pé: rápido e suficiente pra medir movimento

type Gray = Float32Array;


/** Diferença média entre duas imagens, comparando só o miolo (sem as bordas). */
function sad(a: Gray, b: Gray, dx = 0, dy = 0) {
  let s = 0, n = 0;
  const m = Math.max(6, Math.abs(dx), Math.abs(dy));
  for (let y = m; y < H - m; y++) {
    for (let x = m; x < W - m; x++) {
      const yb = y + dy, xb = x + dx;
      s += Math.abs(a[y * W + x] - b[yb * W + xb]);
      n++;
    }
  }
  return s / n;
}

export type RefRead = { effect: EffectId; speed: 'auto' | number; smooth?: boolean; transitionOut?: TransitionId }[];

/** Quanto a imagem tem de borda na horizontal e na vertical (desfoque de movimento apaga as bordas na direção do movimento). */
const BW = 135, BH = 240; // maior: desfoque de movimento aparece melhor
function edges(g: Gray) {
  let gx = 0, gy = 0;
  for (let y = 1; y < BH - 1; y++) for (let x = 1; x < BW - 1; x++) {
    const i = y * BW + x;
    gx += Math.abs(g[i + 1] - g[i - 1]);
    gy += Math.abs(g[i + BW] - g[i - BW]);
  }
  return { gx: gx + 1, gy: gy + 1 };
}

/** Tempos que a leitura de um corte usa (sempre os mesmos, então dá pra decodificar todos de uma vez antes). */
function timesFor(slots: Slot[], k: number) {
  const s = slots[k], d = s.end - s.start;
  const small: number[] = [], big: number[] = [], sat: number[] = [];
  if (d >= 0.3) {
    sat.push(s.start + d * 0.1, s.start + d * 0.9);
    const n = Math.min(14, Math.max(6, Math.floor(d * 30) - 2));
    const mid = s.start + d / 2 - n / 60;
    for (let i = 0; i < n; i++) small.push(mid + (i + 0.5) / 30);
  }
  if (k < slots.length - 1) {
    const nx = slots[k + 1];
    for (let j = -4; j <= 4; j++) big.push(s.end + (j + 0.5) / 30);
    small.push(afterOf(slots, k)); // depois de um dissolver (a imagem que entra já pura)
    for (let j = 5; j <= 12; j++) small.push(s.end + (j + 0.5) / 30); // o resto de um dissolver
    if (d >= 0.2 && nx.end - nx.start >= 0.2) big.push(s.start + d * 0.5, nx.start + (nx.end - nx.start) * 0.5);
  }
  return { small, big, sat };
}
/** Um quadro do corte seguinte depois da transição (até 0,5 s; antes do fim dele). */
const afterOf = (slots: Slot[], k: number) => (Math.floor(Math.min(slots[k].end + 0.5, slots[k + 1].end - 0.02) * 30) + 0.5) / 30;
const key = (t: number) => (+Math.max(0, t).toFixed(4)).toString();

export async function readReferenceLocal(src: Blob | string, slots: Slot[], onProgress: (p: number) => void):
  Promise<{ perSlot: RefRead; bw: boolean; summary: { zoom: number; shake: number; slow: number } }> {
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
  // quadros já decodificados (um lote de cortes por vez): pequeno colorido (pra zoom/saturação), pequeno e grande cinza
  const smallC = new Map<string, ImageData>();
  const bigG = new Map<string, Gray>();
  const grab = async (t: number, keepSat = false) => {
    const img = smallC.get(key(t));
    if (!img) return new Float32Array(W * H);
    ctx.putImageData(img, 0, 0);
    return toGray(img.data, keepSat);
  };
  /** O quadro em t, ampliado `s` vezes a partir do centro (pra testar zoom). */
  const scaledGray = (s: number) => {
    sctx.clearRect(0, 0, W, H);
    sctx.drawImage(c, (W - W * s) / 2, (H - H * s) / 2, W * s, H * s);
    return toGray(sctx.getImageData(0, 0, W, H).data);
  };

  const big = document.createElement('canvas');
  big.width = BW; big.height = BH;
  const bctx = big.getContext('2d', { willReadFrequently: true })!;
  /** Quadro pequeno (movimento) e maior (nitidez), da mesma busca no vídeo. */
  const grab2 = async (t: number) => {
    const img = smallC.get(key(t));
    return { small: img ? toGray(img.data) : new Float32Array(W * H), big: bigG.get(key(t)) ?? new Float32Array(BW * BH) };
  };
  /** Decodifica de uma vez (em ordem) os quadros que os cortes de `from` a `to` usam. */
  const prefetch = async (from: number, to: number) => {
    smallC.clear(); bigG.clear();
    const smallT: number[] = [], bigT = new Set<string>();
    for (let k = from; k < to; k++) {
      const t = timesFor(slots, k);
      smallT.push(...t.small, ...t.sat, ...t.big);
      t.big.forEach((x) => bigT.add(key(x)));
    }
    await framesAt(src, smallT, 270, (t, frame) => {
      ctx.drawImage(frame, 0, 0, W, H);
      smallC.set(key(t), ctx.getImageData(0, 0, W, H));
      if (bigT.has(key(t))) {
        bctx.drawImage(frame, 0, 0, BW, BH);
        const d = bctx.getImageData(0, 0, BW, BH).data, g = new Float32Array(BW * BH);
        for (let i = 0, j = 0; i < d.length; i += 4, j++) g[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        bigG.set(key(t), g);
      }
    });
  };
  /** O quadro pequeno em t, ampliado `sc` e girado `rot` (radianos) a partir do centro. */
  const warp = (t: number, sc: number, rot: number): Gray | null => {
    const img = smallC.get(key(t));
    if (!img) return null;
    ctx.putImageData(img, 0, 0);
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.clearRect(0, 0, W, H);
    sctx.translate(W / 2, H / 2); sctx.rotate(rot); sctx.scale(sc, sc);
    sctx.drawImage(c, -W / 2, -H / 2);
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    return toGray(sctx.getImageData(0, 0, W, H).data);
  };
  /**
   * Transição de zoom, giro ou dissolver, como no After Effects, lida nos 9 quadros em volta do corte (4 antes, 5
   * depois). Zoom in pelo corte: a imagem que sai cresce rápido (≥ 4% por quadro) e a que entra chega grande e
   * assenta (diminui). Zoom out: o contrário. Giro: ≥ 3,5° por quadro. Câmera normal não chega nisso em 1 quadro.
   * Dissolver: quadros do meio são a mistura das duas imagens (a cada quadro, mais da que entra).
   */
  const boundaryWarp = (tt: number[], fr: Gray[], after: Gray | null, more: Gray[]): TransitionId | null => {
    const SC = [0.86, 0.91, 0.95, 1, 1.05, 1.1, 1.16], RO = [-0.16, -0.1, -0.06, 0, 0.06, 0.1, 0.16];
    type P = { sc: number; rot: number; ok: boolean; side: 'b' | 'a' };
    const pairs: P[] = [];
    for (const [i, side] of [[0, 'b'], [1, 'b'], [2, 'b'], [4, 'a'], [5, 'a'], [6, 'a']] as const) {
      const e0 = sad(fr[i], fr[i + 1]);
      if (e0 < 1.5) { pairs.push({ sc: 1, rot: 0, ok: false, side }); continue; } // parado (quadro repetido)
      let best = { sc: 1, rot: 0, e: e0 };
      for (const sc of SC) for (const rot of RO) {
        if (sc === 1 && rot === 0) continue;
        const g = warp(tt[i], sc, rot);
        if (!g) continue;
        const e = sad(g, fr[i + 1]);
        if (e < best.e) best = { sc, rot, e };
      }
      pairs.push({ sc: best.sc, rot: best.rot, ok: (e0 - best.e) / e0 > 0.22, side });
    }
    const spinN = pairs.filter((p) => p.ok && Math.abs(p.rot) >= 0.06).length;
    const zin = pairs.filter((p) => p.ok && ((p.side === 'b' && p.sc >= 1.05) || (p.side === 'a' && p.sc <= 0.95))).length;
    const zout = pairs.filter((p) => p.ok && ((p.side === 'b' && p.sc <= 0.95) || (p.side === 'a' && p.sc >= 1.05))).length;
    // transição mexe nos dois lados do corte; câmera andando num plano só não é transição
    const both = (f: (p: P) => boolean) => pairs.some((p) => p.side === 'b' && f(p)) && pairs.some((p) => p.side === 'a' && f(p));
    if (spinN >= 2 && both((p) => p.ok && Math.abs(p.rot) >= 0.06)) return 'spin';
    const zi = (p: P) => p.ok && ((p.side === 'b' && p.sc >= 1.05) || (p.side === 'a' && p.sc <= 0.95));
    const zo = (p: P) => p.ok && ((p.side === 'b' && p.sc <= 0.95) || (p.side === 'a' && p.sc >= 1.05));
    if (zin >= 2 && zin > zout && both(zi)) return 'zoom_thru';
    if (zout >= 2 && zout > zin && both(zo)) return 'zoom_back';
    // dissolver: A = antes, B = depois; quadros do meio = α·A + (1−α)·B com α caindo
    if (!after) return null;
    const A = fr[3], B = after;
    if (sad(A, B) < 12) return null;
    let mixed = 0, lastA = 1.01, firstA = -1, firstMix = -1;
    const seq = [...fr.slice(4), ...more].slice(0, 13);
    for (const [m, fm] of seq.entries()) {
      let bestA = 0, bestE = Infinity;
      for (let a = 0; a <= 1.0001; a += 0.1) {
        let e = 0, n = 0;
        for (let y = 6; y < H - 6; y++) for (let x = 6; x < W - 6; x++) { const i = y * W + x; e += Math.abs(fm[i] - (a * A[i] + (1 - a) * B[i])); n++; }
        e /= n;
        if (e < bestE) { bestE = e; bestA = a; }
      }
      const pure = Math.min(sad(fm, A), sad(fm, B));
      // a mistura explica o quadro bem melhor que qualquer das duas imagens (com folga pro grão/ruído)
      if (bestA > 0.15 && bestA < 0.85 && pure - bestE >= Math.max(2, pure * 0.25) && bestA <= lastA + 0.05) { mixed++; lastA = bestA; if (firstMix < 0) firstMix = m; }
      if (m === 0) firstA = bestA;
    }
    // dissolver começa na imagem de antes: o 1º quadro depois do corte ainda é ela (ou metade), e a mistura vem logo
    // (forma, não só brilho: o 1º quadro depois do corte tem que parecer com o de antes)
    return mixed >= 3 && firstA >= 0.4 && firstMix <= 3 && ncc(seq[0], A) > 0.35 ? 'dissolve' : null;
  };
  const out: RefRead = [];
  let zoomN = 0, shakeN = 0, slowN = 0;
  const BATCH = 12;
  for (let k = 0; k < slots.length; k++) {
    if (k % BATCH === 0) await prefetch(k, Math.min(slots.length, k + BATCH));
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
    // --- a passagem pro próximo corte, lida quadro a quadro: flash (simples, duplo, preto) ou passar pro lado (whip)
    let transitionOut: TransitionId | undefined;
    let trDur: { out: number; in: number } | undefined;
    if (k < slots.length - 1) {
      const nx = slots[k + 1];
      const fr: Gray[] = [], frBig: Gray[] = [];
      for (let j = -4; j <= 4; j++) { const q = await grab2(s.end + (j + 0.5) / 30); fr.push(q.small); frBig.push(q.big); }
      const lum = fr.map((g) => { let t = 0; for (let i = 0; i < g.length; i++) t += g[i]; return t / g.length; });
      const runs = (test: (x: number) => boolean) => { let n = 0, on = false; for (const x of lum) { const v = test(x); if (v && !on) n++; on = v; } return n; };
      const white = runs((x) => x > 200), black = runs((x) => x < 12);
      const normal = lum.filter((x) => x >= 12 && x <= 200);
      if (white >= 2) transitionOut = 'double_flash';
      else if (white === 1) transitionOut = 'flash_white';
      else if (black >= 1 && normal.length && Math.max(...normal) > 40) transitionOut = 'flash_black';
      else if (d >= 0.2 && nx.end - nx.start >= 0.2) {
        const b1 = edges((await grab2(s.start + d * 0.5)).big), b2 = edges((await grab2(nx.start + (nx.end - nx.start) * 0.5)).big);
        // cada quadro comparado com o meio do próprio corte: perdeu nitidez e as bordas sumiram numa direção só?
        const rA = b1.gx / b1.gy, rB = b2.gx / b2.gy;
        let found: { j: number; ratio: number } | undefined;
        let lowN = 0, highN = 0;
        frBig.forEach((g, j) => {
          const e = edges(g), r = e.gx / e.gy;
          const ratio = r < Math.min(rA, rB) ? r / Math.min(rA, rB) : r > Math.max(rA, rB) ? r / Math.max(rA, rB) : 1;
          if (ratio < 0.85) lowN++;
          if (ratio > 1.18) highN++;
          const strength = Math.abs(Math.log(ratio));
          if ((ratio < 0.72 || ratio > 1.4) && (!found || strength > Math.abs(Math.log(found.ratio)))) found = { j, ratio };
        });
        // whip dura pelo menos 2 quadros borrados na mesma direção
        if (found && (found.ratio < 1 ? lowN : highN) < 2) found = undefined;
        // e é passagem de verdade: borrado dos dois lados do corte, com os dois cortes nítidos no meio. Câmera que
        // já anda borrada no próprio plano (corte inteiro borrado) não é transição: copiar isso vira efeito inventado
        if (found) {
          const sharp = (e: { gx: number; gy: number }) => e.gx + e.gy;
          const blurAt = (j: number) => { const e = edges(frBig[j]); return sharp(e) < 0.6 * Math.min(sharp(b1), sharp(b2)); };
          const before = [0, 1, 2, 3].some(blurAt), after = [4, 5, 6, 7, 8].some(blurAt);
          if (!before || !after) found = undefined;
        }
        if (found) {
          const ratio = found.ratio;
          // direção: deslocamento entre dois quadros borrados seguidos (os dois são do mesmo whip)
          const blurred = frBig.map((g) => {
            const e = edges(g), r = e.gx / e.gy;
            const q = r < Math.min(rA, rB) ? r / Math.min(rA, rB) : r > Math.max(rA, rB) ? r / Math.max(rA, rB) : 1;
            return ratio < 1 ? q < 0.85 : q > 1.18;
          });
          let bx = 0, by = 0;
          for (let j = 0; j < fr.length - 1; j++) {
            if (!blurred[j] || !blurred[j + 1]) continue;
            let be = Infinity;
            for (let dy = -10; dy <= 10; dy++) for (let dx = -10; dx <= 10; dx++) {
              const err = sad(fr[j + 1], fr[j], dx, dy) + (Math.abs(dx) + Math.abs(dy)) * 0.02;
              if (err < be) { be = err; bx = dx; by = dy; }
            }
            break;
          }
          if (ratio < 1 && Math.abs(bx) >= 2) transitionOut = bx > 0 ? 'whip_left' : 'whip_right';
          else if (ratio > 1 && Math.abs(by) >= 2) transitionOut = by > 0 ? 'whip_up' : 'whip_down';
        }
      }
      // escurecer pelo corte (fade pro preto, quase preto mas não chega a 12): vale como flash preto; antes o
      // escuro borrado era confundido com giro
      if (!transitionOut) {
        const sorted = [...lum].sort((p, q) => p - q), med = sorted[Math.floor(sorted.length / 2)];
        // um quadro bem mais escuro que os outros, colado no corte (índices 3–5)
        if (med > 25 && Math.min(lum[3], lum[4], lum[5]) < med * 0.5) transitionOut = 'flash_black';
      }
      // desfoque pelo corte: os quadros dos DOIS lados do corte perdem a nitidez (borrado sem direção) e os meios
      // dos cortes são nítidos. Câmera borrada num plano só não conta
      if (!transitionOut && d >= 0.2 && nx.end - nx.start >= 0.2) {
        const sharp = (g: Gray) => { const e = edges(g); return e.gx + e.gy; };
        const ref = Math.min(sharp((await grab2(s.start + d * 0.5)).big), sharp((await grab2(nx.start + (nx.end - nx.start) * 0.5)).big));
        const soft = frBig.map((g) => sharp(g) < 0.55 * ref);
        // quadros borrados seguidos encostados no corte (antes: 3,2,1…; depois: 4,5,6…): 2 ou mais = desfoque
        let run = 0;
        for (let j = 3; j >= 0 && soft[j]; j--) run++;
        for (let j = 4; j < soft.length && soft[j]; j++) run++;
        if (ref > 0 && run >= 2) transitionOut = 'blur';
      }
      // zoom / giro / dissolver estilo After Effects: lidos nos quadros em volta do corte
      if (!transitionOut) {
        const tt = Array.from({ length: 9 }, (_, j) => s.end + (j - 4 + 0.5) / 30);
        transitionOut = boundaryWarp(tt, fr, smallC.has(key(afterOf(slots, k))) ? await grab(afterOf(slots, k)) : null, await Promise.all(Array.from({ length: 8 }, (_, j) => grab(s.end + (j + 5.5) / 30)))) ?? undefined;
      }
      if (!transitionOut) transitionOut = 'cut';
      // flash: quantos quadros de luz antes e depois do corte (1 quadro na referência = 1 quadro no edit)
      if (transitionOut === 'flash_white' || transitionOut === 'flash_black' || transitionOut === 'double_flash') {
        const hit = (x: number) => (transitionOut === 'flash_black' ? x < 12 : x > 200);
        const nb = lum.slice(0, 4).filter(hit).length, na = lum.slice(4).filter(hit).length;
        trDur = { out: Math.max(0.5, nb) / 30, in: Math.max(0.5, na) / 30 };
      }
    }
    if (effect === 'zoom_in' || effect === 'zoom_out') zoomN++;
    if (effect === 'shake') shakeN++;
    if (speed === 0.5) slowN++;
    out.push(transitionOut ? { effect, speed, smooth, transitionOut, ...(trDur ? { trDur } : {}) } : { effect, speed, smooth });
    onProgress((k + 1) / slots.length);
  }
  const bw = satN > 0 && satSum / satN < 0.06;
  return { perSlot: out, bw, summary: { zoom: zoomN, shake: shakeN, slow: slowN } };
}

/** Correlação (só a forma: tira média e escala) entre duas imagens pequenas, no miolo. */
function ncc(a: Gray, b: Gray) {
  let sa = 0, sb = 0, n = 0;
  for (let y = 6; y < H - 6; y++) for (let x = 6; x < W - 6; x++) { const i = y * W + x; sa += a[i]; sb += b[i]; n++; }
  const ma = sa / n, mb = sb / n;
  let ab = 0, aa = 0, bb = 0;
  for (let y = 6; y < H - 6; y++) for (let x = 6; x < W - 6; x++) { const i = y * W + x; const p = a[i] - ma, q = b[i] - mb; ab += p * q; aa += p * p; bb += q * q; }
  return ab / Math.sqrt(aa * bb + 1e-6);
}
