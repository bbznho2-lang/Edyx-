import { ask, img, txt, type Part } from '../ai';
import { framesAt } from './analyze';
import type { Slot, TransitionId } from '../types';

/**
 * Transições estilo After Effects lidas pela IA (Claude) na passagem de cada corte: uma tira com os 4 quadros
 * antes e os 4 depois do corte (quadro a quadro, no fps da referência), numerados. A IA vê o que a leitura por
 * números não separa (zoom, giro, whip, desfoque, glitch, dissolver, flash). O que ela não vê com clareza = "cut".
 */
export const DESC: Record<string, string> = {
  cut: 'corte seco (a imagem troca de um quadro pro outro, sem nada no meio)',
  flash_white: 'flash branco (1–3 quadros brancos ou estourados no corte)',
  flash_black: 'escurece pro preto (fade/flash preto) e volta na outra cena',
  double_flash: 'dois flashes brancos seguidos',
  exposure: 'luz/exposição sobe muito no corte (estoura sem chegar no branco puro)',
  dissolve: 'dissolver (as duas imagens misturadas, uma por cima da outra)',
  whip_left: 'whip pan pra esquerda (imagem borrada na horizontal passando)', whip_right: 'whip pan pra direita',
  whip_up: 'whip pra cima (borrão vertical)', whip_down: 'whip pra baixo',
  push_left: 'empurrar: a cena nova entra deslizando e empurra a antiga (sem borrão forte)', push_right: 'empurrar pra direita',
  push_up: 'empurrar pra cima', push_down: 'empurrar pra baixo',
  zoom_thru: 'zoom in pelo corte (a imagem cresce rápido antes e a nova chega grande e assenta, com borrão radial)',
  zoom_back: 'zoom out pelo corte (imagem encolhe/abre)',
  spin: 'giro (a imagem gira rápido no corte, borrão rotacional)',
  shake: 'impacto/tremor forte bem no corte',
  glitch: 'glitch (RGB separado, faixas deslocadas, ruído digital)',
  glitch_color: 'glitch colorido (o quadro em faixas horizontais pintadas de magenta, ciano, amarelo ou vermelho, piscando)',
  blur_dark: 'escurecer desfocando (a imagem escurece e borra no fim do corte; a próxima entra escura e borrada e foca)',
  rgb_blur: 'RGB borrado (canais vermelho/azul se afastam com borrão e a imagem escurece até a próxima)',
  blur: 'desfoque (as imagens ficam desfocadas no corte, sem direção)',
};

async function strip(ref: Blob, at: number, fps: number): Promise<string> {
  const W = 150;
  const ts = Array.from({ length: 8 }, (_, j) => +(at + (j - 4 + 0.5) / fps).toFixed(4));
  const shots: HTMLCanvasElement[] = [];
  await framesAt(ref, ts, W, (_t, c) => { const k = document.createElement('canvas'); k.width = c.width; k.height = c.height; k.getContext('2d')!.drawImage(c, 0, 0); shots.push(k); });
  if (!shots.length) return '';
  const h = shots[0].height;
  const out = document.createElement('canvas');
  out.width = W * shots.length; out.height = h + 16;
  const x = out.getContext('2d')!;
  x.fillStyle = '#000'; x.fillRect(0, 0, out.width, out.height);
  shots.forEach((s, i) => {
    x.drawImage(s, i * W, 16, W, h);
    x.fillStyle = i < 4 ? '#ffd400' : '#3cf'; x.font = 'bold 12px sans-serif';
    x.fillText(`${i < 4 ? 'A' : 'B'}${i < 4 ? 4 - i : i - 3}`, i * W + 4, 12);
  });
  // linha do corte
  x.fillStyle = '#f00'; x.fillRect(4 * W - 1, 0, 2, out.height);
  return out.toDataURL('image/jpeg', 0.8);
}

export async function readTransitionsAI(ref: Blob, slots: Slot[], fps: number, onProgress: (p: number) => void, provider: 'claude' | 'gemini' = 'claude', which?: number[]): Promise<(TransitionId | undefined)[]> {
  const ids = Object.keys(DESC) as TransitionId[];
  const out: (TransitionId | undefined)[] = slots.map(() => undefined);
  const BATCH = 6;
  // só as passagens pedidas (as que o TransNetV2 viu como transição gradual); sem lista, todas
  const list = which ?? Array.from({ length: Math.max(0, slots.length - 1) }, (_, k) => k);
  for (let i = 0; i < list.length; i += BATCH) {
    const idx = list.slice(i, i + BATCH);
    const content: Part[] = [];
    const shown: number[] = [];
    for (const k of idx) {
      const s = await strip(ref, slots[k].end, fps);
      if (!s) continue;
      shown.push(k);
      content.push(txt(`Passagem ${shown.length}: quadros seguidos; A4..A1 = fim do corte de antes, B1..B4 = começo do corte seguinte (linha vermelha = corte).`));
      content.push(img(s));
    }
    if (!content.length) continue;
    content.push(txt(
      `Para cada passagem, qual transição de edição (estilo After Effects/CapCut) acontece no corte?\nOpções:\n` +
      ids.map((id) => `- ${id}: ${DESC[id]}`).join('\n') +
      `\nCâmera que já anda ou balança dentro de um plano só NÃO é transição. Ignore a marca d'água do TikTok. ` +
      `Se não tiver certeza, responda "cut".\nResponda só JSON, uma por passagem, na ordem (${shown.length} no total): {"passagens":["id", ...]}`,
    ));
    try {
      const sys = 'Você é editor de vídeo e reconhece transições quadro a quadro. Seja rigoroso: só diga o que vê nos quadros.';
      // uma 2ª tentativa: o servidor às vezes demora/falha numa chamada
      const res = await ask(sys, content, 600, provider).catch(() => ask(sys, content, 600, provider));
      const got: unknown[] = Array.isArray(res.passagens) ? res.passagens : [];
      got.forEach((p, j) => {
        const id = (typeof p === 'string' ? p : (p as { transicao?: string })?.transicao) as TransitionId;
        if (j < shown.length && ids.includes(id)) out[shown[j]] = id;
      });
    } catch (e) { console.warn('[edyx] IA não leu as transições', e); }
    onProgress(Math.min(1, (i + BATCH) / Math.max(1, list.length)));
  }
  return out;
}
