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
/**
 * IA pelo servidor (app publicado): endereço da edge function `edyx-ai` do Supabase, configurado no build
 * (VITE_EDYX_AI_URL). Ela exige login (token da sessão do Supabase) e plano pago; a chave fica no servidor.
 * Sem isso configurado, só o modo local (chave da própria pessoa, pra teste) funciona.
 */
const SERVER_URL: string = (import.meta as any).env?.VITE_EDYX_AI_URL ?? '';
const SESSION = 'edyx-session-token';
export const serverAI = () => !!SERVER_URL;
function sessionToken(): string { try { return localStorage.getItem(SESSION) ?? ''; } catch { return ''; } }
export const hasAI = () => (serverAI() && !!sessionToken()) || getKey().startsWith('sk-');

export type Part = { type: 'text'; text: string } | { type: 'image'; source: { type: 'base64'; media_type: 'image/jpeg'; data: string } };
const img = (dataUrl: string): Part => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: dataUrl.split(',')[1] } });
export const txt = (text: string): Part => ({ type: 'text', text });

export async function ask(system: string, content: Part[], maxTokens = 2000): Promise<any> {
  // app publicado: pelo servidor (chave guardada lá, crédito do plano, cache)
  if (serverAI() && sessionToken() && !getKey().startsWith('sk-')) {
    const r = await fetch(SERVER_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${sessionToken()}` },
      body: JSON.stringify({ system, content, max_tokens: maxTokens }),
    });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(out.error ? `IA: ${out.error}.` : `A IA não respondeu (${r.status}).`);
    return JSON.parse(out.text);
  }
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

import { EFFECTS as FX_LIST, TRANSITIONS as TR_LIST } from './render/fx';
const EFFECTS: EffectId[] = FX_LIST.map((e) => e.id);
const TRANS: TransitionId[] = TR_LIST.map((t) => t.id);

/**
 * Olha 3 quadros de cada corte da referência e diz o que aconteceu ali: efeito, velocidade (slowed) e transição.
 * Só o que dá pra ver: se não tem efeito claro, "none".
 */
/** Overlays que a IA pode dizer que vê na referência (nome em português → overlay do Edyx). */
export const AI_OVERLAYS: Record<string, string> = {
  luz_quente: 'leak_warm', luz_fria: 'leak_cool', arco_iris: 'leak_rainbow', brilho_suave: 'glow', vinheta: 'vignette',
  grao: 'grain', poeira_riscos: 'dust', poeira_na_luz: 'dust_light', brasas: 'embers', faixas_cinema: 'letterbox',
  nevoa: 'fog', bokeh: 'bokeh', flare: 'flare', brilhos: 'sparkles', vhs: 'vhs',
};
const GRADES = ['none', 'teal_orange', 'bw', 'vintage', 'high_contrast'];

export async function readReference(slots: Slot[], frames: Sample[], onProgress: (p: number) => void):
  Promise<{ effect: EffectId; speed: 'auto' | number; transitionOut?: TransitionId; overlays: string[]; grade?: string }[]> {
  const near = (t: number) => frames.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a), frames[0]);
  const out: { effect: EffectId; speed: 'auto' | number; transitionOut?: TransitionId; overlays: string[]; grade?: string }[] = [];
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
      `overlays (camadas por cima da imagem, só as que você vê): ${Object.keys(AI_OVERLAYS).join(', ')}\n` +
      `cor (tratamento de cor do edit): ${GRADES.join(', ')}\n` +
      `Ignore a marca d'água do TikTok/Instagram e o nome do perfil.\n` +
      `Responda só JSON: {"cortes":[{"efeito":"...","velocidade":"...","transicao":"...","overlays":["..."],"cor":"..."}]} na mesma ordem.`,
    ));
    const res = await ask(
      'Você analisa edits de vídeo (TikTok/Reels) quadro a quadro. Descreva só o que dá pra ver nos quadros. ' +
      'Zoom: o enquadramento fecha (zoom_in) ou abre (zoom_out) entre o começo e o fim. Tremor: imagem tremida/deslocada. ' +
      'Light leak = manchas de luz colorida borradas (laranja/vermelha = luz_quente, azul/roxa = luz_fria) nas bordas ou passando. ' +
      'Se não houver efeito claro, use "none" e "cut". Não invente.',
      content, 900,
    );
    batch.forEach((_, k) => {
      const c = res.cortes?.[k] ?? {};
      const effect = EFFECTS.includes(c.efeito) ? c.efeito : 'none';
      const speed = c.velocidade === 'lenta' ? 0.5 : c.velocidade === 'rapida' ? 1.5 : 'auto';
      const transitionOut = TRANS.includes(c.transicao) ? c.transicao : undefined;
      const overlays = (Array.isArray(c.overlays) ? c.overlays : []).map((x: string) => AI_OVERLAYS[x]).filter(Boolean);
      const grade = GRADES.includes(c.cor) ? c.cor : undefined;
      out.push({ effect, speed, transitionOut, overlays, grade });
    });
    onProgress(Math.min(1, (i + BATCH) / slots.length));
  }
  return out;
}
