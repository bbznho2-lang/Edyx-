// Som do edit como no CapCut: volume (até 200%), fade in/out, velocidade (slowed: mais lento e mais grave, como
// nos edits de TikTok), reverb e onde a música começa. A trilha é montada uma vez (OfflineAudioContext) já na linha
// do tempo do edit; o player e o export tocam exatamente o mesmo som.
import { decodeAudio } from '../analysis/audio';
import type { Recipe } from '../types';

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** ajustes de som do edit, já nos limites */
export function soundOf(r: Pick<Recipe, 'volume' | 'sound'>) {
  const s = r.sound ?? {};
  return {
    volume: clamp(r.volume ?? 1, 0, 2),
    fadeIn: clamp(s.fadeIn ?? 0, 0, 10),
    fadeOut: clamp(s.fadeOut ?? 0, 0, 10),
    speed: clamp(s.speed ?? 1, 0.5, 2),
    reverb: clamp(s.reverb ?? 0, 0, 1),
    start: Math.max(0, s.start ?? 0),
  };
}

/** sem nenhum ajuste além de baixar o volume: o <audio> comum dá conta */
export function soundIsPlain(r: Pick<Recipe, 'volume' | 'sound'>) {
  const s = soundOf(r);
  return s.volume <= 1 && !s.fadeIn && !s.fadeOut && s.speed === 1 && !s.reverb && !s.start;
}

/** reverb de sala grande: ruído que some aos poucos (sem arquivo) */
function impulse(ctx: BaseAudioContext, seconds: number) {
  const len = Math.round(seconds * ctx.sampleRate);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let seed = 1234567 + c * 98765;
    for (let i = 0; i < len; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      d[i] = ((seed / 0x7fffffff) * 2 - 1) * Math.pow(1 - i / len, 3);
    }
  }
  return buf;
}

const cache = new Map<string, Promise<AudioBuffer | null>>();

/** a trilha do edit pronta (duração do edit), com volume, fades, velocidade, reverb e início aplicados */
export function renderTrack(url: string, duration: number, r: Pick<Recipe, 'volume' | 'sound'>): Promise<AudioBuffer | null> {
  const s = soundOf(r);
  const key = `${url}|${duration.toFixed(3)}|${JSON.stringify(s)}`;
  let p = cache.get(key);
  if (!p) {
    p = build(url, duration, s).catch(() => null);
    cache.set(key, p);
    if (cache.size > 6) cache.delete(cache.keys().next().value!);
  }
  return p;
}

async function build(url: string, duration: number, s: ReturnType<typeof soundOf>): Promise<AudioBuffer | null> {
  const src = await decodeAudio(url);
  if (!src || duration <= 0) return null;
  const sr = src.sampleRate, ch = Math.max(1, Math.min(2, src.numberOfChannels));
  const len = Math.max(1, Math.round(duration * sr));
  const off = new OfflineAudioContext(ch, len, sr);
  const bs = off.createBufferSource();
  bs.buffer = src;
  bs.playbackRate.value = s.speed; // sem manter o tom: mais lento = mais grave (o "slowed" dos edits)
  const master = off.createGain();
  // envelope: fade in no começo, fade out no fim, volume no meio
  const fi = Math.min(s.fadeIn, duration / 2), fo = Math.min(s.fadeOut, duration / 2);
  master.gain.setValueAtTime(fi ? 0 : s.volume, 0);
  if (fi) master.gain.linearRampToValueAtTime(s.volume, fi);
  if (fo) { master.gain.setValueAtTime(s.volume, Math.max(fi, duration - fo)); master.gain.linearRampToValueAtTime(0, duration); }
  if (s.reverb > 0) {
    const dry = off.createGain(), wet = off.createGain(), conv = off.createConvolver();
    dry.gain.value = 1 - s.reverb * 0.45;
    wet.gain.value = s.reverb * 0.9;
    conv.buffer = impulse(off, 2.6);
    bs.connect(dry).connect(master);
    bs.connect(conv).connect(wet).connect(master);
  } else bs.connect(master);
  master.connect(off.destination);
  bs.start(0, Math.min(s.start, Math.max(0, src.duration - 0.05)));
  const out = await off.startRendering();
  // volume acima de 100% não pode estourar
  for (let c = 0; c < out.numberOfChannels; c++) {
    const d = out.getChannelData(c);
    for (let i = 0; i < d.length; i++) if (d[i] > 1) d[i] = 1; else if (d[i] < -1) d[i] = -1;
  }
  return out;
}
