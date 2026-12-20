/// <reference lib="webworker" />
// IA de imagem (MobileCLIP) fora da tela. Entra {base} uma vez e depois {id, data, n}; sai {id, out} ou {id, error}.
import { inferHere, setBaseHref } from './clip';

self.onmessage = async (ev: MessageEvent<{ base?: string; id?: number; data?: Float32Array; n?: number }>) => {
  const m = ev.data;
  if (m.base !== undefined) { setBaseHref(m.base); return; }
  try {
    const out = await inferHere(m.data!, m.n!);
    postMessage({ id: m.id, out }, out ? [out.buffer] : []);
  } catch (e) {
    postMessage({ id: m.id, error: e instanceof Error ? e.message : String(e) });
  }
};
