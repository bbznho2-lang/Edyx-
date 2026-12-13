// Lê os textos escritos no edit de referência (OCR no próprio navegador, sem IA e sem crédito).
// Usa o Tesseract (tesseract.js), com o motor e os idiomas guardados dentro do app em public/tesseract.
import { loadVideo, seek } from './analyze';
import type { Slot } from '../types';

export type FoundText = NonNullable<Slot['text']>;

const base = () => new URL('tesseract/', document.baseURI).href;

type Line = { text: string; confidence: number; bbox: { x0: number; y0: number; x1: number; y1: number }; words: { text: string; confidence: number }[] };

/** Cor do texto: a média dos pixels mais claros dentro da caixa (texto de edit quase sempre é claro com contorno). */
function textColor(ctx: CanvasRenderingContext2D, b: Line['bbox']): string {
  const w = Math.max(1, b.x1 - b.x0), h = Math.max(1, b.y1 - b.y0);
  const d = ctx.getImageData(b.x0, b.y0, w, h).data;
  const px: [number, number, number, number][] = [];
  for (let i = 0; i < d.length; i += 4) px.push([d[i], d[i + 1], d[i + 2], d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11]);
  px.sort((a, b) => b[3] - a[3]);
  const top = px.slice(0, Math.max(1, Math.floor(px.length * 0.15)));
  const avg = [0, 1, 2].map((c) => Math.round(top.reduce((s, p) => s + p[c], 0) / top.length));
  // quase branco vira branco puro
  if (Math.min(...avg) > 200) return '#fff';
  return `rgb(${avg.join(',')})`;
}

/**
 * Para cada corte da referência, olha um quadro do meio do corte e devolve o texto que estiver escrito
 * (posição, tamanho e cor), ou undefined. Ignora letras pequenas (legenda da série, logo de canal).
 */
export async function readReferenceTexts(
  url: string,
  slots: Slot[],
  onProgress: (done: number, total: number) => void,
): Promise<(FoundText | undefined)[]> {
  const T = await import('tesseract.js');
  const scheduler = T.createScheduler();
  const nWorkers = Math.min(2, Math.max(1, (navigator.hardwareConcurrency ?? 2) - 1));
  for (let i = 0; i < nWorkers; i++) {
    const w = await T.createWorker(['por', 'eng'], 1, {
      workerPath: base() + 'edyx-worker.js',
      workerBlobURL: false, // o worker abre direto do arquivo, então acha o worker.min.js ao lado
      corePath: base(),
      langPath: base(),
      gzip: true,
    });
    scheduler.addWorker(w);
  }
  const v = await loadVideo(url);
  const W0 = v.videoWidth, H0 = v.videoHeight;
  // letra grande lê melhor: o quadro vai pra 1280 no lado maior (aumenta vídeo pequeno, diminui 4K)
  const k = 1280 / Math.max(W0, H0);
  const W = Math.round(W0 * k), H = Math.round(H0 * k);
  const out: (FoundText | undefined)[] = slots.map(() => undefined);
  let done = 0;
  const jobs: Promise<void>[] = [];
  try {
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      const dur = s.end - s.start;
      if (dur < 0.12) { done++; continue; }
      await seek(v, s.start + dur * 0.55);
      const c = document.createElement('canvas');
      c.width = W; c.height = H;
      const ctx = c.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(v, 0, 0, W, H);
      // cópia em cinza com mais contraste só pra leitura (a cor sai do quadro original)
      const g = document.createElement('canvas');
      g.width = W; g.height = H;
      const gctx = g.getContext('2d')!;
      gctx.filter = 'grayscale(1) contrast(1.5)';
      gctx.drawImage(c, 0, 0);
      jobs.push(
        scheduler.addJob('recognize', g).then((r: any) => {
          const lines: Line[] = (r.data.lines ?? []).filter((ln: Line) => {
            const txt = ln.text.trim();
            const h = ln.bbox.y1 - ln.bbox.y0, w = ln.bbox.x1 - ln.bbox.x0;
            const good = ln.words.filter((wd) => wd.confidence > 60 && /[\p{L}\d]{2,}/u.test(wd.text));
            const letters = (txt.match(/[\p{L}\d]/gu) ?? []).length;
            const corner = w < W * 0.18 && (ln.bbox.y0 < H * 0.12 || ln.bbox.y1 > H * 0.9);
            return ln.confidence > 70 && good.length > 0 && letters >= 2 && letters / txt.length > 0.6 && h > H * 0.03 && !corner;
          });
          if (lines.length) {
            const y0 = Math.min(...lines.map((l) => l.bbox.y0)), y1 = Math.max(...lines.map((l) => l.bbox.y1));
            const hs = lines.map((l) => l.bbox.y1 - l.bbox.y0).sort((a, b) => a - b);
            out[i] = {
              content: lines.map((l) => l.text.trim().replace(/\s+/g, ' ')).join('\n'),
              anim: 'none',
              y: (y0 + y1) / 2 / H,
              size: hs[Math.floor(hs.length / 2)] / H / 0.72, // altura da letra maiúscula ≈ 72% do tamanho da fonte
              color: textColor(ctx, lines[0].bbox),
              fromReference: true,
            };
          }
          onProgress(++done, slots.length);
        }),
      );
      // não deixa acumular quadro demais na memória
      if (jobs.length >= nWorkers * 2) await Promise.race(jobs);
    }
    await Promise.all(jobs);
  } finally {
    await scheduler.terminate();
    v.removeAttribute('src');
  }
  return out;
}
