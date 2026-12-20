import { ortModule, siteBase, unpack } from './clip';
import { mkCanvas } from '../render/canvas';

/**
 * TransNetV2 (Souček & Lokoč, MIT; ONNX de huggingface.co/elya5/transnetv2) no navegador, com o mesmo
 * onnxruntime-web da IA de imagem. Lê TODOS os quadros da referência em 48x27 (RGB 0–255) e dá, por quadro:
 *  - `cut`: chance de ser o quadro da troca (saída "um quadro por transição");
 *  - `trans`: chance de fazer parte de uma transição (saída "todos os quadros da transição": flash, dissolver,
 *    whip… duram vários quadros).
 * Janelas de 100 quadros andando de 50 em 50; vale o miolo (25..75) de cada uma, como no original.
 * Arquivo em public/transnet/transnet.onnx.gz.{0,1}.txt (base64 de gzip, < 25 MB cada).
 */
export type TnFrame = { t: number; cut: number; trans: number };
export type TnSpan = { a: number; b: number; peak: number; cutAt: number }; // a/b = 1º e último quadro, em s

let sess: Promise<import('onnxruntime-web/wasm').InferenceSession | null> | null = null;
function model() {
  sess ??= (async () => {
    try {
      const base = new URL('transnet/', siteBase()).href;
      const [ort, bytes] = await Promise.all([ortModule(), unpack(base + 'transnet.onnx.gz.0.txt', base + 'transnet.onnx.gz.1.txt')]);
      return await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    } catch (e) { console.warn('[edyx] TransNetV2 indisponível', e); return null; }
  })();
  return sess;
}

// a exportação ONNX já termina com sigmoide: as saídas são chances de 0 a 1
const sig = (x: number) => Math.min(1, Math.max(0, x));

/** Pode rodar num Worker (transnetWorker.ts): a tela travava ~89% do tempo durante essa leitura. */
const canRunInWorker = () => typeof document !== 'undefined' && typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && typeof VideoDecoder !== 'undefined' && !localStorage.getItem('EDYX_TN_MAIN');

export async function transnetFrames(src: Blob, onProgress: (p: number) => void = () => {}): Promise<TnFrame[] | null> {
  if (canRunInWorker()) {
    const worker = new Worker(new URL('./transnetWorker.ts', import.meta.url), { type: 'module' });
    try {
      const out = await new Promise<TnFrame[] | null>((ok, bad) => {
        worker.onmessage = (ev) => {
          const m = ev.data;
          if (m.type === 'progress') onProgress(m.p);
          else if (m.type === 'done') ok(m.frames);
          else bad(new Error(m.message));
        };
        worker.onerror = (e) => bad(new Error(e.message || 'Worker parou'));
        worker.postMessage({ blob: src, base: document.baseURI });
      });
      if (out) return out;
    } catch (e) { console.warn('[edyx] TransNetV2 no Worker falhou, lendo na tela', e); }
    finally { worker.terminate(); }
  }
  return transnetFramesHere(src, onProgress);
}

/** A leitura de verdade (na tela ou dentro do Worker). */
export async function transnetFramesHere(src: Blob, onProgress: (p: number) => void = () => {}): Promise<TnFrame[] | null> {
  const s = await model();
  if (!s) return null;
  const ort = await ortModule();
  const { ALL_FORMATS, BlobSource, CanvasSink, Input } = await import('mediabunny');
  const input = new Input({ source: new BlobSource(src), formats: ALL_FORMATS });
  const frames: Uint8ClampedArray[] = [], ts: number[] = [];
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return null;
    const dur = await track.computeDuration();
    const sink = new CanvasSink(track, { width: 48, height: 27, fit: 'fill' });
    const c = mkCanvas(48, 27);
    const x = c.getContext('2d', { willReadFrequently: true })!;
    for await (const w of sink.canvases()) {
      x.drawImage(w.canvas as CanvasImageSource, 0, 0, 48, 27);
      frames.push(x.getImageData(0, 0, 48, 27).data);
      ts.push(w.timestamp);
      if (frames.length % 30 === 0) onProgress(Math.min(0.5, (w.timestamp / dur) * 0.5));
    }
  } finally { input.dispose?.(); }
  const n = frames.length;
  if (!n) return null;
  const F = 48 * 27 * 3;
  const cut = new Float32Array(n), trans = new Float32Array(n);
  // começo e fim repetidos (25 e até completar), janelas de 100, miolo 25..75
  const padEnd = 25 + 50 - (n % 50 === 0 ? 50 : n % 50);
  const at = (i: number) => frames[Math.min(n - 1, Math.max(0, i))];
  for (let start = -25; start < n - 25 + padEnd - 75; start += 50) {
    const buf = new Float32Array(100 * F);
    for (let k = 0; k < 100; k++) {
      const d = at(start + k);
      for (let p = 0, q = 0; p < d.length; p += 4) { buf[k * F + q++] = d[p]; buf[k * F + q++] = d[p + 1]; buf[k * F + q++] = d[p + 2]; }
    }
    const out = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', buf, [1, 100, 27, 48, 3]) });
    const o1 = out[s.outputNames[0]].data as Float32Array, o2 = out[s.outputNames[1]].data as Float32Array;
    for (let k = 25; k < 75; k++) {
      const i = start + k;
      if (i < 0 || i >= n) continue;
      cut[i] = sig(o1[k]); trans[i] = sig(o2[k]);
    }
    onProgress(0.5 + 0.5 * Math.min(1, (start + 75) / n));
    await new Promise((r) => setTimeout(r, 0)); // deixa a tela respirar
  }
  return ts.map((t, i) => ({ t, cut: cut[i], trans: trans[i] }));
}

/**
 * Trechos de transição: quadros seguidos com `trans` alto (ou um pico de `cut`). `a`/`b` = 1º e último quadro do
 * trecho; `cutAt` = quadro com maior `cut` dentro (onde a imagem troca).
 */
export function transnetSpans(fr: TnFrame[], th = 0.5): TnSpan[] {
  const out: TnSpan[] = [];
  let i = 0;
  while (i < fr.length) {
    if (Math.max(fr[i].trans, fr[i].cut) < th) { i++; continue; }
    let j = i, peak = 0, best = i;
    while (j < fr.length && Math.max(fr[j].trans, fr[j].cut) >= th * 0.6) {
      if (fr[j].cut > peak) { peak = fr[j].cut; best = j; }
      j++;
    }
    out.push({ a: fr[i].t, b: fr[j - 1].t, peak, cutAt: fr[best].t });
    i = j;
  }
  return out;
}

/**
 * Trecho da transição em volta de um corte já conhecido (`cut`, em s): quadros seguidos, até 8 de cada lado, com
 * chance ≥ `th` nas duas saídas. Pico num quadro só = corte seco (`hard`). Edit estilizado (glitch, escurecido)
 * nem sempre passa de 0,5: o corte vem da leitura quadro a quadro e o TransNetV2 diz só até onde a passagem vai.
 */
export function spanAround(fr: TnFrame[], cut: number, th = 0.12): { a: number; b: number; hard: boolean; n: number } {
  let i = fr.findIndex((f) => f.t >= cut - 0.02);
  if (i < 0) i = fr.length - 1;
  const p = (j: number) => Math.max(fr[j].cut, fr[j].trans);
  // o pico pode estar 1 quadro antes ou depois do corte medido
  let c = i;
  for (const j of [i - 1, i + 1]) if (j >= 0 && j < fr.length && p(j) > p(c)) c = j;
  let a = c, b = c;
  while (a > 0 && c - a < 8 && p(a - 1) >= th) a--;
  while (b < fr.length - 1 && b - c < 8 && p(b + 1) >= th) b++;
  const n = b - a + 1;
  const others = [a - 1, b + 1].filter((j) => j >= 0 && j < fr.length).map(p);
  const hard = n === 1 || (n <= 2 && p(c) > 0.4 && Math.max(0, ...others) < 0.08);
  return { a: fr[a].t, b: fr[b].t, hard, n };
}
