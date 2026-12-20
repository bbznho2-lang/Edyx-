/// <reference lib="webworker" />
// TransNetV2 fora da tela: decodifica todos os quadros da referência e roda a rede neural num Worker.
// Entra {blob, base}; sai {type:'progress', p} | {type:'done', frames} | {type:'error', message}.
import { setBaseHref } from './clip';
import { transnetFramesHere } from './transnet';

self.onmessage = async (ev: MessageEvent<{ blob: Blob; base: string }>) => {
  try {
    setBaseHref(ev.data.base);
    const frames = await transnetFramesHere(ev.data.blob, (p) => postMessage({ type: 'progress', p }));
    postMessage({ type: 'done', frames });
  } catch (e) {
    postMessage({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  }
};
