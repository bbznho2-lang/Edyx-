// Borrão de movimento de cada corte da referência (sem precisar achar o corte nos vídeos): a imagem arrastada
// numa direção perde os detalhes nessa direção. Em 3 quadros do corte mede a força das bordas em 4 direções
// (0°, 45°, 90°, 135°); borrão = uma direção bem mais fraca que a oposta, nos 2 de 3 quadros e bem acima do que o
// edit tem normalmente. Ex.: abertura com a pessoa correndo toda borrada. Nada é posto onde não foi medido.
import type { Slot } from '../types';
import { framesAt } from './analyze';

export type RefBlur = { len: number; ang: number };

const DIRS: [number, number][] = [[1, 0], [1, 1], [0, 1], [-1, 1]];

/** Força das bordas em cada direção (0°, 45°, 90°, 135°) de um quadro cinza. */
function edgeEnergy(g: Float32Array, w: number, h: number): number[] {
  return DIRS.map(([dx, dy]) => {
    let e = 0, n = 0;
    for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
      const d = g[y * w + x] - g[(y + dy) * w + x + dx];
      e += d * d; n++;
    }
    return e / Math.max(1, n) / (dx && dy ? 2 : 1); // diagonal anda √2: compara por distância
  });
}

export async function readRefBlur(src: Blob, slots: Slot[]): Promise<(RefBlur | undefined)[]> {
  const times: number[] = [];
  const own: number[] = [];
  slots.forEach((s, i) => {
    const d = s.end - s.start;
    for (const f of [0.25, 0.5, 0.75]) { times.push(+(s.start + d * f).toFixed(4)); own.push(i); }
  });
  const per: { min: number; dir: number }[][] = slots.map(() => []);
  const all: number[] = [];
  const idx = new Map(times.map((t, j) => [t, j]));
  await framesAt(src, times, 192, (t, c) => {
    const j = idx.get(+t.toFixed(4));
    if (j === undefined) return;
    const w = c.width, h = c.height;
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    // só o meio (sem borda, marca d'água e letra de baixo/cima atrapalhando)
    const x0 = Math.round(w * 0.12), y0 = Math.round(h * 0.15), cw = Math.round(w * 0.76), ch = Math.round(h * 0.6);
    const d = ctx.getImageData(x0, y0, cw, ch).data;
    const g = new Float32Array(cw * ch);
    for (let i = 0, k = 0; k < g.length; i += 4, k++) g[k] = d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11;
    const e = edgeEnergy(g, cw, ch);
    const lo = Math.min(...e), hi = Math.max(...e);
    if (hi < 4) return; // quadro liso (flash, preto): não diz nada
    const r = lo / hi;
    per[own[j]].push({ min: r, dir: e.indexOf(lo) });
    all.push(r);
  });
  if (!all.length) return slots.map(() => undefined);
  const sorted = [...all].sort((a, b) => a - b);
  const typical = sorted[Math.floor(sorted.length / 2)];
  return per.map((fr) => {
    // borrão de verdade: forte (direção fraca < 45% da forte), bem abaixo do normal do edit, em 2+ quadros na mesma direção
    const hits = fr.filter((x) => x.min < 0.45 && x.min < typical * 0.6);
    if (hits.length < 2) return undefined;
    const dir = [0, 1, 2, 3].map((k) => hits.filter((x) => x.dir === k).length);
    const best = dir.indexOf(Math.max(...dir));
    if (dir[best] < 2) return undefined;
    const r = hits.filter((x) => x.dir === best).reduce((a, x) => a + x.min, 0) / dir[best];
    // a direção sem detalhe é a do arrasto: bordas fracas em 0° (horizontal) = arrastou na horizontal
    return { len: +Math.min(1.2, Math.max(0.3, (0.6 - r) * 3)).toFixed(2), ang: best * 45 };
  });
}
