// IA do Edyx (Claude). Lê o pedido da pessoa, reconhece personagens nas cenas e copia efeitos e velocidade da referência.
//
// MODO LOCAL: a chave fica só no navegador de quem está usando (localStorage) e é enviada direto pra API da Anthropic.
// Serve pra você testar no seu computador. No app publicado, a chamada passa por uma edge function do Supabase
// e a chave fica guardada lá, nunca no navegador do cliente (ver CLAUDE.md, fase 1).

import type { EffectId, Scene, Slot, TransitionId } from './types';
import type { Sample } from './analysis/analyze';

const KEY = 'edyx-ai-key';
export const AI_MODEL = 'claude-haiku-5-5';

export function getKey(): string {
  try { return localStorage.getItem(KEY) ?? ''; } catch { return ''; }
}
export function setKey(k: string) {
  try { k ? localStorage.setItem(KEY, k.trim()) : localStorage.removeItem(KEY); } catch {}
}
export const hasAI = () => getKey().startsWith('sk-');

type Part = { type: 'text'; text: string } | { type: 'image'; source: { type: 'base64'; media_type: 'image/jpeg'; data: string } };
const img = (dataUrl: string): Part => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: dataUrl.split(',')[1] } });
const txt = (text: string): Part => ({ type: 'text', text });

async function ask(system: string, content: Part[], maxTokens = 2000): Promise<any> {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': getKey(),
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({ model: AI_MODEL, max_tokens: maxTokens, system, messages: [{ role: 'user', content }] }),
  });
  if (res.status === 401) throw new Error('A chave da IA não foi aceita. Confira se copiou ela inteira.');
  if (!res.ok) throw new Error(`A IA não respondeu (${res.status}).`);
  const data = await res.json();
  const text: string = data.content?.map((c: any) => c.text ?? '').join('') ?? '';
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('A IA respondeu num formato inesperado.');
  return JSON.parse(m[0]);
}

/** Marca só as cenas que combinam com o pedido (personagem, aparência, clima). Devolve os ids que combinam. */
export async function matchScenes(brief: string, scenes: Scene[], onProgress: (p: number) => void): Promise<Set<string>> {
  const withFrame = scenes.filter((s) => s.aiFrame);
  const keep = new Set<string>();
  const BATCH = 16;
  for (let i = 0; i < withFrame.length; i += BATCH) {
    const batch = withFrame.slice(i, i + BATCH);
    const content: Part[] = [txt(`Pedido da pessoa: "${brief}"\n\nAbaixo estão ${batch.length} cenas numeradas.`)];
    batch.forEach((s, k) => { content.push(txt(`Cena ${k}:`)); content.push(img(s.aiFrame!)); });
    content.push(txt('Quais cenas atendem ao pedido? Responda só JSON: {"cenas":[números]}'));
    const out = await ask(
      'Você escolhe cenas para um edit de vídeo. Siga o pedido ao pé da letra no que é visual: personagem e aparência ' +
      '(barba, cabelo, roupa), quantidade de pessoas, plano (close, plano aberto), clima, cenas com texto na tela. ' +
      'Na dúvida sobre uma cena, deixe de fora. Se o pedido não tiver nenhum critério visual sobre as cenas, devolva todas.',
      content, 500,
    );
    (out.cenas ?? []).forEach((n: number) => batch[n] && keep.add(batch[n].id));
    onProgress(Math.min(1, (i + BATCH) / withFrame.length));
  }
  return keep;
}

const EFFECTS: EffectId[] = ['none', 'zoom_in', 'zoom_out', 'shake', 'speed_ramp', 'glitch', 'rgb_split', 'blur_in', 'beat_pulse', 'spin_in', 'mirror'];
const TRANS: TransitionId[] = ['cut', 'flash_white', 'flash_black', 'blur', 'glitch'];

/**
 * Olha 3 quadros de cada corte da referência e diz o que aconteceu ali: efeito, velocidade (slowed) e transição.
 * Só o que dá pra ver: se não tem efeito claro, "none".
 */
export async function readReference(slots: Slot[], frames: Sample[], onProgress: (p: number) => void):
  Promise<{ effect: EffectId; speed: 'auto' | number; transitionOut?: TransitionId }[]> {
  const near = (t: number) => frames.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a), frames[0]);
  const out: { effect: EffectId; speed: 'auto' | number; transitionOut?: TransitionId }[] = [];
  const BATCH = 6;
  for (let i = 0; i < slots.length; i += BATCH) {
    const batch = slots.slice(i, i + BATCH);
    const content: Part[] = [];
    batch.forEach((s, k) => {
      const d = s.end - s.start;
      content.push(txt(`Corte ${k} (${d.toFixed(2)} s): quadros no começo, meio e fim.`));
      [0.15, 0.5, 0.88].forEach((f) => { const fr = near(s.start + d * f); if (fr?.frame) content.push(img(fr.frame)); });
    });
    content.push(txt(
      `Para cada corte diga o efeito de câmera/edição visível, a velocidade e a transição pro próximo corte.\n` +
      `efeito: ${EFFECTS.join(', ')}\nvelocidade: "normal", "lenta" (slowed / câmera lenta, movimento arrastado ou com rastro) ou "rapida"\n` +
      `transicao: ${TRANS.join(', ')}\n` +
      `Responda só JSON: {"cortes":[{"efeito":"...","velocidade":"...","transicao":"..."}]} na mesma ordem.`,
    ));
    const res = await ask(
      'Você analisa edits de vídeo (TikTok/Reels) quadro a quadro. Descreva só o que dá pra ver nos quadros. ' +
      'Zoom: o enquadramento fecha (zoom_in) ou abre (zoom_out) entre o começo e o fim. Tremor: imagem tremida/deslocada. ' +
      'Se não houver efeito claro, use "none" e "cut". Não invente.',
      content, 900,
    );
    batch.forEach((_, k) => {
      const c = res.cortes?.[k] ?? {};
      const effect = EFFECTS.includes(c.efeito) ? c.efeito : 'none';
      const speed = c.velocidade === 'lenta' ? 0.5 : c.velocidade === 'rapida' ? 1.5 : 'auto';
      const transitionOut = TRANS.includes(c.transicao) ? c.transicao : undefined;
      out.push({ effect, speed, transitionOut });
    });
    onProgress(Math.min(1, (i + BATCH) / slots.length));
  }
  return out;
}
