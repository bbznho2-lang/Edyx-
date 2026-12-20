// Cópia leve pra editar (proxy, como no CapCut): vídeo pesado (2560 HEVC, 4K) demorava 0,5–3,5 s pra mostrar cada
// corte ao pular na timeline. A cópia é 540p H.264 com quadro-chave a cada 0,5 s (pular = um quadro-chave perto),
// feita no aparelho pelo WebCodecs (Mediabunny), guardada junto do vídeo e usada SÓ no player e na prévia lisa.
// O export continua lendo o original, na qualidade toda.
import { useStore } from './store';
import { fileOf, readSharedFile, sigOfFile, writeSharedFile } from './projects';
import type { Clip } from './types';
import { hooks } from './render/canvas';

const PROXY_H = 540;
const urls = new Map<string, string>();   // clip.id → blob: URL do proxy
const blobs = new Map<string, Blob>();
const making = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();

/** URL que o player usa pra esse clipe (o proxy, quando pronto). */
export const playUrl = (clip: Clip) => urls.get(clip.id) ?? clip.url;
hooks.playUrl = playUrl;
/** Arquivo pra ler quadros na prévia lisa (o proxy, quando pronto). */
export const proxyBlob = (clipId: string) => blobs.get(clipId);
export const onProxy = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

/** Precisa de proxy: vídeo maior que 1280 no lado maior (ou que não seja H.264). */
const heavy = (c: Clip) => Math.max(c.width, c.height) > 1280;

/** Faz (ou abre do aparelho) o proxy de cada vídeo pesado do projeto, um de cada vez, sem travar a tela. */
export function makeProxies(clips: Clip[]) {
  for (const c of clips) if (heavy(c) && !urls.has(c.id) && !making.has(c.id)) making.set(c.id, one(c).finally(() => making.delete(c.id)));
}

async function one(c: Clip) {
  try {
    const file = await fileOf(c.url);
    const key = `${await sigOfFile(file)}.p${PROXY_H}`;
    let out = await readSharedFile(key);
    if (!out) {
      const note = (p: number) => useStore.getState().setProxyProgress?.(c.id, p);
      note(0);
      const { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output, QUALITY_MEDIUM } = await import('mediabunny');
      const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
      const target = new BufferTarget();
      const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
      const conv = await Conversion.init({
        input, output,
        video: { height: PROXY_H, codec: 'avc', bitrate: QUALITY_MEDIUM, keyFrameInterval: 0.5, frameRate: 30 },
        audio: { discard: true },
      });
      if (!conv.isValid) throw new Error('proxy: conversão inválida');
      conv.onProgress = (p) => note(p);
      await conv.execute();
      out = new Blob([target.buffer!], { type: 'video/mp4' });
      note(1);
      try { await writeSharedFile(key, out); } catch { /* sem espaço: fica só nesta sessão */ }
    }
    blobs.set(c.id, out);
    urls.set(c.id, URL.createObjectURL(out));
    useStore.getState().setProxyProgress?.(c.id, undefined);
    listeners.forEach((f) => f());
  } catch (e) {
    console.warn('[edyx] proxy não feito (o player usa o original)', e);
    useStore.getState().setProxyProgress?.(c.id, undefined);
  }
}
