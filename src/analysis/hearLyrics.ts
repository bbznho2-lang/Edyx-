// Letra da música pelo SOM (Whisper no aparelho): cada palavra com o tempo em que é cantada.
// - Referência com letra na tela: a leitura (OCR) erra letra com brilho/flash; a frase ouvida corrige a escrita,
//   o tempo das etapas continua o medido nos quadros (exato).
// - Sem letra na referência: a letra ouvida entra no edit palavra por palavra, no tempo exato do canto.
import { decodeAudio } from './audio';
import { uid } from '../store';
import { soundOf } from '../render/sound';
import { lyricPhrases, LYRIC_STYLE } from '../lyricsOverlay';
import { rewriteLyric } from '../lyrics';
import type { Recipe, TextItem, TextStyle } from '../types';

export type Word = { w: string; s: number; e: number };
export type HearProgress = (label: string, p?: number) => void;

const cache = new Map<string, Promise<Word[]>>();

/** Computador: ouvido maior (~250 MB na 1ª vez, acerta bem mais letra cantada); celular: o menor (~80 MB). */
export function earSize(): 'base' | 'small' {
  const mem = (navigator as any).deviceMemory as number | undefined;
  const phone = matchMedia('(pointer: coarse)').matches && innerWidth < 900;
  return phone || (mem != null && mem < 4) ? 'base' : 'small';
}

/** Som em 16 kHz mono (o que o Whisper ouve). */
async function to16k(buf: AudioBuffer): Promise<Float32Array> {
  const n = Math.ceil(buf.duration * 16000);
  const ctx = new OfflineAudioContext(1, n, 16000);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.start();
  return (await ctx.startRendering()).getChannelData(0);
}

/** Frases que o Whisper inventa em trecho só instrumental. */
const JUNK = /^(♪+|[\s.,!?-]*|thank you\.?|thanks for watching!?|music|\[.*\]|\(.*\))$/i;

/** Ouve o som (URL ou arquivo) e devolve as palavras com tempo (em segundos do arquivo). */
export function hearWords(src: string | Blob, onProgress: HearProgress = () => {}, size: 'base' | 'small' = earSize()): Promise<Word[]> {
  const key = (typeof src === 'string' ? src : `${src.size}:${(src as File).name ?? ''}`) + size;
  let p = cache.get(key);
  if (p) return p;
  p = (async () => {
    onProgress('Abrindo o som…');
    const buf = await decodeAudio(src);
    if (!buf) throw new Error('o vídeo não tem som');
    const audio = await to16k(buf);
    const worker = new Worker(new URL('./whisperWorker.ts', import.meta.url), { type: 'module' });
    try {
      return await new Promise<Word[]>((resolve, reject) => {
        worker.onmessage = (ev) => {
          const m = ev.data;
          if (m.type === 'download') onProgress('Baixando o ouvido da IA (só na 1ª vez)…', m.p);
          else if (m.type === 'hearing') onProgress('Ouvindo a música…');
          else if (m.type === 'done') resolve((m.words as Word[]).filter((x) => !JUNK.test(x.w)));
          else if (m.type === 'error') reject(new Error(m.message));
        };
        worker.onerror = (e) => reject(new Error(e.message || 'o ouvido da IA não abriu'));
        worker.postMessage({ audio, size }, [audio.buffer]);
      });
    } finally { worker.terminate(); }
  })();
  cache.set(key, p);
  p.catch(() => cache.delete(key));
  return p;
}

const letters = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Semelhança 0–1 entre dois textos (distância de edição nas letras). */
export function likeness(a: string, b: string): number {
  const x = letters(a).replace(/'/g, ''), y = letters(b).replace(/'/g, '');
  if (!x.length || !y.length) return 0;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[y.length] / Math.max(x.length, y.length);
}

/** Tempo do arquivo de som → tempo do edit (início da música e velocidade do painel Áudio). */
function toEdit(r: Recipe) {
  const snd = soundOf(r);
  return (t: number) => (t - snd.start) / snd.speed;
}

/** Palavra escrita no jeito da letra do edit: sem pontuação; minúscula se a letra do edit é minúscula. */
function styled(heard: string, like?: string) {
  const w = heard.replace(/[“”"]/g, '').replace(/[.,!?;:]+$/g, '').replace(/^[¿¡]/, '');
  return like && like === like.toLowerCase() ? w.toLowerCase() : w;
}

/**
 * Corrige a escrita das frases de letra lidas na tela com o que foi ouvido no mesmo tempo.
 * Só troca quando a frase ouvida é parecida (mesma frase, letras erradas) — nunca põe outra frase no lugar.
 */
export function fixLyricsByEar(r: Recipe, words: Word[]): { texts: TextItem[]; fixed: number } {
  let texts = [...(r.texts ?? [])];
  const at = toEdit(r);
  let fixed = 0;
  for (const g of lyricPhrases(texts)) {
    const items = g.map((id) => texts.find((t) => t.id === id)!).filter(Boolean);
    if (!items.length) continue;
    const a = Math.min(...items.map((t) => t.start)), b = Math.max(...items.map((t) => t.end));
    const final = items[items.length - 1].content;
    const n = letters(final).split(' ').filter(Boolean).length;
    // palavras cantadas na janela da frase (com folga: a letra costuma entrar um pouco antes/depois do canto)
    const heard = words.filter((x) => at(x.s) >= a - 0.6 && at(x.s) <= b + 0.3);
    if (!heard.length) continue;
    // o melhor trecho de palavras seguidas com mais ou menos o mesmo tamanho da frase lida
    let best = '', score = 0;
    for (let i = 0; i < heard.length; i++) {
      for (let k = Math.max(1, n - 1); k <= n + 1 && i + k <= heard.length; k++) {
        const cand = heard.slice(i, i + k).map((x) => styled(x.w, final)).join(' ');
        const s = likeness(cand, final);
        if (s > score) { score = s; best = cand; }
      }
    }
    const bar = items.some((t) => t.review) ? 0.45 : 0.6;
    if (!best || score < bar || score >= 0.999 || letters(best) === letters(final)) continue;
    texts = g.length > 1 ? rewriteLyric(texts, g[g.length - 1], best) : texts.map((t) => (t.id === g[0] ? { ...t, content: best, review: undefined } : t));
    texts = texts.map((t) => (g.includes(t.id) ? { ...t, review: undefined } : t));
    fixed++;
  }
  return { texts, fixed };
}

/** Palavras ouvidas → frases (pausa > 0,6 s, pontuação ou 7 palavras fecham a frase). */
export function phrasesOf(words: Word[]): Word[][] {
  const out: Word[][] = [];
  let cur: Word[] = [];
  for (const x of words) {
    const prev = cur[cur.length - 1];
    if (prev && (x.s - prev.e > 0.6 || cur.length >= 7 || /[.!?,;]$/.test(prev.w))) { out.push(cur); cur = []; }
    cur.push(x);
  }
  if (cur.length) out.push(cur);
  return out;
}

/** Letra ouvida → textos do edit, palavra por palavra, cada uma no tempo em que é cantada. */
export function lyricsFromWords(r: Recipe, words: Word[], style: TextStyle = LYRIC_STYLE): TextItem[] {
  const at = toEdit(r);
  const endT = r.slots.length ? r.slots[r.slots.length - 1].end : Infinity;
  const phrases = phrasesOf(words)
    .map((p) => p.map((x) => ({ ...x, s: at(x.s), e: at(x.e) })).filter((x) => x.s >= 0 && x.s < endT - 0.1))
    .filter((p) => p.length);
  const lower = style === LYRIC_STYLE;
  const out: TextItem[] = [];
  phrases.forEach((p, k) => {
    const next = phrases[k + 1]?.[0]?.s ?? endT;
    const last = p[p.length - 1];
    // a frase fica na tela até a próxima começar (no máximo 1,5 s depois da última palavra)
    const end = Math.min(endT, next - 0.02, last.e + 1.5);
    const txt = p.map((x) => styled(x.w, lower ? 'a' : undefined));
    p.forEach((x, i) => {
      const s = Math.max(0, x.s);
      const e = i === p.length - 1 ? end : Math.max(s + 0.05, p[i + 1].s);
      if (e - s < 0.03) return;
      out.push({ id: uid(), start: s, end: e, content: txt.slice(0, i + 1).join(' '), anim: 'none', style: { ...style } });
    });
  });
  return out;
}
