/// <reference lib="webworker" />
// Corta as cenas fora da tela: decodifica o vídeo (Mediabunny/WebCodecs) e mede cada quadro num Worker.
// Na tela isso travava a página 77% do tempo durante a análise (até 0,44 s por vez).
// Mensagens: entra {blob, step, width, height}; sai {type:'progress', p} | {type:'frame', t, url, first} |
// {type:'done', samples} | {type:'error', message}.
import { ALL_FORMATS, BlobSource, CanvasSink, Input } from 'mediabunny';
import { grayOf, measurePixels, sceneKeeper } from './scanCore';

type Msg = { blob: Blob; step: number; width: number; height: number };

const readUrl = (b: Blob) => new Promise<string>((ok, bad) => {
  const r = new FileReader();
  r.onload = () => ok(r.result as string);
  r.onerror = () => bad(r.error);
  r.readAsDataURL(b);
});

self.onmessage = async (ev: MessageEvent<Msg>) => {
  const { blob, step, width, height } = ev.data;
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) { postMessage({ type: 'done', samples: [] }); return; }
    const dur = await track.computeDuration();
    const big = 640 / Math.max(track.displayWidth, track.displayHeight);
    const sink = new CanvasSink(track, { width: Math.round(track.displayWidth * big), height: Math.round(track.displayHeight * big), fit: 'fill', poolSize: 2 });
    const times: number[] = [];
    for (let t = 0.02; t < dur - 0.02; t += step) times.push(+t.toFixed(3));
    const small = new OffscreenCanvas(64, 36);
    const sctx = small.getContext('2d', { willReadFrequently: true })!;
    const keep = sceneKeeper(width || track.displayWidth, height || track.displayHeight);
    const out: { t: number; diff: number; layout: number; luma: number; hist: Float32Array; gray: Uint8Array; frame?: string }[] = [];
    let prev: Float32Array | null = null, n = 0;
    for await (const w of sink.canvasesAtTimestamps(times)) {
      const t = times[n++];
      if (!w) continue;
      sctx.drawImage(w.canvas as OffscreenCanvas, 0, 0, 64, 36);
      const d = sctx.getImageData(0, 0, 64, 36).data;
      const m = measurePixels(d, 64, 36, prev);
      prev = m.hist;
      const sample: (typeof out)[number] = { t, diff: m.diff, layout: m.layout, luma: m.luma, hist: m.hist, gray: grayOf(d) };
      const want = keep(t, m.diff);
      if (want) {
        const c = new OffscreenCanvas(want.w, want.h);
        c.getContext('2d')!.drawImage(w.canvas as OffscreenCanvas, 0, 0, want.w, want.h);
        sample.frame = await readUrl(await c.convertToBlob({ type: 'image/jpeg', quality: 0.8 }));
        postMessage({ type: 'frame', t, url: sample.frame, first: want.first });
      }
      out.push(sample);
      if (n % 25 === 0) postMessage({ type: 'progress', p: Math.min(1, t / dur) });
    }
    postMessage({ type: 'done', samples: out }, out.flatMap((s) => [s.hist.buffer, s.gray.buffer]) as Transferable[]);
  } catch (e) {
    postMessage({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  } finally {
    (input as unknown as { dispose?: () => void }).dispose?.();
  }
};
