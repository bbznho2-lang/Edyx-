import type { Aspect, Clip, Recipe, Scene, Slot, TransitionId } from '../types';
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

/** Uma amostra da varredura: tempo, quanto mudou desde a anterior (0..2), brilho médio (0..1) e, se pedido, o quadro. */
export type Sample = { t: number; diff: number; luma: number; frame?: string };

const BINS = 16;
function measure(ctx: CanvasRenderingContext2D, w: number, h: number, prev: Float32Array | null) {
  const d = ctx.getImageData(0, 0, w, h).data;
  const hist = new Float32Array(BINS * 3);
  let lum = 0;
  for (let i = 0; i < d.length; i += 4) {
    hist[(d[i] * BINS) >> 8]++;
    hist[BINS + ((d[i + 1] * BINS) >> 8)]++;
    hist[2 * BINS + ((d[i + 2] * BINS) >> 8)]++;
    lum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
  }
  const n = w * h;
  let diff = 0;
  if (prev) { for (let i = 0; i < hist.length; i++) diff += Math.abs(hist[i] - prev[i]); diff /= n * 3; }
  return { hist, diff, luma: lum / n / 255 };
}

/**
 * Varre o vídeo tocando acelerado (até 16x) e lendo cada quadro mostrado. É bem mais rápido que pular
 * quadro a quadro. Se o navegador não deixar, cai no modo antigo (pular de ponto em ponto).
 * `keep(t)` diz em quais tempos guardar uma imagem do quadro (miniaturas e quadros pra IA).
 */
export async function scanVideo(
  url: string,
  onProgress: (p: number) => void,
  opts: { step?: number; keep?: (t: number, diff: number) => { w: number; h: number; cover?: boolean } | null } = {},
): Promise<{ samples: Sample[]; duration: number }> {
  const v = await loadVideo(url);
  const duration = v.duration;
  const step = opts.step ?? 0.1;
  const c = document.createElement('canvas');
  c.width = 64; c.height = 36;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  const shot = document.createElement('canvas');
  const sctx = shot.getContext('2d')!;
  const samples: Sample[] = [];
  let prev: Float32Array | null = null;
  let lastT = -1;

  const grab = (t: number) => {
    ctx.drawImage(v, 0, 0, c.width, c.height);
    const m = measure(ctx, c.width, c.height, prev);
    prev = m.hist;
    const s: Sample = { t, diff: m.diff, luma: m.luma };
    const want = opts.keep?.(t, m.diff);
    if (want) {
      shot.width = want.w; shot.height = want.h;
      const k = want.cover ? Math.max(want.w / v.videoWidth, want.h / v.videoHeight) : Math.min(want.w / v.videoWidth, want.h / v.videoHeight);
      sctx.fillStyle = '#000'; sctx.fillRect(0, 0, want.w, want.h);
      sctx.drawImage(v, (want.w - v.videoWidth * k) / 2, (want.h - v.videoHeight * k) / 2, v.videoWidth * k, v.videoHeight * k);
      s.frame = shot.toDataURL('image/jpeg', 0.7);
    }
    samples.push(s);
    onProgress(Math.min(1, t / duration));
  };

  const rvfc = (v as any).requestVideoFrameCallback?.bind(v);
  let fast = false;
  if (rvfc) {
    try {
      v.playbackRate = duration > 20 ? 16 : 4;
      await v.play();
      fast = true;
    } catch { fast = false; }
  }
  if (fast) {
    await new Promise<void>((resolve) => {
      const onFrame = (_: number, meta: any) => {
        const t = meta.mediaTime ?? v.currentTime;
        if (t - lastT >= step * 0.9) { grab(t); lastT = t; }
        if (!v.ended) rvfc(onFrame);
      };
      rvfc(onFrame);
      v.addEventListener('ended', () => resolve(), { once: true });
      // segurança: se o navegador pausar a aba, termina pelo tempo
      v.addEventListener('pause', () => { if (!v.ended) v.play().catch(() => resolve()); });
    });
  } else {
    for (let t = 0; t < duration; t += step) { await seek(v, t); grab(t); }
  }
  v.pause();
  v.src = '';
  return { samples, duration };
}

/** Pontos de corte: onde a imagem muda de plano entre uma amostra e a anterior. `before` é a última amostra ainda do plano antigo. */
export function cutsWithin(samples: Sample[], threshold = 0.42, minGap = 0.25): { t: number; before: number }[] {
  const cuts: { t: number; before: number }[] = [];
  for (let i = 1; i < samples.length; i++) {
    const s = samples[i];
    const last = cuts.length ? cuts[cuts.length - 1].t : 0;
    if (s.diff > threshold && s.t - last >= minGap && s.t > 0.05) cuts.push({ t: s.t, before: samples[i - 1].t });
  }
  return cuts;
}
export const cutsFrom = (samples: Sample[], threshold = 0.42, minGap = 0.25) => cutsWithin(samples, threshold, minGap).map((c) => +c.t.toFixed(3));

/**
 * A leitura acelerada acha o corte com uns décimos de segundo de folga. Aqui cada corte é refinado
 * quadro a quadro (busca binária entre a última amostra antiga e a primeira nova), pra bater com a música.
 */
export async function refineCuts(url: string, cuts: { t: number; before: number }[], onProgress: (p: number) => void): Promise<number[]> {
  if (!cuts.length) return [];
  const v = await loadVideo(url);
  const c = document.createElement('canvas');
  c.width = 64; c.height = 36;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  const histAt = async (t: number) => { await seek(v, t); ctx.drawImage(v, 0, 0, 64, 36); return measure(ctx, 64, 36, null).hist; };
  const dist = (a: Float32Array, b: Float32Array) => { let d = 0; for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]); return d / (64 * 36 * 3); };
  const out: number[] = [];
  for (let k = 0; k < cuts.length; k++) {
    // começa um pouco antes da amostra antiga: a leitura acelerada às vezes só percebe o corte depois
    const prevCut = k ? cuts[k - 1].t : 0;
    let lo = Math.max(prevCut + 0.05, cuts[k].before - 0.3), hi = cuts[k].t;
    const old = await histAt(lo);
    while (hi - lo > 1 / 40) {
      const mid = (lo + hi) / 2;
      if (dist(await histAt(mid), old) > 0.3) hi = mid; else lo = mid;
    }
    out.push(+hi.toFixed(3));
    onProgress((k + 1) / cuts.length);
  }
  v.src = '';
  return out;
}

/** Flash branco/preto na troca de corte da referência (quadros quase brancos ou pretos perto do corte). */
export function flashAt(samples: Sample[], t: number): TransitionId {
  const near = samples.filter((s) => Math.abs(s.t - t) <= 0.18);
  if (near.some((s) => s.luma > 0.85)) return 'flash_white';
  if (near.some((s) => s.luma < 0.04) && samples.some((s) => s.luma > 0.1)) return 'flash_black';
  return 'cut';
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

/**
 * Monta a receita a partir da referência. Não inventa nada: efeito "nenhum" e corte seco,
 * a não ser o flash que aparece de verdade na troca de corte. A IA (se ativada) completa efeitos e velocidade.
 */
export function buildRecipe(samples: Sample[], duration: number, beats: number[], bpm: number | undefined, aspect: Aspect, exactCuts?: number[]): Recipe {
  const cuts = exactCuts ?? cutsFrom(samples);
  let bounds = [0, ...cuts.filter((c) => c > 0.15 && c < duration - 0.15), duration];
  if (bounds.length < 3) {
    const marks = beats.length > 4 ? beats.filter((_, i) => i % 2 === 0) : Array.from({ length: Math.floor(duration / 0.6) }, (_, i) => (i + 1) * 0.6);
    bounds = [0, ...marks.filter((m) => m > 0.2 && m < duration - 0.2), duration];
  }
  const slots: Slot[] = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const start = bounds[i], end = bounds[i + 1];
    const transitionOut = i < bounds.length - 2 ? flashAt(samples, end) : 'cut';
    slots.push({ id: uid(), start, end, clipOffset: 0, intensity: 1, speed: 'auto', effect: 'none', transitionOut });
  }
  return { beats, bpm, colorGrade: 'none', aspect, slots, overlays: [] };
}

/** Receita sem referência: cortes no ritmo de um BPM escolhido, sem efeitos. */
export function recipeFromBpm(bpm: number, seconds: number, aspect: Aspect): Recipe {
  const beat = 60 / bpm;
  const beats = Array.from({ length: Math.floor(seconds / beat) }, (_, i) => +(i * beat).toFixed(3));
  const bounds = beats.filter((_, i) => i % 2 === 0).concat(seconds);
  const slots: Slot[] = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    slots.push({ id: uid(), start: bounds[i], end: bounds[i + 1], clipOffset: 0, intensity: 1, speed: 'auto', effect: 'none', transitionOut: 'cut' });
  }
  return { beats, bpm, colorGrade: 'none', aspect, slots, overlays: [] };
}

/** Lê duração, tamanho e miniatura de um vídeo do usuário. */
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

/**
 * Corta um vídeo da série em cenas num passe só: acha as trocas de plano e já guarda a miniatura
 * (pra tela) e um quadro maior (pra IA reconhecer personagens) de cada cena.
 */
export async function detectScenes(clip: Clip, onProgress: (p: number) => void): Promise<Scene[]> {
  const step = clip.duration > 600 ? 0.25 : clip.duration > 120 ? 0.15 : 0.1;
  // guarda um quadro ~0,4 s depois do início de cada cena (miniatura e imagem pra IA)
  let lastCut = 0, wantAt = 0.4;
  const { samples } = await scanVideo(clip.url, onProgress, {
    step,
    keep: (t, diff) => {
      if (diff > 0.42 && t - lastCut >= 0.6) { lastCut = t; wantAt = t + 0.4; }
      if (t >= wantAt) { wantAt = Infinity; return { w: 320, h: 180 }; }
      return null;
    },
  });
  // cada cena vai da primeira amostra do plano novo até a última amostra antes do próximo corte:
  // assim nunca entra um quadro de outra cena, mesmo com a leitura acelerada
  const cuts = cutsWithin(samples, 0.42, 0.6);
  const starts = [0, ...cuts.map((c) => c.t + 0.04)];
  const ends = [...cuts.map((c) => c.before - 0.04), clip.duration - 0.05];
  const scenes: Scene[] = [];
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i], end = ends[i];
    if (end - start < 0.6) continue;
    const pick = samples.find((s) => s.frame && s.t >= start && s.t < end);
    scenes.push({ id: uid(), clipId: clip.id, start: +start.toFixed(3), end: +end.toFixed(3), thumb: pick?.frame ?? clip.thumb, aiFrame: pick?.frame, enabled: true });
  }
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
