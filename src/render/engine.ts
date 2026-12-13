import { frameSize, type AudioSource, type Clip, type ColorGrade, type Recipe, type Slot } from '../types';
import { overlayById } from './overlays';
import { curveAt } from './speed';

const ease = (p: number) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

const GRADE: Record<ColorGrade, string> = {
  none: '',
  teal_orange: 'contrast(1.12) saturate(1.25) sepia(0.12) hue-rotate(-8deg)',
  bw: 'grayscale(1) contrast(1.25)',
  vintage: 'sepia(0.45) contrast(0.95) saturate(0.85) brightness(1.03)',
  high_contrast: 'contrast(1.45) saturate(1.35)',
};

/** Mapeia o tempo do slot para o tempo do clipe. Câmera lenta automática quando o clipe é curto. */
export function sourceTime(slot: Slot, clip: Clip, local: number) {
  const dur = slot.end - slot.start;
  const limit = Math.min(clip.duration - 0.05, slot.clipEnd ?? clip.duration);
  const avail = Math.max(0.05, limit - slot.clipOffset);
  let rate = slot.speed === 'auto' ? Math.min(1, avail / dur) : slot.speed;
  if (rate * dur > avail) rate = avail / dur; // nunca passa do fim do clipe
  const p = clamp(local / dur, 0, 1);
  let src: number;
  let instRate = rate;
  // curva de velocidade: o tempo da cena corre mais rápido ou mais devagar ao longo do corte, sem pulos
  const curve = slot.curve && slot.curve !== 'none' ? slot.curve : slot.effect === 'speed_ramp' ? 'montagem' : undefined;
  if (curve) {
    const c = curveAt(curve, p);
    src = slot.clipOffset + rate * dur * c.cum;
    instRate = rate * c.mult;
  } else {
    src = slot.clipOffset + local * rate;
  }
  return { src: clamp(src, 0, limit), rate: clamp(instRate, 0.0625, 4), slowmo: rate < 0.98 || !!curve, rateValue: rate, avail, instRate };
}

/**
 * Cada clipe tem 4 "decks" (4 <video> do mesmo arquivo). O corte i usa o deck i % 4, e os três cortes seguintes
 * ficam esperando já parados no quadro certo. Assim, na hora do corte a imagem troca na hora, sem esperar o
 * vídeo pular de um ponto do episódio pro outro (era isso que deixava o edit fora do ritmo).
 */
const DECKS = 4;
const deckKey = (clipId: string, i: number) => `${clipId}#${i % DECKS}`;

export const slotAt = (r: Recipe, t: number) => {
  const i = r.slots.findIndex((s) => t >= s.start && t < s.end);
  return i < 0 ? r.slots.length - 1 : i;
};

type Snapshot = { recipe: Recipe; clips: Clip[]; audio: AudioSource; referenceUrl?: string; previewOverlay?: { id: string } };

export class Engine {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  private tmp = document.createElement('canvas');
  // câmera lenta suave: guarda o quadro anterior pra misturar com o atual (frame blending)
  private blendA = document.createElement('canvas');
  private blendKey = '';
  private blendT = -1;
  private videos = new Map<string, HTMLVideoElement>();
  audioEl?: HTMLAudioElement;
  private audioKey = '';
  private raf = 0;
  private t0 = 0;
  private startAt = 0;
  playing = false;
  onTime?: (t: number) => void;
  onEnd?: () => void;

  constructor(canvas: HTMLCanvasElement, private get: () => Snapshot) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
  }

  /** Garante um <video> por clipe e o <audio> da trilha. */
  sync() {
    const { clips, audio, referenceUrl } = this.get();
    for (const c of clips) {
      for (let d = 0; d < DECKS; d++) {
        const key = deckKey(c.id, d);
        if (this.videos.has(key)) continue;
        const v = document.createElement('video');
        v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = c.url;
        v.addEventListener('loadeddata', () => !this.playing && this.drawStill(this.lastT));
        this.videos.set(key, v);
      }
    }
    for (const key of [...this.videos.keys()]) if (!clips.find((c) => key.startsWith(c.id + '#'))) { this.videos.get(key)!.src = ''; this.videos.delete(key); }
    const url = audio.kind === 'reference' ? referenceUrl : audio.kind === 'file' ? audio.url : undefined;
    const key = url ?? '';
    if (key !== this.audioKey) {
      this.audioEl?.pause();
      this.audioEl = url ? Object.assign(new Audio(url), { preload: 'auto' }) : undefined;
      this.audioKey = key;
    }
  }

  waitReady(): Promise<void> {
    const vs = [...this.videos.values()];
    return Promise.all(vs.map((v) => (v.readyState >= 2 ? null : new Promise((r) => v.addEventListener('loadeddata', r, { once: true }))))).then(() => undefined);
  }

  get duration() {
    const s = this.get().recipe.slots;
    return s.length ? s[s.length - 1].end : 0;
  }

  private lastT = 0;

  /**
   * Segurando: o vídeo do corte ainda não chegou no quadro certo. O relógio (e a música) param até ele chegar,
   * pra imagem nunca sair do ritmo. No export, a gravação também pausa, então o arquivo final sai sem pausa.
   */
  private holding = false;
  private resuming = false;
  onHold?: (holding: boolean) => void;

  private now() {
    if (this.holding || this.resuming) return this.startAt;
    if (this.audioEl && !this.audioEl.paused) return this.audioEl.currentTime;
    return this.startAt + (performance.now() - this.t0) / 1000;
  }

  play(from: number) {
    this.sync();
    if (from >= this.duration - 0.05) from = 0;
    this.playing = true;
    this.holding = false;
    this.resuming = false;
    this.startAt = from;
    this.t0 = performance.now();
    if (this.audioEl) { this.audioEl.currentTime = from; this.audioEl.play().catch(() => {}); }
    const loop = () => {
      if (!this.playing) return;
      const t = this.now();
      if (t >= this.duration) { this.stop(); this.lastT = this.duration; this.onTime?.(this.duration); this.onEnd?.(); return; }
      const ready = this.syncVideos(t, !this.holding);
      if (!ready) {
        if (!this.holding) {
          this.holding = true;
          this.startAt = t;
          this.audioEl?.pause();
          this.onHold?.(true);
        }
        this.raf = requestAnimationFrame(loop);
        return;
      }
      if (this.holding) {
        this.holding = false;
        const go = () => { this.resuming = false; this.t0 = performance.now(); this.onHold?.(false); };
        if (this.audioEl) {
          this.resuming = true;
          this.audioEl.currentTime = this.startAt;
          this.audioEl.play().then(go, go);
        } else go();
        this.syncVideos(this.startAt, true);
      }
      this.draw(t);
      this.lastT = t;
      this.onTime?.(t);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() {
    this.playing = false;
    this.holding = false;
    this.resuming = false;
    cancelAnimationFrame(this.raf);
    this.audioEl?.pause();
    this.videos.forEach((v) => v.pause());
  }

  /** Quadro parado (ao arrastar a agulha ou editar). */
  drawStill(t: number) {
    this.sync();
    this.lastT = t;
    const { recipe, clips } = this.get();
    const i = slotAt(recipe, t);
    const slot = recipe.slots[i];
    const clip = slot && clips.find((c) => c.id === slot.clipId);
    const v = clip && this.videos.get(deckKey(clip.id, i));
    if (slot && clip && v) {
      const { src } = sourceTime(slot, clip, t - slot.start);
      if (Math.abs(v.currentTime - src) > 0.02) {
        v.addEventListener('seeked', () => !this.playing && this.draw(this.lastT), { once: true });
        v.currentTime = src;
      }
    }
    this.draw(t);
  }

  /** Prepara os vídeos pro tempo t e diz se o quadro do corte atual já está pronto pra desenhar. */
  private syncVideos(t: number, playing: boolean): boolean {
    const { recipe, clips } = this.get();
    const i = slotAt(recipe, t);
    const slot = recipe.slots[i];
    const active = slot?.clipId ? deckKey(slot.clipId, i) : '';
    // os próximos cortes já ficam parados no primeiro quadro deles
    const waiting = new Set<string>();
    for (let j = i + 1; j <= i + DECKS - 1 && j < recipe.slots.length; j++) {
      const next = recipe.slots[j];
      const clip = next.clipId && clips.find((c) => c.id === next.clipId);
      if (!clip) continue;
      const key = deckKey(clip.id, j);
      if (key === active) continue;
      waiting.add(key);
      const nv = this.videos.get(key);
      if (!nv || nv.readyState < 1) continue;
      if (!nv.paused) nv.pause();
      const at = sourceTime(next, clip, 0).src;
      if (!nv.seeking && Math.abs(nv.currentTime - at) > 0.04) nv.currentTime = at;
    }
    this.videos.forEach((v, key) => { if (key !== active && !waiting.has(key) && !v.paused) v.pause(); });
    if (!slot || !active) return true;
    const clip = clips.find((c) => c.id === slot.clipId);
    const v = this.videos.get(active);
    if (!clip || !v) return true;
    const { src, rate } = sourceTime(slot, clip, t - slot.start);
    const drift = src - v.currentTime;
    if (Math.abs(drift) > 0.25 || (!playing && Math.abs(drift) > 0.02)) {
      if (!v.seeking) v.currentTime = src;
      v.playbackRate = rate;
    } else {
      // corrige pequenos atrasos sem pular: acelera ou freia um pouco o vídeo
      v.playbackRate = clamp(rate * (1 + clamp(drift * 3, -0.35, 0.35)), 0.0625, 8);
    }
    if (playing && v.paused) v.play().catch(() => {});
    if (!playing && !v.paused) v.pause();
    return v.readyState >= 2 && !v.seeking && Math.abs(src - v.currentTime) < (playing ? 0.22 : 0.06);
  }

  draw(t: number) {
    const { recipe, clips, previewOverlay } = this.get();
    const { ctx } = this;
    const W = this.canvas.width, H = this.canvas.height, k = Math.min(W, H) / 540;
    ctx.save();
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    const i = slotAt(recipe, t);
    const slot = recipe.slots[i];
    if (!slot) { ctx.restore(); return; }
    const prev = recipe.slots[i - 1];
    const dur = slot.end - slot.start;
    const local = t - slot.start;
    const p = clamp(local / dur, 0, 1);
    const I = slot.intensity;
    const clip = clips.find((c) => c.id === slot.clipId);
    const v = clip && this.videos.get(deckKey(clip.id, i));
    // tocando: se o vídeo do corte ainda está pulando pro ponto certo, segura o quadro anterior
    // em vez de mostrar uma imagem velha ou uma tela preta
    if (this.playing && v && clip && (v.seeking || v.readyState < 2 || Math.abs(v.currentTime - sourceTime(slot, clip, local).src) > 0.3)) {
      ctx.restore();
      return;
    }

    // filtro: cor + desfoques de entrada/saída
    let blur = 0;
    if (slot.effect === 'blur_in' && p < 0.3) blur = 14 * I * (1 - p / 0.3);
    if (slot.transitionOut === 'blur' && p > 0.85) blur = Math.max(blur, 16 * ((p - 0.85) / 0.15));
    if (prev?.transitionOut === 'blur' && p < 0.12) blur = Math.max(blur, 16 * (1 - p / 0.12));
    ctx.filter = [GRADE[recipe.colorGrade], blur > 0.3 ? `blur(${(blur * k).toFixed(1)}px)` : ''].join(' ').trim() || 'none';

    if (v && clip && v.readyState >= 2) {
      let scale = 1, dx = 0, dy = 0, rot = 0, flip = 1;
      if (slot.effect === 'zoom_in') scale = 1 + 0.18 * I * ease(p);
      if (slot.effect === 'zoom_out') scale = 1 + 0.18 * I * (1 - ease(p));
      if (slot.effect === 'speed_ramp') scale = 1 + 0.06 * I * Math.sin(p * Math.PI);
      if (slot.effect === 'shake') {
        const a = 14 * I * k * (1 - p * 0.5);
        dx = Math.sin(t * 53) * a; dy = Math.cos(t * 41) * a; scale = 1.06;
      }
      if (slot.effect === 'beat_pulse') {
        // "soco" de zoom em cada batida dentro do corte
        let last = -1;
        for (const b of recipe.beats) { if (b <= t && b >= slot.start - 0.01) last = b; if (b > t) break; }
        const since = last < 0 ? 9 : t - last;
        scale = 1.04 + 0.14 * I * Math.exp(-since * 9);
      }
      if (slot.effect === 'mirror') flip = -1;
      if (slot.effect === 'spin_in') {
        const q = ease(clamp(p / 0.35, 0, 1));
        rot = (1 - q) * 0.4 * I;
        scale = 1 + 0.35 * I * (1 - q) + 0.05;
      }
      // enquadramento: zoom extra e posição da cena dentro do quadro
      const fr = slot.frame ?? { x: 0, y: 0, zoom: 1 };
      const s = Math.max(W / clip.width, H / clip.height) * fr.zoom;
      const dw = clip.width * s, dh = clip.height * s;
      const panX = (-fr.x * Math.max(0, dw - W)) / 2, panY = (-fr.y * Math.max(0, dh - H)) / 2;
      ctx.save();
      ctx.translate(W / 2 + dx + panX, H / 2 + dy + panY);
      if (rot) ctx.rotate(rot);
      ctx.scale(scale * flip, scale);
      ctx.drawImage(v, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
      // câmera lenta suave: mistura o quadro atual com o anterior, como o "frame blending" do CapCut
      const inst = sourceTime(slot, clip, local).instRate;
      if (slot.smooth && inst < 0.95) this.blend(slot.id, t, Math.min(0.6, 0.75 - inst * 0.5));
      else this.blendKey = '';
    } else {
      ctx.filter = 'none';
      ctx.fillStyle = '#18181B';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#71717A';
      ctx.font = `600 ${Math.round(22 * k)}px Sora, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(slot.clipId ? 'Carregando clipe…' : 'Arraste um clipe pra cá', W / 2, H / 2);
      ctx.textAlign = 'start';
    }
    ctx.filter = 'none';

    // efeitos de pós sobre o quadro
    const glitchNow = slot.effect === 'glitch' || (slot.transitionOut === 'glitch' && p > 0.85) || (prev?.transitionOut === 'glitch' && p < 0.1);
    if (slot.effect === 'rgb_split' || glitchNow) {
      this.tmp.width = W; this.tmp.height = H;
      const tctx = this.tmp.getContext('2d')!;
      tctx.drawImage(this.canvas, 0, 0);
      const off = (slot.effect === 'rgb_split' ? 6 : 10) * I * k * (glitchNow ? 1 + Math.sin(t * 70) : 1);
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.globalAlpha = 0.45;
      ctx.filter = 'hue-rotate(110deg) saturate(2)';
      ctx.drawImage(this.tmp, off, 0);
      ctx.filter = 'hue-rotate(-110deg) saturate(2)';
      ctx.drawImage(this.tmp, -off, 0);
      ctx.restore();
      if (glitchNow) {
        let seed = Math.floor(t * 20) * 9301 + 49297;
        const r = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
        for (let n = 0; n < 6; n++) {
          const y = r() * H, hh = (8 + r() * 50) * k, sx = (r() - 0.5) * 60 * k * I;
          ctx.drawImage(this.tmp, 0, y, W, hh, sx, y, W, hh);
        }
      }
    }

    // overlays da faixa (blocos que podem cobrir vários cortes)
    for (const item of recipe.overlays ?? []) {
      if (t < item.start || t >= item.end) continue;
      overlayById(item.overlayId)?.draw(ctx, W, H, t, item.opacity);
    }
    // prévia ao passar o mouse na biblioteca
    if (previewOverlay && !this.playing) overlayById(previewOverlay.id)?.draw(ctx, W, H, t, 0.85);

    // texto
    if (slot.text?.content) {
      const txt = slot.text;
      let shown = txt.content, alpha = 1, sc = 1;
      if (txt.anim === 'pop') { const q = clamp(local / 0.18, 0, 1); sc = 0.6 + 0.4 * ease(q) + 0.08 * Math.sin(q * Math.PI); }
      if (txt.anim === 'fade') alpha = clamp(local / 0.25, 0, 1) * clamp((dur - local) / 0.2, 0, 1);
      if (txt.anim === 'type') shown = txt.content.slice(0, Math.ceil(txt.content.length * clamp(local / (dur * 0.6), 0, 1)));
      const size = txt.size ? txt.size * H : 46 * k;
      const lines = shown.split('\n');
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(W / 2, H * (txt.y ?? 0.72));
      ctx.scale(sc, sc);
      ctx.font = `800 ${Math.round(size)}px Sora, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = size * 0.17;
      ctx.strokeStyle = 'rgba(0,0,0,0.85)';
      ctx.lineJoin = 'round';
      ctx.fillStyle = txt.color ?? '#fff';
      lines.forEach((ln, n) => {
        const y = (n - (lines.length - 1) / 2) * size * 1.2;
        ctx.strokeText(ln, 0, y);
        ctx.fillText(ln, 0, y);
      });
      ctx.restore();
    }

    // transições de flash
    let flash = 0, flashColor = '#fff';
    if (slot.transitionOut.startsWith('flash') && p > 0.88) { flash = (p - 0.88) / 0.12; flashColor = slot.transitionOut === 'flash_black' ? '#000' : '#fff'; }
    if (prev?.transitionOut.startsWith('flash') && local < 0.12) { flash = 1 - local / 0.12; flashColor = prev.transitionOut === 'flash_black' ? '#000' : '#fff'; }
    if (flash > 0) { ctx.globalAlpha = clamp(flash, 0, 1); ctx.fillStyle = flashColor; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1; }
    ctx.restore();
  }

  /**
   * Mistura o quadro atual com o que já estava na tela. Na câmera lenta o vídeo repete quadros;
   * com a mistura, a troca de um quadro pro outro fica gradual em vez de dar tranco.
   */
  private blend(key: string, t: number, amount: number) {
    const W = this.canvas.width, H = this.canvas.height;
    const prev = this.blendA;
    if (prev.width !== W || prev.height !== H) { prev.width = W; prev.height = H; this.blendKey = ''; }
    const continuous = key === this.blendKey && t >= this.blendT && t - this.blendT < 0.15;
    if (continuous) {
      this.ctx.save();
      this.ctx.filter = 'none';
      this.ctx.globalAlpha = amount;
      this.ctx.drawImage(prev, 0, 0);
      this.ctx.restore();
    }
    const pctx = prev.getContext('2d')!;
    pctx.clearRect(0, 0, W, H);
    pctx.drawImage(this.canvas, 0, 0);
    this.blendKey = key;
    this.blendT = t;
  }

  destroy() {
    this.stop();
    this.videos.forEach((v) => (v.src = ''));
    this.videos.clear();
  }
}

/** Exporta em tempo real: toca o edit num canvas escondido e grava com MediaRecorder. */
export type Quality = '720p' | '1080p' | '2K' | '4K';
export const QUALITY_SHORT: Record<Quality, number> = { '720p': 720, '1080p': 1080, '2K': 1440, '4K': 2160 };

export async function exportVideo(
  snap: Snapshot,
  quality: Quality,
  onProgress: (p: number) => void,
  signal: { cancelled: boolean },
): Promise<{ blob: Blob; ext: string }> {
  const canvas = document.createElement('canvas');
  const size = frameSize(snap.recipe.aspect, QUALITY_SHORT[quality]);
  canvas.width = size.w;
  canvas.height = size.h;
  const eng = new Engine(canvas, () => snap);
  eng.sync();
  await eng.waitReady();
  const stream = canvas.captureStream(30);
  let ac: AudioContext | undefined;
  if (eng.audioEl) {
    ac = new AudioContext();
    const src = ac.createMediaElementSource(eng.audioEl);
    const dest = ac.createMediaStreamDestination();
    src.connect(dest);
    dest.stream.getAudioTracks().forEach((tr) => stream.addTrack(tr));
  }
  const types = ['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  const mimeType = types.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
  const rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: { '720p': 6_000_000, '1080p': 12_000_000, '2K': 20_000_000, '4K': 40_000_000 }[quality] });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const done = new Promise<void>((resolve) => (rec.onstop = () => resolve()));
  eng.drawStill(0);
  await new Promise((r) => setTimeout(r, 300));
  rec.start(250);
  eng.onHold = (h) => { try { h ? rec.pause() : rec.resume(); } catch { /* gravação já parou */ } };
  eng.onTime = (t) => { onProgress(t / eng.duration); if (signal.cancelled) eng.stop(), rec.stop(); };
  eng.onEnd = () => setTimeout(() => rec.stop(), 150);
  eng.play(0);
  await done;
  eng.destroy();
  ac?.close();
  if (signal.cancelled) throw new Error('cancelado');
  const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';
  return { blob: new Blob(chunks, { type: mimeType || 'video/webm' }), ext };
}
