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
  whip_upleft: 'whip na diagonal pra cima e esquerda (borrão inclinado)',
  whip_upright: 'whip na diagonal pra cima e direita',
  whip_downleft: 'whip na diagonal pra baixo e esquerda',
  whip_downright: 'whip na diagonal pra baixo e direita',
  roll_left: 'rolo de filme (S_FilmRoll/offset): a imagem corre muito rápido de lado, repetida, e a nova chega correndo',
  roll_right: 'rolo de filme pra direita',
  roll_up: 'rolo de filme pra cima (a imagem corre na vertical, repetida)',
  roll_down: 'rolo de filme pra baixo',
  spin_ccw: 'giro no sentido anti-horário (borrão rotacional)',
  spinzoom_cw: 'gira meia volta e aproxima muito ao mesmo tempo',
  spinzoom_ccw: 'gira meia volta anti-horário aproximando',
  swing_cw: 'a cena nova entra inclinada e balança como pêndulo até assentar',
  swing_ccw: 'pêndulo pro outro lado',
  bounce: 'a cena nova entra pequena e cresce passando um pouco do tamanho (quica)',
  stretch_left: 'a imagem estica muito na horizontal pro lado esquerdo e a nova volta do esticado',
  stretch_right: 'esticar pra direita',
  stretch_up: 'esticar na vertical pra cima',
  stretch_down: 'esticar pra baixo',
  flip_x: 'a imagem vira como uma carta no eixo vertical (estreita até sumir e a nova abre)',
  flip_y: 'vira como carta no eixo horizontal (achata na altura)',
  tv: 'TV desligando: a imagem achata numa linha clara no meio e a nova abre dela',
  radial: 'borrão radial forte saindo do centro, sem a imagem crescer muito',
  invert: 'as cores invertem (negativo) por poucos quadros no corte',
  strobe: 'quadros alternando branco e preto no corte (strobe)',
  chroma: 'vermelho e azul se separam bastante no corte (aberração cromática forte)',
  leak: 'faixa de luz laranja passa pelo quadro no corte (light leak)',
  vhs: 'fita VHS: listras, faixas deslocadas e cor separada no corte',
  pixelate: 'a imagem vira quadradões (mosaico) no corte e volta nítida',
  glitchmix: 'faixas horizontais deslocadas misturando a cena velha e a nova',
  wipe_left: 'cortina/linear wipe: uma linha reta atravessa o quadro e a nova aparece atrás dela, indo pra esquerda',
  wipe_right: 'cortina indo pra direita',
  wipe_up: 'cortina subindo',
  wipe_down: 'cortina descendo',
  wipe_diag: 'cortina na diagonal',
  barn_h: 'a nova aparece numa faixa vertical no meio que abre pros lados (barn doors)',
  barn_v: 'faixa horizontal no meio que abre pra cima e pra baixo',
  iris_open: 'círculo no meio que cresce mostrando a nova (iris)',
  iris_close: 'a nova vem das bordas e fecha num círculo no meio',
  clock: 'ponteiro de relógio girando revela a nova (radial wipe)',
  blinds: 'várias faixas verticais abrindo juntas (venetian blinds)',
  diamond: 'losango no meio que cresce',
  heart: 'coração no meio que cresce mostrando a nova',
  star: 'estrela no meio que cresce',
  blocks: 'quadrados aparecendo em ordem aleatória (block dissolve)',
  burn: 'a nova aparece em manchas irregulares com borda laranja brilhando (film burn)',
  ink: 'a nova se espalha em manchas irregulares, como tinta',
  lumafade_bright: 'as partes claras da cena somem primeiro e a nova aparece nelas (luma fade)',
  lumafade_dark: 'as partes escuras somem primeiro',
  add: 'dissolver que clareia no meio (as duas somadas, additive dissolve)',
  crosszoom: 'dissolver com as duas imagens aproximando ao mesmo tempo',
  slide_left: 'a nova desliza por cima da antiga, que fica parada, indo pra esquerda',
  slide_right: 'deslizar por cima pra direita',
  slide_up: 'deslizar por cima pra cima',
  slide_down: 'deslizar por cima pra baixo',
  split_h: 'a cena antiga se parte ao meio e as metades saem pros lados',
  split_v: 'a antiga se parte e as metades saem pra cima e pra baixo',
  door_h: 'a nova chega em duas metades dos lados e fecha no meio',
  door_v: 'a nova chega em metades de cima e de baixo',
  slices_h: 'a antiga em faixas horizontais que saem alternando pros lados',
  slices_v: 'a antiga em faixas verticais que saem alternando pra cima e pra baixo',
  cube_left: 'cubo girando: a antiga encolhe pra um lado como face de cubo e a nova abre do outro',
  cube_right: 'cubo girando pro outro lado',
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
