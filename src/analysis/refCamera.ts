// Movimento de câmera da referência, quadro a quadro (pan, zoom, giro), pra aplicar nas cenas dos cortes que não
// foram achados nos vídeos da pessoa. Edit de TikTok tem ritmo pelo movimento: câmera passando, zoom chegando,
// imagem girando. Cena de outra série costuma ser parada (diálogo); com o mesmo caminho de câmera da referência,
// ela mexe no mesmo tempo e na mesma direção.
// Medida: entre cada quadro e o seguinte, o deslocamento/escala/giro da imagem inteira que melhor leva um no outro
// (diferença média no miolo, busca grossa em meia resolução e depois fina). Soma ao longo do corte.
import type { CamKey, Slot } from '../types';
import { framesAt } from './analyze';

const GW = 96; // largura da leitura (a altura segue a proporção da referência)

type Img = { w: number; h: number; g: Float32Array };

function sample(im: Img, x: number, y: number) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  if (x0 < 0 || y0 < 0 || x0 >= im.w - 1 || y0 >= im.h - 1) return -1;
  const fx = x - x0, fy = y - y0, i = y0 * im.w + x0, g = im.g;
  return (g[i] * (1 - fx) + g[i + 1] * fx) * (1 - fy) + (g[i + im.w] * (1 - fx) + g[i + im.w + 1] * fx) * fy;
}

/** Diferença média entre b e a levada por (tx, ty px; escala s; giro r rad), no miolo (pula bordas e o que sai). */
function cost(a: Img, b: Img, tx: number, ty: number, s: number, r: number, step: number) {
  const cx = a.w / 2, cy = a.h / 2, co = Math.cos(-r), si = Math.sin(-r);
  const mx = Math.round(a.w * 0.12), my = Math.round(a.h * 0.12);
  let e = 0, n = 0;
  for (let y = my; y < b.h - my; y += step) for (let x = mx; x < b.w - mx; x += step) {
    // ponto de b → ponto de a: tira o deslocamento, desfaz a escala e o giro
    const px = (x - cx - tx) / s, py = (y - cy - ty) / s;
    const v = sample(a, cx + px * co - py * si, cy + px * si + py * co);
    if (v < 0) continue;
    e += Math.abs(v - b.g[y * b.w + x]); n++;
  }
  return n > 20 ? e / n : Infinity;
}

/** Movimento de a pra b: deslocamento em fração da largura/altura, escala e giro. null = parado/sem certeza. */
function stepMotion(a: Img, b: Img) {
  const e0 = cost(a, b, 0, 0, 1, 0, 1);
  if (e0 < 1.2) return null; // quadro repetido (slowed com quadros dobrados): não mexeu
  let best = { tx: 0, ty: 0, s: 1, r: 0, e: cost(a, b, 0, 0, 1, 0, 2) };
  const R = Math.round(a.w * 0.09);
  for (let ty = -R; ty <= R; ty += 2) for (let tx = -R; tx <= R; tx += 2) {
    const e = cost(a, b, tx, ty, 1, 0, 2);
    if (e < best.e) best = { ...best, tx, ty, e };
  }
  best.e = cost(a, b, best.tx, best.ty, 1, 0, 1);
  const tryAll = (cands: { tx: number; ty: number; s: number; r: number }[]) => {
    for (const c of cands) { const e = cost(a, b, c.tx, c.ty, c.s, c.r, 1); if (e < best.e) best = { ...c, e }; }
  };
  for (let round = 0; round < 2; round++) {
    const { tx, ty, s, r } = best;
    const c: { tx: number; ty: number; s: number; r: number }[] = [];
    for (let dy = -1; dy <= 1; dy += 0.5) for (let dx = -1; dx <= 1; dx += 0.5) c.push({ tx: tx + dx, ty: ty + dy, s, r });
    tryAll(c);
    tryAll([0.97, 0.98, 0.99, 1.01, 1.02, 1.03, 1.05, 0.95].map((k) => ({ ...best, s: s * k })));
    tryAll([-0.05, -0.03, -0.015, 0.015, 0.03, 0.05].map((k) => ({ ...best, r: r + k })));
  }
  // só vale se explica bem melhor que "parado" (senão é gente mexendo, ruído, luz)
  if (best.e > e0 * 0.95) return null;
  return { x: best.tx / a.w, y: best.ty / a.h, s: best.s, r: best.r };
}

/**
 * Caminho de câmera de cada corte (tempo local do corte). undefined = corte curto, liso ou parado.
 * O caminho já vem com o zoom que esconde as bordas (a imagem anda dentro do quadro sem mostrar o fim dela).
 */
export async function readRefCamera(src: Blob | string, slots: Slot[], fps: number, onProgress?: (p: number) => void): Promise<(CamKey[] | undefined)[]> {
  const fr = fps > 0 ? fps : 30;
  const want: number[] = [];
  const per: number[][] = slots.map((s) => {
    if (s.flat || s.end - s.start < 0.2) return [];
    const ts: number[] = [];
    for (let k = Math.ceil(s.start * fr - 0.01); (k + 0.5) / fr < s.end; k++) ts.push(+((k + 0.5) / fr).toFixed(4));
    want.push(...ts);
    return ts;
  });
  const imgs = new Map<string, Img>();
  let got = 0;
  await framesAt(src, want, GW, (t, c) => {
    const w = c.width, h = c.height;
    const d = c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, w, h).data;
    const g = new Float32Array(w * h);
    for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    imgs.set(t.toFixed(4), { w, h, g });
    onProgress?.(Math.min(0.5, (++got / Math.max(1, want.length)) * 0.5));
  });
  const out: (CamKey[] | undefined)[] = [];
  for (let k = 0; k < slots.length; k++) {
    const ts = per[k], s = slots[k];
    if (ts.length < 4) { out.push(undefined); continue; }
    let x = 0, y = 0, z = 1, r = 0, moved = 0;
    const keys: CamKey[] = [{ t: +(ts[0] - s.start).toFixed(4), x: 0, y: 0, z: 1, r: 0 }];
    for (let i = 1; i < ts.length; i++) {
      const a = imgs.get(ts[i - 1].toFixed(4)), b = imgs.get(ts[i].toFixed(4));
      const m = a && b ? stepMotion(a, b) : null;
      if (m) { x += m.x; y += m.y; z *= m.s; r += m.r; moved++; }
      keys.push({ t: +(ts[i] - s.start).toFixed(4), x, y, z, r });
    }
    // 3 quadros de média (tira o tremido da medida, mantém o movimento)
    const sm = keys.map((q, i) => {
      const w = keys.slice(Math.max(0, i - 1), i + 2);
      const avg = (f: (k: CamKey) => number) => w.reduce((p, k) => p + f(k), 0) / w.length;
      return { t: q.t, x: avg((k) => k.x), y: avg((k) => k.y), z: avg((k) => k.z), r: avg((k) => k.r) };
    });
    const rng = (f: (k: CamKey) => number) => Math.max(...sm.map(f)) - Math.min(...sm.map(f));
    // mexeu de verdade: anda 2% do quadro, zoom 3% ou giro 1,5°
    if (moved < 2 || (rng((k) => k.x) < 0.02 && rng((k) => k.y) < 0.02 && rng((k) => k.z) < 0.03 && rng((k) => k.r) < 0.026)) { out.push(undefined); continue; }
    // centraliza o caminho (menos zoom pra esconder borda) e limita
    const mid = (f: (k: CamKey) => number) => (Math.max(...sm.map(f)) + Math.min(...sm.map(f))) / 2;
    const mx = mid((k) => k.x), my = mid((k) => k.y), mr = mid((k) => k.r);
    const zMid = Math.sqrt(Math.max(...sm.map((k) => k.z)) * Math.min(...sm.map((k) => k.z)));
    let path = sm.map((q) => ({ t: q.t, x: q.x - mx, y: q.y - my, z: q.z / zMid, r: q.r - mr }));
    // cabe na margem: andar no máximo 18% do quadro pra cada lado, zoom entre 0,8 e 1,4, giro até 12°
    const ax = Math.max(...path.map((q) => Math.abs(q.x))), ay = Math.max(...path.map((q) => Math.abs(q.y)));
    const fit = Math.min(1, 0.18 / Math.max(ax, ay, 1e-6));
    path = path.map((q) => ({ t: q.t, x: q.x * fit, y: q.y * fit, z: Math.min(1.4, Math.max(0.8, q.z)), r: Math.max(-0.21, Math.min(0.21, q.r)) }));
    // zoom que esconde a borda: a imagem tem que cobrir o quadro em todo instante
    const cover = Math.max(...path.map((q) => (1 + 2 * Math.abs(q.x) + 2 * Math.abs(q.y) + 1.3 * Math.abs(q.r)) / q.z));
    out.push(path.map((q) => ({ t: q.t, x: +q.x.toFixed(4), y: +q.y.toFixed(4), z: +(q.z * cover).toFixed(4), r: +q.r.toFixed(4) })));
    onProgress?.(0.5 + ((k + 1) / slots.length) * 0.5);
  }
  return out;
}
