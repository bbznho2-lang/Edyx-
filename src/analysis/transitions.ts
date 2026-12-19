import type { Recipe, Slot, TransitionId } from '../types';
import { spanAround, transnetFrames } from './transnet';
import { matchTransition } from './trMatch';
import { readTransitionsAI } from './transAI';

/**
 * Transições da referência, medidas (nunca chutadas):
 * 1. TransNetV2 diz onde cada passagem começa e termina (pico de 1 quadro = corte seco);
 * 2. cada transição da biblioteca é desenhada entre o quadro de antes e o de depois e comparada quadro a quadro com
 *    a referência; fica a que bater acima de ACCEPT;
 * 3. a IA (Claude e, se ligado, Gemini) só dá 2ª opinião: a sugestão dela vale se a medição também der nota
 *    ≥ CONFIRM e ficar perto da melhor. Nada bate: corte seco + "Pra conferir" com os quadros.
 * Flash medido no brilho (reference.ts) num corte que o TransNetV2 viu seco continua (flash de 1 quadro).
 */
export const ACCEPT = 0.3;
export const CONFIRM = 0.2;

export type TrReport = { measured: number; byAI: number; review: number; hard: number };

export async function readTransitions(ref: Blob, recipe: Recipe, fps: number, ai: { claude: boolean; gemini: boolean },
  onProgress: (label: string, p: number) => void): Promise<{ slots: Slot[]; report: TrReport } | null> {
  const fr = await transnetFrames(ref, (p) => onProgress('Achando onde cada transição começa e termina (TransNetV2)…', p * 0.4));
  if (!fr) return null;
  const slots = recipe.slots.map((s) => ({ ...s }));
  const report: TrReport = { measured: 0, byAI: 0, review: 0, hard: 0 };
  const flash = (t?: string) => t === 'flash_white' || t === 'flash_black' || t === 'double_flash';
  const spans = slots.slice(0, -1).map((s) => spanAround(fr, s.end));
  const soft = spans.map((sp, k) => (sp.hard ? -1 : k)).filter((k) => k >= 0);

  // 2ª opinião da IA nas passagens graduais (uma chamada por 6 passagens)
  const sugg: (TransitionId | undefined)[][] = soft.map(() => []);
  for (const [prov, on] of [['claude', ai.claude], ['gemini', ai.gemini]] as const) {
    if (!on || !soft.length) continue;
    try {
      const got = await readTransitionsAI(ref, slots, fps, (p) => onProgress(`A IA (${prov === 'claude' ? 'Claude' : 'Gemini'}) está dando a opinião dela…`, 0.4 + p * 0.15), prov, soft);
      soft.forEach((k, j) => sugg[j].push(got[k]));
    } catch (e) { console.warn('[edyx] 2ª opinião', prov, e); }
  }

  for (let k = 0; k < slots.length - 1; k++) {
    const s = slots[k], sp = spans[k];
    if (sp.hard) {
      report.hard++;
      // flash de luz medido no brilho continua; o resto vira corte seco (o TransNetV2 viu a troca num quadro só)
      if (!flash(s.transitionOut)) { s.transitionOut = 'cut'; s.trDur = undefined; }
      continue;
    }
    const j = soft.indexOf(k);
    onProgress('Comparando cada transição da biblioteca com a referência…', 0.55 + 0.45 * ((j + 1) / Math.max(1, soft.length)));
    let m;
    try { m = await matchTransition(ref, recipe, s.end, sp.a, sp.b, fps, undefined, true); } catch (e) { console.warn('[edyx] comparação', e); continue; }
    const best = m.best;
    const f = 1 / fps;
    const dur = { out: Math.max(f, s.end - sp.a + f / 2), in: Math.max(f, sp.b - s.end + f / 2) };
    const ais = (sugg[j] ?? []).filter((x): x is TransitionId => !!x && x !== 'cut');
    const confirmed = ais.map((id) => m.all.find((c) => c.id === id)).filter((c) => c && c.score >= CONFIRM && best && c.score >= best.score - 0.06)[0];
    if (best && best.score >= ACCEPT) {
      // medição manda; se a IA disse uma quase tão boa quanto, fica a dela (desempata o que a medida não separa)
      const pick = confirmed && confirmed.score >= best.score - 0.03 ? confirmed : best;
      s.transitionOut = pick.id; s.trDur = dur; s.trReview = undefined;
      s.trSeq = pick.id === 'glitch_color' ? m.seq : undefined; // glitch colorido: cores medidas quadro a quadro
      report.measured++;
    } else if (confirmed) {
      s.transitionOut = confirmed.id; s.trDur = dur; s.trReview = undefined;
      s.trSeq = confirmed.id === 'glitch_color' ? m.seq : undefined;
      report.byAI++;
    } else {
      // nem o flash lido no brilho vale sem a comparação confirmar (escuro borrado/glitch virava "flash preto")
      s.transitionOut = 'cut';
      s.trReview = { frames: m.ref, guess: ais[0] ?? best?.id, score: best?.score ?? 0 };
      report.review++;
    }
  }
  return { slots, report };
}
