import { Engine } from '../render/engine';
import { TRANSITIONS } from '../render/fx';
import { framesAt } from './analyze';
import type { Recipe, TransitionId } from '../types';

/**
 * Qual transição da biblioteca é a da referência, por COMPARAÇÃO (não por palpite):
 * pega o último quadro limpo antes do trecho de transição (A) e o primeiro limpo depois (B), desenha cada transição
 * da biblioteca entre A e B com o próprio engine do Edyx (mesma duração medida pelo TransNetV2) e compara quadro a
 * quadro com a referência (cor + forma em 64 px). A nota é quanto a transição explica melhor que o corte seco
 * (1 = perfeito, 0 = igual ao corte seco). Abaixo do limite: nada é aplicado e o corte vai pra "Pra conferir".
 */
export type TrCandidate = { id: TransitionId; score: number };
export type TrMatch = { best?: TrCandidate; all: TrCandidate[]; cutErr: number; ref: string[]; edyx?: string[] };

const S = 64;
const gray = (c: HTMLCanvasElement) => {
  const k = document.createElement('canvas'); k.width = S; k.height = S;
  const x = k.getContext('2d', { willReadFrequently: true })!; x.drawImage(c, 0, 0, S, S);
  return x.getImageData(0, 0, S, S).data;
};
/** diferença média por pixel (RGB 0–255) */
const diff = (a: Uint8ClampedArray, b: Uint8ClampedArray) => { let e = 0; for (let i = 0; i < a.length; i += 4) e += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]); return e / (a.length / 4) / 3; };
const copy = (c: HTMLCanvasElement) => { const k = document.createElement('canvas'); k.width = c.width; k.height = c.height; k.getContext('2d')!.drawImage(c, 0, 0); return k; };

/** Desenha a transição `id` entre A e B (corte em t = 1 s), nos tempos `ts` (relativos ao corte). */
function synth(base: Recipe, A: HTMLCanvasElement, B: HTMLCanvasElement, id: TransitionId, dOut: number, dIn: number, ts: number[]): HTMLCanvasElement[] {
  const W = A.width, H = A.height;
  const recipe: Recipe = {
    ...base, texts: [], overlays: [], layers: [], colorGrade: 'none', beats: [],
    slots: [
      { id: 'A', start: 0, end: 1, clipId: 'A', clipOffset: 0, effect: 'none', intensity: 1, speed: 1, transitionOut: id, trDur: { out: dOut, in: dIn } } as any,
      { id: 'B', start: 1, end: 2, clipId: 'B', clipOffset: 0, effect: 'none', intensity: 1, speed: 1, transitionOut: 'cut' } as any,
    ],
  } as Recipe;
  const clip = (cid: string) => ({ id: cid, name: cid, url: '', duration: 10, width: W, height: H } as any);
  const snap = { recipe, clips: [clip('A'), clip('B')], audio: { kind: 'none' } as any };
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const eng = new Engine(cv, () => snap as any);
  const out: HTMLCanvasElement[] = [];
  // anda do começo do trecho até o fim, como no export (o "empurrar"/"dissolver" guarda o último quadro de A)
  const all = [...new Set([-dOut - 0.04, ...ts])].sort((a, b) => a - b);
  for (const rt of all) {
    const t = 1 + rt;
    eng.frameOverride = t < 1 ? A : B;
    eng.draw(t);
    if (ts.includes(rt)) out.push(copy(cv));
  }
  eng.frameOverride = undefined;
  eng.destroy?.();
  return out;
}

/**
 * Compara as transições da biblioteca no trecho [a, b] (TransNetV2) em volta do corte `cut` da referência.
 * `only`: testa só estas (ex.: as que a IA sugeriu); sem isso testa todas.
 */
export async function matchTransition(ref: Blob, base: Recipe, cut: number, a: number, b: number, fps: number, only?: TransitionId[], keepFrames = false): Promise<TrMatch> {
  const f = 1 / fps;
  const nOut = Math.max(1, Math.round((cut - a) / f) + 1), nIn = Math.max(1, Math.round((b - cut) / f) + 1);
  // quadros da referência: 2 limpos antes, o trecho, 2 limpos depois (no meio do quadro: (k+0,5)/fps)
  const rel: number[] = [];
  for (let k = -nOut - 2; k <= nIn + 1; k++) rel.push(+((k + 0.5) * f).toFixed(4));
  const shots = new Map<number, HTMLCanvasElement>();
  const W = 192;
  await framesAt(ref, rel.map((r) => cut + r), W, (t, c) => { shots.set(+(t - cut).toFixed(4), copy(c)); });
  const at = (r: number) => shots.get(+r.toFixed(4)) ?? [...shots.entries()].sort((x, y) => Math.abs(x[0] - r) - Math.abs(y[0] - r))[0]?.[1];
  const A = at(rel[0]), B = at(rel[rel.length - 1]);
  if (!A || !B) return { all: [], cutErr: 0, ref: [] };
  const span = rel.slice(1, -1);
  const R = span.map((r) => gray(at(r)!));
  const dOut = nOut * f, dIn = nIn * f;
  const errOf = (frames: HTMLCanvasElement[]) => frames.reduce((s, c, i) => s + diff(gray(c), R[i]), 0) / frames.length;
  const cutErr = errOf(synth(base, A, B, 'cut', dOut, dIn, span));
  const ids = (only?.length ? only : TRANSITIONS.map((t) => t.id)).filter((id) => id !== 'cut');
  const all: TrCandidate[] = [];
  for (const id of ids) {
    const e = errOf(synth(base, A, B, id, dOut, dIn, span));
    all.push({ id, score: cutErr > 0 ? +(1 - e / cutErr).toFixed(3) : 0 });
  }
  all.sort((x, y) => y.score - x.score);
  const res: TrMatch = { best: all[0], all, cutErr: +cutErr.toFixed(2), ref: keepFrames ? span.map((r) => at(r)!.toDataURL('image/jpeg', 0.8)) : [] };
  if (keepFrames && all[0]) res.edyx = synth(base, A, B, all[0].id, dOut, dIn, span).map((c) => c.toDataURL('image/jpeg', 0.8));
  return res;
}
