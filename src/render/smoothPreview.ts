// Prévia lisa: o edit é renderizado quadro a quadro (o mesmo caminho do export, no tamanho do player) e o player
// toca esse vídeo pronto. Assim slowed interpolado, flash de 1 quadro, letras e música saem exatamente como no
// arquivo final, sem segurar quadro nem pular — o <video> ao vivo (4 decks) não dá conta de corte curto em slowed.
// Qualquer mudança no edit invalida a prévia: enquanto ela é refeita (alguns segundos), o player ao vivo toca.
import { useSyncExternalStore } from 'react';

import { useStore } from '../store';
import { exportFast } from './exportFast';
import { renderTrack } from './sound';
import { fileOf } from '../projects';
import { proxyBlob } from '../proxy';
import { perfMark } from '../perf';

type Snap = ReturnType<typeof snapOf>;
const snapOf = () => {
  const s = useStore.getState();
  return { recipe: s.recipe, clips: s.clips, audio: s.audio, referenceUrl: s.reference?.url };
};
const same = (a: Snap | null, b: Snap) => !!a && a.recipe === b.recipe && a.clips === b.clips && a.audio === b.audio && a.referenceUrl === b.referenceUrl;

let made: { snap: Snap; url: string } | null = null;
let job: { snap: Snap; signal: { cancelled: boolean } } | null = null;
let progress: number | null = null;
let timer = 0;
let held = 0;
let cur: { cancel: () => void } | null = null;
/** Segura a prévia enquanto outra leitura pesada roda (letras): as duas juntas faltavam memória e travavam. */
export function holdSmooth(on: boolean) { held = Math.max(0, held + (on ? 1 : -1)); if (on && job) { job.signal.cancelled = true; cur?.cancel(); } if (!on) scheduleSmooth(300); }
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** Prévia pronta pro edit de agora? */
export function smoothReady() { return same(made?.snap ?? null, snapOf()); }

/** Pede a prévia do edit de agora (espera o edit parar de mudar). */
/** Celular: a prévia sai menor (360) e espera a pessoa parar de mexer por mais tempo (renderizar a 540 a cada
 *  mudança esquentava o iPhone e deixava toque e rolagem travando). */
const phone = () => matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600;

export function scheduleSmooth(delay = 900) {
  clearTimeout(timer);
  timer = window.setTimeout(() => void build(), phone() ? Math.max(delay, 3000) : delay);
}

async function build() {
  const snap = snapOf();
  if (!snap.recipe.slots.length || !snap.clips.length || same(made?.snap ?? null, snap) || same(job?.snap ?? null, snap)) return;
  // não disputa a máquina com o player tocando nem com a leitura das letras
  if (useStore.getState().playing || held) { scheduleSmooth(1500); return; }
  if (job) { job.signal.cancelled = true; cur?.cancel(); }
  const me = { snap, signal: { cancelled: false, gate } };
  job = me;
  progress = 0; emit();
  try {
    const short = phone() ? 360 : 540, began = performance.now();
    // num Worker (não trava a tela); sem suporte ou se o Worker falhar, na página como antes
    const r = (await viaWorker(snap, short, me)) ?? (await exportFast(snap, '720p', (p) => { if (job === me) { progress = p; emit(); } }, me.signal, short));
    if (me.signal.cancelled) return;
    perfMark('smoothMs', performance.now() - began);
    if (job !== me) return;
    if (made) URL.revokeObjectURL(made.url);
    made = { snap, url: URL.createObjectURL(r.blob) };
  } catch {
    // sem WebCodecs, vídeo que não abre ou edit mudou no meio: fica o player ao vivo
  } finally {
    if (job === me) { job = null; progress = null; emit(); }
  }
}

/** Estado pra tela: null = nada sendo feito; número = preparando (0–1); 'ok' = pronta. */
export function useSmoothState(): number | 'ok' | null {
  return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => (progress !== null ? progress : smoothReady() ? 'ok' : null));
}

/**
 * Toca a prévia pronta: o próprio <video> fica por cima do canvas do player enquanto toca (copiar cada quadro
 * pro canvas custava caro e caía pra ~8 qps em máquina sem GPU no navegador; o vídeo direto toca a 60). O som vem
 * do próprio vídeo. Parado, o vídeo some e o canvas (editável) volta.
 */
export class SmoothPlayer {
  private v?: HTMLVideoElement;
  private raf = 0;
  private place = () => {
    const v = this.v;
    if (!v) return;
    const r = contentRect(this.canvas);
    Object.assign(v.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  };
  constructor(private canvas: HTMLCanvasElement) {}
  play(from: number, onTime: (t: number) => void, onEnd: () => void) {
    if (!made) return false;
    let v = this.v;
    if (!v) {
      v = Object.assign(document.createElement('video'), { playsInline: true, preload: 'auto' });
      v.className = 'smooth-video';
      v.setAttribute('aria-hidden', 'true');
      document.body.appendChild(v);
      this.v = v;
    }
    if (v.src !== made.url) v.src = made.url;
    v.volume = 1; // o volume (e fade, slowed, reverb) já vem no som da prévia
    v.currentTime = from;
    this.place();
    window.addEventListener('resize', this.place);
    const vid = v;
    const tick = () => {
      onTime(vid.currentTime);
      if (vid.ended) { this.stop(); onEnd(); return; }
      this.raf = requestAnimationFrame(tick);
    };
    vid.play().then(() => { vid.style.display = 'block'; this.raf = requestAnimationFrame(tick); }, () => { onEnd(); });
    return true;
  }
  stop() {
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.place);
    if (this.v) { this.v.pause(); this.v.style.display = 'none'; }
  }
  destroy() { this.stop(); this.v?.remove(); this.v = undefined; }
}

/** Onde a imagem do canvas aparece de fato na tela (o canvas usa object-fit: contain: pode ter faixa dos lados). */
export function contentRect(c: HTMLCanvasElement) {
  const r = c.getBoundingClientRect();
  const k = Math.min(r.width / c.width, r.height / c.height);
  const w = c.width * k, h = c.height * k;
  return { left: r.left + (r.width - w) / 2, top: r.top + (r.height - h) / 2, width: w, height: h };
}

// a prévia é feita no mesmo processo da tela: cede a vez a cada quadro e para enquanto a pessoa mexe (toque,
// teclado, rolagem), senão os toques demoravam e pareciam não pegar
let lastInput = 0;
if (typeof window !== 'undefined') {
  for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const) {
    window.addEventListener(ev, (e) => { if (ev !== 'pointermove' || (e as PointerEvent).buttons) lastInput = performance.now(); }, { capture: true, passive: true });
  }
}
async function gate() {
  await new Promise((r) => setTimeout(r, 0));
  while (performance.now() - lastInput < 1500 || useStore.getState().playing) await new Promise((r) => setTimeout(r, 250));
}

/* ---------- prévia lisa num Worker ---------- */
let worker: Worker | null | undefined;
let wid = 0;
let fontCss: Promise<string> | undefined;
const canWorker = () => typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && typeof VideoEncoder !== 'undefined'
  && !localStorage.getItem('EDYX_SMOOTH_MAIN');
function getWorker() {
  if (worker === undefined) {
    try {
      worker = new Worker(new URL('./smoothWorker.ts', import.meta.url), { type: 'module' });
      worker.addEventListener('error', () => { worker?.terminate(); worker = null; }); // quebrou: fica na página
      worker.postMessage({ type: 'pause', on: useStore.getState().playing });
    } catch { worker = null; }
  }
  return worker;
}
// tocando ao vivo, a prévia espera (os dois juntos disputam o decodificador no celular)
useStore.subscribe((s, p) => { if (s.playing !== p.playing) worker?.postMessage({ type: 'pause', on: s.playing }); });

/** CSS das fontes da página (Google Fonts): o Worker carrega dali só as famílias que as letras usam. */
function fontsCss() {
  const href = (document.querySelector('link[href*="fonts.googleapis.com/css"]') as HTMLLinkElement | null)?.href;
  return (fontCss ??= href ? fetch(href).then((r) => r.text()).catch(() => '') : Promise.resolve(''));
}

async function viaWorker(snap: Snap, short: number, me: { signal: { cancelled: boolean } }): Promise<{ blob: Blob } | null> {
  if (!canWorker()) return null;
  const w = getWorker();
  if (!w) return null;
  const clips: Record<string, Blob> = {};
  for (const c of snap.clips) if (snap.recipe.slots.some((s) => s.clipId === c.id)) clips[c.id] = proxyBlob(c.id) ?? await fileOf(c.url);
  const files: Record<string, Blob> = {};
  for (const L of snap.recipe.layers ?? []) { const b = await fileOf(L.url).catch(() => null); if (b) files[L.url] = b; }
  const audioUrl = snap.audio.kind === 'reference' ? snap.referenceUrl : snap.audio.kind === 'file' ? snap.audio.url : undefined;
  const dur = snap.recipe.slots.length ? snap.recipe.slots[snap.recipe.slots.length - 1].end : 0;
  let music: { channels: Float32Array[]; sampleRate: number } | null = null;
  if (audioUrl) {
    const buf = await renderTrack(audioUrl, dur, snap.recipe); // mesma trilha (com fade/slowed/reverb) do player
    if (buf) music = { channels: Array.from({ length: buf.numberOfChannels }, (_, k) => buf.getChannelData(k).slice()), sampleRate: buf.sampleRate };
  }
  const texts = snap.recipe.texts ?? [];
  const families = texts.length ? [...new Set([...texts.map((t) => t.style.font), 'Sora'])] : [];
  const css = families.length ? await fontsCss() : '';
  if (me.signal.cancelled) return { blob: new Blob() };
  const id = ++wid;
  return new Promise((resolve) => {
    const done = (v: { blob: Blob } | null) => { w.removeEventListener('message', on); w.removeEventListener('error', crash); clearInterval(poll); if (cur === ctl) cur = null; resolve(v); };
    const on = (e: MessageEvent) => {
      const d = e.data;
      if (d?.id !== id) return;
      if (d.type === 'progress') { if (job === me) { progress = d.p; emit(); } return; }
      if (d.type === 'done') return done({ blob: d.blob });
      // cancelado: nada; outro erro (sem fonte no Worker, sem OffscreenCanvas 2D…): faz na página daqui pra frente
      if (!me.signal.cancelled) { console.warn('[edyx] prévia lisa no Worker falhou, fica na página:', d.message); worker?.terminate(); worker = null; return done(null); }
      done({ blob: new Blob() });
    };
    const ctl = { cancel: () => w.postMessage({ type: 'cancel', id }) };
    cur = ctl;
    const poll = setInterval(() => { if (me.signal.cancelled) ctl.cancel(); }, 250);
    const crash = () => done(null); // o Worker caiu (ex.: módulo não abre neste navegador): faz na página
    w.addEventListener('message', on);
    w.addEventListener('error', crash);
    w.postMessage({ type: 'run', id, snap: { recipe: snap.recipe, clips: snap.clips, audio: snap.audio, referenceUrl: snap.referenceUrl }, short, clips, files, music, hasMusic: !!audioUrl, fontCss: css, families });
  });
}
