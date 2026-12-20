// Reconhecimento de rosto no navegador, sem IA paga e sem servidor (@vladmandic/face-api).
// A pessoa marca o rosto do personagem numa cena; o Edyx compara com os rostos de todas as cenas.
// Os modelos ficam em public/models e são carregados só quando essa função é usada.
import type { Scene } from '../types';
import { siteBase } from './clip';

export type Face = { sceneId: string; descriptor: Float32Array; crop: string };

let api: any = null;
let loading: Promise<void> | null = null;
const index = new Map<string, Face[]>(); // cena → rostos encontrados

/** Motor do TensorFlow em uso (webgl, wasm, cpu). */
export const faceBackend = async () => { await loadFaceModels(); return api.tf.getBackend() as string; };

export function loadFaceModels(): Promise<void> {
  if (!loading) {
    loading = (async () => {
      api = await import('@vladmandic/face-api');
      // dentro de um Worker não há document: a biblioteca usa OffscreenCanvas
      if (typeof document === 'undefined') {
        class NoMedia {} // Worker não tem <img>/<video>: só OffscreenCanvas entra
        api.env.setEnv({
          Canvas: OffscreenCanvas, CanvasRenderingContext2D: OffscreenCanvasRenderingContext2D, Image: NoMedia, ImageData, Video: NoMedia,
          createCanvasElement: () => new OffscreenCanvas(1, 1), createImageElement: () => { throw new Error('sem imagem no Worker'); },
          createVideoElement: () => { throw new Error('sem vídeo no Worker'); }, fetch: self.fetch.bind(self), readFile: () => { throw new Error('sem arquivo no Worker'); },
        });
      }
      await api.tf.ready();
      // os pesos vêm em base64 (.bin.txt): todo lugar onde o Edyx é publicado serve .txt
      const url = new URL('models/', siteBase()).href;
      const load = async (net: { loadFromWeightMap: (m: any) => void }, name: string) => {
        const manifest = await (await fetch(url + name + '-weights_manifest.json')).json();
        const bin = atob((await (await fetch(url + name + '.bin.txt')).text()).trim());
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const specs = manifest.flatMap((g: { weights: unknown[] }) => g.weights);
        net.loadFromWeightMap(api.tf.io.decodeWeights(bytes.buffer, specs));
      };
      await load(api.nets.ssdMobilenetv1 as any, 'ssd_mobilenetv1_model');
      await load(api.nets.faceLandmark68Net as any, 'face_landmark_68_model');
      await load(api.nets.faceRecognitionNet as any, 'face_recognition_model');
    })().catch((e) => { loading = null; throw e; });
  }
  return loading;
}

function loadImg(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
}

/** Recorta o rosto (com folga) pra mostrar na tela. */
function cropFace(img: HTMLImageElement | HTMLCanvasElement, box: { x: number; y: number; width: number; height: number }) {
  const c = document.createElement('canvas');
  c.width = 96; c.height = 96;
  const pad = box.width * 0.35;
  const x = Math.max(0, box.x - pad), y = Math.max(0, box.y - pad);
  const w = Math.min(img.width - x, box.width + pad * 2), h = Math.min(img.height - y, box.height + pad * 2);
  c.getContext('2d')!.drawImage(img, x, y, w, h, 0, 0, 96, 96);
  return c.toDataURL('image/jpeg', 0.8);
}

/** Acha os rostos das cenas que ainda não foram analisadas. */
export async function indexScenes(scenes: Scene[], onProgress: (p: number) => void) {
  await loadFaceModels();
  const opts = new api.SsdMobilenetv1Options({ minConfidence: 0.5, maxResults: 6 });
  const todo = scenes.filter((s) => !index.has(s.id));
  for (let k = 0; k < todo.length; k++) {
    const s = todo[k];
    const faces: Face[] = [];
    for (const src of s.frames ?? (s.aiFrame ? [s.aiFrame] : [])) {
      const img = await loadImg(src);
      const found = await api.detectAllFaces(img, opts).withFaceLandmarks().withFaceDescriptors();
      for (const f of found) {
        if (f.detection.box.width < 24) continue; // rosto pequeno demais pra comparar
        faces.push({ sceneId: s.id, descriptor: f.descriptor, crop: cropFace(img, f.detection.box) });
      }
    }
    index.set(s.id, faces);
    onProgress((k + 1) / todo.length);
  }
}

export const facesOf = (sceneId: string) => index.get(sceneId) ?? [];

function dist(a: ArrayLike<number>, b: ArrayLike<number>) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2;
  return Math.sqrt(s);
}

/** Um personagem: vários exemplos do rosto dele (quanto mais exemplos, mais certeiro). */
export type Person = { id: string; crop: string; samples: number[][] };

/** O rosto pertence a esse personagem? Menor distância = mais parecido. */
export const closeness = (p: Person, d: ArrayLike<number>) => Math.min(...p.samples.map((s) => dist(s, d)));

/** Cenas onde o personagem aparece. mode "all": todos os personagens juntos na mesma cena. */
export function scenesWith(people: Person[], scenes: Scene[], threshold: number, mode: 'any' | 'all') {
  const hit = new Set<string>();
  for (const s of scenes) {
    const faces = facesOf(s.id);
    const present = people.map((p) => faces.some((f) => closeness(p, f.descriptor) < threshold));
    if (mode === 'all' ? present.every(Boolean) : present.some(Boolean)) hit.add(s.id);
  }
  return hit;
}

/** Tamanho do maior rosto (altura do rosto ÷ altura da imagem): 0 sem rosto, ~0,5 close, ~0,1 plano aberto. */
export async function faceScale(img: HTMLImageElement | HTMLCanvasElement): Promise<number> {
  return (await faceInfo(img)).size;
}

/** Maior rosto: tamanho (tipo de plano) e onde está no quadro (x, y de 0 a 1; -1 sem rosto). */
export async function faceInfo(img: HTMLImageElement | HTMLCanvasElement): Promise<{ size: number; x: number; y: number }> {
  await loadFaceModels();
  const opts = new api.SsdMobilenetv1Options({ minConfidence: 0.45, maxResults: 4 });
  const found = await api.detectAllFaces(img, opts);
  const w = (img as HTMLImageElement).naturalWidth || img.width;
  const h = (img as HTMLImageElement).naturalHeight || img.height;
  let best: any = null;
  for (const f of found) if (!best || f.box.height > best.box.height) best = f;
  if (!best) return { size: 0, x: -1, y: -1 };
  return { size: best.box.height / h, x: (best.box.x + best.box.width / 2) / w, y: (best.box.y + best.box.height / 2) / h };
}

/** Um rosto achado num quadro: quem é (descritor), tamanho e lugar no quadro, e o recorte pra mostrar. */
/** `mouth`: abertura da boca (lábios de dentro, pontos 62–66 dos 68) ÷ altura do rosto; ~0 = fechada, > 0,06 = aberta */
export type FaceHit = { d: number[]; size: number; x: number; y: number; crop: string; mouth?: number };

/** Rosto lido, sem o recorte de mostrar (o Worker devolve isto; a tela recorta). */
export type RawFace = { d: number[]; size: number; x: number; y: number; mouth?: number; box: { x: number; y: number; width: number; height: number } };

/** Quadro clareado (cena escura, contraluz) pra tentar de novo. */
function brightened(img: CanvasImageSource, w: number, h: number) {
  const c = typeof document !== 'undefined' ? Object.assign(document.createElement('canvas'), { width: w, height: h }) : new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d') as CanvasRenderingContext2D;
  ctx.filter = 'brightness(2.2) contrast(1.15)';
  ctx.drawImage(img, 0, 0, w, h);
  return c;
}

/** Leitura crua: rostos do quadro e, se não achar nada, do quadro clareado. Roda na tela ou no Worker. */
export async function facesRaw(img: any, w: number, h: number, minConfidence = 0.4): Promise<{ hits: RawFace[]; bright: boolean }> {
  await loadFaceModels();
  const opts = new api.SsdMobilenetv1Options({ minConfidence, maxResults: 5 });
  const read = async (src: any): Promise<RawFace[]> => {
    const found = await api.detectAllFaces(src, opts).withFaceLandmarks().withFaceDescriptors();
    return found
      // caixa quase do tamanho do quadro é engano (imagem borrada), não rosto
      .filter((f: any) => f.detection.box.height / h > 0.05 && f.detection.box.height / h < 0.8)
      .map((f: any) => {
        const b = f.detection.box;
        const L = f.landmarks?.positions;
        const mouth = L && L.length >= 67 ? +Math.max(0, (L[66].y - L[62].y) / b.height).toFixed(3) : undefined;
        return { d: Array.from(f.descriptor as Float32Array, (v) => +v.toFixed(4)), size: b.height / h, x: (b.x + b.width / 2) / w, y: (b.y + b.height / 2) / h, mouth, box: { x: b.x, y: b.y, width: b.width, height: b.height } };
      });
  };
  const hits = await read(img);
  if (hits.length) return { hits, bright: false };
  return { hits: await read(brightened(img, w, h)), bright: true };
}

// Rosto num Worker (faceWorker.ts): na tela cada quadro travava ~0,1–0,5 s. Falhou uma vez → tela, como antes.
let fw: Worker | null = null, fwDead = typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined' || typeof document === 'undefined';
let fseq = 0;
const fwait = new Map<number, { ok: (r: { hits: RawFace[]; bright: boolean }) => void; bad: (e: Error) => void }>();
function faceWorker(): Worker | null {
  try { if (localStorage.getItem('EDYX_FACE_MAIN')) return null; } catch { /* sem armazenamento */ }
  if (fwDead) return null;
  if (fw) return fw;
  try {
    fw = new Worker(new URL('./faceWorker.ts', import.meta.url), { type: 'module' });
    fw.onmessage = (ev) => {
      const { id, res, error } = ev.data;
      const p = fwait.get(id);
      if (!p) return;
      fwait.delete(id);
      if (error) p.bad(new Error(error)); else p.ok(res);
    };
    fw.onerror = (e) => { fwDead = true; fw = null; fwait.forEach((p) => p.bad(new Error(e.message || 'Worker parou'))); fwait.clear(); };
    fw.postMessage({ base: siteBase() });
    return fw;
  } catch { fwDead = true; return null; }
}


/**
 * Todos os rostos de um quadro, com descritor (pra saber quem é). Cena escura (carro à noite, contraluz):
 * se não achar nada, tenta de novo com o quadro clareado.
 */
export async function facesIn(img: HTMLImageElement | HTMLCanvasElement, minConfidence = 0.4): Promise<FaceHit[]> {
  const w = (img as HTMLImageElement).naturalWidth || img.width;
  const h = (img as HTMLImageElement).naturalHeight || img.height;
  let raw: { hits: RawFace[]; bright: boolean } | null = null;
  const wk = faceWorker();
  if (wk) {
    try {
      const bmp = await createImageBitmap(img);
      raw = await new Promise((ok, bad) => { const id = ++fseq; fwait.set(id, { ok, bad }); wk.postMessage({ id, bmp, w, h, minConfidence }, [bmp]); });
    } catch (e) {
      console.warn('[edyx] rosto no Worker falhou, lendo na tela', e);
      fwDead = true; fw?.terminate(); fw = null;
    }
  }
  raw ??= await facesRaw(img, w, h, minConfidence);
  const src = raw.bright && raw.hits.length ? brightened(img, w, h) as HTMLCanvasElement : img;
  return raw.hits.map(({ box, ...f }) => ({ ...f, crop: cropFace(src, box) }));
}

export const faceDistance = (a: ArrayLike<number>, b: ArrayLike<number>) => dist(a, b);
