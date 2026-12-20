// Miolo do export quadro a quadro, sem nada da página: roda na página (export) e num Worker (prévia lisa).
// Quem chama entrega os arquivos (`deps`) e o som já montado; aqui só se lê, desenha e grava o MP4.
import {
  ALL_FORMATS, AudioBufferSource, AudioSample, AudioSampleSource, BlobSource, BufferTarget, CanvasSink, CanvasSource, Input,
  Mp4OutputFormat, Output, getFirstEncodableAudioCodec, getFirstEncodableVideoCodec, type WrappedCanvas,
} from 'mediabunny';
import { Engine, QUALITY_SHORT, slotAt, sourceTime, type Quality } from './engine';
import { mkCanvas } from './canvas';
import { frameSize, setRefRatio, type AudioSource, type Clip, type Recipe } from '../types';

export type Snapshot = { recipe: Recipe; clips: Clip[]; audio: AudioSource; referenceUrl?: string };
export type ExportInfo = { codec: string; width: number; height: number; duration: number; warn: string; mode: string };
/** Som do edit pronto: AudioBuffer (página) ou os canais crus (Worker não tem AudioBuffer). */
export type Music = AudioBuffer | { channels: Float32Array[]; sampleRate: number };
export type RenderDeps = {
  /** arquivo de um clipe (prévia: a cópia leve) */
  clipBlob: (clip: Clip) => Promise<Blob>;
  /** arquivo de uma sobreposição */
  fileBlob: (url: string) => Promise<Blob | null>;
  /** som do edit (null = sem som; undefined = o edit não tem música) */
  music: () => Promise<Music | null | undefined>;
};

export class NoWebCodecs extends Error {}

const BITRATE: Record<Quality, number> = { '720p': 6_000_000, '1080p': 12_000_000, '2K': 20_000_000, '4K': 40_000_000 };
const editDuration = (r: Recipe) => (r.slots.length ? r.slots[r.slots.length - 1].end : 0);

/** Leitor de quadros de um clipe: anda pra frente no arquivo e guarda o quadro de antes e o de depois do tempo pedido. */
class FrameReader {
  private it?: AsyncGenerator<WrappedCanvas, void, unknown>;
  private a: WrappedCanvas | null = null;
  private b: WrappedCanvas | null = null;
  private done = false;
  private lastSrc = -1;
  constructor(private sink: CanvasSink) {}
  /** Começa a ler a partir de `from` (cada corte começa num ponto do episódio). */
  async start(from: number) {
    await this.it?.return(undefined);
    this.it = this.sink.canvases(Math.max(0, from - 0.05));
    this.a = null; this.b = null; this.done = false; this.lastSrc = -1;
    await this.advance();
  }
  private async advance() {
    if (this.done || !this.it) return;
    const r = await this.it.next();
    if (r.done) { this.done = true; return; }
    this.a = this.b;
    this.b = r.value;
    if (!this.a) await this.advance();
  }
  /** Os dois quadros em volta do tempo `src` (a ≤ src < b). */
  async at(src: number): Promise<{ a: WrappedCanvas; b: WrappedCanvas | null }> {
    if (src < this.lastSrc - 0.001) await this.start(src); // voltou no tempo: recomeça
    this.lastSrc = src;
    while (!this.done && this.b && this.b.timestamp <= src) await this.advance();
    if (!this.a) return { a: this.b!, b: null };
    return { a: this.a, b: this.done ? null : this.b };
  }
  async close() { await this.it?.return(undefined); }
}

/** Renderiza o edit quadro a quadro e grava o MP4. */
export async function renderEdit(
  snap: Snapshot,
  quality: Quality,
  onProgress: (p: number) => void,
  /** gate: chamado a cada quadro (a prévia lisa espera aí enquanto a pessoa mexe no editor) */
  signal: { cancelled: boolean; gate?: () => Promise<void> },
  /** lado menor do quadro (prévia lisa usa o tamanho do player); padrão = o da qualidade */
  short: number | undefined,
  deps: RenderDeps,
): Promise<{ blob: Blob; ext: string; info: ExportInfo }> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined') throw new NoWebCodecs('sem WebCodecs');
  setRefRatio(snap.recipe.refAr); // formato 'igual à referência' (no Worker esse valor não vem da página)
  const size = frameSize(snap.recipe.aspect, short ?? QUALITY_SHORT[quality]);
  const vcodec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width: size.w, height: size.h });
  if (!vcodec) throw new NoWebCodecs('sem codificador de vídeo');
  // mesma taxa de quadros da referência (24, 25, 30, 60…): os cortes caem em quadros inteiros
  const FPS = Math.max(24, Math.min(60, snap.recipe.fps ?? 30));
  const duration = editDuration(snap.recipe);
  const frames = Math.max(1, Math.round(duration * FPS));

  // canvas do edit (o mesmo desenho do preview)
  const canvas = mkCanvas(size.w, size.h);
  const eng = new Engine(canvas, () => snap);
  const interp = eng.interpolator();

  // leitores de quadros: um por clipe, lendo direto do arquivo
  const inputs: Input[] = [];
  const readers = new Map<string, FrameReader>();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  try {
    for (const c of snap.clips) {
      if (!snap.recipe.slots.some((s) => s.clipId === c.id)) continue;
      // prévia lisa (short dado) lê a cópia leve, bem mais rápida; o export de verdade, o original
      const src = await deps.clipBlob(c);
      const input = new Input({ source: new BlobSource(src), formats: ALL_FORMATS });
      inputs.push(input);
      const track = await input.getPrimaryVideoTrack();
      if (!track || !(await track.canDecode())) throw new NoWebCodecs(`não consigo ler o vídeo ${c.name} quadro a quadro`);
      // quadros no tamanho que o edit precisa (no máximo o do próprio vídeo)
      const k = Math.min(1, Math.max(size.w, size.h) / Math.max(c.width, c.height) * 1.15);
      const sink = new CanvasSink(track, { width: Math.round(c.width * k), height: Math.round(c.height * k), fit: 'fill', poolSize: 4 });
      readers.set(c.id, new FrameReader(sink));
    }

    // sobreposições: vídeo lido quadro a quadro (um leitor por sobreposição), foto aberta uma vez
    const layerReaders = new Map<string, { reader: FrameReader; started: boolean }>();
    const layerImages = new Map<string, ImageBitmap>();
    for (const L of snap.recipe.layers ?? []) {
      const blob = await deps.fileBlob(L.url).catch(() => null);
      if (!blob) continue;
      if (L.kind === 'image') { layerImages.set(L.id, await createImageBitmap(blob)); continue; }
      const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
      inputs.push(input);
      const track = await input.getPrimaryVideoTrack();
      if (!track || !(await track.canDecode())) continue;
      const k = Math.min(1, Math.max(size.w, size.h) / Math.max(L.w, L.h));
      const sink = new CanvasSink(track, { width: Math.round(L.w * k), height: Math.round(L.h * k), fit: 'fill', poolSize: 2 });
      layerReaders.set(L.id, { reader: new FrameReader(sink), started: false });
    }
    const layerFrames = new Map<string, CanvasImageSource>();
    eng.layerFrames = layerFrames;

    const video = new CanvasSource(canvas, { codec: vcodec, bitrate: BITRATE[quality], keyFrameInterval: 2 });
    output.addVideoTrack(video, { frameRate: FPS });
    let music: Music | undefined;
    let noAudio = '';
    let audio: AudioBufferSource | AudioSampleSource | undefined;
    const got = await deps.music();
    if (got !== undefined) {
      music = got ?? undefined;
      if (music) {
        const nch = 'numberOfChannels' in music ? music.numberOfChannels : music.channels.length;
        const acodec = await getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: nch, sampleRate: music.sampleRate });
        if (acodec) { audio = 'getChannelData' in music ? new AudioBufferSource({ codec: acodec, bitrate: 192_000 }) : new AudioSampleSource({ codec: acodec, bitrate: 192_000 }); output.addAudioTrack(audio); }
        else noAudio = 'Este aparelho não grava áudio em MP4: o vídeo saiu sem som.';
      } else noAudio = 'Não consegui ler o som da referência: o vídeo saiu sem som.';
    }
    await output.start();

    let curSlot = -1;
    for (let n = 0; n < frames; n++) {
      if (signal.gate) await signal.gate();
      if (signal.cancelled) { await output.cancel(); throw new Error('cancelado'); }
      const t = n / FPS;
      const i = slotAt(snap.recipe, t);
      const slot = snap.recipe.slots[i];
      const clip = slot && snap.clips.find((c) => c.id === slot.clipId);
      const reader = clip && readers.get(clip.id);
      eng.frameOverride = undefined;
      if (slot && clip && reader) {
        const local = t - slot.start;
        const st = sourceTime(slot, clip, local);
        if (i !== curSlot) { curSlot = i; await reader.start(sourceTime(slot, clip, 0).src); }
        const { a, b } = await reader.at(st.src);
        let img: CanvasImageSource = a.canvas as CanvasImageSource;
        // trecho lento: cria o quadro do meio movendo a imagem
        if (interp && b && st.instRate < 0.95 && slot.smooth !== false && slot.effect !== 'stutter' && b.timestamp - a.timestamp < 0.1) {
          const ph = Math.max(0, Math.min(1, (st.src - a.timestamp) / (b.timestamp - a.timestamp)));
          if (ph > 0.02 && ph < 0.98) img = interp.frame(a.canvas, b.canvas, a.timestamp, b.timestamp, ph);
          else if (ph >= 0.98) img = b.canvas as CanvasImageSource;
        }
        eng.frameOverride = img;
      } else {
        // corte sem clipe: tela vazia (o desenho mostra o aviso)
        eng.frameOverride = undefined;
      }
      layerFrames.clear();
      for (const L of snap.recipe.layers ?? []) {
        if (t < L.start || t >= L.end) continue;
        const img = layerImages.get(L.id);
        if (img) { layerFrames.set(L.id, img); continue; }
        const lr = layerReaders.get(L.id);
        if (!lr) continue;
        const src = Math.max(0, Math.min((L.dur ?? 1e9) - 0.05, L.offset + (t - L.start)));
        if (!lr.started) { lr.started = true; await lr.reader.start(src); }
        const f = await lr.reader.at(src);
        if (f.a) layerFrames.set(L.id, f.a.canvas as CanvasImageSource);
      }
      eng.draw(t);
      await video.add(t, 1 / FPS);
      if (n % 3 === 0) onProgress((n + 1) / frames * 0.97);
    }
    for (const lr of layerReaders.values()) await lr.reader.close().catch(() => {});
    if (audio && music) {
      if ('getChannelData' in music) await (audio as AudioBufferSource).add(music);
      else {
        const n = music.channels[0]?.length ?? 0, data = new Float32Array(n * music.channels.length);
        music.channels.forEach((ch, k) => data.set(ch, k * n));
        const sample = new AudioSample({ data, format: 'f32-planar', numberOfChannels: music.channels.length, sampleRate: music.sampleRate, timestamp: 0 });
        await (audio as AudioSampleSource).add(sample);
        sample.close();
      }
    }
    await output.finalize();
    onProgress(1);
    const buf = (output.target as BufferTarget).buffer;
    if (!buf || !buf.byteLength) throw new Error('O vídeo saiu vazio.');
    const blob = new Blob([buf], { type: 'video/mp4' });
    const names: Record<string, string> = { avc: 'H.264', hevc: 'H.265', vp9: 'VP9', av1: 'AV1' };
    return { blob, ext: 'mp4', info: { codec: `MP4 · ${names[vcodec] ?? vcodec}`, width: size.w, height: size.h, duration: frames / FPS, warn: noAudio, mode: `quadro a quadro, ${+FPS.toFixed(2)} qps (igual à referência)` } };
  } catch (e) {
    if (output.state === 'started') await output.cancel().catch(() => {});
    throw e;
  } finally {
    eng.frameOverride = undefined;
    eng.destroy();
    for (const r of readers.values()) await r.close().catch(() => {});
    eng.layerFrames = undefined;
    for (const inp of inputs) (inp as any).dispose?.();
  }
}
