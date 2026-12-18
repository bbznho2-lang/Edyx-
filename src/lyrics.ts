// Letra de música que cresce palavra por palavra ("all" → "all rea-" → "all reason aside") vira vários textos, um
// por etapa, no tempo exato da referência. Pra pessoa, é UMA frase: corrigir o texto, a cor, o tamanho ou o lugar
// vale pra todas as etapas. Aqui: achar as etapas de uma frase e reescrever todas a partir da frase nova.
import type { TextItem } from './types';

const clean = (s: string) => s.toLowerCase().replace(/[-‐]+$/u, '').replace(/\s+/g, ' ').trim();

/** Ids das etapas da mesma frase (em ordem), ou só o próprio id se o texto não é etapa de letra. */
export function lyricGroup(texts: TextItem[], id: string): string[] {
  const list = [...texts].sort((a, b) => a.start - b.start);
  const i = list.findIndex((t) => t.id === id);
  if (i < 0) return [id];
  const linked = (a: TextItem, b: TextItem) =>
    b.start - a.end <= 0.5 && Math.abs(a.style.y - b.style.y) < 0.06 && clean(b.content).startsWith(clean(a.content)) && clean(a.content).length < clean(b.content).length;
  let lo = i, hi = i;
  while (lo > 0 && linked(list[lo - 1], list[lo])) lo--;
  while (hi < list.length - 1 && linked(list[hi], list[hi + 1])) hi++;
  return list.slice(lo, hi + 1).map((t) => t.id);
}

/** A frase inteira (a última etapa) do texto. */
export function lyricPhrase(texts: TextItem[], id: string): string {
  const g = lyricGroup(texts, id);
  return texts.find((t) => t.id === g[g.length - 1])?.content ?? '';
}

/** Cada etapa vira o começo da frase nova com o mesmo tanto de palavras (e o pedaço de palavra, se tinha). */
export function rewriteLyric(texts: TextItem[], id: string, phrase: string): TextItem[] {
  const g = lyricGroup(texts, id);
  if (g.length < 2) return texts.map((t) => (t.id === id ? { ...t, content: phrase } : t));
  const words = phrase.trim().split(/\s+/);
  const oldFinal = clean(lyricPhrase(texts, id)).split(' ');
  const scale = words.length / Math.max(1, oldFinal.length);
  const stage = (old: string): string => {
    const partial = /[-‐]$/u.test(old.trim());
    const ow = clean(old).split(' ').filter(Boolean);
    if (!partial) return words.slice(0, Math.max(1, Math.min(words.length, Math.round(ow.length * scale)))).join(' ');
    // última palavra pela metade: mesmo número de palavras inteiras + o mesmo tanto de letras da próxima
    const whole = Math.min(words.length - 1, Math.round((ow.length - 1) * scale));
    const next = words[whole] ?? '';
    const part = next.slice(0, Math.max(1, Math.min(next.length - 1, ow[ow.length - 1].length)));
    return [...words.slice(0, whole), part + (part.length < next.length ? '-' : '')].join(' ');
  };
  const set = new Set(g);
  const last = g[g.length - 1];
  return texts.map((t) => (!set.has(t.id) ? t : { ...t, content: t.id === last ? phrase.trim() : stage(t.content) }));
}
