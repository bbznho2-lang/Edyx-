/**
 * "Jeito" da imagem com a MobileCLIP S0 (rede de visão, roda no navegador, nada sobe pro servidor).
 * Cada imagem vira 512 números; duas imagens com pose, enquadramento, lugar e clima parecidos ficam perto.
 * Serve pra escolher a cena quando o plano exato da referência não está nos vídeos da pessoa.
 *
 * Os arquivos ficam em public/clip em base64 de gzip (.gz.txt): nem todo lugar onde o Edyx é publicado
 * serve .wasm e .onnx. Se algo falhar (aparelho sem memória, arquivo faltando), `embed` devolve null e o
 * app segue sem essa nota, como antes.
 */
import type { InferenceSession } from 'onnxruntime-web';

const SIZE = 256;
/** Endereço do site (a página sabe pelo document; um Worker recebe da página com setBaseHref). */
let baseHref = typeof document !== 'undefined' ? document.baseURI : '';
export const setBaseHref = (b: string) => { baseHref = b; };
export const siteBase = () => baseHref;
let session: Promise<InferenceSession | null> | null = null;
let failed = false;

/** Um arquivo pode vir em partes (texto base64 cortado): as hospedagens limitam cada arquivo a 25 MB. */
export async function unpack(...urls: string[]): Promise<Uint8Array> {
  const parts = await Promise.all(urls.map(async (url) => {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    return (await r.text()).trim();
  }));
  const bin = atob(parts.join(''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const out = new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip')));
  return new Uint8Array(await out.arrayBuffer());
}

let ortP: Promise<typeof import('onnxruntime-web/wasm')> | null = null;
/** onnxruntime-web pronto (wasm de public/clip, 1 thread): usado pela IA de imagem e pelo TransNetV2. */
export function ortModule() {
  ortP ??= (async () => {
    const base = new URL('clip/', baseHref).href;
    const [ort, wasm] = await Promise.all([import('onnxruntime-web/wasm'), unpack(base + 'ort.wasm.gz.txt')]);
    ort.env.wasm.numThreads = 1; // sem isolamento entre origens não há threads
    ort.env.wasm.proxy = false;
    ort.env.wasm.wasmPaths = { wasm: URL.createObjectURL(new Blob([wasm as BlobPart], { type: 'application/wasm' })) };
    return ort;
  })();
  return ortP;
}

function load() {
  if (session) return session;
  session = (async () => {
    try {
      const base = new URL('clip/', baseHref).href;
      const [ort, model] = await Promise.all([ortModule(), unpack(base + 'vision.onnx.gz.1.txt', base + 'vision.onnx.gz.2.txt')]);
      return await ort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    } catch (e) {
      console.warn('[edyx] IA de imagem indisponível', e);
      failed = true;
      return null;
    }
  })();
  return session;
}

export const clipFailed = () => failed;

const canvas = () => {
  const c = document.createElement('canvas');
  c.width = SIZE; c.height = SIZE;
  return c;
};
let cv: HTMLCanvasElement | null = null;

/** Quadrado 256x256 do meio da imagem (como no treino do modelo), cores de 0 a 1. */
function pixels(img: CanvasImageSource & { width: number; height: number }) {
  cv ??= canvas();
  const ctx = cv.getContext('2d', { willReadFrequently: true })!;
  const w = (img as any).videoWidth || (img as any).naturalWidth || img.width;
  const h = (img as any).videoHeight || (img as any).naturalHeight || img.height;
  const s = Math.max(SIZE / w, SIZE / h);
  ctx.drawImage(img, (SIZE - w * s) / 2, (SIZE - h * s) / 2, w * s, h * s);
  const d = ctx.getImageData(0, 0, SIZE, SIZE).data, n = SIZE * SIZE;
  const x = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) { x[i] = d[i * 4] / 255; x[n + i] = d[i * 4 + 1] / 255; x[2 * n + i] = d[i * 4 + 2] / 255; }
  return x;
}

/** Roda o modelo aqui (na tela ou dentro do Worker). Devolve as saídas cruas, n x D. null = modelo não carregou. */
export async function inferHere(data: Float32Array, n: number): Promise<Float32Array | null> {
  const s = await load();
  if (!s) return null;
  const ort = await import('onnxruntime-web/wasm');
  const res = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', data, [n, 3, SIZE, SIZE]) });
  return res[s.outputNames[0]].data as Float32Array;
}

// O modelo roda num Worker (clipWorker.ts): na tela cada imagem travava ~220 ms (91 cenas = ~20 s de tela parada).
// Sem Worker, ou se ele falhar uma vez, volta pra tela.
let worker: Worker | null = null, workerDead = typeof Worker === 'undefined' || typeof document === 'undefined';
let seq = 0;
const waiting = new Map<number, { ok: (e: Float32Array | null) => void; bad: (e: Error) => void }>();
function useWorker(): Worker | null {
  try { if (localStorage.getItem('EDYX_CLIP_MAIN')) return null; } catch { /* sem armazenamento */ }
  if (workerDead) return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL('./clipWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (ev) => {
      const { id, out, error } = ev.data;
      const w = waiting.get(id);
      if (!w) return;
      waiting.delete(id);
      if (error) w.bad(new Error(error)); else w.ok(out);
    };
    worker.onerror = (e) => { workerDead = true; worker = null; waiting.forEach((w) => w.bad(new Error(e.message || 'Worker parou'))); waiting.clear(); };
    worker.postMessage({ base: baseHref });
    return worker;
  } catch { workerDead = true; return null; }
}
async function infer(data: Float32Array, n: number): Promise<Float32Array | null> {
  const w = useWorker();
  if (w) {
    try {
      return await new Promise<Float32Array | null>((ok, bad) => {
        const id = ++seq;
        waiting.set(id, { ok, bad });
        w.postMessage({ id, data, n }, [data.buffer]);
      });
    } catch (e) {
      console.warn('[edyx] IA de imagem no Worker falhou, rodando na tela', e);
      workerDead = true; worker?.terminate(); worker = null;
      throw e; // os dados foram transferidos: quem chamou refaz esta parte na tela
    }
  }
  return inferHere(data, n);
}

/** 512 números (comprimento 1) por imagem, na mesma ordem. null se a IA de imagem não carregou. */
export async function embed(imgs: (CanvasImageSource & { width: number; height: number })[]): Promise<(number[] | null)[]> {
  if (!imgs.length) return [];
  const out: (number[] | null)[] = [];
  const B = 4;
  for (let i = 0; i < imgs.length; i += B) {
    const part = imgs.slice(i, i + B);
    const pack = () => { const d = new Float32Array(part.length * 3 * SIZE * SIZE); part.forEach((im, j) => d.set(pixels(im), j * 3 * SIZE * SIZE)); return d; };
    try {
      let e: Float32Array | null;
      try { e = await infer(pack(), part.length); }
      catch { e = await inferHere(pack(), part.length); }
      if (!e) { failed = true; part.forEach(() => out.push(null)); continue; }
      const D = e.length / part.length;
      for (let j = 0; j < part.length; j++) {
        const v = Array.from(e.subarray(j * D, (j + 1) * D));
        const len = Math.hypot(...v) || 1;
        out.push(v.map((x) => +(x / len).toFixed(4)));
      }
    } catch (err) {
      console.warn('[edyx] IA de imagem falhou', err);
      part.forEach(() => out.push(null));
    }
  }
  return out;
}

/** Semelhança de -1 a 1 (1 = mesmo jeito de imagem). */
export function similarity(a?: number[] | null, b?: number[] | null) {
  if (!a || !b || a.length !== b.length) return null;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}
