// Achar cada corte da referência dentro dos vídeos da pessoa, quadro a quadro.
//
// Quando a referência é um edit da mesma série (os mesmos planos estão nos episódios enviados), dá pra medir
// em vez de adivinhar: pra cada corte o Edyx procura a cena e o recorte (zoom, posição, espelho) em que a imagem
// bate com a referência, e depois o instante exato do episódio pra vários pontos do corte. Disso sai:
//  - o momento exato da cena (clipOffset)
//  - a velocidade (slowed 0,5x, acelerado…) e se ela muda ao longo do corte (curva)
//  - o enquadramento (zoom e posição) e se a imagem foi espelhada
//  - zoom que anda durante o corte (zoom in / zoom out)
//  - a cor do corte (brilho, contraste, saturação, temperatura, preto e branco) comparando com o original
// Tudo no aparelho: Mediabunny decodifica só os trechos necessários, em tamanho pequeno.
import { ALL_FORMATS, BlobSource, CanvasSink, Input } from 'mediabunny';
import type { Aspect, Clip, Frame, Look, Scene, Slot } from '../types';
import type { CurveId } from '../render/speed';
import { THUMB_H, THUMB_W, videoIndex } from './analyze';
import { cropLike, grainLevel, overlaysIn, type Found } from './overlayDetect';

/** Imagem em tons de cinza em 3 tamanhos (pra recortar sem serrilhado em qualquer zoom). */
type Pyr = { w: number; h: number; ar: number; lv: { w: number; h: number; px: Float32Array }[] };
type Crop = { hf: number; cx: number; cy: number; flip: boolean };

const ASPECT_WH: Record<Aspect, [number, number]> = { '9:16': [9, 16], '4:5': [4, 5], '1:1': [1, 1], '16:9': [16, 9] };
const tick = () => new Promise((r) => setTimeout(r, 0));

function grayOf(src: CanvasImageSource, w: number, h: number): Float32Array {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(src, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const g = new Float32Array(w * h);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
  return g;
}

function half(px: Float32Array, w: number, h: number) {
  const W = w >> 1, H = h >> 1, out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = 2 * y * w + 2 * x;
    out[y * W + x] = (px[i] + px[i + 1] + px[i + w] + px[i + w + 1]) / 4;
  }
  return { w: W, h: H, px: out };
}

function pyramid(src: CanvasImageSource, w: number, h: number): Pyr {
  const W = 192, H = Math.max(8, Math.round((W * h) / w));
  const l0 = { w: W, h: H, px: grayOf(src, W, H) };
  const l1 = half(l0.px, l0.w, l0.h);
  const l2 = half(l1.px, l1.w, l1.h);
  return { w: W, h: H, ar: w / h, lv: [l0, l1, l2] };
}

/** Miniatura do índice (64x36, esticada) com a proporção real do vídeo. */
function thumbPyr(g: Uint8Array, ar: number): Pyr {
  const l0 = { w: THUMB_W, h: THUMB_H, px: Float32Array.from(g) };
  const l1 = half(l0.px, l0.w, l0.h);
  return { w: THUMB_W, h: THUMB_H, ar, lv: [l0, l1, half(l1.px, l1.w, l1.h)] };
}

/** Recorte da referência pronto pra comparar: média 0 e norma 1. */
/**
 * Só o miolo conta na comparação (elipse com 88% da largura e da altura): light leak, vinheta e faixas mexem
 * nas bordas e não podem impedir de achar o plano.
 */
const masks = new Map<string, Uint8Array>();
function maskOf(pw: number, ph: number) {
  const key = `${pw}x${ph}`;
  let m = masks.get(key);
  if (!m) {
    m = new Uint8Array(pw * ph);
    for (let j = 0; j < ph; j++) for (let i = 0; i < pw; i++) {
      const dx = (i + 0.5) / pw - 0.5, dy = (j + 0.5) / ph - 0.5;
      m[j * pw + i] = (dx / 0.44) ** 2 + (dy / 0.44) ** 2 <= 1 ? 1 : 0;
    }
    masks.set(key, m);
  }
  return m;
}

function patch(src: CanvasImageSource, pw: number, ph: number, flip = false) {
  const c = document.createElement('canvas');
  c.width = pw; c.height = ph;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  if (flip) { ctx.translate(pw, 0); ctx.scale(-1, 1); }
  ctx.drawImage(src, 0, 0, pw, ph);
  const d = ctx.getImageData(0, 0, pw, ph).data;
  const g = new Float32Array(pw * ph);
  const mk = maskOf(pw, ph);
  let m = 0, cnt = 0;
  for (let i = 0, j = 0; i < g.length; i++, j += 4) { g[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2]; if (mk[i]) { m += g[i]; cnt++; } }
  m /= Math.max(1, cnt);
  let n = 0;
  for (let i = 0; i < g.length; i++) { g[i] = mk[i] ? g[i] - m : 0; n += g[i] * g[i]; }
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < g.length; i++) g[i] /= n;
  return g;
}

/**
 * Correlação entre o recorte da referência e a mesma área da cena (1 = igual; aguenta mudança de brilho e
 * contraste). `refAr` = largura/altura da referência; fora da cena conta como preto (vídeo "encaixado").
 */
function ncc(ref: Float32Array, pw: number, ph: number, refAr: number, P: Pyr, c: Crop) {
  const srcAr = P.ar;
  const wf = (c.hf * refAr) / srcAr;
  // nível da pirâmide: perto de 1 pixel da cena por amostra
  const spp = (c.hf * P.h) / ph;
  const L = spp >= 3.5 ? 2 : spp >= 1.8 ? 1 : 0;
  const lv = P.lv[L];
  const x0 = (c.cx - wf / 2) * lv.w, y0 = (c.cy - c.hf / 2) * lv.h;
  const sx = (wf * lv.w) / pw, sy = (c.hf * lv.h) / ph;
  let sum = 0, sum2 = 0, dot = 0, n = 0;
  const mk = maskOf(pw, ph);
  for (let j = 0; j < ph; j++) {
    const y = Math.floor(y0 + (j + 0.5) * sy);
    const row = y >= 0 && y < lv.h ? y * lv.w : -1;
    for (let i = 0; i < pw; i++) {
      if (!mk[j * pw + i]) continue;
      n++;
      const ii = c.flip ? pw - 1 - i : i;
      const x = Math.floor(x0 + (ii + 0.5) * sx);
      const v = row >= 0 && x >= 0 && x < lv.w ? lv.px[row + x] : 0;
      sum += v; sum2 += v * v; dot += v * ref[j * pw + i];
    }
  }
  const varr = sum2 - (sum * sum) / n;
  return varr > 1e-3 ? dot / Math.sqrt(varr) : 0;
}

/** Todos os recortes possíveis da cena com o formato da referência: zoom, posição e espelho. */
function crops(refAr: number, srcAr: number, fine: boolean, around?: Crop): Crop[] {
  const out: Crop[] = [];
  if (around) {
    const dh = fine ? 0.04 : 0.08;
    for (const k of [-1, 0, 1]) {
      const hf = around.hf * (1 + k * dh);
      const wf = (hf * refAr) / srcAr;
      const stx = Math.max(0.006, wf * (fine ? 0.025 : 0.05)), sty = Math.max(0.006, hf * (fine ? 0.025 : 0.05));
      for (const a of [-2, -1, 0, 1, 2]) for (const b of [-1, 0, 1]) {
        out.push({ hf, cx: clampC(around.cx + a * stx, wf), cy: clampC(around.cy + b * sty, hf), flip: around.flip });
      }
    }
    return out;
  }
  const hfs = [1, 0.86, 0.74, 0.63, 0.54, 0.46, 0.39];
  const fit = srcAr / refAr; // vídeo inteiro encaixado (faixas pretas em cima e embaixo)
  if (fit > 1.05) hfs.unshift(Math.min(fit, 3.5));
  for (const hf of hfs) {
    const wf = (hf * refAr) / srcAr;
    const nx = wf >= 1 ? 1 : Math.min(9, 1 + Math.ceil((1 - wf) / (wf * 0.18)));
    const ny = hf >= 1 ? 1 : Math.min(5, 1 + Math.ceil((1 - hf) / (hf * 0.25)));
    for (let a = 0; a < nx; a++) for (let b = 0; b < ny; b++) {
      const cx = nx === 1 ? 0.5 : wf / 2 + ((1 - wf) * a) / (nx - 1);
      const cy = ny === 1 ? 0.5 : hf / 2 + ((1 - hf) * b) / (ny - 1);
      for (const flip of [false, true]) out.push({ hf, cx, cy, flip });
    }
  }
  return out;
}
const clampC = (c: number, f: number) => (f >= 1 ? 0.5 : Math.min(1 - f / 2, Math.max(f / 2, c)));

function bestCrop(ref: Float32Array, pw: number, ph: number, refAr: number, P: Pyr, list: Crop[]) {
  let best = { score: -1, crop: list[0] };
  for (const c of list) {
    const s = ncc(ref, pw, ph, refAr, P, c);
    if (s > best.score) best = { score: s, crop: c };
  }
  return best;
}

async function loadImg(url: string) {
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
}

/** Brilho, contraste, saturação e temperatura de uma área (pra copiar a cor do corte). */
function stats(src: CanvasImageSource, sx: number, sy: number, sw: number, sh: number, flip = false) {
  const c = document.createElement('canvas');
  c.width = 48; c.height = 48;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  if (flip) { ctx.translate(48, 0); ctx.scale(-1, 1); }
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, 48, 48);
  const d = ctx.getImageData(0, 0, 48, 48).data;
  let l = 0, l2 = 0, sat = 0, warm = 0, ns = 0;
  const n = d.length / 4;
  for (let j = 0; j < d.length; j += 4) {
    const r = d[j], g = d[j + 1], b = d[j + 2];
    const y = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    l += y; l2 += y * y;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mx > 40) { sat += (mx - mn) / mx; ns++; }
    warm += (r - b) / 255;
  }
  const bright = l / n;
  return { bright, con: Math.sqrt(Math.max(0, l2 / n - bright * bright)), sat: ns ? sat / ns : 0, warm: warm / n };
}

const cl = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** Crop medido na referência → enquadramento do Edyx no formato de saída (mesma área vertical da cena). */
function frameFor(c: Crop, refAr: number, clip: Clip, aspect: Aspect): Frame {
  const [aw, ah] = ASPECT_WH[aspect];
  const W = 1000 * aw, H = 1000 * ah; // só a proporção importa
  const outAr = W / H, srcW = clip.width, srcH = clip.height;
  // altura da cena que a referência mostra; se a saída for mais larga que a referência, mantém a largura
  let winH = c.hf * srcH;
  if (outAr > refAr) winH = ((c.hf * refAr) / outAr) * srcH;
  const s = H / winH;
  const coverS = Math.max(W / srcW, H / srcH);
  const zoom = cl(s / coverS, 0.3, 4);
  const sc = coverS * zoom;
  const dw = srcW * sc, dh = srcH * sc;
  const x = dw > W ? cl(((c.cx - 0.5) * srcW * sc * 2) / (dw - W), -1, 1) : 0;
  const y = dh > H ? cl(((c.cy - 0.5) * srcH * sc * 2) / (dh - H), -1, 1) : 0;
  // espelhada: o motor espelha em volta do centro já deslocado, então a posição x troca de lado
  const f: Frame = { x: +(c.flip ? -x : x).toFixed(3), y: +y.toFixed(3), zoom: +zoom.toFixed(3) };
  if (c.flip) f.flip = true;
  return f;
}

/** Curva de velocidade mais parecida com as inclinações medidas (rápido→lento, lento→rápido, lento no meio). */
function curveFor(slopes: number[]): CurveId | undefined {
  if (slopes.length < 3) return undefined;
  const mx = Math.max(...slopes), mn = Math.max(0.02, Math.min(...slopes));
  if (mx / mn < 2.2) return undefined;
  const first = slopes[0], last = slopes[slopes.length - 1], mid = slopes[Math.floor(slopes.length / 2)];
  if (first > mid * 1.8 && last > mid * 1.8) return 'montagem';
  if (first > last * 2) return 'flash_in';
  if (last > first * 2) return 'flash_out';
  return undefined;
}

export type AlignInfo = { score: number; at: number; speed: number; zoom: number; flip: boolean; curve?: CurveId };

/**
 * Pra cada corte: acha a cena e o momento exato nos vídeos e mede velocidade, enquadramento, zoom e cor.
 * Corte achado com confiança vira `manual` (a recombinação não troca) e ganha `aligned`.
 */
export async function alignSlots(
  refFile: Blob, slots: Slot[], scenes: Scene[], clips: Clip[],
  files: (clip: Clip) => Promise<Blob>, aspect: Aspect, onProgress: (p: number) => void, alive: () => void,
): Promise<{ slots: Slot[]; found: number; slow: number; zoomed: number; flipped: number; graded: number }> {
  const out = slots.map((s) => ({ ...s }));
  const input = new Input({ source: new BlobSource(refFile), formats: ALL_FORMATS });
  const track = await input.getPrimaryVideoTrack();
  if (!track) return { slots, found: 0, slow: 0, zoomed: 0, flipped: 0, graded: 0 };
  const refAr = track.displayWidth / track.displayHeight;
  const refSink = new CanvasSink(track, { width: 160 });
  const colorSink = new CanvasSink(track, { width: 320 });
  const grainSink = new CanvasSink(track, { width: 480 });

  // amostras da referência: 3 a 5 pontos em cada corte
  const plan = out.map((s) => {
    const d = s.end - s.start;
    const ps = d < 0.45 ? [0.25, 0.5, 0.75] : d < 1 ? [0.15, 0.38, 0.62, 0.85] : [0.1, 0.3, 0.5, 0.7, 0.9];
    return ps.map((p) => s.start + d * p);
  });
  const stamps = plan.flat();
  const refFrames: HTMLCanvasElement[] = [];
  for await (const w of refSink.canvasesAtTimestamps(stamps)) {
    const c = document.createElement('canvas');
    if (w) { c.width = w.canvas.width; c.height = w.canvas.height; c.getContext('2d')!.drawImage(w.canvas as any, 0, 0); }
    refFrames.push(c);
  }
  alive();
  onProgress(0.05);

  // índice: miniatura de cada momento lido de cada vídeo (feito ao cortar as cenas)
  const index: { clip: Clip; t: number; P: Pyr }[] = [];
  for (const clip of clips) for (const e of videoIndex.get(clip.id) ?? []) index.push({ clip, t: e.t, P: thumbPyr(e.g, clip.width / clip.height) });
  onProgress(0.1);
  const PH0 = 12, PW0 = Math.max(7, Math.min(22, Math.round(PH0 * refAr)));
  const PH = 32, PW = Math.max(16, Math.min(60, Math.round(PH * refAr)));

  // leitores de cada vídeo (abertos só quando precisa)
  const sinks = new Map<string, { input: Input; sink: CanvasSink; color: CanvasSink; grain: CanvasSink }>();
  const sinkOf = async (clip: Clip) => {
    let s = sinks.get(clip.id);
    if (!s) {
      const inp = new Input({ source: new BlobSource(await files(clip)), formats: ALL_FORMATS });
      const t = await inp.getPrimaryVideoTrack();
      if (!t) throw new Error('sem vídeo');
      s = { input: inp, sink: new CanvasSink(t, { width: 192 }), color: new CanvasSink(t, { width: 640 }), grain: new CanvasSink(t, { width: 480 }) };
      sinks.set(clip.id, s);
    }
    return s;
  };

  let found = 0, slow = 0, zoomed = 0, flipped = 0, graded = 0, k0 = 0;
  let lastCrop: Crop | null = null;
  const dist = (sc: Scene, t: number) => (t < sc.start ? sc.start - t : t > sc.end ? t - sc.end : 0);
  for (let k = 0; k < out.length; k++) {
    const sl = out[k];
    const n = plan[k].length;
    const frames = refFrames.slice(k0, k0 + n);
    k0 += n;
    if (sl.manual) continue;
    const mid = frames[Math.floor(n / 2)];
    if (!mid.width) continue;

    // 1) triagem em todo o índice: poucos recortes prováveis primeiro, recorte completo só nos 30 melhores momentos
    const r0 = patch(mid, PW0, PH0);
    const quick = (P: Pyr) => {
      const fit = P.ar / refAr;
      const list: Crop[] = [];
      for (const flip of [false, true]) {
        list.push({ hf: 1, cx: 0.5, cy: 0.5, flip }, { hf: 0.62, cx: 0.5, cy: 0.42, flip });
        if (fit > 1.05) list.push({ hf: Math.min(fit, 3.5), cx: 0.5, cy: 0.5, flip });
      }
      if (lastCrop) list.push(lastCrop);
      return list;
    };
    const first = index.map((e) => ({ e, score: bestCrop(r0, PW0, PH0, refAr, e.P, quick(e.P)).score }));
    first.sort((a, b) => b.score - a.score);
    const deep = first.slice(0, 30).map(({ e }) => ({ e, ...bestCrop(r0, PW0, PH0, refAr, e.P, crops(refAr, e.P.ar, false)) }));
    deep.sort((a, b) => b.score - a.score);
    // momentos diferentes (2,5 s de distância no mesmo vídeo)
    const cands: { clip: Clip; t: number; score: number; crop: Crop }[] = [];
    for (const d of deep) {
      if (cands.length >= 3 || d.score < 0.3 || (cands.length && d.score < cands[0].score - 0.25)) break;
      if (cands.some((c) => c.clip.id === d.e.clip.id && Math.abs(c.t - d.e.t) < 2.5)) continue;
      cands.push({ clip: d.e.clip, t: d.e.t, score: d.score, crop: d.crop });
    }
    onProgress(0.1 + 0.9 * ((k + 0.3) / out.length));
    await tick(); alive();

    // 2) dentro das melhores cenas: momento exato de cada ponto do corte, recorte fino
    let win: { clip: Clip; score: number; times: number[]; crops: Crop[]; scores: number[] } | null = null;
    for (const cand of cands) {
      const clip = cand.clip;
      let src;
      try { src = await sinkOf(clip); } catch { continue; }
      const span = Math.min(6, 1 + (sl.end - sl.start) * 2.2);
      const from = Math.max(0, cand.t - span), to = Math.min(clip.duration - 0.02, cand.t + span);
      const ts: number[] = [];
      for (let t = from; t < to; t += 1 / 12) ts.push(+t.toFixed(3));
      const pyrs: { t: number; P: Pyr }[] = [];
      for await (const w of src.sink.canvasesAtTimestamps(ts)) {
        if (w) pyrs.push({ t: w.timestamp, P: pyramid(w.canvas as any, w.canvas.width, w.canvas.height) });
      }
      alive();
      if (!pyrs.length) continue;
      const P0 = pyrs[0].P;
      // recorte: melhor quadro da janela pro quadro do meio, depois ajuste fino
      const rMid = patch(mid, PW, PH);
      let best = { score: -1, crop: cand.crop, i: 0 };
      const full = crops(refAr, P0.ar, false);
      for (let i = 0; i < pyrs.length; i += 3) {
        const b = bestCrop(rMid, PW, PH, refAr, pyrs[i].P, full);
        if (b.score > best.score) best = { ...b, i };
      }
      for (let i = Math.max(0, best.i - 2); i <= Math.min(pyrs.length - 1, best.i + 2); i++) {
        const b = bestCrop(rMid, PW, PH, refAr, pyrs[i].P, crops(refAr, P0.ar, false, best.crop));
        if (b.score > best.score) best = { ...b, i };
      }
      for (let it = 0; it < 2; it++) {
        const b = bestCrop(rMid, PW, PH, refAr, pyrs[best.i].P, crops(refAr, P0.ar, true, best.crop));
        if (b.score > best.score) best = { ...best, ...b };
      }
      // cada ponto do corte: instante do vídeo (com ajuste entre quadros) e recorte (pra achar zoom andando)
      const times: number[] = [], cs: Crop[] = [], scs: number[] = [];
      for (const f of frames) {
        if (!f.width) { times.push(NaN); cs.push(best.crop); scs.push(0); continue; }
        const r = patch(f, PW, PH);
        const prof = pyrs.map((p) => ncc(r, PW, PH, refAr, p.P, best.crop));
        let bi = 0;
        for (let i = 1; i < prof.length; i++) if (prof[i] > prof[bi]) bi = i;
        let t = pyrs[bi].t;
        if (bi > 0 && bi < prof.length - 1) {
          const a = prof[bi - 1], b = prof[bi], c = prof[bi + 1];
          const den = a - 2 * b + c;
          if (den < 0) t += cl((0.5 * (a - c)) / den, -0.5, 0.5) * (pyrs[bi + 1].t - pyrs[bi - 1].t) / 2;
        }
        const loc = bestCrop(r, PW, PH, refAr, pyrs[bi].P, crops(refAr, P0.ar, true, best.crop));
        times.push(t); cs.push(loc.score > prof[bi] ? loc.crop : best.crop); scs.push(Math.max(prof[bi], loc.score));
      }
      const score = scs.reduce((a, b) => a + b, 0) / scs.length;
      if (!win || score > win.score) win = { clip, score, times, crops: cs, scores: scs };
    }
    onProgress(0.1 + 0.9 * ((k + 1) / out.length));
    // plano igual de verdade dá 0,85+; abaixo de 0,75 é só parecido (fica a escolha por semelhança)
    if (!win || win.score < 0.75) continue;

    // 2b) ajuste fino: todos os quadros do vídeo (no ritmo original) em volta do trecho achado
    try {
      const ok = win.times.filter((t) => isFinite(t));
      const src = await sinkOf(win.clip);
      const all: { t: number; P: Pyr }[] = [];
      const lo = Math.max(0, Math.min(...ok) - 0.2), hi = Math.max(...ok) + 0.25;
      for await (const w of src.sink.canvases(lo, hi)) {
        all.push({ t: w.timestamp, P: pyramid(w.canvas as any, w.canvas.width, w.canvas.height) });
        if (all.length > 400) break;
      }
      if (all.length >= 3) {
        frames.forEach((f, i) => {
          if (!f.width || !isFinite(win!.times[i])) return;
          const r = patch(f, PW, PH);
          const prof = all.map((p) => ncc(r, PW, PH, refAr, p.P, win!.crops[i]));
          let bi = 0;
          for (let j = 1; j < prof.length; j++) if (prof[j] > prof[bi]) bi = j;
          let t = all[bi].t;
          if (bi > 0 && bi < prof.length - 1) {
            const a = prof[bi - 1], b = prof[bi], c = prof[bi + 1], den = a - 2 * b + c;
            if (den < 0) t += cl((0.5 * (a - c)) / den, -0.5, 0.5) * (all[bi + 1].t - all[bi - 1].t) / 2;
          }
          if (prof[bi] >= win!.scores[i] - 0.05) { win!.times[i] = t; win!.scores[i] = Math.max(win!.scores[i], prof[bi]); }
        });
      }
      alive();
    } catch (e: any) { if (e?.message === 'cancelado') throw e; }

    // 3) velocidade: reta tempo do corte → tempo do vídeo (só pontos confiáveis)
    const pts = plan[k].map((t, i) => ({ x: t - sl.start, y: win!.times[i], w: win!.scores[i] })).filter((p) => isFinite(p.y) && p.w >= 0.5);
    if (pts.length < 2) continue;
    const W = pts.reduce((a, p) => a + p.w, 0);
    const mx = pts.reduce((a, p) => a + p.w * p.x, 0) / W, my = pts.reduce((a, p) => a + p.w * p.y, 0) / W;
    const sxx = pts.reduce((a, p) => a + p.w * (p.x - mx) ** 2, 0), sxy = pts.reduce((a, p) => a + p.w * (p.x - mx) * (p.y - my), 0);
    let speed = sxx > 1e-6 ? sxy / sxx : 1;
    const spanSrc = Math.abs(speed) * (pts[pts.length - 1].x - pts[0].x);
    const sure = spanSrc > 0.25 && pts.length >= 3; // trecho do vídeo longo o bastante pra medir a velocidade
    // parado (congelado) ou de trás pra frente: fica a imagem certa, velocidade mínima
    speed = cl(speed, 0.1, 4);
    if (Math.abs(speed - 1) < 0.07) speed = 1;
    speed = +speed.toFixed(2);
    const offset = Math.max(0, my - speed * mx);
    const slopes: number[] = [];
    for (let i = 1; i < pts.length; i++) slopes.push(Math.max(0, (pts[i].y - pts[i - 1].y) / Math.max(1e-3, pts[i].x - pts[i - 1].x)));
    const curve = sure && sl.end - sl.start >= 1.2 && pts.length >= 5 ? curveFor(slopes) : undefined;

    // 4) enquadramento e zoom andando
    const hfs = win.crops.map((c) => c.hf);
    const zoomRatio = hfs[0] / hfs[hfs.length - 1];
    const midCrop = win.crops[Math.floor(win.crops.length / 2)];
    const startCrop = win.crops[0];
    let effect = sl.effect;
    const longEnough = sl.end - sl.start >= 0.8;
    if (longEnough && zoomRatio > 1.12) effect = 'zoom_in';
    else if (longEnough && zoomRatio < 1 / 1.12) effect = 'zoom_out';
    const baseCrop = effect === 'zoom_in' || effect === 'zoom_out' ? startCrop : midCrop;
    const frame = frameFor(baseCrop, refAr, win.clip, aspect);

    // 5) cor: a mesma área no vídeo original x a referência, no instante achado
    let look: Look | undefined;
    const over: Found[] = [];
    try {
      const mi = Math.floor(n / 2);
      const t = win.times[mi];
      const src = await sinkOf(win.clip);
      const wc = isFinite(t) ? await src.color.getCanvas(t) : null;
      const rc = await colorSink.getCanvas(plan[k][mi]);
      if (wc && rc) {
        const C = wc.canvas as any as HTMLCanvasElement;
        const c = midCrop, wf = (c.hf * refAr) / (C.width / C.height);
        const sw = Math.min(1, wf) * C.width, sh = Math.min(1, c.hf) * C.height;
        const a = stats(C, (c.cx - Math.min(1, wf) / 2) * C.width, (c.cy - Math.min(1, c.hf) / 2) * C.height, sw, sh, c.flip);
        const R = rc.canvas as any as HTMLCanvasElement;
        const b = stats(R, 0, 0, R.width, R.height);
        look = {
          bright: +cl((b.bright + 0.02) / (a.bright + 0.02), 0.55, 1.7).toFixed(3),
          contrast: +cl((b.con + 0.02) / (a.con + 0.02), 0.6, 1.6).toFixed(3),
          saturate: b.sat < 0.05 && a.sat > 0.1 ? 0 : +cl((b.sat + 0.02) / (a.sat + 0.02), 0.2, 2).toFixed(3),
          warm: +cl(b.warm - a.warm, -0.3, 0.3).toFixed(3),
          exact: true,
        };
        // overlays: o que a referência tem por cima do quadro original (no meio e no começo do corte)
        const ow = 160, oh = Math.max(60, Math.round(160 / refAr));
        const small = (cv: HTMLCanvasElement) => { const o = document.createElement('canvas'); o.width = ow; o.height = oh; o.getContext('2d')!.drawImage(cv, 0, 0, ow, oh); return o; };
        const add = (list: Found[]) => { for (const f of list) { const was = over.find((x) => x.id === f.id); if (!was) over.push({ ...f }); else was.strength = Math.max(was.strength, f.strength); } };
        add(overlaysIn(small(R), cropLike(C, midCrop, refAr, ow, oh)));
        const t0 = win.times[0];
        if (n > 2 && isFinite(t0)) {
          const w0 = await src.color.getCanvas(t0), r0c = await colorSink.getCanvas(plan[k][0]);
          if (w0 && r0c) add(overlaysIn(small(r0c.canvas as any), cropLike(w0.canvas as any, win.crops[0], refAr, ow, oh)));
        }
        // grão: chuvisco que muda de um quadro pro outro na referência e não no original
        try {
          const tr = plan[k][Math.floor(n / 2)], dt = 1 / 30;
          const ra = await grainSink.getCanvas(tr), rb = await grainSink.getCanvas(tr + dt);
          const sa = await src.grain.getCanvas(t);
          // quadro seguinte de verdade no original (o chuvisco do próprio vídeo é a base)
          let sb = sa ? await src.grain.getCanvas(sa.timestamp + sa.duration + 0.001) : null;
          const copy = (x: any) => { const o = document.createElement('canvas'); o.width = x.canvas.width; o.height = x.canvas.height; o.getContext('2d')!.drawImage(x.canvas, 0, 0); return o; };
          if (ra && rb && sa && sb && ra.timestamp !== rb.timestamp) {
            const gr = grainLevel(copy(ra), copy(rb)), gs = sa.timestamp !== sb.timestamp ? grainLevel(copy(sa), copy(sb)) : gr;
            // vídeo limpo fica abaixo de 0,6 (mesmo depois de comprimido); grão de overlay passa de 1
            if (gr > 0.9 && gr > gs * 2.5) over.push({ id: 'grain', strength: Math.min(1, (gr - 0.4) / 2.5) });
          }
        } catch (e: any) { if (e?.message === 'cancelado') throw e; }
        // a luz/vinheta do overlay já explica parte do brilho: não corrige a cor duas vezes
        if (over.some((f) => f.id.startsWith('leak') || f.id === 'glow' || f.id === 'vignette')) look.bright = +(1 + (look.bright - 1) * 0.5).toFixed(3);
        const changed = Math.abs(look.bright - 1) > 0.06 || Math.abs(look.contrast - 1) > 0.08 || Math.abs(look.saturate - 1) > 0.12 || Math.abs(look.warm) > 0.04;
        if (changed) graded++; else look = undefined;
      }
    } catch (e: any) { if (e?.message === 'cancelado') throw e; /* sem cor: fica a do vídeo */ }

    const scOf = scenes.filter((x) => x.clipId === win!.clip.id)
      .sort((a, b) => dist(a, offset) - dist(b, offset))[0];
    lastCrop = midCrop;
    out[k] = {
      ...sl,
      clipId: win.clip.id,
      sceneId: scOf?.id,
      clipOffset: +offset.toFixed(3),
      clipEnd: Math.min(win.clip.duration, Math.max(scOf && offset >= scOf.start && offset < scOf.end ? scOf.end : 0, offset + speed * (sl.end - sl.start) * (curve ? 1.6 : 1) + 0.1)),
      speed,
      curve: curve ?? sl.curve,
      smooth: speed < 0.95 || curve ? true : sl.smooth,
      frame,
      effect,
      look,
      manual: true,
      mismatch: undefined,
      aligned: { score: +win.score.toFixed(2), at: +offset.toFixed(2), speed, zoom: frame.zoom, flip: !!frame.flip, curve, sure, mid: my, midX: mx, overlays: over.length ? over.map((f) => ({ id: f.id, strength: +f.strength.toFixed(2) })) : undefined },
    };
    found++;
    if (speed < 0.95 || curve) slow++;
    if (effect === 'zoom_in' || effect === 'zoom_out') zoomed++;
    if (frame.flip) flipped++;
    await tick(); alive();
  }
  // corte curto demais pra medir a velocidade sozinho: usa a velocidade medida nos cortes longos do mesmo edit
  // (se a medida curta não contradiz muito), mantendo o mesmo instante do meio do corte
  const sureSpeeds = out.filter((s) => s.aligned?.sure).map((s) => s.aligned!.speed).sort((a, b) => a - b);
  if (sureSpeeds.length) {
    const med = sureSpeeds[Math.floor(sureSpeeds.length / 2)];
    for (const s of out) {
      const a = s.aligned;
      if (!a || a.sure) continue;
      const ratio = a.speed / med;
      if (ratio > 1 / 2.5 && ratio < 2.5) {
        const offset = Math.max(0, (a.mid ?? a.at) - med * (a.midX ?? 0));
        s.speed = med; s.clipOffset = +offset.toFixed(3); s.curve = undefined;
        s.smooth = med < 0.95 ? true : s.smooth;
        s.aligned = { ...a, speed: med, at: +offset.toFixed(2), curve: undefined };
      }
    }
  }
  slow = out.filter((s) => s.aligned && (s.aligned.speed < 0.95 || s.aligned.curve)).length;
  for (const s of sinks.values()) (s.input as any).dispose?.();
  (input as any).dispose?.();
  return { slots: out, found, slow, zoomed, flipped, graded };
}

/**
 * Overlays achados nos cortes viram blocos na faixa de overlay: cortes seguidos com o mesmo overlay formam um bloco
 * só (do começo do primeiro ao fim do último); a força medida vira a opacidade.
 */
export function overlaysFromSlots(slots: Slot[]): import('../types').OverlayItem[] {
  const ids = new Set<string>();
  for (const s of slots) for (const o of s.aligned?.overlays ?? []) if (o.strength >= 0.15) ids.add(o.id);
  const items: import('../types').OverlayItem[] = [];
  for (const id of ids) {
    // por corte: força medida, nada (achado sem o overlay) ou não dá pra saber (corte não achado)
    const val = slots.map((s) => (s.aligned ? s.aligned.overlays?.find((x) => x.id === id && x.strength >= 0.15)?.strength ?? 0 : null));
    // corte não achado entre dois cortes com o mesmo overlay: o overlay continua por ele
    for (let i = 0; i < val.length; i++) {
      if (val[i] !== null) continue;
      let a = i - 1, b = i + 1;
      while (a >= 0 && val[a] === null) a--;
      while (b < val.length && val[b] === null) b++;
      if (a >= 0 && b < val.length && val[a]! > 0 && val[b]! > 0) val[i] = (val[a]! + val[b]!) / 2;
    }
    let run: { a: number; b: number; sum: number; n: number } | null = null;
    const flush = () => {
      if (!run) return;
      const start = slots[run.a].start, end = slots[run.b].end, avg = run.sum / run.n;
      // um corte só e curto: pode ser a própria cena (flash, desfoque); só entra se for bem forte
      if (run.a !== run.b || end - start >= 0.8 || avg >= 0.95) {
        items.push({ id: `ov-${id}-${items.length}`, overlayId: id, start: +start.toFixed(3), end: +end.toFixed(3), opacity: +Math.min(1, 0.35 + 0.65 * avg).toFixed(2) });
      }
      run = null;
    };
    val.forEach((v, i) => {
      if (v && v > 0) { if (run) { run.b = i; run.sum += v; run.n++; } else run = { a: i, b: i, sum: v, n: 1 }; }
      else flush();
    });
    flush();
  }
  return items;
}
