/// <reference lib="webworker" />
// Rosto (face-api) fora da tela. Entra {base} uma vez e depois {id, bmp, w, h, minConfidence}; sai {id, res} ou {id, error}.
import { setBaseHref } from './clip';
import { faceBackend, facesRaw } from './faces';

self.onmessage = async (ev: MessageEvent<{ base?: string; id?: number; bmp?: ImageBitmap; w?: number; h?: number; minConfidence?: number }>) => {
  const m = ev.data;
  if (m.base !== undefined) { setBaseHref(m.base); return; }
  if (m.id === -1) { postMessage({ id: -1, res: await faceBackend().catch((e) => String(e)) }); return; }
  try {
    const c = new OffscreenCanvas(m.w!, m.h!);
    c.getContext('2d')!.drawImage(m.bmp!, 0, 0, m.w!, m.h!);
    m.bmp!.close();
    postMessage({ id: m.id, res: await facesRaw(c, m.w!, m.h!, m.minConfidence) });
  } catch (e) {
    postMessage({ id: m.id, error: e instanceof Error ? e.message : String(e) });
  }
};
