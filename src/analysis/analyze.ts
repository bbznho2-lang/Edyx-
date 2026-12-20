import { keepFile } from '../projects';
import type { Aspect, Clip, Recipe, Scene, Slot, TransitionId } from '../types';
import { uid } from '../store';
import { decodeAudio } from './audio';
import { feed } from './feed';
import { hooks } from '../render/canvas';

/** Celular/tablet: decodifica vídeo mais devagar e tem regras próprias pra vídeo fora da tela. */
export const isMobile = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));

/**
 * Os vídeos de leitura ficam num cantinho invisível da página: celular (principalmente iPhone) não
 * decodifica direito vídeo que não está na página.
 */
export function holder(): HTMLElement {
  let h = document.getElementById('edyx-videos');
  if (!h) {
    h = document.createElement('div');
    h.id = 'edyx-videos';
    h.setAttribute('aria-hidden', 'true');
    h.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;overflow:hidden;opacity:0.01;pointer-events:none;z-index:-1';
    document.body.appendChild(h);
  }
  // tira os vídeos que já foram descartados (src vazio)
  for (const el of Array.from(h.querySelectorAll('video'))) if (!el.getAttribute('src') && !el.dataset.keep) el.remove();
  return h;
}
hooks.holder = holder;

/** Carrega um vídeo local e espera os metadados (com limite de tempo: nunca fica esperando pra sempre). */
export function loadVideo(url: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.muted = true;
    v.defaultMuted = true;
    v.playsInline = true;
    v.setAttribute('playsinline', '');
    v.setAttribute('muted', '');
    v.preload = 'auto';
    v.crossOrigin = 'anonymous';
    v.style.cssText = 'width:2px;height:2px';
    holder().appendChild(v);
    const timer = setTimeout(() => reject(new Error('O vídeo demorou demais pra abrir. Tente um arquivo menor ou em MP4.')), 20000);
    v.onloadedmetadata = async () => {
      clearTimeout(timer);
      // celular só decodifica o primeiro quadro depois de um "play": toca mudo um instante e pausa
      if (v.readyState < 2) {
        try { await Promise.race([v.play(), new Promise((r) => setTimeout(r, 1500))]); } catch { /* sem autoplay: segue */ }
        v.pause();
        await new Promise((r) => { if (v.readyState >= 2) r(null); else { v.addEventListener('loadeddata', () => r(null), { once: true }); setTimeout(r, 2000); } });
      }
      resolve(v);
    };
    v.onerror = () => { clearTimeout(timer); reject(new Error('Não consegui abrir esse vídeo. Tente MP4 ou MOV.')); };
    v.src = url;
    v.load();
  });
}

/** Pula pro tempo t. Se o navegador não avisar que chegou (acontece no celular), segue depois de um tempo. */
export function seek(v: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (done) return; done = true; v.removeEventListener('seeked', finish); clearTimeout(timer); resolve(); };
    const timer = setTimeout(finish, 3000);
    v.addEventListener('seeked', finish);
    v.currentTime = Math.min(t, Math.max(0, v.duration - 0.05));
  });
}

/** Uma amostra da varredura: tempo, quanto mudou desde a anterior (0..2), brilho médio (0..1) e, se pedido, o quadro. */
export type Sample = { t: number; diff: number; layout: number; luma: number; frame?: string; gray?: Uint8Array; hist?: Float32Array };

/** Miniaturas cinza 64x36 de cada momento lido de cada vídeo (índice pra achar os cortes da referência). */
export const THUMB_W = 64, THUMB_H = 36;
export const videoIndex = new Map<string, { t: number; g: Uint8Array }[]>();

import { measurePixels, BINS } from './scanCore';
/**
 * Mede a troca de plano por dois jeitos: as cores (histograma) e a posição das coisas (imagem em blocos 8x8).
 * Só as cores não bastam: plano e contraplano na mesma sala têm as mesmas cores.
 */
function measure(ctx: CanvasRenderingContext2D, w: number, h: number, prev: Float32Array | null) {
  return measurePixels(ctx.getImageData(0, 0, w, h).data, w, h, prev);
}

/**
 * Quadros nos tempos pedidos, decodificados numa passada só, andando pra frente (Mediabunny/WebCodecs).
 * Bem mais rápido que pular com <video> (cada pulo espera o navegador): usado pra ler a referência.
 * `use` recebe cada quadro (na largura pedida) na ordem dos tempos; guarde só o que precisar.
 */
export async function framesAt(src: Blob | string, times: number[], width: number, use: (t: number, c: HTMLCanvasElement) => void | Promise<void>) {
  const blob = typeof src === 'string' ? await (await fetch(src)).blob() : src;
  const { ALL_FORMATS, BlobSource, CanvasSink, Input } = await import('mediabunny');
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('sem vídeo');
    const sorted = [...new Set(times.map((t) => +Math.max(0, t).toFixed(4)))].sort((a, b) => a - b);
    const sink = new CanvasSink(track, { width: Math.min(width, track.displayWidth) });
    let i = 0;
    for await (const w of sink.canvasesAtTimestamps(sorted)) {
      const t = sorted[i++];
      if (w) await use(t, w.canvas as any as HTMLCanvasElement);
    }
  } finally {
    (input as any).dispose?.();
  }
}

/**
 * Lê TODOS os quadros do arquivo, um por um (Mediabunny/WebCodecs), em vez de tocar acelerado: os cortes ficam
 * exatos no quadro e iguais em toda leitura, em qualquer aparelho. Usado na referência (até 3 min).
 */
export async function scanFile(file: Blob, onProgress: (p: number) => void): Promise<{ samples: Sample[]; duration: number }> {
  const { ALL_FORMATS, BlobSource, CanvasSink, Input } = await import('mediabunny');
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('sem vídeo');
    const duration = await track.computeDuration();
    const sink = new CanvasSink(track, { width: 64, height: 36, fit: 'fill' });
    const c = document.createElement('canvas');
    c.width = 64; c.height = 36;
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    const samples: Sample[] = [];
    let prev: Float32Array | null = null;
    let n = 0;
    for await (const w of sink.canvases()) {
      ctx.drawImage(w.canvas as any, 0, 0, 64, 36);
      const m = measure(ctx, 64, 36, prev);
      prev = m.hist;
      const d = ctx.getImageData(0, 0, 64, 36).data, gray = new Uint8Array(64 * 36);
      for (let i = 0, j = 0; i < d.length; i += 4, j++) gray[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
      samples.push({ t: w.timestamp, diff: m.diff, layout: m.layout, luma: m.luma, hist: m.hist, gray });
      if (++n % 60 === 0) { onProgress(Math.min(1, w.timestamp / duration)); await new Promise((r) => setTimeout(r, 0)); }
    }
    onProgress(1);
    return { samples, duration };
  } finally {
    (input as any).dispose?.();
  }
}

/**
 * Varre o vídeo tocando acelerado (até 16x) e lendo cada quadro mostrado. É bem mais rápido que pular
 * quadro a quadro. Se o navegador não deixar, cai no modo antigo (pular de ponto em ponto).
 * `keep(t)` diz em quais tempos guardar uma imagem do quadro (miniaturas e quadros pra IA).
 */
export async function scanVideo(
  url: string,
  onProgress: (p: number) => void,
  opts: { step?: number; keep?: (t: number, diff: number) => { w: number; h: number; cover?: boolean } | null; gray?: boolean } = {},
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
    const s: Sample = { t, diff: m.diff, layout: m.layout, luma: m.luma };
    if (opts.gray) {
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      const g = new Uint8Array(c.width * c.height);
      for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (77 * d[j] + 150 * d[j + 1] + 29 * d[j + 2]) >> 8;
      s.gray = g;
    }
    const want = opts.keep?.(t, m.diff + m.layout);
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
      // celular decodifica bem menos quadros por segundo: acelera menos
      v.playbackRate = isMobile() ? (duration > 20 ? 6 : 2) : duration > 20 ? 16 : 4;
      await Promise.race([v.play(), new Promise((_, rej) => setTimeout(() => rej(new Error('play')), 4000))]);
      fast = true;
    } catch { fast = false; v.pause(); }
  }
  if (fast) {
    await new Promise<void>((resolve) => {
      let last = performance.now();
      let finished = false;
      const end = () => { if (finished) return; finished = true; clearInterval(watch); resolve(); };
      const onFrame = (_: number, meta: any) => {
        if (finished) return;
        last = performance.now();
        const t = meta.mediaTime ?? v.currentTime;
        if (t - lastT >= step * 0.9) { grab(t); lastT = t; }
        if (!v.ended) rvfc(onFrame);
      };
      rvfc(onFrame);
      v.addEventListener('ended', end, { once: true });
      // vigia: se o vídeo parar de mostrar quadros (celular economizando bateria, aba em segundo plano),
      // termina essa parte e o resto é lido pulando de ponto em ponto
      const watch = setInterval(() => {
        if (v.ended) return end();
        if (performance.now() - last > 2500) end();
        else if (v.paused) v.play().catch(end);
      }, 500);
    });
    v.pause();
    // o que faltou (se a leitura rápida parou no meio): pulando
    for (let t = Math.max(0, lastT + step); t < duration - step / 2; t += step) { await seek(v, t); grab(t); }
  } else {
    for (let t = 0; t < duration; t += step) { await seek(v, t); grab(t); }
  }
  v.pause();
  v.src = '';
  return { samples, duration };
}

/** Pontos de corte: onde a imagem muda de plano entre uma amostra e a anterior. `before` é a última amostra ainda do plano antigo. */
/** Correlação (−1 a 1) entre duas miniaturas cinza; null se faltar uma. Aguenta mudança de brilho e contraste. */
function shapeCorr(a?: Uint8Array, b?: Uint8Array): number | null {
  if (!a || !b || a.length !== b.length) return null;
  let ma = 0, mb = 0;
  for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; }
  ma /= a.length; mb /= b.length;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < a.length; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
  // imagem lisa (tela preta/branca): sem forma pra comparar
  if (saa < a.length * 4 || sbb < a.length * 4) return saa < a.length * 4 && sbb < a.length * 4 ? 1 : 0;
  return sab / Math.sqrt(saa * sbb);
}
export function cutsWithin(samples: Sample[], threshold = 0.42, minGap = 0.25): { t: number; before: number; score: number }[] {
  const cuts: { t: number; before: number; score: number }[] = [];
  const score = samples.map((s) => s.diff + s.layout);
  for (let i = 1; i < samples.length; i++) {
    const s = samples[i];
    const last = cuts.length ? cuts[cuts.length - 1].t : 0;
    if (s.t - last < minGap || s.t <= 0.05) continue;
    // mudança comparada com o normal daquele trecho: numa cena parada, um salto pequeno já é corte;
    // numa cena com muito movimento, precisa ser um salto bem maior
    const around: number[] = [];
    for (let k = Math.max(1, i - 8); k <= Math.min(samples.length - 1, i + 8); k++) if (k !== i) around.push(score[k]);
    around.sort((a, b) => a - b);
    const typical = around.length ? around[Math.floor(around.length / 2)] : 0;
    // forma da imagem (correlação das miniaturas cinza): luz passando (light leak, flash suave, cor) muda brilho e
    // cor mas mantém a forma; corte de verdade muda a forma, mesmo em cena escura onde a diferença de brilho é pequena
    const r = shapeCorr(samples[i - 1].gray, s.gray);
    const byShape = r !== null && r < 0.6;
    if (!(byShape || ((s.diff > threshold || (score[i] > 0.15 && score[i] > typical * 4 + 0.05)) && (r === null || r < 0.85)))) continue;
    // flash/glitch de poucos quadros dentro do mesmo plano: a imagem volta a ser a de antes → não é corte
    const before = samples[i - 1].hist;
    if (before) {
      let back = -1;
      for (let j = i + 1; j < samples.length && samples[j].t - s.t <= 0.25; j++) {
        const h = samples[j].hist;
        if (!h) break;
        let hd = 0;
        for (let q = 0; q < BINS * 3; q++) hd += Math.abs(h[q] - before[q]);
        hd /= 64 * 36 * 3;
        // volta pra mesma imagem e tudo no meio foi luz pura (branco/preto): é flash, não corte
        const flash = samples.slice(i, j).every((x) => x.luma > 0.75 || x.luma < 0.1);
        // e a forma volta também: em cena escura (tudo < 0,1) o histograma não separa um plano do outro
        const same = shapeCorr(samples[i - 1].gray, samples[j].gray);
        if (hd < 0.12 && flash && (same === null || same > 0.8)) { back = j; break; }
      }
      if (back > 0) { i = back; continue; }
    }
    cuts.push({ t: s.t, before: samples[i - 1].t, score: score[i] });
  }
  return cuts;
}
/**
 * Fim da referência que não é edit: tela final do TikTok/Reels (logo, @perfil) e assinatura do editor em fundo
 * preto. De trás pra frente, tira os trechos escuros e quase parados (até 6 s e no máximo 40% do vídeo).
 * Devolve onde o edit de verdade termina.
 */
export function editEnd(samples: Sample[], cuts: number[], duration: number): number {
  const bounds = [0, ...cuts, duration];
  let end = duration;
  for (let k = bounds.length - 2; k >= 1; k--) {
    const a = bounds[k], b = bounds[k + 1];
    const seg = samples.filter((x) => x.t >= a && x.t < b);
    if (!seg.length) break;
    const luma = seg.reduce((s, x) => s + x.luma, 0) / seg.length;
    let still = 0, m = 0;
    for (let i = 1; i < seg.length; i++) { const r = shapeCorr(seg[i - 1].gray, seg[i].gray); if (r !== null) { still += r; m++; } }
    const calm = m ? still / m : 1;
    // escuro e parado (ou quase preto): é tela final/assinatura
    const outro = (luma < 0.2 && calm > 0.9) || luma < 0.06;
    // tela preta curta logo antes da tela final (já tirada) é o fechamento do edit (corta pro preto, às vezes com
    // 1 quadro de flash antes): fica
    const closing = end < duration && b === end && b - a <= 1.5 && seg.length >= 4 && seg.slice(2).every((x) => x.luma < 0.05)
      && k > 1 && samples.some((x) => x.t >= bounds[k - 1] && x.t < a && x.luma > 0.06);
    if (closing) break;
    if (!outro || duration - a > 6 || a < duration * 0.6) break;
    end = a;
  }
  return end;
}
/**
 * Cortes que repetem a imagem de um corte anterior (edit que mostra as cenas e depois repete na mesma ordem):
 * mesma forma no meio e num ponto a mais (correlação das miniaturas). Marca `repeatOf` com o id do original.
 */
export function findRepeats(slots: Slot[], samples: Sample[]): Slot[] {
  const at = (t: number) => {
    let best: Sample | undefined, bd = Infinity;
    for (const x of samples) { const d = Math.abs(x.t - t); if (d < bd && x.gray) { bd = d; best = x; } }
    return best?.gray;
  };
  const out = slots.map((s) => ({ ...s, repeatOf: undefined as string | undefined }));
  const pts = out.map((s) => { const d = s.end - s.start; return [0.25, 0.5, 0.75].map((p) => at(s.start + d * p)); });
  const fr = 1 / 30;
  for (let j = 1; j < out.length; j++) {
    const dj = out[j].end - out[j].start;
    if (dj < 0.1) continue;
    let best = -1, bs = 0;
    for (let i = 0; i < j; i++) {
      const di = out[i].end - out[i].start;
      if (di < 0.1 || dj / di > 2.2 || di / dj > 2.2) continue;
      const rs = [0, 1, 2].map((q) => shapeCorr(pts[i][q], pts[j][q]));
      if (rs.some((r) => r === null)) continue;
      const mean = (rs as number[]).reduce((a, b) => a + b, 0) / 3;
      // mesma duração (até 2 quadros) é a marca do trecho repetido; aí a imagem só precisa ser parecida
      // (luz e letra por cima mudam um pouco); com duração diferente, tem que ser bem igual
      const sameLen = Math.abs(di - dj) <= 2 * fr + 0.001;
      if (!(mean >= 0.85 || (sameLen && mean >= 0.7))) continue;
      const sc = mean + (sameLen ? 0.1 : 0);
      if (sc > bs) { bs = sc; best = i; }
    }
    if (best >= 0) out[j].repeatOf = out[best].repeatOf ?? out[best].id;
  }
  return out;
}

export const cutsFrom = (samples: Sample[], threshold = 0.42, minGap = 0.25) => cutsWithin(samples, threshold, minGap).map((c) => +c.t.toFixed(3));

/**
 * A leitura acelerada acha o corte com uns décimos de segundo de folga. Aqui cada corte é refinado
 * quadro a quadro (busca binária entre a última amostra antiga e a primeira nova), pra bater com a música.
 */
export async function refineCuts(url: string, cuts: { t: number; before: number; score: number }[], onProgress: (p: number) => void): Promise<number[]> {
  if (!cuts.length) return [];
  const v = await loadVideo(url);
  const c = document.createElement('canvas');
  c.width = 64; c.height = 36;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  const histAt = async (t: number) => { await seek(v, t); ctx.drawImage(v, 0, 0, 64, 36); return measure(ctx, 64, 36, null).hist; };
  const changed = async (t: number, old: Float32Array, need: number) => { await seek(v, t); ctx.drawImage(v, 0, 0, 64, 36); const m = measure(ctx, 64, 36, old); return m.diff + m.layout > need; };
  const out: number[] = [];
  for (let k = 0; k < cuts.length; k++) {
    // começa um pouco antes da amostra antiga: a leitura acelerada às vezes só percebe o corte depois
    const prevCut = k ? cuts[k - 1].t : 0;
    let lo = Math.max(prevCut + 0.05, cuts[k].before - 0.3), hi = cuts[k].t;
    const old = await histAt(lo);
    while (hi - lo > 1 / 40) {
      const mid = (lo + hi) / 2;
      if (await changed(mid, old, cuts[k].score * 0.5)) hi = mid; else lo = mid;
    }
    out.push(+hi.toFixed(3));
    onProgress((k + 1) / cuts.length);
  }
  v.src = '';
  return out;
}

/** Flash branco/preto na troca de corte da referência (quadros quase brancos ou pretos perto do corte). */
export function flashAt(samples: Sample[], t: number): TransitionId {
  const near = samples.filter((s) => Math.abs(s.t - t) <= 0.25);
  // dois picos de branco separados por um quadro escuro = flash duplo
  let peaks = 0, wasBright = false;
  for (const s of near) {
    const bright = s.luma > 0.8;
    if (bright && !wasBright) peaks++;
    wasBright = bright;
  }
  if (peaks >= 2) return 'double_flash';
  if (near.some((s) => s.luma > 0.85 && Math.abs(s.t - t) <= 0.18)) return 'flash_white';
  if (near.some((s) => s.luma < 0.04) && samples.some((s) => s.luma > 0.1)) return 'flash_black';
  return 'cut';
}

/** Detecta batidas pela energia do áudio e estima o BPM. */
export async function detectBeats(file: Blob): Promise<{ beats: number[]; bpm?: number }> {
  try {
    const audio = await decodeAudio(file);
    if (!audio) return { beats: [] };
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
  keepFile(url, file);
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
/** O navegador consegue abrir as imagens desse vídeo direto (WebCodecs)? Sem isso o Edyx converte antes. */
export async function opensHere(clip: Clip): Promise<boolean> {
  if (!clip.width || !clip.height) return false;
  try {
    const { ALL_FORMATS, BlobSource, Input } = await import('mediabunny');
    const input = new Input({ source: new BlobSource(await (await fetch(clip.url)).blob()), formats: ALL_FORMATS });
    try { const t = await input.getPrimaryVideoTrack(); return !!t && (await t.canDecode()); }
    finally { (input as any).dispose?.(); }
  } catch { return true; } // sem como testar: segue como antes
}

/** Nome do codec do vídeo (pra explicar quando o navegador não abre). */
async function codecOf(clip: Clip): Promise<string> {
  const { ALL_FORMATS, BlobSource, Input } = await import('mediabunny');
  const input = new Input({ source: new BlobSource(await (await fetch(clip.url)).blob()), formats: ALL_FORMATS });
  try { const t = await input.getPrimaryVideoTrack(); const c = t ? await t.codec : ''; return c === 'hevc' ? 'HEVC (H.265)' : c === 'avc' ? 'H.264' : String(c ?? ''); }
  finally { (input as any).dispose?.(); }
}

/**
 * Lê um vídeo por decodificação (Mediabunny/WebCodecs), a cada `step` segundos: miniatura cinza 64x36 com
 * histograma (cortes e índice) e, quando `keep` pede, um quadro maior em JPEG (rostos, cor, IA).
 */
async function scanByDecode(clip: Clip, step: number, keep: (t: number, diff: number) => { w: number; h: number; cover?: boolean } | null, onProgress: (p: number) => void, onFrame?: (t: number, url: string) => void): Promise<Sample[]> {
  const { ALL_FORMATS, BlobSource, CanvasSink, Input } = await import('mediabunny');
  const input = new Input({ source: new BlobSource(await (await fetch(clip.url)).blob()), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) return [];
    const dur = await track.computeDuration();
    const big = 640 / Math.max(track.displayWidth, track.displayHeight);
    const sink = new CanvasSink(track, { width: Math.round(track.displayWidth * big), height: Math.round(track.displayHeight * big), fit: 'fill', poolSize: 2 });
    const times: number[] = [];
    for (let t = 0.02; t < dur - 0.02; t += step) times.push(+t.toFixed(3));
    const small = document.createElement('canvas'); small.width = 64; small.height = 36;
    const sctx = small.getContext('2d', { willReadFrequently: true })!;
    const out: Sample[] = [];
    let prev: Float32Array | null = null, n = 0;
    for await (const w of sink.canvasesAtTimestamps(times)) {
      const t = times[n++];
      if (!w) continue;
      sctx.drawImage(w.canvas as any, 0, 0, 64, 36);
      const m = measure(sctx, 64, 36, prev);
      prev = m.hist;
      const d = sctx.getImageData(0, 0, 64, 36).data, gray = new Uint8Array(64 * 36);
      for (let i = 0, j = 0; i < d.length; i += 4, j++) gray[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
      const sample: Sample = { t, diff: m.diff, layout: m.layout, luma: m.luma, hist: m.hist, gray };
      const want = keep(t, m.diff);
      if (want) {
        const c = document.createElement('canvas'); c.width = want.w; c.height = want.h;
        c.getContext('2d')!.drawImage(w.canvas as any, 0, 0, want.w, want.h);
        sample.frame = c.toDataURL('image/jpeg', 0.8);
        onFrame?.(t, sample.frame);
      }
      out.push(sample);
      if (n % 25 === 0) { onProgress(Math.min(1, t / dur)); await new Promise((r) => setTimeout(r, 0)); }
    }
    onProgress(1);
    return out;
  } finally { (input as any).dispose?.(); }
}

const canScanInWorker = () =>
  typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && typeof VideoDecoder !== 'undefined' && !localStorage.getItem('EDYX_SCAN_MAIN');

/** Mesma leitura do scanByDecode, num Worker (scanWorker.ts). */
async function scanInWorker(clip: Clip, step: number, onProgress: (p: number) => void): Promise<Sample[]> {
  const blob = await (await fetch(clip.url)).blob();
  const worker = new Worker(new URL('./scanWorker.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<Sample[]>((ok, bad) => {
      worker.onmessage = (ev) => {
        const m = ev.data;
        if (m.type === 'progress') onProgress(m.p);
        else if (m.type === 'frame') { if (m.first) feed.scene(m.url, m.t); }
        else if (m.type === 'done') { onProgress(1); ok(m.samples as Sample[]); }
        else if (m.type === 'error') bad(new Error(m.message));
      };
      worker.onerror = (e) => bad(new Error(e.message || 'Worker parou'));
      worker.postMessage({ blob, step, width: clip.width, height: clip.height });
    });
  } finally { worker.terminate(); }
}

export async function detectScenes(clip: Clip, onProgress: (p: number) => void): Promise<Scene[]> {
  const step = clip.duration > 600 ? 0.25 : clip.duration > 120 ? 0.15 : 0.1;
  // guarda 2 quadros de cada cena (0,4 s e 1,6 s depois do corte): miniatura, rostos e IA
  let lastCut = 0;
  let wants = [0.4, 1.6];
  let firstOfScene = false;
  const keep = (t: number, diff: number) => {
    if (diff > 0.3 && t - lastCut >= 0.6) { lastCut = t; wants = [t + 0.4, t + 1.6]; }
    firstOfScene = wants.length === 2 && t >= wants[0];
    // no formato do próprio vídeo (vídeo em pé fica em pé): sem faixas pretas atrapalhando rosto e cor
    if (wants.length && t >= wants[0]) { wants.shift(); const k = 640 / Math.max(clip.width, clip.height); return { w: Math.round(clip.width * k), h: Math.round(clip.height * k), cover: true }; }
    return null;
  };
  // 1º jeito: decodificar os quadros direto do arquivo (WebCodecs), sem tocar o vídeo. Aguenta vídeo pesado
  // (1440p, 50 qps, HEVC com placa de vídeo), que tocando acelerado não dá conta. Se o navegador não decodificar,
  // tenta tocando; se nem assim, avisa (antes ficava 1 cena só e o edit inteiro com o mesmo trecho).
  let samples: Sample[] = [];
  // a tela de espera mostra cada cena nova assim que ela aparece (1º quadro guardado de cada plano)
  const shown = (t: number, url: string) => { if (firstOfScene) feed.scene(url, t); };
  // no Worker (a tela não trava); sem Worker/OffscreenCanvas/WebCodecs ou se falhar, na tela como antes
  let viaWorker = false;
  if (canScanInWorker()) {
    try { samples = await scanInWorker(clip, step, onProgress); viaWorker = samples.length > 0; }
    catch (e) { console.warn('[edyx] corte das cenas no Worker falhou, lendo na tela', e); samples = []; }
  }
  if (!viaWorker) try { samples = await scanByDecode(clip, step, keep, onProgress, shown); } catch (e) { console.warn('[edyx] leitura por decodificação falhou', e); samples = []; }
  if (samples.length < 3 && (!clip.width || !clip.height)) samples = []; // o navegador nem abriu a imagem
  else if (samples.length < 3) {
    lastCut = 0; wants = [0.4, 1.6];
    try { samples = (await scanVideo(clip.url, onProgress, { step, gray: true, keep })).samples; } catch { samples = []; }
  }
  if (!clip.width || !clip.height || samples.filter((x) => x.gray).length < Math.min(20, clip.duration / step / 2)) {
    const hevc = await codecOf(clip).catch(() => '');
    throw new Error(`Não consegui abrir as imagens de "${clip.name}"${hevc ? ` (vídeo em ${hevc})` : ''}. ` +
      (/hevc|h\.?265|hvc|hev/i.test(hevc)
        ? 'Esse formato (HEVC/H.265) não abre neste navegador. Exporte o vídeo em MP4 H.264 (no CapCut: Exportar → Codec H.264), ou abra o Edyx no Safari ou no Chrome de um computador com placa de vídeo.'
        : 'Tente exportar o vídeo de novo em MP4 H.264.'));
  }
  // cada cena vai da primeira amostra do plano novo até a última amostra antes do próximo corte:
  // assim nunca entra um quadro de outra cena, mesmo com a leitura acelerada
  videoIndex.set(clip.id, samples.filter((x) => x.gray).map((x) => ({ t: x.t, g: x.gray! })));
  const cuts = cutsWithin(samples, 0.42, 0.5);
  const starts = [0, ...cuts.map((c) => c.t + 0.04)];
  const ends = [...cuts.map((c) => c.before - 0.04), clip.duration - 0.05];
  // vídeo baixado do TikTok/Reels termina com a tela do app (logo, @perfil): escuro e parado nos últimos segundos.
  // Essa parte não é cena (antes virava a imagem de um corte do edit)
  const tail = editEnd(samples, cuts.map((c) => c.t), clip.duration);
  const scenes: Scene[] = [];
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i], end = Math.min(ends[i], tail - 0.05);
    if (end - start < 0.5) continue;
    const frames = samples.filter((s) => s.frame && s.t >= start && s.t < end).map((s) => s.frame!);
    scenes.push({ id: uid(), clipId: clip.id, start: +start.toFixed(3), end: +end.toFixed(3), thumb: frames[0] ?? clip.thumb, aiFrame: frames[0], frames, enabled: true });
  }
  // cena sem quadro guardado (o corte achado não bateu com a leitura rápida): pega um quadro agora,
  // senão ela fica sem rosto e sem cor e não entra na escolha
  let missing = scenes.filter((s) => !s.frames?.length);
  if (missing.length) {
    // primeiro decodificando (rápido e aguenta vídeo pesado)
    try {
      const k = 640 / Math.max(clip.width, clip.height);
      const want = new Map<number, Scene>();
      for (const s of missing) want.set(+Math.min(s.start + 0.4, (s.start + s.end) / 2).toFixed(3), s);
      await framesAt(clip.url, [...want.keys()], Math.round(clip.width * k), (t, c) => {
        const sc = want.get(+t.toFixed(3)); if (!sc) return;
        const u = c.toDataURL('image/jpeg', 0.8); sc.frames = [u]; sc.thumb = u; sc.aiFrame = u;
      });
    } catch { /* tenta pulando no vídeo */ }
    missing = scenes.filter((s) => !s.frames?.length);
  }
  if (missing.length) {
    const v = await loadVideo(clip.url);
    const k = 640 / Math.max(clip.width, clip.height);
    const c = document.createElement('canvas');
    c.width = Math.round(clip.width * k); c.height = Math.round(clip.height * k);
    const ctx = c.getContext('2d')!;
    for (const s of missing) {
      const shots: string[] = [];
      for (const at of [Math.min(s.start + 0.4, (s.start + s.end) / 2), Math.min(s.start + 1.6, s.end - 0.05)]) {
        await seek(v, at);
        ctx.drawImage(v, 0, 0, c.width, c.height);
        shots.push(c.toDataURL('image/jpeg', 0.8));
        if (s.end - s.start < 1.2) break;
      }
      s.frames = shots; s.thumb = shots[0]; s.aiFrame = shots[0];
    }
    v.removeAttribute('src');
  }
  // faixas pretas do próprio vídeo (filme em 2,39:1 dentro de 16:9): a área com imagem vira `clip.box`; os
  // quadros guardados são recortados (rosto, cor e IA sem as faixas) e o motor enquadra só a imagem
  try {
    const box = await contentBox(samples.filter((s) => s.frame).map((s) => s.frame!));
    if (box) {
      clip.box = box;
      for (const s of scenes) {
        s.frames = await Promise.all((s.frames ?? []).map((u) => cropTo(u, box)));
        s.thumb = s.frames[0] ?? s.thumb; s.aiFrame = s.frames[0];
      }
    }
  } catch { /* sem recorte: fica o quadro inteiro */ }
  return scenes;
}

const imgOf = (src: string) => new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });

/**
 * Área com imagem de um vídeo: linhas/colunas da borda que ficam pretas em TODOS os quadros olhados são faixa
 * (letterbox/pillarbox). Devolve a caixa em fração do quadro, ou nada se não tiver faixa (ou for pequena).
 */
export async function contentBox(frames: string[]): Promise<Clip['box'] | undefined> {
  if (frames.length < 6) return undefined;
  const pick = frames.filter((_, i) => i % Math.max(1, Math.floor(frames.length / 40)) === 0).slice(0, 40);
  let rows: Float32Array | null = null, cols: Float32Array | null = null, W = 0, H = 0;
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  for (const u of pick) {
    const im = await imgOf(u);
    W = c.width = im.width; H = c.height = im.height;
    ctx.drawImage(im, 0, 0);
    const d = ctx.getImageData(0, 0, W, H).data;
    rows ??= new Float32Array(H); cols ??= new Float32Array(W);
    // o mais claro que cada linha/coluna já ficou (média da linha, em qualquer quadro)
    for (let y = 0; y < H; y++) { let s = 0; for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; s += d[i] + d[i + 1] + d[i + 2]; } rows[y] = Math.max(rows[y], s / W / 3); }
    for (let x = 0; x < W; x++) { let s = 0; for (let y = 0; y < H; y++) { const i = (y * W + x) * 4; s += d[i] + d[i + 1] + d[i + 2]; } cols[x] = Math.max(cols[x], s / H / 3); }
  }
  if (!rows || !cols) return undefined;
  const LIM = 14;
  let y0 = 0, y1 = H - 1, x0 = 0, x1 = W - 1;
  while (y0 < H / 3 && rows[y0] < LIM) y0++;
  while (y1 > (H * 2) / 3 && rows[y1] < LIM) y1--;
  while (x0 < W / 3 && cols[x0] < LIM) x0++;
  while (x1 > (W * 2) / 3 && cols[x1] < LIM) x1--;
  // 1 px a mais pra dentro (borda borrada da faixa)
  const top = y0 > H * 0.02 ? (y0 + 1) / H : 0, bottom = y1 < H * 0.98 ? (y1 - 1) / H : 1;
  const left = x0 > W * 0.02 ? (x0 + 1) / W : 0, right = x1 < W * 0.98 ? (x1 - 1) / W : 1;
  if (!top && bottom === 1 && !left && right === 1) return undefined;
  return { x: +left.toFixed(4), y: +top.toFixed(4), w: +(right - left).toFixed(4), h: +(bottom - top).toFixed(4) };
}

/** Recorta um quadro guardado (JPEG) pra caixa dada. */
async function cropTo(u: string, b: NonNullable<Clip['box']>): Promise<string> {
  const im = await imgOf(u);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(im.width * b.w)); c.height = Math.max(1, Math.round(im.height * b.h));
  c.getContext('2d')!.drawImage(im, im.width * b.x, im.height * b.y, c.width, c.height, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.8);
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
