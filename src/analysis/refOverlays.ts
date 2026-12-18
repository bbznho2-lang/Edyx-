// Overlays lidos só na referência (sem precisar achar o corte nos vídeos da pessoa, como quando a referência é de
// outra série). O que é overlay fica igual por cima de imagens diferentes; o que é da cena muda a cada corte.
// - Vinheta: cantos mais escuros que o meio em quase todos os cortes (cenas diferentes, mesma moldura escura).
// - Light leak NÃO: sem o original não dá pra separar da luz da cena (fica pelo corte achado, overlayDetect.ts).
// - Grão: ruído que muda a cada quadro (diferença entre quadros seguidos, só o fino), alto no edit todo.
import type { OverlayItem, Slot } from '../types';
import { framesAt } from './analyze';
import { grainLevel } from './overlayDetect';
import { uid } from '../store';

const GW = 16, GH = 12; // grade de cor de cada quadro

type Cell = { lum: number; warm: number };
type Read = { t0: number; t1: number; grid: Cell[]; lum: number; warm: number; corner: number; center: number; grain: number };

/** Valor de referência do grão (no tamanho de leitura, 320 px): abaixo disso é compressão normal do vídeo. */
const GRAIN_ON = 1.4;

export async function readRefOverlays(src: Blob | string, slots: Slot[], fps = 30): Promise<{ items: OverlayItem[]; names: string[] }> {
  const use = slots.filter((s) => !s.repeatOf && s.end - s.start >= 0.2 && !s.flat);
  if (use.length < 4) return { items: [], names: [] };
  // meio de cada corte (no meio do quadro, pra não cair entre dois) + o quadro seguinte e o outro (grão)
  const at = (t: number) => +((Math.floor(t * fps) + 0.5) / fps).toFixed(4);
  const want: number[] = [];
  for (const s of use) { const m = at((s.start + s.end) / 2); want.push(m, +(m + 1 / fps).toFixed(4), +(m + 2 / fps).toFixed(4)); }
  const frames = new Map<string, HTMLCanvasElement>();
  await framesAt(src, want, 320, (t, f) => {
    const c = document.createElement('canvas'); c.width = f.width; c.height = f.height;
    c.getContext('2d', { willReadFrequently: true })!.drawImage(f as CanvasImageSource, 0, 0);
    frames.set(t.toFixed(4), c);
  });
  const reads: Read[] = [];
  for (const s of use) {
    const m = at((s.start + s.end) / 2);
    const a = frames.get(m.toFixed(4)), b = frames.get((m + 1 / fps).toFixed(4)), c2 = frames.get((m + 2 / fps).toFixed(4));
    if (!a) continue;
    const w = a.width, h = a.height;
    const d = a.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, w, h).data;
    const grid: Cell[] = Array.from({ length: GW * GH }, () => ({ lum: 0, warm: 0 }));
    const cnt = new Float32Array(GW * GH);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, g = Math.min(GH - 1, Math.floor(y / h * GH)) * GW + Math.min(GW - 1, Math.floor(x / w * GW));
      grid[g].lum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; grid[g].warm += d[i] - d[i + 2]; cnt[g]++;
    }
    grid.forEach((g, i) => { g.lum /= cnt[i] || 1; g.warm /= cnt[i] || 1; });
    const mean = (f: (g: Cell, x: number, y: number) => boolean, k: 'lum' | 'warm') => {
      let s2 = 0, n = 0;
      grid.forEach((g, i) => { if (f(g, i % GW, Math.floor(i / GW))) { s2 += g[k]; n++; } });
      return n ? s2 / n : 0;
    };
    const corner = mean((_g, x, y) => (x < 3 || x >= GW - 3) && (y < 2 || y >= GH - 2), 'lum');
    const center = mean((_g, x, y) => x >= 5 && x < GW - 5 && y >= 3 && y < GH - 3, 'lum');
    // grão: o menor de 2 pares seguidos (quadro repetido do vídeo de 24 qps dentro do de 30 dá 0, então o maior)
    const gr = [b ? grainLevel(a, b) : 0, b && c2 ? grainLevel(b, c2) : 0];
    reads.push({ t0: s.start, t1: s.end, grid, lum: mean(() => true, 'lum'), warm: mean(() => true, 'warm'), corner, center, grain: Math.max(...gr) });
  }
  if (reads.length < 4) return { items: [], names: [] };
  const med = (a: number[]) => [...a].sort((p, q) => p - q)[a.length >> 1];
  const end = slots[slots.length - 1].end;
  const items: OverlayItem[] = [];
  const names: string[] = [];

  // vinheta: cantos escuros contra o meio em quase todo corte (só conta corte com meio claro o bastante pra medir)
  const vr = reads.filter((r) => r.center > 40).map((r) => r.corner / r.center);
  if (vr.length >= 4) {
    // cena escura nos cantos acontece; vinheta é quando até os cortes de canto mais claro (80%) ficam escuros
    const mv = med(vr), p80 = [...vr].sort((p, q) => p - q)[Math.floor(vr.length * 0.8)];
    if (mv < 0.5 && p80 < 0.62) {
      items.push({ id: uid(), overlayId: 'vignette', start: 0, end, opacity: +Math.max(0.35, Math.min(1, (0.85 - p80) / 0.4)).toFixed(2) });
      names.push('vinheta');
    }
  }

  // grão no edit todo
  const gm = med(reads.map((r) => r.grain));
  if (gm > GRAIN_ON) {
    items.push({ id: uid(), overlayId: 'grain', start: 0, end, opacity: +Math.max(0.3, Math.min(1, (gm - 0.7) / 1.1)).toFixed(2) });
    names.push('grão');
  }

  (globalThis as any).__edyxRefOv = { vignette: vr.length ? med(vr) : null, grain: gm, reads: reads.length };
  return { items, names };
}
