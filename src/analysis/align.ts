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
import { aspectRatio, type Aspect, type Clip, type Frame, type Key, type Look, type Scene, type Slot } from '../types';
import { sourceTime } from '../render/engine';
import type { CurveId } from '../render/speed';
import { THUMB_H, THUMB_W, videoIndex } from './analyze';
import { similarity } from './clip';
import { cropLike, grainLevel, overlaysIn, type Found } from './overlayDetect';

/** Imagem em tons de cinza em 3 tamanhos (pra recortar sem serrilhado em qualquer zoom). */
type Pyr = { w: number; h: number; ar: number; lv: { w: number; h: number; px: Float32Array }[] };
type Crop = { hf: number; cx: number; cy: number; flip: boolean; /** giro em graus (imagem girada no sentido horário) */ rot?: number };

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

function pyramid(src: CanvasImageSource, w: number, h: number, base = 192): Pyr {
  const W = base, H = Math.max(8, Math.round((W * h) / w));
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
function ncc(ref: Float32Array, pw: number, ph: number, refAr: number, P: Pyr, c: Crop, fine = false) {
  const srcAr = P.ar;
  const wf = (c.hf * refAr) / srcAr;
  // nível da pirâmide: perto de 1 pixel da cena por amostra (no ajuste fino, mais detalhe e leitura entre pixels)
  const spp = (c.hf * P.h) / ph;
  const L = fine ? (spp >= 5 ? 2 : spp >= 2.5 ? 1 : 0) : spp >= 3.5 ? 2 : spp >= 1.8 ? 1 : 0;
  const lv = P.lv[L];
  if (fine) return nccFine(ref, pw, ph, wf, srcAr, lv, c);
  const x0 = (c.cx - wf / 2) * lv.w, y0 = (c.cy - c.hf / 2) * lv.h;
  const sx = (wf * lv.w) / pw, sy = (c.hf * lv.h) / ph;
  let sum = 0, sum2 = 0, dot = 0, n = 0;
  const mk = maskOf(pw, ph);
  if (c.rot) {
    // girada: cada ponto da referência vem do ponto do original girado de volta em volta do centro do recorte
    // (em unidades da altura, pra não entortar)
    const th = (c.rot * Math.PI) / 180, co = Math.cos(th), si = Math.sin(th);
    for (let j = 0; j < ph; j++) {
      const dy = ((j + 0.5) / ph - 0.5) * c.hf;
      for (let i = 0; i < pw; i++) {
        if (!mk[j * pw + i]) continue;
        n++;
        const ii = c.flip ? pw - 1 - i : i;
        const dx = ((ii + 0.5) / pw - 0.5) * wf * srcAr;
        const rx = co * dx + si * dy, ry = -si * dx + co * dy;
        const x = Math.floor((c.cx + rx / srcAr) * lv.w), y = Math.floor((c.cy + ry) * lv.h);
        const v = x >= 0 && x < lv.w && y >= 0 && y < lv.h ? lv.px[y * lv.w + x] : 0;
        sum += v; sum2 += v * v; dot += v * ref[j * pw + i];
      }
    }
    const vr = sum2 - (sum * sum) / n;
    return vr > 1e-3 ? dot / Math.sqrt(vr) : 0;
  }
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

/** Igual ao `ncc`, lendo a cena entre pixels (bilinear) e com giro: pra seguir movimento lento quadro a quadro. */
function nccFine(ref: Float32Array, pw: number, ph: number, wf: number, srcAr: number, lv: { w: number; h: number; px: Float32Array }, c: Crop) {
  const th = ((c.rot ?? 0) * Math.PI) / 180, co = Math.cos(th), si = Math.sin(th);
  const mk = maskOf(pw, ph);
  let sum = 0, sum2 = 0, dot = 0, n = 0;
  const W = lv.w, H = lv.h, px = lv.px;
  for (let j = 0; j < ph; j++) {
    const dy = ((j + 0.5) / ph - 0.5) * c.hf;
    for (let i = 0; i < pw; i++) {
      if (!mk[j * pw + i]) continue;
      n++;
      const ii = c.flip ? pw - 1 - i : i;
      const dx = ((ii + 0.5) / pw - 0.5) * wf * srcAr;
      const rx = co * dx + si * dy, ry = -si * dx + co * dy;
      const x = (c.cx + rx / srcAr) * W - 0.5, y = (c.cy + ry) * H - 0.5;
      let v = 0;
      if (x >= 0 && y >= 0 && x < W - 1 && y < H - 1) {
        const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, k = y0 * W + x0;
        v = (px[k] * (1 - fx) + px[k + 1] * fx) * (1 - fy) + (px[k + W] * (1 - fx) + px[k + W + 1] * fx) * fy;
      }
      sum += v; sum2 += v * v; dot += v * ref[j * pw + i];
    }
  }
  const vr = sum2 - (sum * sum) / Math.max(1, n);
  return vr > 1e-3 ? dot / Math.sqrt(vr) : 0;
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
  const W = 1000 * aspectRatio(aspect), H = 1000; // só a proporção importa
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
  fps = 30, onTrack?: (p: number) => void, opts: { avoid?: { clipId: string; at: number }[] } = {},
): Promise<{ slots: Slot[]; found: number; slow: number; zoomed: number; flipped: number; graded: number; refAr?: number; tracked?: number; otherShow?: boolean }> {
  const out = slots.map((s) => ({ ...s }));
  (globalThis as any).__edyxAlign = [];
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
  const cropOf = new Map<number, Crop>();
  const dist = (sc: Scene, t: number) => (t < sc.start ? sc.start - t : t > sc.end ? t - sc.end : 0);
  const offs: number[] = [];
  for (const p of plan) { offs.push(k0); k0 += p.length; }
  /** Onde o corte k deveria estar no vídeo se segue o corte achado antes ou depois (edit em sequência). */
  const guesses = (k: number) => {
    const g: { clip: Clip; t: number }[] = [];
    const sl = out[k], d = sl.end - sl.start;
    for (let i = k - 1; i >= 0 && i >= k - 3; i--) {
      const P = out[i];
      if (!P.aligned || !P.clipId) continue;
      const clip = clips.find((c) => c.id === P.clipId);
      const sp = typeof P.speed === 'number' ? P.speed : 1;
      if (clip) g.push({ clip, t: P.clipOffset + sp * (P.end - P.start) + (sl.start - P.end) + d / 2 });
      break;
    }
    for (let i = k + 1; i < out.length && i <= k + 3; i++) {
      const Q = out[i];
      if (!Q.aligned || !Q.clipId) continue;
      const clip = clips.find((c) => c.id === Q.clipId);
      if (clip) g.push({ clip, t: Q.clipOffset - (Q.start - sl.end) - d / 2 });
      break;
    }
    return g.filter((x) => x.t > 0 && x.t < x.clip.duration);
  };
  // 1ª volta: cada corte procurado no vídeo todo; 2ª volta: os que faltaram, também perto de onde os vizinhos foram achados
  // edit de outra série (os planos da referência não estão nos vídeos): depois de 6 cortes sem nada parecido,
  // para de procurar. A busca é a parte mais cara e não ia achar nada; as cenas ficam pela semelhança.
  let tried = 0, bestSeen = 0, gaveUp = false;
  passes: for (const pass of [0, 1]) for (let k = 0; k < out.length; k++) {
    if (gaveUp) break passes;
    const sl = out[k];
    const n = plan[k].length;
    const frames = refFrames.slice(offs[k], offs[k] + n);
    if (sl.manual || sl.repeatOf) continue;
    const near = pass === 1 ? guesses(k) : [];
    if (pass === 1 && !near.length) continue;
    const mid = frames[Math.floor(n / 2)];
    if (!mid.width) continue;

    // 1) triagem em todo o índice: poucos recortes prováveis primeiro, recorte completo só nos 30 melhores momentos
    const r0 = patch(mid, PW0, PH0);
    const quick = (P: Pyr) => {
      const fit = P.ar / refAr;
      const list: Crop[] = [];
      for (const flip of [false, true]) {
        // altura cheia e um pouco de zoom, com a janela em 5 lugares na horizontal (edit em pé feito de episódio deitado)
        for (const hf of [1, 0.8, 0.62]) {
          const wf = (hf * refAr) / P.ar;
          const xs = wf >= 0.95 ? [0.5] : [0, 0.25, 0.5, 0.75, 1].map((q) => wf / 2 + (1 - wf) * q);
          for (const cx of xs) list.push({ hf, cx, cy: hf >= 1 ? 0.5 : 0.45, flip });
        }
        if (fit > 1.05) list.push({ hf: Math.min(fit, 3.5), cx: 0.5, cy: 0.5, flip });
      }
      if (lastCrop) list.push(lastCrop);
      return list;
    };
    const first = index.map((e) => ({ e, score: bestCrop(r0, PW0, PH0, refAr, e.P, quick(e.P)).score }));
    first.sort((a, b) => b.score - a.score);
    const deep = first.slice(0, 40).map(({ e }) => ({ e, ...bestCrop(r0, PW0, PH0, refAr, e.P, crops(refAr, e.P.ar, false)) }));
    deep.sort((a, b) => b.score - a.score);
    // momentos diferentes (2,5 s de distância no mesmo vídeo)
    const cands: { clip: Clip; t: number; score: number; crop: Crop; wide?: number }[] = [];
    // na 2ª volta: primeiro os lugares que seguem a ordem do edit
    for (const g of near) {
      const e = index.filter((x) => x.clip.id === g.clip.id).sort((a, b) => Math.abs(a.t - g.t) - Math.abs(b.t - g.t))[0];
      if (!e) continue;
      const b = bestCrop(r0, PW0, PH0, refAr, e.P, crops(refAr, e.P.ar, false));
      cands.push({ clip: g.clip, t: g.t, score: b.score, crop: b.crop, wide: 2 });
    }
    // as cenas que a IA de imagem acha com o mesmo jeito do corte (pose, lugar, enquadramento): olha a cena toda
    const looks = scenes
      .map((sc) => ({ sc, sim: similarity(sl.refFeat?.emb, sc.features?.emb) ?? -1 }))
      .filter((x) => x.sim >= 0.55)
      .sort((a, b) => b.sim - a.sim)
      .slice(0, 2);
    for (const { sc } of looks) {
      const clip = clips.find((c) => c.id === sc.clipId);
      if (!clip) continue;
      const t = (sc.start + sc.end) / 2;
      const e = index.filter((x) => x.clip.id === clip.id).sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))[0];
      if (!e) continue;
      const b = bestCrop(r0, PW0, PH0, refAr, e.P, crops(refAr, e.P.ar, false));
      cands.push({ clip, t, score: b.score, crop: b.crop, wide: Math.min(4, (sc.end - sc.start) / 2) });
    }
    const pre = cands.length;
    // nada achado ainda: olha menos lugares por corte (cada lugar decodifica alguns segundos do vídeo, e num
    // edit de outra série nenhum vai bater); depois do 1º achado volta a olhar 6
    const maxC = cands.length + (pass === 1 ? 3 : found === 0 ? 3 : 6);
    for (const d of deep) {
      if (cands.length >= maxC || d.score < 0.3 || (cands.length > pre && d.score < cands[pre].score - 0.25)) break;
      if (cands.some((c) => c.clip.id === d.e.clip.id && Math.abs(c.t - d.e.t) < 1.5)) continue;
      // lugares que a pessoa já recusou ("Corrigir com IA")
      if (opts.avoid?.some((a) => a.clipId === d.e.clip.id && Math.abs(a.at - d.e.t) < 2.5)) continue;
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
      const span = Math.min(6, 1 + (sl.end - sl.start) * 2.2) + (cand.wide ?? 0);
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
      if (win.score >= 0.88) break; // plano igual de verdade: não precisa olhar os outros lugares
    }
    onProgress(0.1 + 0.9 * ((k + 1) / out.length));
    ((globalThis as any).__edyxAlign ??= []).push({ k, start: sl.start, cands: cands.map((c) => [+c.t.toFixed(2), +c.score.toFixed(3)]), top: deep.slice(0, 8).map((d) => [+d.e.t.toFixed(2), +d.score.toFixed(3)]), win: win ? [+win.score.toFixed(3), win.scores.map((x) => +x.toFixed(2)), win.times.map((x) => +x.toFixed(2))] : null });
    // plano igual de verdade dá 0,85+; abaixo de 0,75 é só parecido (fica a escolha por semelhança)
    // na 2ª volta, perto de onde a ordem do edit diz, um pouco menos de semelhança basta
    const inOrder = !!win && near.some((g) => g.clip.id === win!.clip.id && win!.times.some((t) => Math.abs(t - g.t) < 4));
    if (pass === 0 && out[k].end - out[k].start >= 0.3) {
      tried++; bestSeen = Math.max(bestSeen, win?.score ?? 0);
      // plano igual dá 0,85+; outra série fica em 0,5–0,75 (imagem parecida). 4 cortes sem chegar perto: desiste
      if (found === 0 && ((tried >= 4 && bestSeen < 0.8) || tried >= 6)) { gaveUp = true; (globalThis as any).__edyxOtherShow = true; }
    }
    // o 1º achado precisa ser convincente (0,8): edit de outra série chega a 0,75 com imagem só parecida
    if (!win || win.score < (inOrder ? 0.68 : found === 0 ? 0.8 : 0.75)) continue;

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

    // velocidade absurda (o vídeo "quase parado" pra encaixar) com nota que não é de plano igual: era uma imagem
    // parecida, não o mesmo plano. Não aceita (antes entrava em edit de outra série com 0,1x).
    if (speed < 0.2 && win.score < 0.9) continue;
    // o contrário também: vídeo corrido 2x+ pra encaixar num plano parecido (outra série deu 3,5x) não é achado
    if (speed > 2.2 && win.score < 0.9) continue;
    const scOf = scenes.filter((x) => x.clipId === win!.clip.id)
      .sort((a, b) => dist(a, offset) - dist(b, offset))[0];
    lastCrop = midCrop;
    cropOf.set(k, midCrop);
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
      // corte curto não mede velocidade sozinho; corte longo com velocidade muito fora do edit e nota baixa também não
      const odd = a && a.sure && (a.speed / med > 2.5 || a.speed / med < 0.4) && a.score < 0.9;
      if (!a || (a.sure && !odd)) continue;
      {
        const offset = Math.max(0, (a.mid ?? a.at) - med * (a.midX ?? 0));
        s.speed = med; s.clipOffset = +offset.toFixed(3); s.curve = undefined;
        s.smooth = med < 0.95 ? true : s.smooth;
        s.aligned = { ...a, speed: med, at: +offset.toFixed(2), curve: undefined };
      }
    }
  }
  // flash(es) de poucos quadros dentro do mesmo plano viraram "cortes": junta de volta num corte só
  // (de um corte achado até o próximo achado, se tudo no meio é curtinho e o tempo do original continua)
  for (let a = 0; a < out.length - 2; a++) {
    const A = out[a];
    if (!A.aligned || typeof A.speed !== 'number') continue;
    let c = a + 1;
    while (c < out.length && !out[c].aligned && out[c].end - out[c].start <= 0.25) c++;
    if (c >= out.length || c === a + 1 || !out[c].aligned) {
      // também: o do meio achado mas curtinho (o próprio flash achado)
      if (c === a + 1 && c + 1 < out.length && out[c].end - out[c].start <= 0.12 && out[c + 1].aligned) c = c + 1; else continue;
    }
    const C = out[c];
    if (C.clipId !== A.clipId || C.start - A.end > 0.6) continue;
    const pred = A.clipOffset + A.speed * (C.start - A.start);
    if (Math.abs(pred - C.clipOffset) > 0.3) continue;
    const sp = (C.clipOffset - A.clipOffset) / Math.max(0.05, C.start - A.start);
    const speed = sp > 0.05 && sp < 4 ? +sp.toFixed(2) : A.speed;
    const merged: Slot = { ...A, end: C.end, transitionOut: C.transitionOut, speed, clipEnd: Math.max(A.clipEnd ?? 0, C.clipEnd ?? 0) || A.clipEnd,
      aligned: { ...A.aligned, speed } };
    const n = c - a;
    out.splice(a, n + 1, merged);
    const moved = new Map<number, Crop>();
    for (const [i2, cr] of cropOf) { if (i2 <= a) moved.set(i2, cr); else if (i2 > c) moved.set(i2 - n, cr); }
    cropOf.clear();
    for (const [i2, cr] of moved) cropOf.set(i2, cr);
    a--; // pode juntar de novo com o próximo
  }
  slow = out.filter((s) => s.aligned && (s.aligned.speed < 0.95 || s.aligned.curve)).length;
  const editSpeed = (() => { const v = out.filter((s) => s.aligned?.sure).map((s) => s.aligned!.speed).sort((x, y) => x - y); return v.length ? v[Math.floor(v.length / 2)] : 1; })();

  // 4) quadro a quadro: posição, zoom, giro, exposição, desfoque e RGB split de cada quadro do corte
  //    (depois de fechar a velocidade, pra usar exatamente o mesmo tempo que o player vai mostrar)
  const total = out.reduce((a, s) => a + (s.aligned ? (s.end - s.start) * fps : 0), 0);
  const every = total > 1500 ? 3 : total > 800 ? 2 : 1;
  let done = 0;
  for (let k = 0; k < out.length; k++) {
    const sl = out[k];
    const c0 = cropOf.get(k);
    const clip = clips.find((c) => c.id === sl.clipId);
    if (!sl.aligned || !c0 || !clip) continue;
    try {
      const src = await sinkOf(clip);
      const over: Found[] = [];
      const keys = await trackCut(sl, clip, c0, refAr, colorSink, src.color, fps, every, alive, editSpeed, over);
      if (keys.length >= 2) {
        // overlays medidos com o recorte exato: só valem os que aparecem nos 2 quadros olhados (fica o grão, medido no tempo)
        const grain = sl.aligned?.overlays?.filter((o) => o.id === 'grain') ?? [];
        const sure = over.filter((o) => ((o as any).n ?? 1) >= 2).map((o) => ({ id: o.id, strength: +o.strength.toFixed(2) }));
        const ovs = [...grain, ...sure];
        if (sl.aligned) sl.aligned = { ...sl.aligned, overlays: ovs.length ? ovs : undefined };
        // velocidade medida quadro a quadro (o tempo do original em cada quadro manda; a média vai pro painel)
        const k0 = keys[0], k1 = keys[keys.length - 1];
        const sp = k1.t > k0.t ? (k1.s! - k0.s!) / (k1.t - k0.t) : sl.speed;
        out[k] = { ...sl, keys, keysOn: true, speed: typeof sp === 'number' ? +Math.max(0.05, Math.min(4, sp)).toFixed(2) : sl.speed,
          clipOffset: +Math.max(0, k0.s! - (typeof sp === 'number' ? sp : 1) * k0.t).toFixed(3),
          aligned: sl.aligned ? { ...sl.aligned, speed: typeof sp === 'number' ? +sp.toFixed(2) : sl.aligned.speed } : sl.aligned };
      }
    } catch (e: any) {
      if (e?.message === 'cancelado') throw e;
      // fica registrado pra conferir (o corte continua com o enquadramento simples)
      (globalThis as any).__edyxTrackErrors = [...((globalThis as any).__edyxTrackErrors ?? []), `${k}: ${e?.message ?? e}`];
    }
    done += (sl.end - sl.start) * fps;
    onTrack?.(Math.min(1, done / Math.max(1, total)));
  }
  // corte curtinho e liso na referência (flash branco/preto de poucos quadros): vira cor pura igual à referência
  const FLASH = new Set(['flash_white', 'flash_black', 'double_flash', 'exposure']);
  for (let k = 0; k < out.length; k++) {
    const sl = out[k];
    if (sl.aligned || sl.end - sl.start > 0.25) continue;
    try {
      const w = await colorSink.getCanvas((sl.start + sl.end) / 2);
      if (!w) continue;
      const c = w.canvas as any as HTMLCanvasElement;
      const d = c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height).data;
      let r = 0, g = 0, b = 0, l2 = 0;
      const n = d.length / 4;
      for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; const y = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; l2 += y * y; }
      r /= n; g /= n; b /= n;
      const ly = 0.299 * r + 0.587 * g + 0.114 * b;
      const sd = Math.sqrt(Math.max(0, l2 / n - ly * ly));
      if (sd < 10 && (ly > 215 || ly < 25)) {
        const hex = (v: number) => Math.round(v).toString(16).padStart(2, '0');
        out[k] = { ...sl, flat: `#${hex(r)}${hex(g)}${hex(b)}`, transitionOut: FLASH.has(sl.transitionOut) ? 'cut' : sl.transitionOut, mismatch: undefined };
        if (k > 0 && FLASH.has(out[k - 1].transitionOut)) out[k - 1] = { ...out[k - 1], transitionOut: 'cut' };
      }
    } catch (e: any) { if (e?.message === 'cancelado') throw e; }
  }
  // entre dois cortes medidos quadro a quadro (ou de cor pura) a luz de cada quadro já está medida: sem flash a mais
  for (let k = 0; k < out.length - 1; k++) {
    const a = out[k], b = out[k + 1];
    const measured = (x: Slot) => !!x.flat || !!x.keys?.length;
    if (measured(a) && measured(b) && FLASH.has(a.transitionOut)) out[k] = { ...a, transitionOut: 'cut' };
  }
  for (const s of sinks.values()) (s.input as any).dispose?.();
  (input as any).dispose?.();
  return { slots: out, found, slow, zoomed, flipped, graded, refAr, otherShow: gaveUp, tracked: out.filter((s) => s.keys?.length).length };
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

/* ------------------------------------------------------------------------------------------------------------
 * Quadro a quadro (keyframes medidos)
 * ---------------------------------------------------------------------------------------------------------- */

/** O recorte do original desenhado como a referência mostra (zoom, posição, giro, espelho), no tamanho pedido. */
function renderCrop(src: CanvasImageSource & { width: number; height: number }, c: Crop, w: number, h: number) {
  const out = document.createElement('canvas');
  out.width = w; out.height = h;
  const ctx = out.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  const k = h / (c.hf * src.height);
  ctx.translate(w / 2, h / 2);
  if (c.flip) ctx.scale(-1, 1);
  if (c.rot) ctx.rotate((c.rot * Math.PI) / 180);
  ctx.scale(k, k);
  ctx.drawImage(src, -c.cx * src.width, -c.cy * src.height);
  return out;
}

function grayData(c: HTMLCanvasElement) {
  const d = c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height).data;
  const g = new Float32Array(c.width * c.height);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
  return g;
}

/** ref ≈ a·orig + b (sem os pontos que destoam: letras, overlays) */
function lumFit(o: Float32Array, r: Float32Array) {
  let a = 1, b = 0, keep: Uint8Array | null = null;
  for (let pass = 0; pass < 2; pass++) {
    let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let i = 0; i < o.length; i++) { if (keep && !keep[i]) continue; n++; sx += o[i]; sy += r[i]; sxx += o[i] * o[i]; sxy += o[i] * r[i]; }
    const den = n * sxx - sx * sx;
    a = den > 1 ? (n * sxy - sx * sy) / den : 0;
    a = Math.max(0, Math.min(4, a));
    b = (sy - a * sx) / Math.max(1, n);
    let e2 = 0;
    for (let i = 0; i < o.length; i++) e2 += (r[i] - a * o[i] - b) ** 2;
    const lim = 2.2 * Math.sqrt(e2 / o.length) + 4;
    keep = new Uint8Array(o.length);
    for (let i = 0; i < o.length; i++) keep[i] = Math.abs(r[i] - a * o[i] - b) < lim ? 1 : 0;
  }
  return { a, b };
}

function corr(x: Float32Array, y: Float32Array) {
  let sx = 0, sy = 0;
  for (let i = 0; i < x.length; i++) { sx += x[i]; sy += y[i]; }
  const mx = sx / x.length, my = sy / y.length;
  let d = 0, nx = 0, ny = 0;
  for (let i = 0; i < x.length; i++) { const a = x[i] - mx, b = y[i] - my; d += a * b; nx += a * a; ny += b * b; }
  return nx > 1 && ny > 1 ? d / Math.sqrt(nx * ny) : 0;
}

function gradEnergy(g: Float32Array, w: number, h: number) {
  let e = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    e += Math.abs(g[i + 1] - g[i - 1]) + Math.abs(g[i + w] - g[i - w]);
  }
  return e / ((w - 2) * (h - 2));
}

/** Desfoque da referência: testa desfoque comum e de movimento (4 direções) no original até bater. */
function measureBlur(crop: HTMLCanvasElement, refG: Float32Array) {
  const w = crop.width, h = crop.height;
  const base = corr(grayData(crop), refG);
  let best: { score: number; blur?: number; mb?: number; ma?: number } = { score: base };
  const tmp = document.createElement('canvas');
  tmp.width = w; tmp.height = h;
  const t = tmp.getContext('2d', { willReadFrequently: true })!;
  for (const r of [1.5, 3, 5, 8]) {
    t.filter = `blur(${r}px)`; t.clearRect(0, 0, w, h); t.drawImage(crop, 0, 0); t.filter = 'none';
    const sc = corr(grayData(tmp), refG);
    if (sc > best.score + 0.012) best = { score: sc, blur: r / h };
  }
  for (const len of [5, 10, 18, 30, 44]) for (const ang of [0, 45, 90, 135]) {
    const a = (ang * Math.PI) / 180, steps = 7;
    t.clearRect(0, 0, w, h);
    for (let i = 0; i < steps; i++) {
      const f = i / (steps - 1) - 0.5;
      t.globalAlpha = 1 / (i + 1);
      t.drawImage(crop, Math.cos(a) * len * f, Math.sin(a) * len * f);
    }
    t.globalAlpha = 1;
    const sc = corr(grayData(tmp), refG);
    if (sc > best.score + 0.012) best = { score: sc, mb: len / h, ma: ang };
  }
  return best;
}

/** RGB split: quanto o vermelho está deslocado do azul na horizontal (fração da largura); 0 se não tem. */
function measureRgb(c: HTMLCanvasElement) {
  const w = c.width, h = c.height;
  const d = c.getContext('2d', { willReadFrequently: true })!.getImageData(0, Math.floor(h * 0.25), w, Math.floor(h * 0.5)).data;
  const rows = Math.floor(h * 0.5);
  const gr = new Float32Array(w * rows), gb = new Float32Array(w * rows);
  for (let y = 0; y < rows; y++) for (let x = 1; x < w - 1; x++) {
    const i = (y * w + x) * 4;
    gr[y * w + x] = d[i + 4] - d[i - 4];
    gb[y * w + x] = d[i + 6] - d[i - 2];
  }
  const score = (s: number) => {
    let dot = 0;
    for (let y = 0; y < rows; y++) for (let x = 8; x < w - 8; x++) dot += gr[y * w + x] * gb[y * w + x + s];
    return dot;
  };
  let bs = 0, bv = -Infinity;
  const vals: number[] = [];
  for (let s = -6; s <= 6; s++) { const v = score(s); vals.push(v); if (v > bv) { bv = v; bs = s; } }
  let sub = bs;
  const i = bs + 6;
  if (i > 0 && i < vals.length - 1) { const a = vals[i - 1], b = vals[i], c2 = vals[i + 1], den = a - 2 * b + c2; if (den < 0) sub += 0.5 * (a - c2) / den; }
  // positivo: azul está à direita do vermelho (o vermelho vai pra esquerda)
  return Math.abs(sub) >= 1.2 ? sub / w : 0;
}

async function* frames(sink: CanvasSink, ts: number[]) {
  for await (const w of sink.canvasesAtTimestamps(ts)) yield w;
}

/**
 * Mede cada quadro do corte (ou 1 a cada `every`): recorte (x, y, zoom, giro) que bate com a referência, exposição
 * (ganho e deslocamento: pega flash branco/preto e luz que pisca), desfoque, motion blur e RGB split.
 */
async function trackCut(sl: Slot, clip: Clip, c0: Crop, refAr: number, refSink: CanvasSink, srcSink: CanvasSink, fps: number, every: number, alive: () => void, editSpeed = 1, over?: Found[]): Promise<Key[]> {
  const dur = sl.end - sl.start;
  const locals: number[] = [];
  for (let i = 0; (i + 0.5) / fps < dur - 0.004; i += every) locals.push((i + 0.5) / fps);
  if (locals.length < 2) return [];
  const refTs = locals.map((l) => sl.start + l);
  const pred = locals.map((l) => sourceTime(sl, clip, l).src);
  // todos os quadros do original no trecho que o corte usa (com folga): o instante de cada quadro é procurado entre eles
  const from = Math.max(0, Math.min(...pred) - 0.2), to = Math.min(clip.duration, Math.max(...pred) + 0.25);
  const src: { t: number; P: Pyr; c: HTMLCanvasElement }[] = [];
  for await (const w of srcSink.canvases(from, to)) {
    const c = document.createElement('canvas');
    c.width = w.canvas.width; c.height = w.canvas.height;
    c.getContext('2d')!.drawImage(w.canvas as any, 0, 0);
    src.push({ t: w.timestamp, P: pyramid(c, c.width, c.height, 512), c });
    if (src.length > 360) break;
    if (src.length % 30 === 0) { await tick(); alive(); }
  }
  if (src.length < 2) return [];
  const PH = 64, PW = Math.max(24, Math.min(116, Math.round(PH * refAr)));
  const MH = 192, MW = Math.max(60, Math.round(MH * refAr));
  const keys: (Key & { q: number; w: number })[] = [];
  let cur: Crop = { ...c0, rot: c0.rot ?? 0 };
  let lastIdx = 0;
  const near = (t: number) => { let b = 0; for (let i = 1; i < src.length; i++) if (Math.abs(src[i].t - t) < Math.abs(src[b].t - t)) b = i; return b; };
  let n = 0;
  for await (const r of refSink.canvasesAtTimestamps(refTs)) {
    if (!r) { n++; continue; }
    const rc = r.canvas as any as HTMLCanvasElement;
    const ref = patch(rc, PW, PH);
    // instante: o quadro do original que mais bate perto do previsto (sem voltar no tempo)
    const p = near(pred[n]);
    const lo = Math.max(0, Math.min(p, lastIdx) - 1), hi = Math.min(src.length - 1, Math.max(p, lastIdx) + 5);
    let bi = p, bs = -2;
    const prof: number[] = [];
    for (let i = lo; i <= hi; i++) { const v = ncc(ref, PW, PH, refAr, src[i].P, cur); prof.push(v); if (v > bs) { bs = v; bi = i; } }
    let t = src[bi].t;
    const pi = bi - lo;
    // nitidez do pico: em plano parado todos os quadros se parecem e o instante não é confiável
    const meanP = prof.reduce((x, y) => x + y, 0) / prof.length;
    const sharp = bs - meanP;
    if (pi > 0 && pi < prof.length - 1) {
      const a = prof[pi - 1], b = prof[pi], c2 = prof[pi + 1], den = a - 2 * b + c2;
      if (den < 0) t += cl((0.5 * (a - c2)) / den, -0.5, 0.5) * (src[bi + 1].t - src[bi - 1].t) / 2;
    }
    const P = src[bi].P;
    // recorte: salto grande (zoom de impacto) e depois ajuste fino em 3 níveis
    let best = { score: ncc(ref, PW, PH, refAr, P, cur), crop: cur };
    const coarse = bestCrop(ref, PW, PH, refAr, P, crops(refAr, P.ar, false, cur).map((c) => ({ ...c, rot: cur.rot })));
    if (coarse.score > best.score + 0.01) best = coarse;
    // se perdeu (tremor forte, flash): recomeça também a partir do recorte achado no começo
    const back = bestCrop(ref, PW, PH, refAr, P, crops(refAr, P.ar, false, c0).map((c) => ({ ...c, rot: c0.rot ?? 0 })));
    if (back.score > best.score + 0.01) best = back;
    // a partir daqui, comparação fina (entre pixels): a nota do ponto de partida também é a fina
    best = { score: ncc(ref, PW, PH, refAr, P, best.crop, true), crop: best.crop };
    for (const [dh, dc, dr] of [[0.03, 0.02, 1.5], [0.012, 0.007, 0.5], [0.004, 0.0025, 0.2], [0.0015, 0.001, 0.1]]) {
      for (let it = 0; it < 2; it++) {
        const b0 = best.crop;
        const wf = (b0.hf * refAr) / P.ar;
        const cand: Crop[] = [
          { ...b0, hf: b0.hf * (1 + dh) }, { ...b0, hf: b0.hf * (1 - dh) },
          { ...b0, cx: b0.cx + dc * wf }, { ...b0, cx: b0.cx - dc * wf },
          { ...b0, cy: b0.cy + dc * b0.hf }, { ...b0, cy: b0.cy - dc * b0.hf },
          { ...b0, rot: (b0.rot ?? 0) + dr }, { ...b0, rot: (b0.rot ?? 0) - dr },
        ];
        let b = { score: -1, crop: cand[0] };
        for (const c of cand) { const v = ncc(ref, PW, PH, refAr, P, c, true); if (v > b.score) b = { score: v, crop: c }; }
        if (b.score > best.score) best = b;
      }
    }
    const sure = best.score > 0.45; // quadro todo branco/preto (flash): a imagem não diz nada, fica o anterior
    if (sure) { cur = best.crop; lastIdx = bi; }
    const sc = src[bi].c;
    // exposição: referência ≈ ganho·original + deslocamento (no mesmo recorte)
    const cropC = renderCrop(sc, cur, MW, MH);
    const refSmall = document.createElement('canvas');
    refSmall.width = MW; refSmall.height = MH;
    refSmall.getContext('2d')!.drawImage(rc, 0, 0, MW, MH);
    const rg = grayData(refSmall), og = grayData(cropC);
    const { a, b } = lumFit(og, rg);
    const key: Key & { q: number; w: number } = { w: sure && sharp > 0.008 ? sharp : 0, t: +locals[n].toFixed(4), s: +t.toFixed(4), cx: +cur.cx.toFixed(4), cy: +cur.cy.toFixed(4), hf: +cur.hf.toFixed(4), rot: +(cur.rot ?? 0).toFixed(2), gain: +a.toFixed(3), off: +(b / 255).toFixed(3), q: sure ? best.score : 0 };
    if (sure) {
      // desfoque: só procura se a referência está menos nítida que o original
      if (gradEnergy(rg, MW, MH) < 0.85 * Math.max(0.05, a) * gradEnergy(og, MW, MH)) {
        const bl = measureBlur(cropC, rg);
        if (bl.blur) key.blur = +bl.blur.toFixed(4);
        if (bl.mb) { key.mb = +bl.mb.toFixed(4); key.ma = bl.ma; }
      }
      const rgb = measureRgb(rc);
      if (rgb) key.rgb = +rgb.toFixed(4);
      // overlays: o que a referência tem por cima do MESMO quadro, no recorte exato desse quadro (zoom andando incluso)
      if (over && (n === Math.floor(locals.length * 0.3) || n === Math.floor(locals.length * 0.7))) {
        const ow = 160, oh = Math.max(60, Math.round(160 / refAr));
        const rs = document.createElement('canvas'); rs.width = ow; rs.height = oh; rs.getContext('2d')!.drawImage(rc, 0, 0, ow, oh);
        for (const f of overlaysIn(rs, renderCrop(sc, cur, ow, oh))) {
          const was = over.find((x) => x.id === f.id);
          if (!was) over.push({ ...f, n: 1 } as Found & { n: number }); else { was.strength = Math.max(was.strength, f.strength); (was as any).n = ((was as any).n ?? 1) + 1; }
        }
      }
    }
    keys.push(key);
    n++;
    if (n % 6 === 0) { await tick(); alive(); }
  }
  if (keys.length < 2) return [];
  // tempo do original: reta firme (Theil–Sen) pelos quadros com pico nítido; duas retas só se as metades do corte
  // tiverem velocidades bem diferentes (rampa de verdade). Plano parado não decide nada sozinho.
  const good = keys.filter((k) => k.w > 0);
  const sen = (pts: typeof keys) => {
    const sl: number[] = [];
    for (let a = 0; a < pts.length; a++) for (let b = a + 1; b < pts.length; b++) {
      const dt = pts[b].t - pts[a].t;
      if (dt >= 0.15) sl.push((pts[b].s! - pts[a].s!) / dt);
    }
    if (!sl.length) return null;
    sl.sort((x, y) => x - y);
    const m = sl[Math.floor(sl.length / 2)];
    const ic = pts.map((k) => k.s! - m * k.t).sort((x, y) => x - y);
    return { m, c: ic[Math.floor(ic.length / 2)] };
  };
  const pred0 = (t: number) => sourceTime(sl, clip, t).src;
  const base = dur > 0 ? (pred0(dur) - pred0(0)) / dur : 1; // velocidade da medida geral (achar o corte)
  const span = good.length ? good[good.length - 1].t - good[0].t : 0;
  const cand = good.length >= 6 && span >= dur * 0.5 ? sen(good) : null;
  // só vale se tem pontos nítidos espalhados e não contradiz muito a medida geral
  const near1 = (m: number, ref: number) => m / Math.max(0.02, ref) > 0.4 && m / Math.max(0.02, ref) < 2.5;
  // com muitos pontos nítidos, vale se combina com a velocidade do edit (a medida do corte pode ter errado)
  const one = cand && cand.m > 0.02 && cand.m < 5 && (near1(cand.m, base) || (good.length >= 8 && near1(cand.m, editSpeed))) ? cand : null;
  let timeAt = (t: number) => (one ? one.c + one.m * t : pred0(t));
  if (one && good.length >= 12 && dur >= 1.2) {
    const mid = dur / 2;
    const A = sen(good.filter((k) => k.t < mid)), B = sen(good.filter((k) => k.t >= mid));
    if (A && B && A.m > 0.02 && B.m > 0.02 && Math.max(A.m, B.m) / Math.min(A.m, B.m) > 1.8) {
      // duas retas que se encontram no meio (sem pulo)
      const sm = A.c + A.m * mid;
      timeAt = (t: number) => (t < mid ? sm + A.m * (t - mid) : sm + B.m * (t - mid));
    }
  }
  for (const k of keys) k.s = +Math.max(0, timeAt(k.t)).toFixed(4);
  // tira o tremido da medida (mediana de 3) sem apagar tremor de verdade nem flash de 1 quadro
  const med = (f: (k: Key) => number, i: number) => {
    const v = [keys[Math.max(0, i - 1)], keys[i], keys[Math.min(keys.length - 1, i + 1)]].map(f).sort((x, y) => x - y);
    return v[1];
  };
  return keys.map(({ q: _q, w: _w, ...k }, i) => ({ ...k, cx: med((x) => x.cx, i), cy: med((x) => x.cy, i), hf: med((x) => x.hf, i), rot: med((x) => x.rot, i) }));
}
