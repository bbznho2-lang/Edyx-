import { frameSize, type Layer, type AudioSource, type CamKey, type Clip, type ColorGrade, type EffectId, type Key, type Recipe, type Slot, type TextItem, type TransitionId } from '../types';
import { overlayById } from './overlays';
import { curveAt } from './speed';
import { hooks, mkCanvas } from './canvas';
import { Interp } from './interp';
import { renderTrack, soundIsPlain, soundOf } from './sound';
import { keyValues } from './userKeys';
import { DIR, NEEDS_SNAP, TRANS_DUR, clamp, easeIn, easeInOut, easeOut } from './fx';
import { OVERLAP, drawOverlap, drawPixelTr } from './trx';

/** pêndulo (amortecido) e quique (passa e volta) */
const elastic = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : Math.pow(2, -10 * x) * Math.sin(((x * 10 - 0.75) * 2 * Math.PI) / 3) + 1);
const back = (x: number) => 1 + 2.7 * Math.pow(x - 1, 3) + 1.7 * Math.pow(x - 1, 2);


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
  // instante do original medido em cada quadro da referência: vale exatamente ele (slowed, rampas, congelado)
  const ks = slot.keysOn !== false ? slot.keys : undefined;
  if (ks && ks.length > 1 && ks[0].s !== undefined) {
    const k = keyAt(ks, local);
    const i = Math.max(0, Math.min(ks.length - 2, ks.findIndex((x) => x.t > local) - 1));
    const a = ks[i], b = ks[i + 1];
    const inst = b.t > a.t ? Math.max(0, (b.s! - a.s!) / (b.t - a.t)) : 1;
    // antes do 1º e depois do último quadro medido: segue a velocidade da ponta
    let src = k.s!;
    if (local < ks[0].t) src = ks[0].s! - (ks[0].t - local) * inst;
    else if (local > ks[ks.length - 1].t) src = ks[ks.length - 1].s! + (local - ks[ks.length - 1].t) * inst;
    const total = ks[ks.length - 1].t > ks[0].t ? (ks[ks.length - 1].s! - ks[0].s!) / (ks[ks.length - 1].t - ks[0].t) : 1;
    const limit = clip.duration - 0.05;
    return { src: clamp(src, 0, limit), rate: clamp(inst || 0.0625, 0.0625, 4), slowmo: total < 0.98, rateValue: total, avail: limit - slot.clipOffset, instRate: clamp(inst, 0.0625, 4) };
  }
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
 * 4 "decks" (4 <video>) servem o edit todo, de qualquer episódio. O corte i usa o deck i % 4, e os três
 * cortes seguintes ficam esperando já carregados e parados no quadro certo. Assim, na hora do corte a imagem
 * troca na hora, sem esperar o vídeo pular de um ponto do episódio pro outro. Com poucos players fixos,
 * muitos episódios não pesam no navegador.
 */
const DECKS = 4;

export const slotAt = (r: Recipe, t: number) => {
  const i = r.slots.findIndex((s) => t >= s.start && t < s.end);
  return i < 0 ? r.slots.length - 1 : i;
};

type Snapshot = { recipe: Recipe; clips: Clip[]; audio: AudioSource; referenceUrl?: string; previewOverlay?: { id: string } };

export class Engine {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  private tmp = mkCanvas();
  // câmera lenta suave: guarda o quadro anterior pra misturar com o atual (frame blending)
  private blendA = mkCanvas();
  private blendKey = '';
  private blendT = -1;
  private decks: HTMLVideoElement[] = [];
  /** export quadro a quadro: o quadro do corte atual, já no tempo certo (o engine não usa <video>) */
  frameOverride?: CanvasImageSource;
  /** quando cada deck começou a buscar o quadro (pra destravar busca presa) */
  private seekAt = new WeakMap<HTMLVideoElement, { t: number; to: number }>();
  private holdSince = 0;
  // último quadro do corte que sai (transições de duas imagens: empurrar, dissolver)
  private snap = mkCanvas();
  /** última imagem desenhada (sem letra): fica na tela enquanto o próximo quadro carrega */
  private lastGood = mkCanvas();
  private hasGood = false;
  private snapKey = '';
  // travadinha: quadro segurado
  private stutter = mkCanvas();
  private stutterKey = '';
  /** Interpolação por movimento (WebGL2). null se o navegador não tiver: aí mistura os quadros. */
  private interp?: Interp | null;
  interpolator() {
    if (this.interp === undefined) { try { this.interp = new Interp(); } catch { this.interp = null; } }
    return this.interp;
  }
  /** Últimos dois quadros de cada deck, com o tempo de cada um (pra câmera lenta suave). */
  private tracks = new WeakMap<HTMLVideoElement, { a: HTMLCanvasElement; b: HTMLCanvasElement; ta: number; tb: number; n: number; on: boolean; want: boolean }>();
  /** Liga (ou desliga) a captura de quadros de um deck. Usa requestVideoFrameCallback: avisa a cada quadro novo do vídeo. */
  private track(v: HTMLVideoElement, want: boolean) {
    let tr = this.tracks.get(v);
    if (!want) { if (tr) tr.want = false; return undefined; }
    if (!('requestVideoFrameCallback' in v)) return undefined;
    if (!tr) {
      tr = { a: mkCanvas(), b: mkCanvas(), ta: -1, tb: -1, n: 0, on: false, want: true };
      this.tracks.set(v, tr);
    }
    tr.want = true;
    if (!tr.on) {
      tr.on = true;
      tr.n = 0;
      const t2 = tr;
      const cb = (_now: number, meta: { mediaTime: number }) => {
        if (!t2.want) { t2.on = false; return; }
        const k = Math.min(1, 1920 / Math.max(v.videoWidth, v.videoHeight));
        const w = Math.round(v.videoWidth * k), h = Math.round(v.videoHeight * k);
        const old = t2.a; t2.a = t2.b; t2.b = old; // o mais novo vira o anterior
        if (t2.b.width !== w || t2.b.height !== h) { t2.b.width = w; t2.b.height = h; }
        t2.b.getContext('2d')!.drawImage(v, 0, 0, w, h);
        t2.ta = t2.tb; t2.tb = meta.mediaTime; t2.n++;
        (v as any).requestVideoFrameCallback(cb);
      };
      (v as any).requestVideoFrameCallback(cb);
    }
    return tr;
  }
  private chans = [mkCanvas(), mkCanvas(), mkCanvas()];
  audioEl?: HTMLAudioElement;
  /**
   * No export a música toca pelo Web Audio (relógio exato, começa na hora). Com o <audio> do preview, voltar a
   * tocar depois de uma espera demora alguns décimos e o vídeo exportado saía mais curto que o edit.
   */
  webAudio?: { ctx: AudioContext; buffer: AudioBuffer; dest: AudioNode; baked?: boolean };
  /** o export cuida do som sozinho (o sync não troca) */
  fixedAudio = false;
  /** o <audio> não tocou esse arquivo: sempre pelo Web Audio */
  private forceWA = false;
  /** trilha com ajustes (fade, slowed, reverb…) sendo montada/pronta */
  private fxKey = '';
  private fxCtx?: AudioContext;
  private wantFx = false;
  private waSrc?: AudioBufferSourceNode;
  private waStartedAt = 0;
  private startAudio(at: number) {
    if (this.webAudio) {
      this.stopAudio();
      const { ctx, buffer, dest } = this.webAudio;
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const gain = ctx.createGain();
      gain.gain.value = this.webAudio.baked ? 1 : clamp(this.get().recipe.volume ?? 1, 0, 2);
      src.connect(gain).connect(dest);
      src.start(ctx.currentTime, Math.min(at, buffer.duration));
      this.waSrc = src;
      this.waStartedAt = ctx.currentTime;
      return;
    }
    if (this.wantFx) return; // a trilha ajustada ainda está sendo montada: começa quando ficar pronta
    if (this.audioEl) { this.audioEl.volume = clamp(this.get().recipe.volume ?? 1, 0, 1); this.audioEl.currentTime = at;
      // o <audio> não tocou (navegador recusou, formato): toca pelo Web Audio em vez de ficar sem som
      const el = this.audioEl, key = this.audioKey;
      el.play().catch((e: Error) => { if (e?.name !== 'AbortError' && el === this.audioEl) void this.audioFallback(el.src, key); });
    }
  }
  private async audioFallback(_url: string, key: string) {
    if (key !== this.audioKey) return;
    this.forceWA = true;
    this.audioEl = undefined;
    this.syncSound();
  }
  /**
   * Trilha com ajustes (volume > 100%, fade, slowed, reverb, início) ou que o <audio> não abre: monta o som do edit
   * inteiro (renderTrack, o mesmo do export) e toca pelo Web Audio. Sem ajuste: volta pro <audio>.
   */
  private syncSound() {
    if (this.fixedAudio) return;
    const { recipe } = this.get();
    const url = this.audioKey;
    const need = !!url && (this.forceWA || !soundIsPlain(recipe));
    if (!need) {
      if (this.wantFx || this.webAudio?.baked) {
        const t = this.now(), was = this.playing;
        this.stopAudio(); this.webAudio = undefined; this.wantFx = false; this.fxKey = '';
        if (was) this.startAudio(t);
      }
      return;
    }
    const dur = this.duration;
    const key = url + '|' + dur.toFixed(3) + '|' + JSON.stringify(soundOf(recipe));
    if (key === this.fxKey) return;
    this.fxKey = key;
    this.wantFx = !this.webAudio?.baked; // enquanto monta a 1ª vez, fica mudo (não toca o som sem ajuste)
    void renderTrack(url, dur, recipe).then((buffer) => {
      if (key !== this.fxKey) return;
      if (!buffer) { this.wantFx = false; return; }
      if (!this.fxCtx) {
        const AC: typeof AudioContext = (window as any).AudioContext || (window as any).webkitAudioContext;
        const ctx = new AC();
        // iPhone: o som só sai depois de um toque na tela
        document.addEventListener('pointerdown', () => { void ctx.resume(); }, { passive: true });
        this.fxCtx = ctx;
      }
      const t = this.now(), was = this.playing;
      this.stopAudio();
      this.webAudio = { ctx: this.fxCtx, buffer, dest: this.fxCtx.destination, baked: true };
      this.wantFx = false;
      if (was && !this.holding) { this.startAt = t; this.t0 = performance.now(); this.startAudio(t); }
    });
  }
  private stopAudio() {
    if (this.waSrc) { try { this.waSrc.stop(); } catch { /* já parou */ } this.waSrc.disconnect(); this.waSrc = undefined; }
    this.audioEl?.pause();
  }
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
    while (this.decks.length < DECKS) {
      const v = document.createElement('video');
      v.muted = true; v.playsInline = true; v.preload = 'auto';
      v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
      v.style.cssText = 'width:2px;height:2px';
      v.dataset.keep = '1';
      hooks.holder().appendChild(v); // celular só decodifica direito vídeo que está na página
      v.addEventListener('loadeddata', () => !this.playing && this.drawStill(this.lastT));
      this.decks.push(v);
    }
    // deck com um vídeo que saiu do projeto: esvazia
    for (const v of this.decks) if (v.dataset.url && !clips.find((c) => hooks.playUrl(c) === v.dataset.url)) { v.removeAttribute('src'); v.dataset.url = ''; v.load(); }
    const url = audio.kind === 'reference' ? referenceUrl : audio.kind === 'file' ? audio.url : undefined;
    const key = url ?? '';
    if (key !== this.audioKey) {
      this.audioEl?.pause();
      this.audioEl = url ? Object.assign(new Audio(url), { preload: 'auto' }) : undefined;
      this.audioKey = key;
      // o navegador não toca o som desse arquivo no <audio> (alguns MP4 de celular/TikTok): decodifica e toca pelo
      // Web Audio, igual no export
      if (this.audioEl && url) {
        this.audioEl.addEventListener('error', () => { void this.audioFallback(url, key); }, { once: true });
      }
      if (!this.fixedAudio) { this.stopAudio(); if (this.webAudio?.baked) this.webAudio = undefined; this.fxKey = ''; this.forceWA = false; }
    }
    this.syncSound();
  }

  /** O deck do corte i, já com o vídeo certo carregado. */
  private deck(i: number, clip: Clip) {
    const v = this.decks[i % DECKS];
    // cópia leve pra editar (proxy) quando pronta: pular entre cortes fica instantâneo
    const url = hooks.playUrl(clip);
    if (v.dataset.url !== url) { v.dataset.url = url; v.src = url; }
    return v;
  }

  /** Pede o quadro `to`; se a busca travar (acontece com muitos vídeos abertos), pede de novo ou recarrega. */
  private seekTo(v: HTMLVideoElement, to: number) {
    const now = performance.now();
    const s = this.seekAt.get(v);
    if (v.seeking && s && Math.abs(s.to - to) < 0.04) {
      // busca lenta é normal em vídeo pesado: só recarrega se ficar presa de verdade
      if (now - s.t > 10000) { const url = v.dataset.url ?? ''; v.src = url; this.seekAt.set(v, { t: now, to }); }
      return;
    }
    if (v.readyState < 1) return;
    v.currentTime = to;
    this.seekAt.set(v, { t: now, to });
  }

  waitReady(): Promise<void> {
    const { recipe, clips } = this.get();
    const vs: HTMLVideoElement[] = [];
    for (let i = 0; i < Math.min(DECKS, recipe.slots.length); i++) {
      const clip = clips.find((c) => c.id === recipe.slots[i].clipId);
      if (clip) vs.push(this.deck(i, clip));
    }
    return Promise.all(vs.map((v) => (v.readyState >= 2 ? null : new Promise((r) => { v.addEventListener('loadeddata', r, { once: true }); setTimeout(r, 8000); })))).then(() => undefined);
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
  /**
   * Segurar o relógio quando o quadro atrasa: só na gravação (export em tempo real). No player, parar e voltar a
   * música a cada atraso repetia pedacinhos do som (o <audio> já tinha tocado um pouco e voltava pra trás);
   * lá a música segue e a imagem mostra o último quadro bom até o vídeo alcançar.
   */
  holdForFrames = false;
  onHold?: (holding: boolean) => void;

  /** último tempo lido do <audio> e quando ele mudou: o currentTime anda aos pulos (15–250 ms, Safari mais) */
  private aT = -1;
  private aAt = 0;
  private lastNow = 0;
  private now() {
    if (this.holding || this.resuming) return this.startAt;
    if (this.waSrc && this.webAudio) return this.startAt + (this.webAudio.ctx.currentTime - this.waStartedAt);
    if (this.audioEl && !this.audioEl.paused) {
      // relógio = música, liso entre as atualizações dela (sem isso a imagem tremia e o vídeo era corrigido à toa)
      const el = this.audioEl, p = performance.now();
      if (el.currentTime !== this.aT) { this.aT = el.currentTime; this.aAt = p; }
      let t = this.aT + Math.min(0.3, (p - this.aAt) / 1000) * (el.playbackRate || 1);
      if (t < this.lastNow && this.lastNow - t < 0.05) t = this.lastNow; // nunca anda pra trás por arredondamento
      this.lastNow = t;
      return t;
    }
    return this.startAt + (performance.now() - this.t0) / 1000;
  }

  play(from: number) {
    this.sync();
    if (from >= this.duration - 0.05) from = 0;
    this.aT = -1; this.lastNow = 0;
    this.playing = true;
    this.holding = false;
    this.resuming = false;
    this.startAt = from;
    this.t0 = performance.now();
    this.startAudio(from);
    const loop = () => {
      if (!this.playing) return;
      const t = this.now();
      if (this.audioEl) { const vol = clamp(this.get().recipe.volume ?? 1, 0, 1); if (this.audioEl.volume !== vol) this.audioEl.volume = vol; }
      if (t >= this.duration) { this.stop(); this.lastT = this.duration; this.onTime?.(this.duration); this.onEnd?.(); return; }
      if (this.resuming) { this.raf = requestAnimationFrame(loop); return; }
      // segurando há muito tempo (vídeo com defeito): segue mesmo assim pra não travar o edit
      const ready = this.syncVideos(t, !this.holding) || !this.holdForFrames || (this.holding && performance.now() - this.holdSince > 3000);
      if (!ready) {
        if (!this.holding) {
          this.holding = true;
          this.holdSince = performance.now();
          this.startAt = t;
          this.stopAudio();
          this.onHold?.(true);
        }
        this.raf = requestAnimationFrame(loop);
        return;
      }
      if (this.holding) {
        this.holding = false;
        let done = false;
        const go = () => { if (done) return; done = true; this.resuming = false; this.t0 = performance.now(); this.onHold?.(false); };
        if (this.webAudio) {
          this.startAudio(this.startAt); // começa na hora: grava e toca juntos
          go();
        } else if (this.audioEl) {
          this.resuming = true;
          this.audioEl.currentTime = this.startAt;
          this.audioEl.play().then(go, go);
          setTimeout(go, 500); // se a música demorar pra voltar, segue no relógio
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
    this.stopAudio();
    this.decks.forEach((v) => v.pause());
  }

  /** Quadro parado (ao arrastar a agulha ou editar). */
  drawStill(t: number) {
    this.sync();
    this.lastT = t;
    const { recipe, clips } = this.get();
    const i = slotAt(recipe, t);
    const slot = recipe.slots[i];
    const clip = slot && clips.find((c) => c.id === slot.clipId);
    const v = clip && this.deck(i, clip);
    // parado no meio de um "empurrar" ou "dissolver": prepara o último quadro do corte anterior
    const ps = recipe.slots[i - 1];
    if (slot && ps && NEEDS_SNAP.has(ps.transitionOut) && t - slot.start < TRANS_DUR[ps.transitionOut].in && this.snapKey !== ps.id) {
      const pc = clips.find((c) => c.id === ps.clipId);
      if (pc) {
        const pv = this.deck(i - 1, pc);
        const at = sourceTime(ps, pc, ps.end - ps.start - 0.02).src;
        const after = () => { if (this.playing) return; this.draw(ps.end - 0.02); this.draw(this.lastT); };
        if (Math.abs(pv.currentTime - at) > 0.02 || pv.readyState < 2) { pv.addEventListener('seeked', after, { once: true }); this.seekTo(pv, at); }
        else after();
      }
    }
    if (slot && clip && v) {
      const { src } = sourceTime(slot, clip, t - slot.start);
      if (Math.abs(v.currentTime - src) > 0.02) {
        v.addEventListener('seeked', () => !this.playing && this.draw(this.lastT), { once: true });
        this.seekTo(v, src);
      }
    }
    this.draw(t);
  }

  /** Prepara os vídeos pro tempo t e diz se o quadro do corte atual já está pronto pra desenhar. */
  private syncVideos(t: number, playing: boolean): boolean {
    const { recipe, clips } = this.get();
    const i = slotAt(recipe, t);
    const slot = recipe.slots[i];
    // os próximos cortes já ficam carregados e parados no primeiro quadro deles
    // (enquanto o corte atual ainda busca o quadro dele, ele tem prioridade)
    const cur = slot && clips.find((c) => c.id === slot.clipId);
    const curBusy = !!cur && this.deck(i, cur).seeking;
    for (let j = i + 1; !curBusy && j <= i + DECKS - 1 && j < recipe.slots.length; j++) {
      const next = recipe.slots[j];
      const clip = next.clipId && clips.find((c) => c.id === next.clipId);
      if (!clip) continue;
      const nv = this.deck(j, clip);
      if (!nv.paused) nv.pause();
      const at = sourceTime(next, clip, 0).src;
      if (Math.abs(nv.currentTime - at) > 0.04 || nv.seeking) this.seekTo(nv, at);
    }
    if (!slot) return true;
    const clip = clips.find((c) => c.id === slot.clipId);
    if (!clip) { this.decks[i % DECKS]?.pause(); return true; }
    const v = this.deck(i, clip);
    const { src, rate } = sourceTime(slot, clip, t - slot.start);
    const drift = src - v.currentTime;
    const setRate = (r: number) => { if (Math.abs(v.playbackRate - r) > 0.01 * r) v.playbackRate = r; };
    if (Math.abs(drift) > 0.25 || (!playing && Math.abs(drift) > 0.02) || v.seeking) {
      this.seekTo(v, src);
      setRate(rate);
    } else if (Math.abs(drift) > 0.045) {
      // atraso de mais de 1 quadro: acelera ou freia um pouco (em degraus de 5%, sem mexer a cada quadro)
      setRate(clamp(rate * (1 + Math.round(clamp(drift * 3, -0.35, 0.35) * 20) / 20), 0.0625, 8));
    } else if (Math.abs(drift) < 0.015) setRate(rate); // alcançou: volta pra velocidade certa
    if (playing && v.paused) v.play().catch(() => {});
    if (!playing && !v.paused) v.pause();
    return v.readyState >= 2 && !v.seeking && Math.abs(src - v.currentTime) < (playing ? 0.22 : 0.06);
  }

  draw(t: number) {
    const { recipe, clips, previewOverlay } = this.get();
    const { ctx } = this;
    const W = this.canvas.width, H = this.canvas.height, k = Math.min(W, H) / 540;
    const i = slotAt(recipe, t);
    const slot = recipe.slots[i];
    if (!slot) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); return; }
    const prev = recipe.slots[i - 1];
    const next = recipe.slots[i + 1];
    const dur = slot.end - slot.start;
    const local = t - slot.start;
    const p = clamp(local / dur, 0, 1);
    const I = slot.intensity;
    const clip = clips.find((c) => c.id === slot.clipId);
    // export quadro a quadro: o quadro do vídeo vem pronto de fora (frameOverride), sem <video>
    const ov = this.frameOverride;
    const v = ov ? undefined : clip && this.deck(i, clip);
    // tocando: se o vídeo do corte ainda está pulando pro ponto certo, segura o quadro que já está na tela
    if (this.playing && v && clip && (v.seeking || v.readyState < 2 || Math.abs(v.currentTime - sourceTime(slot, clip, local).src) > 0.3)) return;
    ctx.save();
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);

    // transição: um pedaço no fim deste corte (saída) e um no começo (entrada, vindo do corte anterior)
    const outT: TransitionId = next ? slot.transitionOut : 'cut';
    const inT: TransitionId = prev ? prev.transitionOut : 'cut';
    // transição mais forte também dura um pouco mais (raiz da força: 2x = 41% mais longa)
    // duração medida na referência (flash de 1 quadro = 1 quadro) vale mais que a padrão
    const outD = Math.min(slot.trDur ? slot.trDur.out : (TRANS_DUR[outT]?.out ?? 0) * Math.sqrt(slot.trStrength ?? 1), dur * 0.45);
    const inD = Math.min(prev?.trDur ? prev.trDur.in : (TRANS_DUR[inT]?.in ?? 0) * Math.sqrt(prev?.trStrength ?? 1), dur * 0.45);
    const outP = outD > 0 && local > dur - outD ? (local - (dur - outD)) / outD : -1; // 0 → 1 até o corte
    const inP = inD > 0 && local < inD ? local / inD : -1; // 0 → 1 depois do corte

    // batida mais recente dentro do corte (efeitos no ritmo)
    let lastBeat = -1;
    for (const b of recipe.beats) { if (b <= t && b >= slot.start - 0.01) lastBeat = b; if (b > t) break; }
    const sinceBeat = lastBeat < 0 ? 9 : t - lastBeat;

    let scale = 1, dx = 0, dy = 0, rot = 0, flip = 1, blur = 0, tile = false, sx = 1, sy = 1, invert = false;
    // movimento de câmera copiado da referência (corte não achado: a cena anda, aproxima e gira no ritmo dela)
    let camZ = 1;
    if (slot.cam && slot.cam.length > 1 && slot.camOn === true && !(slot.keys && slot.keys.length > 1 && slot.keysOn !== false)) {
      const c = camAt(slot.cam, local);
      dx += c.x * W; dy += c.y * H; scale *= c.z; rot += c.r; tile = true; camZ = c.z;
    }
    // keyframes da pessoa (losangos): zoom, posição, giro e opacidade andando suave entre os pontos
    const uk = slot.kf && slot.kf.length ? keyValues(slot.kf, local) : null;
    if (uk) { scale *= uk.zoom; dx += (uk.x * W) / 2; dy += (uk.y * H) / 2; rot += (uk.rot * Math.PI) / 180; }
    const ukA = uk ? clamp(uk.opacity, 0, 1) : 1;
    let bright = 1, contrast = 1, sat = 1, zblur = 0;
    let mblur: [number, number] | null = null;
    // borrão de movimento medido na referência (a pessoa passando rápido, toda arrastada)
    if (slot.refBlur && slot.blurOn !== false && !(slot.keysOn !== false && slot.keys && slot.keys.length > 1)) { const a = (slot.refBlur.ang * Math.PI) / 180; mblur = [Math.cos(a) * slot.refBlur.len, Math.sin(a) * slot.refBlur.len]; }
    // pilha de efeitos: o efeito do corte (o corte todo) + os da lista do corte, cada um no seu trecho e com sua força
    const layers: { id: EffectId; I: number; p: number; local: number }[] = [];
    if (slot.effect !== 'none') layers.push({ id: slot.effect, I, p, local });
    for (const f of slot.fx ?? []) {
      const a = f.start, b = Math.max(f.start + 0.02, f.end);
      if (local >= a && local < b) layers.push({ id: f.effect, I: f.intensity, p: (local - a) / (b - a), local: local - a });
    }
    for (const L of layers) {
      const { I, p, local } = L;
      switch (L.id) {
        case 'zoom_in': scale *= 1 + 0.1 * I * easeInOut(p); break;
        case 'zoom_out': scale *= 1 + 0.1 * I * (1 - easeInOut(p)); break;
        case 'zoom_slow': scale *= 1 + 0.06 * I * p; break;
        case 'zoom_punch': scale *= 1 + 0.14 * I * Math.exp(-local * 9); break;
        case 'speed_ramp': scale *= 1 + 0.04 * I * Math.sin(p * Math.PI); break;
        case 'beat_pulse': scale *= 1.02 + 0.08 * I * Math.exp(-sinceBeat * 9); break;
        case 'radial_blur': zblur = Math.max(zblur, 0.8 * I * Math.exp(-local * 7)); scale *= 1 + 0.05 * I * Math.exp(-local * 5); break;
        case 'shake': {
          const a = 7 * I * k * (1 - p * 0.5);
          dx += Math.sin(t * 53) * a; dy += Math.cos(t * 41) * a; scale *= 1.04; break;
        }
        case 'shake_soft': {
          const a = 3.5 * I * k;
          dx += (Math.sin(t * 7.1) + 0.6 * Math.sin(t * 13.7)) * a; dy += (Math.cos(t * 6.3) + 0.5 * Math.sin(t * 11.9)) * a;
          rot += 0.004 * I * Math.sin(t * 5.3); scale *= 1.03; break;
        }
        case 'shake_beat': {
          const amp = Math.exp(-sinceBeat * 10);
          dx += Math.sin(t * 61) * 10 * I * k * amp; dy += Math.cos(t * 47) * 10 * I * k * amp;
          rot += 0.012 * I * amp * Math.sin(t * 39); scale *= 1.04; break;
        }
        case 'sway': rot += 0.022 * I * Math.sin(t * 2.4); dx += 6 * k * I * Math.sin(t * 1.7); scale *= 1.05; break;
        case 'strobe': bright *= 1 + 0.7 * I * Math.exp(-sinceBeat * 12); break;
        case 'contrast_pop': contrast *= 1 + 0.35 * I * Math.exp(-sinceBeat * 8); sat *= 1 + 0.4 * I * Math.exp(-sinceBeat * 8); break;
        case 'blur_in': if (p < 0.3) blur = Math.max(blur, 10 * I * (1 - p / 0.3)); break;
        case 'spin_in': {
          const q = easeInOut(clamp(p / 0.35, 0, 1));
          rot += (1 - q) * 0.25 * I; scale *= 1 + 0.2 * I * (1 - q) + 0.03; tile = true; break;
        }
        case 'mirror': flip = -flip; break;
        default: break;
      }
    }
    /** força do efeito `id` agora (0 = não está ativo) */
    const fxI = (id: EffectId) => layers.reduce((m, L) => (L.id === id ? Math.max(m, L.I) : m), 0);
    if (slot.frame?.flip) flip = -flip; // espelhada na referência

    // saída
    if (outP >= 0) {
      const e = easeIn(outP), d = DIR[outT];
      if (d && outT.startsWith('whip')) { dx += d[0] * e * W * 0.5; dy += d[1] * e * H * 0.5; mblur = [d[0] * outP, d[1] * outP]; tile = true; }
      if (outT === 'zoom_thru') { scale *= 1 + 0.5 * e; zblur = Math.max(zblur, outP); }
      if (outT === 'zoom_back') { scale *= 1 - 0.3 * e; zblur = Math.max(zblur, outP * 0.6); tile = true; }
      if (outT === 'spin') { rot += e * 0.5; scale *= 1 + 0.15 * outP; zblur = Math.max(zblur, outP * 0.5); tile = true; }
      if (outT === 'blur') blur = Math.max(blur, 16 * outP);
      if (outT === 'rgb_blur') { mblur = [0.5 * outP, 0]; blur = Math.max(blur, 6 * outP); }
      if (outT === 'blur_dark') { blur = Math.max(blur, 14 * outP); bright *= 1 - 0.8 * outP; }
      if (outT === 'exposure') bright *= 1 + 2.2 * outP * outP;
      if (outT === 'shake') { dx += Math.sin(t * 67) * 6 * k * outP; dy += Math.cos(t * 53) * 6 * k * outP; }
      // catálogo estilo After Effects (a imagem que sai)
      if (d && outT.startsWith('roll')) { dx += d[0] * e * W; dy += d[1] * e * H; mblur = [d[0] * 1.5 * outP, d[1] * 1.5 * outP]; tile = true; }
      if (outT === 'spin_ccw') { rot -= e * 0.5; scale *= 1 + 0.15 * outP; zblur = Math.max(zblur, outP * 0.5); tile = true; }
      if (outT === 'spinzoom_cw' || outT === 'spinzoom_ccw') { rot += (outT === 'spinzoom_cw' ? 1 : -1) * e * Math.PI * 0.5; scale *= Math.exp(1.3 * e); zblur = Math.max(zblur, outP * 0.7); tile = true; }
      if (d && outT.startsWith('stretch')) { const z = 1 + 5 * e; if (d[0]) { sx = z; dx += d[0] * (z - 1) * W / 2; } else { sy = z; dy += d[1] * (z - 1) * H / 2; } tile = true; }
      if (outT === 'flip_x') sx = Math.max(0.02, Math.cos((Math.PI / 2) * Math.min(0.985, e)));
      if (outT === 'flip_y') sy = Math.max(0.02, Math.cos((Math.PI / 2) * Math.min(0.985, e)));
      if (outT === 'tv') { sy = Math.max(0.004, 1 - e); bright *= 1 + 2 * outP * outP; }
      if (outT === 'radial') zblur = Math.max(zblur, 1.4 * outP * outP);
      if (outT === 'invert' && outP > 0.35) invert = true;
    }
    // entrada
    if (inP >= 0) {
      const r = 1 - easeOut(inP), d = DIR[inT];
      if (d && inT.startsWith('whip')) { dx -= d[0] * r * W * 0.5; dy -= d[1] * r * H * 0.5; mblur = [d[0] * (1 - inP), d[1] * (1 - inP)]; tile = true; }
      if (d && inT.startsWith('push')) { dx -= d[0] * r * W; dy -= d[1] * r * H; if (inP < 0.8) mblur = [d[0] * 0.5 * (1 - inP), d[1] * 0.5 * (1 - inP)]; if (this.snapKey !== prev?.id) tile = true; }
      if (inT === 'zoom_thru') { scale *= 1 + 0.5 * r; zblur = Math.max(zblur, 1 - inP); }
      if (inT === 'zoom_back') { scale *= 1 - 0.3 * r; zblur = Math.max(zblur, (1 - inP) * 0.6); tile = true; }
      if (inT === 'spin') { rot -= r * 0.5; scale *= 1 + 0.15 * (1 - inP); zblur = Math.max(zblur, (1 - inP) * 0.5); tile = true; }
      if (inT === 'blur') blur = Math.max(blur, 16 * (1 - inP));
      if (inT === 'rgb_blur') { mblur = [0.5 * (1 - inP), 0]; blur = Math.max(blur, 6 * (1 - inP)); }
      if (inT === 'blur_dark') { blur = Math.max(blur, 14 * (1 - inP)); bright *= 1 - 0.8 * (1 - inP) * (1 - inP); }
      if (inT === 'exposure') bright *= 1 + 2.2 * (1 - inP) * (1 - inP);
      if (inT === 'shake') {
        const a = 18 * k * (1 - inP) * (1 - inP);
        dx += Math.sin(t * 67) * a; dy += Math.cos(t * 53) * a; rot += 0.02 * (1 - inP) * Math.sin(t * 41); scale *= 1.05;
      }
      // catálogo estilo After Effects (a imagem que entra)
      if (d && inT.startsWith('roll')) { dx -= d[0] * r * W; dy -= d[1] * r * H; mblur = [d[0] * 1.5 * (1 - inP), d[1] * 1.5 * (1 - inP)]; tile = true; }
      if (inT === 'spin_ccw') { rot += r * 0.5; scale *= 1 + 0.15 * (1 - inP); zblur = Math.max(zblur, (1 - inP) * 0.5); tile = true; }
      if (inT === 'spinzoom_cw' || inT === 'spinzoom_ccw') { rot -= (inT === 'spinzoom_cw' ? 1 : -1) * r * Math.PI * 0.5; scale *= Math.exp(1.3 * r); zblur = Math.max(zblur, (1 - inP) * 0.7); tile = true; }
      if (inT === 'swing_cw' || inT === 'swing_ccw') { const a = (inT === 'swing_cw' ? 1 : -1) * 0.7 * (1 - elastic(inP)); rot -= a; scale *= 1 + Math.abs(a) * 0.6; tile = true; }
      if (inT === 'bounce') { scale *= 0.7 + 0.3 * back(inP); tile = true; }
      if (d && inT.startsWith('stretch')) { const z = 1 + 5 * r; if (d[0]) { sx = z; dx -= d[0] * (z - 1) * W / 2; } else { sy = z; dy -= d[1] * (z - 1) * H / 2; } tile = true; }
      if (inT === 'flip_x') sx = Math.max(0.02, Math.cos((Math.PI / 2) * Math.min(0.985, r)));
      if (inT === 'flip_y') sy = Math.max(0.02, Math.cos((Math.PI / 2) * Math.min(0.985, r)));
      if (inT === 'tv') { sy = Math.max(0.004, 1 - r); bright *= 1 + 2 * (1 - inP) * (1 - inP); }
      if (inT === 'radial') zblur = Math.max(zblur, 1.4 * (1 - inP) * (1 - inP));
      if (inT === 'invert' && inP < 0.65) invert = true;
    }

    const filters = [GRADE[recipe.colorGrade]];
    // keyframes medidos quadro a quadro (movimento, exposição, desfoque, RGB split)
    const kf = slot.keysOn !== false && slot.keys && slot.keys.length > 1 && clip ? keyAt(slot.keys, local) : null;
    // cor do plano da referência nesse corte
    // cor medida no mesmo quadro do original vale sempre (desliga com matchColor false); a aproximada, só se ligar
      const lk = recipe.matchColor === false ? undefined : slot.look?.exact || slot.look?.global || recipe.matchColor === true ? slot.look : undefined;
    if (kf) {
      // exposição medida no quadro (o deslocamento claro entra depois, somando branco)
      filters.push(`brightness(${Math.max(0, kf.gain).toFixed(3)})`);
      if (kf.blur && kf.blur > 0.002) filters.push(`blur(${(kf.blur * H).toFixed(1)}px)`);
      if (lk) filters.push(`saturate(${lk.saturate})`);
    }
    if (lk && !kf) {
      filters.push(`brightness(${lk.bright}) contrast(${lk.contrast}) saturate(${lk.saturate})`);
    }
    if (lk) {
      if (lk.warm > 0.02) filters.push(`sepia(${Math.min(0.45, lk.warm * 1.6).toFixed(3)})`);
      else if (lk.warm < -0.02) filters.push(`hue-rotate(${Math.max(-18, lk.warm * 70).toFixed(1)}deg)`);
    }
    if (blur > 0.3) filters.push(`blur(${(blur * k).toFixed(1)}px)`);
    if (bright !== 1) filters.push(`brightness(${bright.toFixed(3)})`);
    if (contrast !== 1) filters.push(`contrast(${contrast.toFixed(3)})`);
    if (sat !== 1) filters.push(`saturate(${sat.toFixed(3)})`);
    if (invert) filters.push('invert(1)');
    ctx.filter = filters.join(' ').trim() || 'none';

    if (slot.flat) {
      // quadro de cor pura medido na referência (flash branco/preto de poucos quadros)
      ctx.filter = 'none';
      ctx.fillStyle = slot.flat;
      ctx.fillRect(0, 0, W, H);
    } else if (clip && (ov || (v && v.readyState >= 2))) {
      // travadinha: segura o quadro e só troca 8 vezes por segundo (posterize time)
      let src: CanvasImageSource = ov ?? v!;
      if (fxI('stutter')) {
        const key = `${slot.id}:${Math.floor(local * 8)}`;
        if (key !== this.stutterKey || !this.stutter.width) {
          const sw = Math.min(clip.width, 1920), sh = Math.round((clip.height * sw) / clip.width);
          if (this.stutter.width !== sw || this.stutter.height !== sh) { this.stutter.width = sw; this.stutter.height = sh; }
          this.stutter.getContext('2d')!.drawImage(ov ?? v!, 0, 0, sw, sh);
          this.stutterKey = key;
        }
        src = this.stutter;
      }
      // enquadramento: zoom extra e posição da cena dentro do quadro
      const fr = slot.frame ?? { x: 0, y: 0, zoom: 1 };
      // girado: amplia o suficiente pra não aparecer canto preto
      const rr = Math.abs(((fr.rot ?? 0) * Math.PI) / 180) % Math.PI;
      const cover = rr ? Math.abs(Math.cos(rr)) + Math.abs(Math.sin(rr)) * Math.max(W / H, H / W) : 1;
      // só a área com imagem do vídeo (sem as faixas pretas dele): `clip.box`
      const bx = clip.box ?? { x: 0, y: 0, w: 1, h: 1 };
      const cw = clip.width * bx.w, ch = clip.height * bx.h;
      const s = Math.max(W / cw, H / ch) * fr.zoom * cover;
      const dw = cw * s, dh = ch * s;
      const panX = (-fr.x * Math.max(0, dw - W)) / 2, panY = (-fr.y * Math.max(0, dh - H)) / 2;
      const frot = ((fr.rot ?? 0) * Math.PI) / 180;
      // movimento de câmera: aproxima em volta do rosto da cena (e não do meio, que tirava o rosto do quadro),
      // sem passar da borda da imagem
      if (camZ !== 1 && slot.anchor) {
        const s0 = scale / camZ;
        const fit = (want: number, base: number, size: number, out: number) => {
          const lim = Math.max(0, (scale * size) / 2 - out / 2);
          const lo = -lim - base, hi = lim - base;
          return lo > hi ? 0 : Math.max(lo, Math.min(hi, want));
        };
        dx += fit(-s0 * (slot.anchor.x - 0.5) * dw * (camZ - 1), dx + panX, dw, W);
        dy += fit(-s0 * (slot.anchor.y - 0.5) * dh * (camZ - 1), dy + panY, dh, H);
      }
      const paint = (img: CanvasImageSource, alpha: number) => {
        if (kf) {
          // recorte medido na referência: o centro do recorte no meio do quadro, na altura medida, girado e espelhado
          ctx.save();
          ctx.globalAlpha = alpha * ukA;
          ctx.translate(W / 2 + dx, H / 2 + dy);
          if (rot) ctx.rotate(rot);
          ctx.scale(scale * sx, scale * sy);
          if (slot.frame?.flip) ctx.scale(-1, 1);
          if (kf.rot) ctx.rotate((kf.rot * Math.PI) / 180);
          // saída mais larga que a referência: mantém a largura (igual ao enquadramento simples)
          const outAr = W / H, refAr = recipe.refAr ?? 9 / 16;
          const winH = outAr > refAr ? ((kf.hf * refAr) / outAr) * clip.height : kf.hf * clip.height;
          const s = H / winH;
          ctx.scale(s, s);
          ctx.drawImage(img, -kf.cx * clip.width, -kf.cy * clip.height, clip.width, clip.height);
          ctx.restore();
          return;
        }
        ctx.save();
        ctx.globalAlpha = alpha * ukA;
        ctx.translate(W / 2 + dx + panX, H / 2 + dy + panY);
        if (rot || frot) ctx.rotate(rot + frot);
        ctx.scale(scale * flip * sx, scale * sy);
        // a imagem pode vir em outro tamanho que o vídeo (quadro guardado, mistura do slowed): recorte proporcional
        const iw = (img as HTMLVideoElement).videoWidth || (img as HTMLCanvasElement).width || clip.width;
        const ih = (img as HTMLVideoElement).videoHeight || (img as HTMLCanvasElement).height || clip.height;
        const draw = () => (clip.box
          ? ctx.drawImage(img, iw * bx.x, ih * bx.y, iw * bx.w, ih * bx.h, -dw / 2, -dh / 2, dw, dh)
          : ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh));
        draw();
        // bordas espelhadas (como o "Motion Tile" do After Effects): nada de borda preta ao deslizar, girar ou afastar
        if (tile) {
          for (let gx = -1; gx <= 1; gx++) for (let gy = -1; gy <= 1; gy++) {
            if (!gx && !gy) continue;
            ctx.save();
            ctx.translate(gx * dw, gy * dh);
            ctx.scale(gx ? -1 : 1, gy ? -1 : 1);
            draw();
            ctx.restore();
          }
        }
        ctx.restore();
      };
      // câmera lenta suave: entre um quadro e o próximo do vídeo, a imagem vai se transformando aos poucos
      // (interpolação por mistura de quadros), em vez de ficar parada e pular
      const inst = sourceTime(slot, clip, local).instRate;
      // câmera lenta lisa em todo trecho lento (a não ser que a pessoa desligue "suave" no corte)
      const tr = v ? this.track(v, slot.smooth !== false && inst < 0.95 && !fxI('stutter')) : undefined;
      const gap = tr ? tr.tb - tr.ta : 0;
      if (tr && v && this.playing && tr.n >= 2 && gap > 0.005 && gap < 0.1 && Math.abs(v.currentTime - tr.tb) < 0.2) {
        const phase = clamp((v.currentTime - tr.tb) / gap, 0, 1);
        const it = this.interpolator();
        if (it && tr.a.width === tr.b.width && tr.a.height === tr.b.height) {
          // quadro do meio, com a imagem andando (interpolação por movimento)
          paint(it.frame(tr.a, tr.b, tr.ta, tr.tb, phase), 1);
        } else {
          paint(tr.a, 1);
          if (phase > 0.01) paint(tr.b, phase);
        }
      } else {
        paint(src, 1);
      }
      ctx.filter = 'none';
      if (fxI('echo')) this.blend(slot.id, t, clamp(0.55 * fxI('echo'), 0.15, 0.8));
      else this.blendKey = '';
      // guarda a imagem (sem letra) pra mostrar enquanto o próximo quadro carrega
      if (!this.frameOverride) { const g = this.lastGood; if (g.width !== W || g.height !== H) { g.width = W; g.height = H; } g.getContext('2d')!.drawImage(this.canvas, 0, 0); this.hasGood = true; }
    } else if (slot.clipId && this.hasGood && !this.frameOverride && this.lastGood.width === W && this.lastGood.height === H) {
      // o quadro ainda não chegou (pular no vídeo pesado demora): fica a última imagem, não uma tela cinza
      ctx.filter = 'none';
      ctx.drawImage(this.lastGood, 0, 0);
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

    // empurrar e dissolver: o último quadro do corte anterior junto com o novo
    if (inP >= 0 && NEEDS_SNAP.has(inT) && prev && this.snapKey === prev.id) {
      const d = DIR[inT];
      ctx.save();
      if (d) {
        const r = 1 - easeOut(inP);
        // o quadro que sai anda junto, colado no novo
        ctx.drawImage(this.snap, (-r + 1) * d[0] * W, (-r + 1) * d[1] * H);
      }
      ctx.restore();
    }
    if (inP >= 0 && inT === 'dissolve' && prev && this.snapKey === prev.id) {
      ctx.save();
      ctx.globalAlpha = 1 - easeInOut(inP);
      ctx.drawImage(this.snap, 0, 0);
      ctx.restore();
    }
    // catálogo: máscaras (cortina, íris, relógio, coração…), deslizar por cima, abrir/fechar ao meio, cubo, fusões
    if (inP >= 0 && OVERLAP.has(inT) && prev && this.snapKey === prev.id) drawOverlap(ctx, inT, easeInOut(inP), inP, this.snap, prev.id, W, H);
    // efeitos de pixel no corte (pixelado, pisca-pisca, luz passando, VHS)
    if (outP >= 0) drawPixelTr(ctx, outT, outP, outP * 0.5, W, H);
    if (inP >= 0) drawPixelTr(ctx, inT, 1 - inP, 0.5 + inP * 0.5, W, H);

    // keyframe: luz somada (flash branco, exposição estourando) ou escurecida
    if (kf && Math.abs(kf.off) > 0.01) {
      ctx.save();
      if (kf.off > 0) { ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = `rgba(255,255,255,${Math.min(1, kf.off).toFixed(3)})`; }
      else { ctx.fillStyle = `rgba(0,0,0,${Math.min(1, -kf.off * 1.5).toFixed(3)})`; }
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }
    // keyframe: motion blur medido (comprimento e direção)
    if (kf?.mb && kf.mb > 0.004) {
      const a = ((kf.ma ?? 0) * Math.PI) / 180, len = (kf.mb * H) / (0.088 * Math.max(W, H));
      this.smear(Math.cos(a) * len, Math.sin(a) * len);
    }
    // desfoque de movimento (direcional) e zoom blur (radial)
    if (mblur && Math.hypot(mblur[0], mblur[1]) > 0.03) this.smear(mblur[0], mblur[1]);
    if (zblur > 0.03) this.radial(zblur);
    if (fxI('glow')) this.bloom(0.35 * fxI('glow'), k);

    // guarda o fim deste corte pra transição de duas imagens do próximo
    if (NEEDS_SNAP.has(outT) && local > dur - 0.15) {
      if (this.snap.width !== W || this.snap.height !== H) { this.snap.width = W; this.snap.height = H; }
      const sctx = this.snap.getContext('2d')!;
      sctx.clearRect(0, 0, W, H);
      sctx.drawImage(this.canvas, 0, 0);
      this.snapKey = slot.id;
    }

    // efeitos de pós sobre o quadro
    const glitchNow = !!fxI('glitch') || ((outT === 'glitch' || outT === 'vhs') && outP >= 0) || ((inT === 'glitch' || inT === 'vhs') && inP >= 0);
    const chroma = outT === 'chroma' && outP >= 0 ? outP * outP : inT === 'chroma' && inP >= 0 ? (1 - inP) * (1 - inP) : 0;
    // RGB split medido em fração da largura da referência → pixels da saída (mesma altura de imagem)
    const rgbKey = kf?.rgb && Math.abs(kf.rgb) > 0.0015 ? -(kf.rgb * (recipe.refAr ?? W / H) * H) / 2 : 0;
    const rgbI = fxI('rgb_split');
    // RGB borrado (transição): canais se afastam e a imagem escurece até o corte, e volta depois
    const rb = outT === 'rgb_blur' && outP >= 0 ? outP : inT === 'rgb_blur' && inP >= 0 ? 1 - inP : 0;
    if (rgbI || glitchNow || rgbKey || rb || chroma) {
      this.tmp.width = W; this.tmp.height = H;
      const tctx = this.tmp.getContext('2d')!;
      tctx.drawImage(this.canvas, 0, 0);
      const off = chroma ? chroma * 0.06 * W : rb ? rb * 0.05 * W : rgbKey && !rgbI && !glitchNow ? rgbKey
        : (rgbI && !glitchNow ? 3.5 : 6) * (rgbI || fxI('glitch') || 1) * k * (glitchNow ? 1 + Math.sin(t * 70) : 1);
      // aberração cromática de verdade: separa os canais vermelho, verde e azul e desloca vermelho e azul
      const chan = (i: number, color: string) => {
        const c = this.chans[i];
        if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
        const cc = c.getContext('2d')!;
        cc.globalCompositeOperation = 'source-over';
        cc.drawImage(this.tmp, 0, 0);
        cc.globalCompositeOperation = 'multiply';
        cc.fillStyle = color;
        cc.fillRect(0, 0, W, H);
        return c;
      };
      const R = chan(0, '#f00'), G = chan(1, '#0f0'), B = chan(2, '#00f');
      ctx.save();
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'lighter';
      ctx.drawImage(G, 0, 0);
      ctx.drawImage(R, off, 0);
      ctx.drawImage(B, -off, 0);
      ctx.restore();
      if (glitchNow) {
        let seed = Math.floor(t * 20) * 9301 + 49297;
        const r = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
        for (let n = 0; n < 5; n++) {
          const y = r() * H, hh = (6 + r() * 40) * k, sx = (r() - 0.5) * 36 * k;
          ctx.drawImage(this.tmp, 0, y, W, hh, sx, y, W, hh);
        }
      }
    }

    if (rb) { ctx.save(); ctx.globalAlpha = 0.55 * rb * rb; ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); ctx.restore(); }
    // glitch colorido (transição): o quadro em 2 faixas, cada uma pintada de uma cor viva (magenta, ciano, amarelo…),
    // às vezes deslocada ou com a imagem do corte anterior; muda a cada quadro
    const gc = outT === 'glitch_color' && outP >= 0 ? 0 : inT === 'glitch_color' && inP >= 0 ? 1 : -1;
    if (gc >= 0) {
      const seq = gc === 1 ? prev?.trSeq : slot.trSeq, cutT = gc === 1 ? slot.start : slot.end;
      if (seq?.length) this.measuredGlitch(seq, Math.floor((t - cutT) * (recipe.fps || 30) + 1e-6), gc === 1 && this.snapKey === prev?.id, W, H);
      else this.colorGlitch(t, gc === 1 && this.snapKey === prev?.id, W, H);
    }

    // sobreposições (vídeo/foto da pessoa por cima do edit)
    if (recipe.layers?.length) this.drawLayers(t, W, H);
    // overlays da faixa (blocos que podem cobrir vários cortes)
    for (const item of recipe.overlays ?? []) {
      if (t < item.start || t >= item.end) continue;
      overlayById(item.overlayId)?.draw(ctx, W, H, t, item.opacity);
    }
    // prévia ao passar o mouse na biblioteca
    if (previewOverlay && !this.playing) overlayById(previewOverlay.id)?.draw(ctx, W, H, t, 0.85);

    // textos (faixa de texto da timeline)
    for (const item of recipe.texts ?? []) {
      if (t < item.start || t >= item.end) continue;
      drawText(ctx, item, t - item.start, item.end - item.start, W, H);
    }

    // flashes
    let flash = 0, flashColor = '#fff';
    const flashOf = (tr: TransitionId, q: number, entering: boolean) => {
      if (tr === 'flash_white' || tr === 'flash_black') { flash = entering ? 1 - q : q; flashColor = tr === 'flash_black' ? '#000' : '#fff'; }
      if (tr === 'double_flash') { flash = Math.sin(q * Math.PI) * 0.95; flashColor = '#fff'; } // um flash antes e outro depois do corte
      if (tr === 'exposure') { flash = 0.45 * (entering ? (1 - q) * (1 - q) : q * q); flashColor = '#fff'; }
    };
    if (outP >= 0) { flashOf(outT, outP, false); flash *= slot.trStrength ?? 1; }
    if (inP >= 0) { const f0 = flash; flash = 0; flashOf(inT, inP, true); flash = Math.max(f0, flash * (prev?.trStrength ?? 1)); }
    if (flash > 0) { ctx.globalAlpha = clamp(flash, 0, 1); ctx.fillStyle = flashColor; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1; }
    ctx.restore();
  }

  /** Glitch colorido medido na referência: em cada quadro, as 2 faixas com o ganho de cor medido em cada canal. */
  private measuredGlitch(seq: import('../types').GlitchFrame[], k: number, snapOk: boolean, W: number, H: number) {
    const fr = seq.find((x) => x.k === k);
    if (!fr) return;
    this.tmp.width = W; this.tmp.height = H;
    this.tmp.getContext('2d')!.drawImage(this.canvas, 0, 0);
    const ctx = this.ctx;
    const split = Math.round(H * fr.y);
    for (const [y, h, b] of [[0, split, fr.top], [split, H - split, fr.bot]] as const) {
      if (h <= 0) continue;
      const src = b.snap && snapOk ? this.snap : this.tmp;
      const dx = Math.round((b.dx ?? 0) * W);
      ctx.save();
      ctx.beginPath(); ctx.rect(0, y, W, h); ctx.clip();
      const m = b.g ? Math.max(1, ...b.g) : 1;
      if (m > 1.01) ctx.filter = `brightness(${m.toFixed(3)})`;
      ctx.drawImage(src, dx, 0, W, H);
      if (dx) ctx.drawImage(src, dx - Math.sign(dx) * W, 0, W, H);
      ctx.filter = 'none';
      if (b.g) {
        const c = b.g.map((v) => Math.round(Math.max(0, Math.min(1, v / m)) * 255));
        ctx.globalCompositeOperation = 'multiply'; ctx.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`; ctx.fillRect(0, y, W, h);
      }
      ctx.restore();
    }
  }

  /** Glitch colorido: faixas horizontais com cor de canal (como o "color glitch" dos edits). */
  private colorGlitch(t: number, withSnap: boolean, W: number, H: number) {
    const n = Math.floor(t * 30 + 1e-6);
    let seed = (n * 7919 + 104729) % 233280;
    const r = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
    if (r() < 0.15) return; // quadro limpo no meio (o glitch pisca)
    const COLORS = ['#ff00ff', '#00ffff', '#ffff00', '#ff2020', '#8000ff', '#2060ff'];
    this.tmp.width = W; this.tmp.height = H;
    this.tmp.getContext('2d')!.drawImage(this.canvas, 0, 0);
    const ctx = this.ctx;
    const split = Math.round(H * (0.4 + r() * 0.22));
    const bands: [number, number][] = [[0, split], [split, H - split]];
    for (const [y, h] of bands) {
      const src = withSnap && r() < 0.45 ? this.snap : this.tmp;
      const dx = r() < 0.4 ? Math.round((r() - 0.5) * 0.08 * W) : 0;
      const color = r() < 0.2 ? null : COLORS[Math.floor(r() * COLORS.length)];
      ctx.save();
      ctx.beginPath(); ctx.rect(0, y, W, h); ctx.clip();
      ctx.drawImage(src, dx, 0, W, H);
      if (dx) ctx.drawImage(src, dx - Math.sign(dx) * W, 0, W, H);
      if (color) {
        ctx.globalCompositeOperation = 'multiply'; ctx.fillStyle = color; ctx.fillRect(0, y, W, h);
        ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 0.22; ctx.fillRect(0, y, W, h);
      }
      ctx.restore();
    }
  }

  /** Desfoque de movimento numa direção (whip): cópias do quadro arrastadas e transparentes. */
  private smear(x: number, y: number) {
    const W = this.canvas.width, H = this.canvas.height;
    this.tmp.width = W; this.tmp.height = H;
    this.tmp.getContext('2d')!.drawImage(this.canvas, 0, 0);
    // média de cópias espalhadas ao longo do arrasto (a i-ésima com opacidade 1/(i+1) dá a média exata): borrão
    // contínuo, sem imagem dupla; arrasto longo usa mais cópias (uma a cada ~3 px)
    const len = Math.hypot(x, y), spread = 0.088 * Math.max(W, H) * len;
    const ux = x / len, uy = y / len;
    const N = Math.max(8, Math.min(32, Math.round(spread / 3)));
    this.ctx.save();
    for (let i = 0; i < N; i++) {
      const o = (i / (N - 1) - 0.5) * spread;
      this.ctx.globalAlpha = 1 / (i + 1);
      this.ctx.drawImage(this.tmp, ux * o, uy * o);
    }
    this.ctx.restore();
  }

  /** Zoom blur (desfoque radial): cópias do quadro ampliadas a partir do centro. */
  private radial(amount: number) {
    const W = this.canvas.width, H = this.canvas.height;
    this.tmp.width = W; this.tmp.height = H;
    this.tmp.getContext('2d')!.drawImage(this.canvas, 0, 0);
    this.ctx.save();
    for (let n = 1; n <= 5; n++) {
      const s = 1 + 0.025 * n * clamp(amount, 0, 1.5);
      this.ctx.globalAlpha = 0.3;
      this.ctx.drawImage(this.tmp, (W - W * s) / 2, (H - H * s) / 2, W * s, H * s);
    }
    this.ctx.restore();
  }

  /** Glow (bloom): uma cópia clara e desfocada somada por cima. */
  private bloom(amount: number, k: number) {
    const W = this.canvas.width, H = this.canvas.height;
    // em tamanho reduzido: desfoque largo fica barato
    const w = Math.round(W / 4), h = Math.round(H / 4);
    this.tmp.width = w; this.tmp.height = h;
    const tctx = this.tmp.getContext('2d')!;
    tctx.filter = `brightness(1.25) blur(${(4 * k).toFixed(1)}px)`;
    tctx.drawImage(this.canvas, 0, 0, w, h);
    this.ctx.save();
    this.ctx.globalCompositeOperation = 'screen';
    this.ctx.globalAlpha = clamp(amount, 0, 0.8);
    this.ctx.drawImage(this.tmp, 0, 0, W, H);
    this.ctx.restore();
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
    this.decks.forEach((v) => { v.removeAttribute('src'); v.load(); v.remove(); });
    this.decks = [];
    this.layerVids.forEach((v) => { v.removeAttribute('src'); v.load(); v.remove(); });
    this.layerVids.clear();
  }

  /* ---------- sobreposições (vídeo/foto por cima) ---------- */
  /** export quadro a quadro: o quadro de cada sobreposição de vídeo vem pronto (id → imagem) */
  layerFrames?: Map<string, CanvasImageSource>;
  private layerVids = new Map<string, HTMLVideoElement>();
  private layerImgs = new Map<string, HTMLImageElement>();
  private layerSource(L: Layer, t: number): CanvasImageSource | null {
    if (this.layerFrames) return this.layerFrames.get(L.id) ?? null;
    if (L.kind === 'image') {
      let img = this.layerImgs.get(L.url);
      if (!img) {
        img = new Image();
        img.onload = () => { if (!this.playing) this.drawStill(this.lastT); };
        img.src = L.url;
        this.layerImgs.set(L.url, img);
      }
      return img.complete && img.naturalWidth ? img : null;
    }
    let v = this.layerVids.get(L.id);
    if (!v || v.dataset.url !== L.url) {
      v?.remove();
      v = document.createElement('video');
      v.muted = true; v.playsInline = true; v.preload = 'auto';
      v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
      v.style.cssText = 'width:2px;height:2px';
      v.dataset.url = L.url;
      v.src = L.url;
      hooks.holder().appendChild(v);
      const redraw = () => { if (!this.playing) this.drawStill(this.lastT); };
      v.addEventListener('loadeddata', redraw);
      v.addEventListener('seeked', redraw);
      this.layerVids.set(L.id, v);
    }
    const target = clamp(L.offset + (t - L.start), 0, Math.max(0, (L.dur ?? 1e9) - 0.05));
    if (this.playing) {
      if (v.paused) v.play().catch(() => {});
      if (Math.abs(v.currentTime - target) > 0.25 && !v.seeking) v.currentTime = target;
    } else {
      if (!v.paused) v.pause();
      if (Math.abs(v.currentTime - target) > 0.03 && !v.seeking) v.currentTime = target;
    }
    return v.readyState >= 2 ? v : null;
  }
  private drawLayers(t: number, W: number, H: number) {
    const { ctx } = this;
    const layers = this.get().recipe.layers ?? [];
    for (const [id, v] of this.layerVids) if (!layers.some((L) => L.id === id)) { v.remove(); this.layerVids.delete(id); }
    for (const L of layers) {
      if (t < L.start || t >= L.end) { const v = this.layerVids.get(L.id); if (v && !v.paused) v.pause(); continue; }
      const src = this.layerSource(L, t);
      if (!src) continue;
      const b = layerBox(L, t - L.start, W, H);
      ctx.save();
      ctx.filter = 'none';
      ctx.globalAlpha = b.opacity;
      ctx.globalCompositeOperation = L.blend && L.blend !== 'normal' ? L.blend : 'source-over';
      ctx.translate(b.cx * W, b.cy * H);
      if (b.rot) ctx.rotate((b.rot * Math.PI) / 180);
      ctx.drawImage(src, (-b.w * W) / 2, (-b.h * H) / 2, b.w * W, b.h * H);
      ctx.restore();
    }
  }
}

/** Desenha um texto com o estilo dele (fonte, contorno, sombra, caixa, giro) e a animação de entrada. */
/** Caixa da sobreposição no quadro (frações de W/H): centro, tamanho, giro e opacidade, com os losangos dela. */
export function layerBox(L: Layer, local: number, W: number, H: number) {
  const k = L.kf?.length ? keyValues(L.kf, local) : null;
  const fit = Math.min(W / L.w, H / L.h) * L.scale * (k?.zoom ?? 1);
  return {
    cx: 0.5 + ((L.x + (k?.x ?? 0)) / 2),
    cy: 0.5 + ((L.y + (k?.y ?? 0)) / 2),
    w: (L.w * fit) / W,
    h: (L.h * fit) / H,
    rot: L.rot + (k?.rot ?? 0),
    opacity: clamp(L.opacity * (k?.opacity ?? 1), 0, 1),
  };
}

/** Keyframe no tempo local do corte (interpolado entre os dois vizinhos). */
export function keyAt(keys: Key[], local: number): Key {
  let i = 0;
  if (local <= keys[0].t) i = 0;
  else if (local >= keys[keys.length - 1].t) i = keys.length - 1;
  else { let lo = 0, hi = keys.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (keys[m].t <= local) lo = m; else hi = m; } i = lo; }
  const a = keys[i], b = keys[Math.min(keys.length - 1, i + 1)];
  const f = b === a ? 0 : Math.max(0, Math.min(1, (local - a.t) / (b.t - a.t)));
  const L = (x?: number, y?: number) => (x ?? 0) + ((y ?? 0) - (x ?? 0)) * f;
  return {
    t: local, s: a.s !== undefined ? L(a.s, b.s) : undefined, cx: L(a.cx, b.cx), cy: L(a.cy, b.cy), hf: L(a.hf, b.hf), rot: L(a.rot, b.rot), gain: L(a.gain, b.gain), off: L(a.off, b.off),
    blur: L(a.blur, b.blur), mb: L(a.mb, b.mb), ma: f < 0.5 ? a.ma : b.ma, rgb: L(a.rgb, b.rgb),
  };
}

let measureCtx: CanvasRenderingContext2D | null = null;
/**
 * Caixa do texto em fração do quadro (centro, largura, altura e giro), igual ao que `drawText` desenha:
 * é o que a camada de edição do player usa pra mostrar a moldura e pegar o toque.
 */
export function textBox(item: TextItem, W: number, H: number) {
  const st = item.style;
  const shown = st.upper ? item.content.toUpperCase() : item.content;
  const size = st.size * H;
  measureCtx ??= mkCanvas().getContext('2d');
  const ctx = measureCtx!;
  ctx.font = `${st.weight} ${Math.round(size)}px "${st.font}", Sora, sans-serif`;
  const lines = shown.split('\n');
  const w = Math.max(size, ...lines.map((l) => ctx.measureText(l).width * (st.stretch ?? 1))) + size * 0.4;
  const h = size * 1.2 * lines.length + size * 0.2;
  const cx = st.align === 'left' ? st.x * W + w / 2 - size * 0.2 : st.align === 'right' ? st.x * W - w / 2 + size * 0.2 : st.x * W;
  return { cx: cx / W, cy: st.y, w: w / W, h: h / H, rot: st.rotation };
}

export function drawText(ctx: CanvasRenderingContext2D, item: TextItem, local: number, dur: number, W: number, H: number) {
  const st = item.style;
  let shown = st.upper ? item.content.toUpperCase() : item.content;
  let alpha = st.opacity, sc = 1, dy = 0;
  if (item.anim === 'pop') { const q = clamp(local / 0.18, 0, 1); sc = 0.6 + 0.4 * easeInOut(q) + 0.08 * Math.sin(q * Math.PI); }
  if (item.anim === 'fade') alpha *= clamp(local / 0.25, 0, 1) * clamp((dur - local) / 0.2, 0, 1);
  if (item.anim === 'type') shown = shown.slice(0, Math.ceil(shown.length * clamp(local / (dur * 0.6), 0, 1)));
  if (item.anim === 'rise') { const q = easeOut(clamp(local / 0.3, 0, 1)); dy = (1 - q) * H * 0.04; alpha *= q; }
  const size = st.size * H;
  const lines = shown.split('\n');
  ctx.save();
  ctx.globalAlpha = clamp(alpha, 0, 1);
  ctx.translate(st.x * W, st.y * H + dy);
  if (st.rotation) ctx.rotate((st.rotation * Math.PI) / 180);
  ctx.scale(sc, sc);
  // letra estreita (Arial Narrow = Arial apertada na largura): a mesma fonte, mais fina na horizontal
  if (st.stretch && Math.abs(st.stretch - 1) > 0.01) ctx.scale(st.stretch, 1);
  ctx.font = `${st.weight} ${Math.round(size)}px "${st.font}", Sora, sans-serif`;
  ctx.textAlign = st.align;
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  const lh = size * 1.2;
  const y0 = (-(lines.length - 1) / 2) * lh;
  if (st.bg) {
    const w = Math.max(...lines.map((l) => ctx.measureText(l).width));
    const x = st.align === 'left' ? 0 : st.align === 'right' ? -w : -w / 2;
    ctx.fillStyle = st.bg;
    ctx.fillRect(x - size * 0.3, y0 - lh / 2 - size * 0.1, w + size * 0.6, lh * lines.length + size * 0.2);
  }
  lines.forEach((ln, n) => {
    const y = y0 + n * lh;
    // brilho (sombra da mesma cor da letra) fica em volta, sem deslocar; sombra de outra cor cai um pouco
    if (st.shadow) { ctx.shadowColor = st.shadow.color; ctx.shadowBlur = st.shadow.blur * size; ctx.shadowOffsetY = st.shadow.color.toLowerCase() === st.color.toLowerCase() ? 0 : size * 0.04; }
    if (st.stroke && st.stroke.width > 0) {
      ctx.lineWidth = st.stroke.width * size;
      ctx.strokeStyle = st.stroke.color;
      ctx.strokeText(ln, 0, y);
      ctx.shadowColor = 'transparent';
    }
    ctx.fillStyle = st.color;
    ctx.fillText(ln, 0, y);
    // brilho (glow, sombra da mesma cor): 2ª passada deixa a luz em volta forte como no edit de verdade
    if (st.shadow && st.shadow.color.toLowerCase() === st.color.toLowerCase()) ctx.fillText(ln, 0, y);
    ctx.shadowColor = 'transparent';
  });
  ctx.restore();
}

/** Exporta em tempo real: toca o edit num canvas escondido e grava com MediaRecorder. */
export type Quality = '720p' | '1080p' | '2K' | '4K';
export const QUALITY_SHORT: Record<Quality, number> = { '720p': 720, '1080p': 1080, '2K': 1440, '4K': 2160 };

export async function exportVideo(
  snap: Snapshot,
  quality: Quality,
  onProgress: (p: number) => void,
  signal: { cancelled: boolean },
): Promise<{ blob: Blob; ext: string; info: { codec: string; width: number; height: number; duration: number; warn: string } }> {
  const canvas = mkCanvas();
  const size = frameSize(snap.recipe.aspect, QUALITY_SHORT[quality]);
  canvas.width = size.w;
  canvas.height = size.h;
  const eng = new Engine(canvas, () => snap);
  eng.holdForFrames = true;
  eng.fixedAudio = true;
  eng.sync();
  await eng.waitReady();
  const stream = canvas.captureStream(30);
  let ac: AudioContext | undefined;
  const audioUrl = snap.audio.kind === 'reference' ? snap.referenceUrl : snap.audio.kind === 'file' ? snap.audio.url : undefined;
  if (audioUrl) {
    ac = new AudioContext();
    await ac.resume().catch(() => {});
    const dest = ac.createMediaStreamDestination();
    try {
      const buffer = await renderTrack(audioUrl, eng.duration, snap.recipe);
      if (!buffer) throw new Error('sem som');
      eng.webAudio = { ctx: ac, buffer, dest, baked: true };
      eng.audioEl = undefined;
    } catch {
      // não deu pra decodificar: usa o <audio> mesmo
      if (eng.audioEl) ac.createMediaElementSource(eng.audioEl).connect(dest);
    }
    dest.stream.getAudioTracks().forEach((tr) => stream.addTrack(tr));
  }
  // H.264 em MP4 primeiro (é o que TikTok, Reels e iPhone aceitam sem converter); WebM só se não tiver
  const types = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1.4d0028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  const mimeType = types.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
  const rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: { '720p': 6_000_000, '1080p': 12_000_000, '2K': 20_000_000, '4K': 40_000_000 }[quality] });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  let recError = '';
  const done = new Promise<void>((resolve) => {
    rec.onstop = () => resolve();
    rec.onerror = (e: any) => { recError = e?.error?.message ?? 'erro na gravação'; eng.stop(); resolve(); };
  });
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
  if (recError) throw new Error(`O navegador parou a gravação (${recError}). Tente uma qualidade menor.`);
  const actual = rec.mimeType || mimeType || 'video/webm';
  const ext = actual.includes('mp4') ? 'mp4' : 'webm';
  const blob = new Blob(chunks, { type: actual });
  if (!blob.size) throw new Error('A gravação saiu vazia. Tente de novo com a aba do Edyx aberta na frente.');
  // confere o arquivo de verdade: abre, lê tamanho e duração
  const check = await new Promise<{ w: number; h: number; d: number }>((resolve) => {
    const v = document.createElement('video');
    v.muted = true; v.preload = 'metadata';
    const url = URL.createObjectURL(blob);
    const end = () => { const r = { w: v.videoWidth, h: v.videoHeight, d: v.duration }; URL.revokeObjectURL(url); resolve(r); };
    v.onloadedmetadata = () => {
      // MediaRecorder às vezes não grava a duração: pula pro fim pra o navegador calcular
      if (!isFinite(v.duration)) { v.currentTime = 1e9; v.ontimeupdate = () => { v.ontimeupdate = null; end(); }; } else end();
    };
    v.onerror = () => resolve({ w: 0, h: 0, d: 0 });
    setTimeout(() => resolve({ w: v.videoWidth, h: v.videoHeight, d: isFinite(v.duration) ? v.duration : 0 }), 5000);
    v.src = url;
  });
  if (!check.w) throw new Error('O arquivo exportado não abre neste navegador. Tente de novo ou use outra qualidade.');
  const codec = /avc1|h264/i.test(actual) ? 'MP4 · H.264' : ext === 'mp4' ? 'MP4' : /vp9/i.test(actual) ? 'WebM · VP9' : 'WebM';
  const warn = check.d && Math.abs(check.d - eng.duration) > 0.6 ? `O vídeo saiu com ${check.d.toFixed(1)} s e o edit tem ${eng.duration.toFixed(1)} s.` : '';
  return { blob, ext, info: { codec, width: check.w, height: check.h, duration: check.d, warn } };
}

/** Caminho de câmera no tempo local do corte (interpolado entre os dois quadros vizinhos). */
export function camAt(keys: CamKey[], local: number): CamKey {
  if (local <= keys[0].t) return keys[0];
  const last = keys[keys.length - 1];
  if (local >= last.t) return last;
  let lo = 0, hi = keys.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (keys[m].t <= local) lo = m; else hi = m; }
  const a = keys[lo], b = keys[hi], f = (local - a.t) / Math.max(1e-6, b.t - a.t);
  return { t: local, x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f, r: a.r + (b.r - a.r) * f };
}
