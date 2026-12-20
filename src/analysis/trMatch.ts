import { Engine } from '../render/engine';
import { TRANSITIONS } from '../render/fx';
import { framesAt } from './analyze';
import type { GlitchBand, GlitchFrame, Recipe, TransitionId } from '../types';

/**
 * Qual transição da biblioteca é a da referência, por COMPARAÇÃO (não por palpite):
 * pega o último quadro limpo antes do trecho de transição (A) e o primeiro limpo depois (B), desenha cada transição
 * da biblioteca entre A e B com o próprio engine do Edyx (mesma duração medida pelo TransNetV2) e compara quadro a
 * quadro com a referência (cor + forma em 64 px). A nota é quanto a transição explica melhor que o corte seco
 * (1 = perfeito, 0 = igual ao corte seco). Abaixo do limite: nada é aplicado e o corte vai pra "Pra conferir".
 */
export type TrCandidate = { id: TransitionId; score: number };
export type TrMatch = { best?: TrCandidate; all: TrCandidate[]; cutErr: number; ref: string[]; edyx?: string[]; seq?: GlitchFrame[] };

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
function synth(base: Recipe, A: HTMLCanvasElement, B: HTMLCanvasElement, id: TransitionId, dOut: number, dIn: number, ts: number[], seq?: GlitchFrame[], fps?: number): HTMLCanvasElement[] {
  const W = A.width, H = A.height;
  const recipe: Recipe = {
    ...base, texts: [], overlays: [], layers: [], colorGrade: 'none', beats: [], fps: fps ?? base.fps,
    slots: [
      { id: 'A', start: 0, end: 1, clipId: 'A', clipOffset: 0, effect: 'none', intensity: 1, speed: 1, transitionOut: id, trDur: { out: dOut, in: dIn }, trSeq: seq } as any,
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

/** médias de cor por linha (S linhas) de um quadro */
function rows(c: HTMLCanvasElement) {
  const d = gray(c), out: number[][] = [];
  for (let y = 0; y < S; y++) { const m = [0, 0, 0]; for (let x = 0; x < S; x++) { const i = (y * S + x) * 4; m[0] += d[i]; m[1] += d[i + 1]; m[2] += d[i + 2]; } out.push(m.map((v) => v / S)); }
  return { d, out };
}

/**
 * Glitch colorido medido: em cada quadro do trecho, acha a linha que divide as 2 faixas e, em cada faixa, o ganho por
 * canal que leva o quadro limpo (A antes do corte; depois, B ou A) na referência. Faixa sem cor diferente = limpa.
 */
function measureGlitch(R: HTMLCanvasElement[], rel: number[], fps: number, A: HTMLCanvasElement, B: HTMLCanvasElement): GlitchFrame[] {
  const a = rows(A), b = rows(B);
  const fit = (F: ReturnType<typeof rows>, X: ReturnType<typeof rows>, y0: number, y1: number) => {
    const sf = [0, 0, 0], sx = [0, 0, 0];
    for (let y = y0; y < y1; y++) for (let c = 0; c < 3; c++) { sf[c] += F.out[y][c]; sx[c] += X.out[y][c]; }
    const g = sf.map((v, c) => Math.max(0, Math.min(3, (v + 4) / (sx[c] + 4)))) as [number, number, number];
    let e = 0;
    for (let y = y0; y < y1; y++) for (let x = 0; x < S; x++) { const i = (y * S + x) * 4; for (let c = 0; c < 3; c++) e += Math.abs(F.d[i + c] - Math.min(255, X.d[i + c] * g[c])); }
    return { g, e };
  };
  const out: GlitchFrame[] = [];
  R.forEach((cv, i) => {
    const k = Math.floor(rel[i] * fps + 1e-6), F = rows(cv);
    const bases = k < 0 ? [{ X: a, snap: false }] : [{ X: b, snap: false }, { X: a, snap: true }];
    let best: { e: number; y: number; top: GlitchBand; bot: GlitchBand } | null = null;
    for (let ys = Math.round(S * 0.2); ys <= Math.round(S * 0.8); ys += 2) {
      let top: { e: number; band: GlitchBand } | null = null;
      let bot: { e: number; band: GlitchBand } | null = null;
      for (const { X, snap } of bases) {
        const t = fit(F, X, 0, ys), u = fit(F, X, ys, S);
        if (!top || t.e < top.e) top = { e: t.e, band: { g: t.g, snap } };
        if (!bot || u.e < bot.e) bot = { e: u.e, band: { g: u.g, snap } };
      }
      const e = top!.e + bot!.e;
      if (!best || e < best.e) best = { e, y: ys / S, top: top!.band, bot: bot!.band };
    }
    // só cor forte de verdade (um canal ≥ 1,8x outro): escurecer/clarear a faixa não é glitch colorido
    const plain = (g: GlitchBand) => { if (g.g && Math.max(...g.g) / Math.max(0.05, Math.min(...g.g)) < 1.8) g.g = null; return g; };
    out.push({ k, y: +best!.y.toFixed(3), top: plain(best!.top), bot: plain(best!.bot) });
  });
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
  let ids = (only?.length ? only : TRANSITIONS.map((t) => t.id)).filter((id) => id !== 'cut');
  // Biblioteca grande (catálogo estilo After Effects): 1ª passada rápida com todas em imagem pequena e poucos quadros,
  // 2ª completa só com as 10 melhores (como o identify.py da skill replicar-edit). Glitch colorido é medido à parte.
  if (ids.length > 12) {
    const small = (c: HTMLCanvasElement) => { const k = document.createElement('canvas'); k.width = 96; k.height = Math.max(2, Math.round((96 * c.height) / c.width)); k.getContext('2d')!.drawImage(c, 0, 0, k.width, k.height); return k; };
    const As = small(A), Bs = small(B);
    const step = Math.max(1, Math.ceil(span.length / 6));
    const pick = span.map((r, i) => i).filter((i) => i % step === 0 || Math.abs(span[i]) <= 2 * f);
    const spanS = pick.map((i) => span[i]), Rs = pick.map((i) => R[i]);
    const errS = (frames: HTMLCanvasElement[]) => frames.reduce((s, c, i) => s + diff(gray(c), Rs[i]), 0) / frames.length;
    const coarse = ids.map((id) => ({ id, e: errS(synth(base, As, Bs, id, dOut, dIn, spanS)) })).sort((x, y) => x.e - y.e);
    const keep = new Set(coarse.slice(0, 10).map((x) => x.id));
    if (ids.includes('glitch_color')) keep.add('glitch_color');
    ids = ids.filter((id) => keep.has(id));
  }
  const all: TrCandidate[] = [];
  for (const id of ids) {
    const e = errOf(synth(base, A, B, id, dOut, dIn, span));
    all.push({ id, score: cutErr > 0 ? +(1 - e / cutErr).toFixed(3) : 0 });
  }
  // glitch colorido: as cores mudam a cada quadro, então são medidas na referência e repetidas (não sorteadas)
  let seq: GlitchFrame[] | undefined;
  if (ids.includes('glitch_color')) {
    seq = measureGlitch(span.map((r) => at(r)!), span, fps, A, B);
    const e = errOf(synth(base, A, B, 'glitch_color', dOut, dIn, span, seq, fps));
    const c = all.find((x) => x.id === 'glitch_color');
    if (c) c.score = cutErr > 0 ? +(1 - e / cutErr).toFixed(3) : 0;
    // sem faixa colorida nenhuma não é glitch colorido
    if (c && !seq.some((s) => s.top.g || s.bot.g)) c.score = Math.min(c.score, 0);
  }
  all.sort((x, y) => y.score - x.score);
  const res: TrMatch = { best: all[0], all, seq, cutErr: +cutErr.toFixed(2), ref: keepFrames ? span.map((r) => at(r)!.toDataURL('image/jpeg', 0.8)) : [] };
  if (keepFrames && all[0]) res.edyx = synth(base, A, B, all[0].id, dOut, dIn, span, all[0].id === 'glitch_color' ? seq : undefined, fps).map((c) => c.toDataURL('image/jpeg', 0.8));
  return res;
}
