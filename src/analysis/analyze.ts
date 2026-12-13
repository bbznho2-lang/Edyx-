import type { Aspect, Clip, EffectId, Recipe, Scene, Slot, TransitionId } from '../types';
import { uid } from '../store';

/** Carrega um vídeo local e espera os metadados. */
export function loadVideo(url: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    v.crossOrigin = 'anonymous';
    v.src = url;
    v.onloadedmetadata = () => resolve(v);
    v.onerror = () => reject(new Error('Não consegui abrir esse vídeo. Tente MP4 ou MOV.'));
  });
}

function seek(v: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { v.removeEventListener('seeked', done); resolve(); };
    v.addEventListener('seeked', done);
    v.currentTime = Math.min(t, Math.max(0, v.duration - 0.05));
  });
}

/** Detecta cortes comparando histogramas de cor de frames pequenos (roda no aparelho). */
export async function detectCuts(
  url: string,
  onProgress: (p: number) => void,
  opts = { fps: 10, threshold: 0.45, minGap: 0.25 },
): Promise<{ cuts: number[]; duration: number }> {
  const v = await loadVideo(url);
  const duration = v.duration;
  const c = document.createElement('canvas');
  c.width = 64; c.height = 36;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  const BINS = 16;
  let prev: Float32Array | null = null;
  const cuts: number[] = [];
  const step = 1 / opts.fps;
  for (let t = 0; t < duration; t += step) {
    await seek(v, t);
    ctx.drawImage(v, 0, 0, c.width, c.height);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const h = new Float32Array(BINS * 3);
    for (let i = 0; i < d.length; i += 4) {
      h[(d[i] * BINS) >> 8]++;
      h[BINS + ((d[i + 1] * BINS) >> 8)]++;
      h[2 * BINS + ((d[i + 2] * BINS) >> 8)]++;
    }
    const n = c.width * c.height;
    if (prev) {
      let diff = 0;
      for (let i = 0; i < h.length; i++) diff += Math.abs(h[i] - prev[i]);
      diff /= n * 3; // 0..2
      const last = cuts.length ? cuts[cuts.length - 1] : 0;
      if (diff > opts.threshold && t - last >= opts.minGap) cuts.push(+t.toFixed(3));
    }
    prev = h;
    onProgress(Math.min(1, t / duration));
  }
  v.src = '';
  return { cuts, duration };
}

/** Detecta batidas pela energia do áudio e estima o BPM. */
export async function detectBeats(file: Blob): Promise<{ beats: number[]; bpm?: number }> {
  try {
    const buf = await file.arrayBuffer();
    const AC: typeof AudioContext = (window as any).AudioContext || (window as any).webkitAudioContext;
    const ac = new AC();
    const audio = await ac.decodeAudioData(buf);
    ac.close();
    const data = audio.getChannelData(0);
    const sr = audio.sampleRate;
    const hop = 512;
    const energies: number[] = [];
    for (let i = 0; i + hop < data.length; i += hop) {
      let e = 0;
      for (let j = 0; j < hop; j++) e += data[i + j] * data[i + j];
      energies.push(e);
    }
    const flux = energies.map((e, i) => Math.max(0, e - (energies[i - 1] ?? e)));
    const win = 43; // ~0,5 s
    const beats: number[] = [];
    let lastT = -1;
    for (let i = 1; i < flux.length - 1; i++) {
      const a = Math.max(0, i - win), b = Math.min(flux.length, i + win);
      let mean = 0;
      for (let k = a; k < b; k++) mean += flux[k];
      mean /= b - a;
      let sd = 0;
      for (let k = a; k < b; k++) sd += (flux[k] - mean) ** 2;
      sd = Math.sqrt(sd / (b - a));
      const t = (i * hop) / sr;
      if (flux[i] > mean + 1.4 * sd && flux[i] >= flux[i - 1] && flux[i] >= flux[i + 1] && t - lastT > 0.22) {
        beats.push(+t.toFixed(3));
        lastT = t;
      }
    }
    // BPM pelo intervalo mais comum entre batidas
    const hist = new Map<number, number>();
    for (let i = 1; i < beats.length; i++) {
      let bpm = 60 / (beats[i] - beats[i - 1]);
      while (bpm < 70) bpm *= 2;
      while (bpm > 180) bpm /= 2;
      const k = Math.round(bpm);
      hist.set(k, (hist.get(k) ?? 0) + 1);
    }
    let bpm: number | undefined;
    let best = 0;
    hist.forEach((v, k) => { if (v > best) { best = v; bpm = k; } });
    return { beats, bpm };
  } catch {
    return { beats: [] }; // vídeo sem áudio ou formato que o navegador não decodifica
  }
}

/** Estilo automático: sugere efeito e transição a partir do ritmo de cada corte. */
function autoStyle(i: number, dur: number): { effect: EffectId; transitionOut: TransitionId } {
  if (dur < 0.35) return { effect: 'shake', transitionOut: 'flash_white' };
  if (dur < 0.7) return { effect: i % 2 ? 'zoom_out' : 'zoom_in', transitionOut: i % 3 === 0 ? 'glitch' : 'cut' };
  const cycle: EffectId[] = ['zoom_in', 'speed_ramp', 'zoom_out', 'rgb_split'];
  return { effect: cycle[i % cycle.length], transitionOut: i % 2 ? 'blur' : 'cut' };
}

export function buildRecipe(cuts: number[], duration: number, beats: number[], bpm: number | undefined, aspect: Aspect): Recipe {
  let bounds = [0, ...cuts.filter((c) => c > 0.15 && c < duration - 0.15), duration];
  if (bounds.length < 3) {
    // sem cortes claros: fatia pelas batidas (a cada 2) ou a cada 0,6 s
    const marks = beats.length > 4 ? beats.filter((_, i) => i % 2 === 0) : Array.from({ length: Math.floor(duration / 0.6) }, (_, i) => (i + 1) * 0.6);
    bounds = [0, ...marks.filter((m) => m > 0.2 && m < duration - 0.2), duration];
  }
  const slots: Slot[] = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const start = bounds[i], end = bounds[i + 1];
    slots.push({ id: uid(), start, end, clipOffset: 0, intensity: 1, speed: 'auto', ...autoStyle(i, end - start) });
  }
  return { beats, bpm, colorGrade: 'none', aspect, slots };
}

/** Receita sem referência: slots no ritmo de um BPM escolhido. */
export function recipeFromBpm(bpm: number, seconds: number, aspect: Aspect): Recipe {
  const beat = 60 / bpm;
  const beats = Array.from({ length: Math.floor(seconds / beat) }, (_, i) => +(i * beat).toFixed(3));
  const bounds = beats.filter((_, i) => i % 2 === 0).concat(seconds);
  const slots: Slot[] = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const start = bounds[i], end = bounds[i + 1];
    slots.push({ id: uid(), start, end, clipOffset: 0, intensity: 1, speed: 'auto', ...autoStyle(i, end - start) });
  }
  return { beats, bpm, colorGrade: 'none', aspect, slots };
}

/** Encaixa os clipes nos slots vazios, em ordem, repetindo se faltar clipe. */
export function autoAssign(slots: Slot[], clips: Clip[]): Slot[] {
  if (!clips.length) return slots;
  let k = 0;
  return slots.map((s) => (s.clipId ? s : { ...s, clipId: clips[k++ % clips.length].id }));
}

/** Lê duração, tamanho e miniatura de um clipe do usuário. */
export async function readClip(file: File): Promise<Clip> {
  const url = URL.createObjectURL(file);
  const v = await loadVideo(url);
  await seek(v, Math.min(0.5, v.duration / 2));
  const c = document.createElement('canvas');
  c.width = 96; c.height = 170;
  const ctx = c.getContext('2d')!;
  const s = Math.max(c.width / v.videoWidth, c.height / v.videoHeight);
  ctx.drawImage(v, (c.width - v.videoWidth * s) / 2, (c.height - v.videoHeight * s) / 2, v.videoWidth * s, v.videoHeight * s);
  const clip: Clip = { id: uid(), name: file.name, url, duration: v.duration, width: v.videoWidth, height: v.videoHeight, thumb: c.toDataURL('image/jpeg', 0.7) };
  v.src = '';
  return clip;
}

function thumbOf(v: HTMLVideoElement) {
  const c = document.createElement('canvas');
  c.width = 96; c.height = 170;
  const ctx = c.getContext('2d')!;
  const k = Math.max(c.width / v.videoWidth, c.height / v.videoHeight);
  ctx.drawImage(v, (c.width - v.videoWidth * k) / 2, (c.height - v.videoHeight * k) / 2, v.videoWidth * k, v.videoHeight * k);
  return c.toDataURL('image/jpeg', 0.6);
}

/** Corta um vídeo da série (episódio ou clipe) em cenas, nos pontos onde a imagem muda de plano. */
export async function detectScenes(clip: Clip, onProgress: (p: number) => void): Promise<Scene[]> {
  // vídeos longos: amostra menos quadros por segundo pra não demorar
  const fps = clip.duration > 600 ? 3 : clip.duration > 120 ? 4 : 8;
  const { cuts } = await detectCuts(clip.url, (p) => onProgress(p * 0.85), { fps, threshold: 0.42, minGap: 0.6 });
  const bounds = [0, ...cuts, clip.duration];
  const raw: { start: number; end: number }[] = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    // descarta um pedacinho de cada borda pra não pegar quadro de transição
    const start = bounds[i] + (i ? 0.12 : 0), end = bounds[i + 1] - 0.12;
    if (end - start >= 0.6) raw.push({ start, end });
  }
  const v = await loadVideo(clip.url);
  const scenes: Scene[] = [];
  for (let i = 0; i < raw.length; i++) {
    const r = raw[i];
    await seek(v, r.start + Math.min(0.6, (r.end - r.start) / 2));
    scenes.push({ id: uid(), clipId: clip.id, start: +r.start.toFixed(3), end: +r.end.toFixed(3), thumb: thumbOf(v), enabled: true });
    onProgress(0.85 + 0.15 * (i / raw.length));
  }
  v.src = '';
  return scenes;
}

/**
 * Coloca uma cena diferente em cada corte, sem repetir enquanto houver cena sobrando.
 * Prefere cenas pelo menos tão longas quanto o corte; se faltar, usa a mais longa e a câmera lenta completa.
 * Mantém tudo da referência (efeito, velocidade, transição, overlay, texto): só troca a imagem.
 */
export function assignScenes(slots: Slot[], scenes: Scene[], keepManual = false): Slot[] {
  const pool = scenes.filter((s) => s.enabled);
  if (!pool.length) return slots;
  const used = new Set<string>(keepManual ? slots.map((s) => s.sceneId).filter(Boolean) as string[] : []);
  let cursor = 0;
  return slots.map((slot) => {
    if (keepManual && slot.sceneId) return slot;
    const need = slot.end - slot.start;
    if (used.size >= pool.length) used.clear();
    const order = [...pool.slice(cursor), ...pool.slice(0, cursor)].filter((s) => !used.has(s.id));
    let pick = order.find((s) => s.end - s.start >= need * 0.95);
    if (!pick) pick = order.reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a), order[0]);
    used.add(pick.id);
    cursor = (pool.indexOf(pick) + 1) % pool.length;
    const len = pick.end - pick.start;
    const offset = len > need ? pick.start + (len - need) / 2 : pick.start;
    return { ...slot, clipId: pick.clipId, sceneId: pick.id, clipOffset: +offset.toFixed(3), clipEnd: pick.end };
  });
}

/** Põe uma cena específica num corte. */
export function placeScene(slot: Slot, scene: Scene): Slot {
  const need = slot.end - slot.start, len = scene.end - scene.start;
  const offset = len > need ? scene.start + (len - need) / 2 : scene.start;
  return { ...slot, clipId: scene.clipId, sceneId: scene.id, clipOffset: +offset.toFixed(3), clipEnd: scene.end };
}
