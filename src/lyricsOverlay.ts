// Letra da música colada pela pessoa vira overlay de texto no edit, no ritmo dele.
// - Se a referência tem letra (frases que crescem palavra por palavra), cada linha colada toma o lugar de uma
//   frase dela: mesmo tempo, mesmas etapas, mesmo estilo. É o jeito mais fiel de "trocar a letra".
// - Sem letra na referência: as linhas são distribuídas pelo edit, cada uma num grupo de cortes, e as palavras
//   entram uma por uma (como nos edits de TikTok), no estilo de letra (Arial estreita, amarela, com brilho).
import { uid } from './store';
import { lyricGroup, rewriteLyric } from './lyrics';
import { DEFAULT_TEXT_STYLE, type Recipe, type TextItem, type TextStyle } from './types';

export const LYRIC_STYLE: TextStyle = {
  ...DEFAULT_TEXT_STYLE, font: 'Arimo', weight: 400, size: 0.03, color: '#e9ff4a', stroke: undefined,
  shadow: { color: '#e9ff4a', blur: 0.35 }, y: 0.62, stretch: 0.8,
};

export const lyricLines = (text: string) => text.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);

/** Frases de letra que já estão no edit (grupos de etapas), em ordem de tempo. */
export function lyricPhrases(texts: TextItem[]): string[][] {
  const seen = new Set<string>();
  const out: string[][] = [];
  for (const t of [...texts].sort((a, b) => a.start - b.start)) {
    if (seen.has(t.id)) continue;
    const g = lyricGroup(texts, t.id);
    g.forEach((id) => seen.add(id));
    // frase de uma etapa só também conta se veio da letra da referência (senão a letra antiga ficava misturada)
    if (g.length > 1 || t.fromReference) out.push(g);
  }
  return out;
}

/** As etapas só andam pra frente: uma etapa nunca mostra menos que a anterior. */
function forward(texts: TextItem[], g: string[]): TextItem[] {
  const order = g.map((id) => texts.find((t) => t.id === id)!).filter(Boolean).sort((a, b) => a.start - b.start);
  const fix = new Map<string, string>();
  let prev = '';
  for (const t of order) {
    const cur = fix.get(t.id) ?? t.content;
    const bare = (x: string) => x.replace(/[-‐]$/u, '');
    if (prev && bare(prev).length >= bare(cur).length && bare(prev).startsWith(bare(cur))) fix.set(t.id, prev);
    prev = fix.get(t.id) ?? cur;
  }
  return fix.size ? texts.map((t) => (fix.has(t.id) ? { ...t, content: fix.get(t.id)! } : t)) : texts;
}

/** Etapas de uma linha: cada palavra entra num momento, a frase inteira fica até o fim. */
function stages(line: string, start: number, end: number, style: TextStyle): TextItem[] {
  const words = line.split(' ');
  // as palavras entram nos primeiros 60% do tempo (dá pra ler a frase inteira no fim)
  const step = Math.min(0.45, ((end - start) * 0.6) / Math.max(1, words.length));
  return words.map((_, i) => ({
    id: uid(), start: start + i * step, end: i === words.length - 1 ? end : start + (i + 1) * step,
    content: words.slice(0, i + 1).join(' '), anim: 'none' as const, style: { ...style },
  }));
}

/**
 * Coloca a letra no edit. Devolve os textos novos e quantas linhas entraram.
 * replace = tira a letra que já estava (da referência) e põe a nova no lugar.
 */
export function placeLyrics(r: Recipe, text: string): { texts: TextItem[]; placed: number; mode: 'ref' | 'beat' } {
  const lines = lyricLines(text);
  let texts = [...(r.texts ?? [])];
  if (!lines.length) return { texts, placed: 0, mode: 'beat' };
  const phrases = lyricPhrases(texts);
  if (phrases.length) {
    // troca frase por frase; frase da referência que sobrou sai (ficaria a letra antiga misturada)
    phrases.forEach((g, k) => {
      if (k < lines.length) { texts = g.length > 1 ? rewriteLyric(texts, g[0], lines[k]) : texts.map((t) => (t.id === g[0] ? { ...t, content: lines[k] } : t)); texts = forward(texts, g); }
      else { const drop = new Set(g); texts = texts.filter((t) => !drop.has(t.id)); }
    });
    const last = phrases[Math.min(lines.length, phrases.length) - 1];
    const lastEnd = Math.max(...texts.filter((t) => last.includes(t.id)).map((t) => t.end));
    const style = texts.find((t) => t.id === last[last.length - 1])?.style ?? LYRIC_STYLE;
    // linhas a mais que as frases da referência: continuam depois, no mesmo estilo
    const extra = lines.slice(phrases.length);
    const endT = r.slots.length ? r.slots[r.slots.length - 1].end : lastEnd;
    if (extra.length && endT - lastEnd > 0.6) texts.push(...spread(r, extra, lastEnd + 0.1, endT, style));
    return { texts, placed: Math.min(lines.length, phrases.length) + (endT - lastEnd > 0.6 ? extra.length : 0), mode: 'ref' };
  }
  const endT = r.slots.length ? r.slots[r.slots.length - 1].end : 0;
  texts.push(...spread(r, lines, 0, endT, LYRIC_STYLE));
  return { texts, placed: lines.length, mode: 'beat' };
}

/** Linhas espalhadas entre a e b, cada uma começando num corte (o ritmo do edit). */
function spread(r: Recipe, lines: string[], a: number, b: number, style: TextStyle): TextItem[] {
  const cuts = [a, ...r.slots.map((s) => s.start).filter((t) => t > a + 0.2 && t < b - 0.3), b];
  const span = (b - a) / lines.length;
  const out: TextItem[] = [];
  let t0 = a;
  lines.forEach((line, k) => {
    const want = a + span * (k + 1);
    // termina no corte mais perto do tempo ideal (a frase muda junto com a imagem)
    const t1 = k === lines.length - 1 ? b : cuts.reduce((best, c) => (c > t0 + 0.6 && Math.abs(c - want) < Math.abs(best - want) ? c : best), want);
    out.push(...stages(line, t0, Math.min(b, t1), style));
    t0 = Math.min(b, t1);
  });
  return out.filter((t) => t.end - t.start > 0.03);
}
