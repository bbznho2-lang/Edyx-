// Áudio do edit de referência: abre de qualquer jeito que o aparelho deixar.
// 1º o decodificador do navegador (decodeAudioData); se ele recusar o arquivo (alguns MP4 do TikTok/Instagram,
// HEVC com AAC estranho, iPhone), o Mediabunny decodifica pelo WebCodecs e monta o mesmo AudioBuffer.
import { ALL_FORMATS, AudioBufferSink, BlobSource, Input } from 'mediabunny';

const cache = new Map<Blob | string, Promise<AudioBuffer | null>>();

async function viaMediabunny(blob: Blob): Promise<AudioBuffer | null> {
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) return null;
    const parts: { t: number; b: AudioBuffer }[] = [];
    for await (const w of new AudioBufferSink(track).buffers()) parts.push({ t: w.timestamp, b: w.buffer });
    if (!parts.length) return null;
    const sr = parts[0].b.sampleRate, ch = Math.max(...parts.map((p) => p.b.numberOfChannels));
    const end = Math.max(...parts.map((p) => p.t + p.b.duration));
    const out = new AudioBuffer({ length: Math.ceil(end * sr), numberOfChannels: ch, sampleRate: sr });
    for (const p of parts) {
      const at = Math.max(0, Math.round(p.t * sr));
      for (let c = 0; c < ch; c++) {
        const data = p.b.getChannelData(Math.min(c, p.b.numberOfChannels - 1));
        out.copyToChannel(data.subarray(0, Math.max(0, Math.min(data.length, out.length - at))), c, at);
      }
    }
    return out;
  } finally {
    (input as any).dispose?.();
  }
}

/** Decodifica o áudio (Blob ou URL). null = o arquivo não tem som. Guarda o resultado (decodifica uma vez). */
export function decodeAudio(src: Blob | string): Promise<AudioBuffer | null> {
  let p = cache.get(src);
  if (!p) {
    p = (async () => {
      const blob = typeof src === 'string' ? await (await fetch(src)).blob() : src;
      try {
        const AC: typeof AudioContext = (window as any).AudioContext || (window as any).webkitAudioContext;
        const ac = new AC();
        try { return await ac.decodeAudioData(await blob.arrayBuffer()); } finally { void ac.close(); }
      } catch {
        try { return await viaMediabunny(blob); } catch { return null; }
      }
    })();
    cache.set(src, p);
  }
  return p;
}

/** O arquivo tem faixa de som? (sem decodificar) */
export async function hasAudioTrack(blob: Blob): Promise<boolean> {
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  try { return !!(await input.getPrimaryAudioTrack()); } catch { return true; } finally { (input as any).dispose?.(); }
}
