// Escolhe pra cada corte da referência a cena mais parecida: mesmo tipo de plano (tamanho do rosto: close,
// médio, aberto), mesma quantidade de movimento, brilho e cor parecidos e duração que cabe no corte.
// Tudo medido no navegador, sem IA. Quando nenhuma cena parece, usa a mais próxima e marca o corte.
import { assignScenes, framesAt, videoIndex } from './analyze';
import { embed, similarity } from './clip';
import { faceDistance, facesIn, type FaceHit } from './faces';
import type { CastMember, Look, Recipe, Scene, ShotFeatures, Slot } from '../types';

/** Rostos (com quem é) de cada corte da referência e de cada cena, guardados até montar o elenco. */
const refHits: FaceHit[][] = [];
const sceneHits = new Map<string, FaceHit[]>();
const biggest = (hits: FaceHit[]) => hits.reduce<FaceHit | null>((a, b) => (!a || b.size > a.size ? b : a), null);

const SW = 64, SH = 36;

function colorStats(ctx: CanvasRenderingContext2D) {
  const d = ctx.getImageData(0, 0, SW, SH).data;
  let lum = 0, lum2 = 0, sat = 0, warm = 0;
  const n = d.length / 4;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const l = (0.3 * r + 0.59 * g + 0.11 * b) / 255;
    lum += l; lum2 += l * l;
    sat += mx ? (mx - mn) / mx : 0;
    warm += (r - b) / 255;
  }
  const bright = lum / n;
  return { bright, con: Math.sqrt(Math.max(0, lum2 / n - bright * bright)), sat: sat / n, warm: warm / n, px: d };
}
function motionOf(a: Uint8ClampedArray, b: Uint8ClampedArray) {
  let s = 0;
  for (let i = 0; i < a.length; i += 4) s += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
  return Math.min(1, s / (a.length / 4) / 3 / 60); // 0 parado … 1 muito movimento
}
/** diferença média de cinza (0–255) entre 2 quadros RGBA do mesmo tamanho */
function grayDiff(a: Uint8ClampedArray, b: Uint8ClampedArray) {
  let s = 0;
  for (let i = 0; i < a.length; i += 4) s += Math.abs((a[i] * 0.299 + a[i + 1] * 0.587 + a[i + 2] * 0.114) - (b[i] * 0.299 + b[i + 1] * 0.587 + b[i + 2] * 0.114));
  return s / (a.length / 4);
}
const loadImg = (src: string) => new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });

/** Mede os cortes da referência (quadro do meio pra rosto e cor; 25% e 75% pra movimento). */
export async function referenceFeatures(src: Blob | string, slots: Slot[], onProgress: (p: number) => void, useFaces = true): Promise<ShotFeatures[]> {
  const small = document.createElement('canvas'); small.width = SW; small.height = SH;
  const sctx = small.getContext('2d', { willReadFrequently: true })!;
  const out: ShotFeatures[] = [];
  let faces = useFaces;
  refHits.length = 0;
  // quadros de cada corte decodificados numa passada só (em lotes): movimento em 1,2 s, cor no meio, rostos no meio
  // (e a 30% se no meio não tiver rosto)
  const plan = slots.map((s) => {
    const d = s.end - s.start, iv = Math.min(1.2, d * 0.8), t1 = s.start + (d - iv) / 2;
    // r0/r1: 0,15 s no meio do corte (dentro dele), pra comparar com o movimento dos trechos das cenas
    const h = Math.min(0.075, d * 0.3);
    return { a: t1, b: t1 + iv, m: s.start + d * 0.5, f: s.start + d * 0.3, d, iv, r0: s.start + d * 0.5 - h, r1: s.start + d * 0.5 + h };
  });
  const k4 = (t: number) => (+Math.max(0, t).toFixed(4)).toString();
  const BATCH = 10;
  for (let k0 = 0; k0 < slots.length; k0 += BATCH) {
    const k1 = Math.min(slots.length, k0 + BATCH);
    const stats = new Map<string, ReturnType<typeof colorStats>>();
    const bigs = new Map<string, HTMLCanvasElement>();
    const need: number[] = [], faceT = new Set<string>();
    for (let k = k0; k < k1; k++) {
      const p = plan[k];
      need.push(p.a, p.b, p.m, p.r0, p.r1);
      faceT.add(k4(p.m)); // o quadro do meio fica guardado sempre: rosto e IA de imagem
      if (faces) { need.push(p.f); if (p.d > 0.5) faceT.add(k4(p.f)); }
    }
    await framesAt(src, need, 640, (t, frame) => {
      sctx.drawImage(frame, 0, 0, SW, SH);
      const cs = colorStats(sctx);
      stats.set(k4(t), { ...cs, px: cs.px.slice() });
      if (faceT.has(k4(t))) {
        const c = document.createElement('canvas');
        c.width = frame.width; c.height = frame.height;
        c.getContext('2d')!.drawImage(frame, 0, 0);
        bigs.set(k4(t), c);
      }
    });
    const embs = await embed(plan.slice(k0, k1).map((p) => bigs.get(k4(p.m))).filter(Boolean) as HTMLCanvasElement[]);
    const embOf = new Map<number, number[] | null>();
    { let j = 0; for (let k = k0; k < k1; k++) if (bigs.get(k4(plan[k].m))) embOf.set(k, embs[j++]); }
    for (let k = k0; k < k1; k++) {
      const p = plan[k];
      const a = stats.get(k4(p.a)), b = stats.get(k4(p.b)), m = stats.get(k4(p.m));
      if (!a || !b || !m) { out.push({ face: 0, fx: -1, fy: -1, faceOk: false, motion: 0, bright: 0.3, sat: 0.3, warm: 0, con: 0.2 }); refHits[k] = []; continue; }
      let hits: FaceHit[] = [];
      if (faces) {
        try {
          const cm = bigs.get(k4(p.m));
          if (cm) hits = await facesIn(cm);
          const cf = bigs.get(k4(p.f));
          if (!hits.length && cf) hits = await facesIn(cf);
        } catch { faces = false; } // sem os modelos de rosto: compara só o resto
      }
      refHits[k] = hits;
      const fi = biggest(hits) ?? { size: 0, x: -1, y: -1 };
      const q0 = stats.get(k4(p.r0)), q1 = stats.get(k4(p.r1));
      const rate = q0 && q1 ? grayDiff(q0.px, q1.px) / ((p.r1 - p.r0) / 0.15) : undefined;
      out.push({ face: fi.size, fx: fi.x, fy: fi.y, faceOk: faces, rate, motion: Math.min(1, motionOf(a.px, b.px) * Math.sqrt(1.2 / Math.max(0.1, p.iv))), bright: m.bright, sat: m.sat, warm: m.warm, con: m.con, emb: embOf.get(k) ?? null });
      onProgress((k + 1) / slots.length);
    }
  }
  return out;
}

/** Mede as cenas (com os 2 quadros guardados de cada uma). Só as que ainda não foram medidas. */
export async function sceneFeatures(scenes: Scene[], onProgress: (p: number) => void, useFaces = true): Promise<Scene[]> {
  const small = document.createElement('canvas'); small.width = SW; small.height = SH;
  const sctx = small.getContext('2d', { willReadFrequently: true })!;
  let faces = useFaces;
  const out: Scene[] = [];
  for (let k = 0; k < scenes.length; k++) {
    const sc = scenes[k];
    if (sc.features && (sc.features.faceOk || !faces) && sc.features.emb !== undefined || !sc.frames?.length) { out.push(sc); continue; }
    const imgs = await Promise.all(sc.frames.slice(0, 2).map(loadImg));
    sctx.drawImage(imgs[0], 0, 0, SW, SH);
    const a = colorStats(sctx);
    let motion = -1; // cena curta (só 1 quadro guardado): movimento desconhecido
    if (imgs[1]) { sctx.drawImage(imgs[1], 0, 0, SW, SH); motion = motionOf(a.px, colorStats(sctx).px); }
    let hits: FaceHit[] = [];
    if (faces) {
      try {
        hits = await facesIn(imgs[0]);
        if (!hits.length && imgs[1]) hits = await facesIn(imgs[1]); // virou de costas no começo: tenta o 2º quadro
      } catch { faces = false; }
    }
    sceneHits.set(sc.id, hits);
    const fi: { size: number; x: number; y: number; mouth?: number } = biggest(hits) ?? { size: 0, x: -1, y: -1 };
    const [emb] = await embed([imgs[0]]);
    out.push({ ...sc, features: { face: fi.size, fx: fi.x, fy: fi.y, mouth: fi.mouth, faceOk: faces, motion, bright: a.bright, sat: a.sat, warm: a.warm, con: a.con, emb } });
    onProgress((k + 1) / scenes.length);
  }
  return out;
}

/** Diferença entre dois planos (0 = iguais). */
export function shotDistance(r: ShotFeatures, s: ShotFeatures) {
  let d = 0;
  if (r.faceOk && s.faceOk) {
    // tipo de plano pesa mais: close com close, plano aberto com plano aberto
    const fr = r.face, fs = s.face;
    // edit de closes (mediana dos rostos > 0,3): corte da referência sem rosto achado (de lado, borrado) quase sempre é
    // close também; cena sem ninguém (mão, chão, paisagem) não é cena boa ali. Entre as com rosto, a mais fechada ganha.
    const closeEdit = refTypicalFace > 0.3;
    if (closeEdit && fr === 0) d += fs > 0 ? Math.max(0, refTypicalFace - fs) * 2.5 : 1.8;
    else if ((fr > 0) !== (fs > 0)) d += closeEdit ? 1.8 : 1.2;
    else d += Math.abs(Math.log((fr + 0.04) / (fs + 0.04))) * 1.1;
    // cena BOA, não cena igual à da referência: rosto perto do meio do quadro e boca fechada (falando fica feio no edit)
    if (fs > 0 && (s.fx ?? -1) >= 0) d += Math.abs(s.fx! - 0.5) * 1.2 + Math.abs((s.fy ?? 0.45) - 0.45) * 0.5;
    if (fs > 0 && (s.mouth ?? 0) > 0.06) d += Math.min(1, ((s.mouth ?? 0) - 0.06) / 0.06) * 0.9;
  }
  if (r.motion >= 0 && s.motion >= 0) d += Math.abs(r.motion - s.motion) * 1.4;
  d += Math.abs(r.bright - s.bright) * 1.2;
  d += Math.abs(r.sat - s.sat) * 0.6;
  d += Math.abs(r.warm - s.warm) * 0.6;
  // cena quase preta e sem ninguém (escuro entre planos, faixa preta): só serve pra corte da referência igual
  if (s.bright < 0.08 && !(s.face > 0) && (r.bright > 0.15 || r.face > 0)) d += 1.5;
  // jeito da imagem (pose, enquadramento, lugar, clima): pesa mais que cor e brilho
  // clima da imagem (pose, luz) pesa pouco: não é pra achar a mesma cena da referência
  const sim = similarity(r.emb, s.emb);
  if (sim != null) d += (1 - sim) * EMB_W;
  return d;
}
/** peso da IA de imagem na escolha da cena */
export const EMB_W = 1;
/** abaixo disso a cena escolhida não tem o jeito do corte da referência */
export const SIM_BAD = 0.5;

/** Por que a cena não combina (pra mostrar no corte). */
export function mismatchReason(r: ShotFeatures, s: ShotFeatures): string {
  const why: string[] = [];
  if (r.faceOk && s.faceOk) {
    const kind = (f: number) => (f === 0 ? 'sem rosto' : f > 0.32 ? 'close' : f > 0.14 ? 'plano médio' : 'plano aberto');
    if (kind(r.face) !== kind(s.face)) why.push(`referência é ${kind(r.face)}, a cena é ${kind(s.face)}`);
  }
  if (r.motion >= 0 && s.motion >= 0 && Math.abs(r.motion - s.motion) > 0.35) why.push(r.motion > s.motion ? 'referência tem mais movimento' : 'cena tem mais movimento');
  if (Math.abs(r.bright - s.bright) > 0.3) why.push(r.bright > s.bright ? 'cena mais escura' : 'cena mais clara');
  return why.join('; ') || 'pouco parecida';
}

/**
 * Distribui as cenas pelos cortes: os pares mais parecidos primeiro (todo mundo contra todo mundo), sem repetir
 * cena enquanto houver cena livre. `keepManual` mantém os cortes em que a pessoa escolheu a cena.
 */
export type Keep = 'none' | 'manual' | 'assigned';
export function matchScenesToReference(slots: Slot[], scenes: Scene[], keep: Keep = 'none', cast?: Pick<Recipe, 'people' | 'cast' | 'otherShow'>, bad?: Set<string>): Slot[] {
  const rule = cast ? castRule({ ...cast, slots: (cast as { slots?: Slot[] }).slots ?? slots }) : null;
  let pool = scenes.filter((s) => s.enabled && s.features);
  // cenas com quem não está no edit ficam de fora (se sobrar cena suficiente)
  if (rule && rule.allowed.size && !(rule.solo && rule.main !== undefined)) { // (um ator só: ver abaixo)
    const clean = pool.filter((p) => !(p.features!.people ?? []).some((id) => !rule.allowed.has(id)));
    if (clean.length >= Math.min(4, slots.length)) pool = clean;
  }
  // edit de um ator só: só entram cenas com o personagem (nada de mão, sapato, tapete ou outra pessoa). Se tem
  // menos cenas dele que cortes, a mesma cena dá mais de um corte, cada um num trecho diferente dela
  const onlyMain = !!rule?.solo && rule.main !== undefined;
  if (onlyMain) {
    const mains = pool.filter((p) => (p.features!.people ?? []).includes(rule!.main!));
    if (mains.length) pool = mains;
  }
  if (!pool.length || slots.some((s) => !s.refFeat)) return slots;
  const result = slots.map((s) => ({ ...s }));
  // corte achado quadro a quadro nos vídeos (aligned) é medida, não escolha: nunca é trocado ao recombinar
  const kept = (s: Slot) => (keep !== 'none' && !!s.aligned && !!s.clipId)
    || (!!s.sceneId && (keep === 'assigned' || (keep === 'manual' && !!s.manual)) && pool.some((p) => p.id === s.sceneId));
  const todo = result.map((_s, i) => i).filter((i) => !kept(result[i]));
  const used = new Set<string>(result.filter(kept).filter((s) => s.sceneId).map((s) => s.sceneId!));
  // trechos de cada cena já usados (cena longa dá vários cortes, cada um num momento bem longe do outro)
  const usedWins = new Map<string, [number, number][]>();
  const motion = motionTrack(pool);
  const rates = slots.map((s) => s.refFeat?.rate).filter((v): v is number => v !== undefined).sort((a, b) => a - b);
  const refMid = rates.length ? rates[rates.length >> 1] : 0;
  // trecho da cena: o momento que mais mexe (a referência é um edit: câmera e gente andando no ritmo), longe dos
  // trechos já usados (2º uso de uma cena tem que parecer outro plano, não o mesmo 1 s depois). w = início (0,1 s)
  const windowOf = (sc: Scene, need: number) => {
    const len = sc.end - sc.start, taken = usedWins.get(sc.id) ?? [];
    const gap = Math.max(1.2, need);
    const cands: number[] = [];
    if (len <= need + 0.1) cands.push(sc.start);
    else for (let o = sc.start + Math.min(0.1, (len - need) / 2); o + need <= sc.end + 1e-6; o += 0.15) cands.push(o);
    let best: { w: number; off: number; m: number; c: number } | null = null;
    for (const off of cands) {
      if (taken.some(([a, b]) => off < b + gap && off + need > a - gap)) continue;
      const w = +off.toFixed(1);
      if (bad?.has(`${sc.id}@${w}`)) continue;
      const m = motion.at(sc, off, Math.max(need, 0.6));
      // sem índice de quadros (projeto reaberto): o começo da cena, como antes
      const c = m < 0 ? (off - sc.start) * 0.01 : -m + (off - sc.start) / Math.max(1, len) * 0.05;
      if (!best || c < best.c) best = { w, off, m, c };
    }
    return best ? { w: best.w, off: best.off, m: best.m } : null;
  };
  while (todo.length) {
    // pares possíveis com as cenas ainda livres (se acabaram, libera todas de novo)
    let free = pool.filter((p) => !used.has(p.id));
    if (onlyMain) free = pool; // só cenas do personagem: a mesma cena volta, em outro trecho
    if (!free.length) { used.clear(); free = pool; }
    let best = { i: -1, j: -1, cost: Infinity, w: 0, off: 0 };
    for (const i of todo) {
      const sl = result[i];
      // trecho do vídeo que o corte usa (slowed usa menos vídeo)
      const need = (sl.end - sl.start) * (typeof sl.speed === 'number' ? Math.min(1, sl.speed) : 1);
      const near = new Set([result[i - 1]?.sceneId, result[i + 1]?.sceneId].filter(Boolean));
      // a referência não tem câmera lenta nesse corte: cena mais curta que o corte ficaria lenta → fora
      const refSlow = typeof sl.speed === 'number' && sl.speed < 0.95;
      for (let j = 0; j < free.length; j++) {
        const sc = free[j], len = sc.end - sc.start;
        const win = windowOf(sc, need);
        if (!win) continue;
        // cena mais curta que o corte: o engine desacelera ela (sourceTime). Custa pouco: com 4 (antes), sem slowed na
        // referência, os closes curtos do personagem saíam e sobravam planos longos (chão, costas, outra pessoa)
        const short = len < need ? Math.min(refSlow ? 1.5 : 1.2, (need - len) / need * (refSlow ? 1.5 : 1.2)) : 0;
        const uses = usedWins.get(sc.id)?.length ?? 0;
        const cost = shotDistance(sl.refFeat!, sc.features!) + castCost(rule, sl.refFeat!, sc.features!) + short
          + moveCost(sl.refFeat!, win.m, motion.high, refMid, motion.mid)
          // cena repetida só depois de usar todas as novas, e nunca no corte do lado
          + (uses ? 2.5 + uses * 0.5 : 0) + (near.has(sc.id) ? 6 : 0);
        if (cost < best.cost) best = { i, j, cost, w: win.w, off: win.off };
      }
    }
    if (best.i < 0) break; // nenhum trecho sobrando
    const sl = result[best.i], sc = free[best.j];
    const need = (sl.end - sl.start) * (typeof sl.speed === 'number' ? Math.min(1, sl.speed) : 1), len = sc.end - sc.start;
    const offset = len > need ? Math.min(best.off, sc.end - need) : sc.start;
    usedWins.set(sc.id, [...(usedWins.get(sc.id) ?? []), [offset, offset + need]]);
    result[best.i] = {
      ...sl, clipId: sc.clipId, sceneId: sc.id, clipOffset: +offset.toFixed(3), clipEnd: sc.end,
      mismatch: (() => {
        // o aviso olha o mesmo de antes (plano, movimento, cor, pessoa) e, à parte, o jeito da imagem
        const sim = similarity(sl.refFeat!.emb, sc.features!.emb);
        // só o plano e a pessoa (sem o custo de movimento, repetição e trecho): o resto não é "cena errada"
        const base = shotDistance(sl.refFeat!, sc.features!) + castCost(rule, sl.refFeat!, sc.features!) - (sim != null ? (1 - sim) * EMB_W : 0);
        // a cena não precisa ser igual à da referência: "!" só quando é bem diferente no tipo de plano/pessoa
        if (base > 1.6) return castCost(rule, sl.refFeat!, sc.features!) >= 1.6 ? 'sem a mesma pessoa da referência' : mismatchReason(sl.refFeat!, sc.features!);
        return undefined;
      })(),
      look: lookFor(sl.refFeat!, sc.features!),
      win: best.w,
      anchor: sc.features!.fx !== undefined && sc.features!.fx >= 0 && sc.features!.fy !== undefined && sc.features!.fy >= 0 ? { x: sc.features!.fx, y: sc.features!.fy } : undefined,
    };
    used.add(sc.id);
    todo.splice(todo.indexOf(best.i), 1);
  }
  return result;
}

/** Distribui as cenas: pela semelhança com a referência quando já dá pra comparar; senão, em ordem. */
/**
 * Cortes que repetem a imagem de um corte anterior da referência (edit que mostra as cenas e depois repete na
 * mesma ordem) recebem a mesma cena e o mesmo ponto do original. O tempo, efeito e transição continuam os do
 * próprio corte (lidos da referência).
 */
export function applyRepeats(slots: Slot[]): Slot[] {
  const byId = new Map(slots.map((s) => [s.id, s]));
  return slots.map((s) => {
    if (!s.repeatOf) return s;
    const o = byId.get(s.repeatOf);
    if (!o || (!o.clipId && !o.flat)) return s;
    return {
      ...s, sceneId: o.sceneId, clipId: o.clipId, clipOffset: o.clipOffset, clipEnd: o.clipEnd, frame: o.frame, look: o.look, anchor: o.anchor,
      flat: o.flat, mismatch: o.mismatch, aligned: o.aligned, keys: o.keys, keysOn: o.keysOn,
      ...(o.aligned ? { speed: o.speed, curve: o.curve } : {}),
    };
  });
}

/** tamanho de rosto típico dos cortes da referência (mediana dos que têm rosto); usado no corte sem rosto achado */
let refTypicalFace = 0;

export function distribute(slots: Slot[], scenes: Scene[], keep: Keep = 'none', cast?: Pick<Recipe, 'people' | 'cast' | 'otherShow' | 'badWins'>, bad?: Set<string>): Slot[] {
  const faces = slots.map((x) => x.refFeat?.face ?? 0).filter((v) => v > 0).sort((a, b) => a - b);
  // só vale se a maior parte dos cortes com rosto é close (edit de personagem)
  refTypicalFace = faces.length >= 4 ? faces[Math.floor(faces.length / 2)] : 0;
  // trechos de cena recusados (sem o personagem) ficam recusados em toda escolha nova
  if (!bad && cast?.badWins?.length) bad = new Set(cast.badWins);
  // só os cortes originais recebem cena nova; os que repetem copiam a do original (e não gastam cena)
  if (slots.some((s) => s.repeatOf)) {
    const own = slots.filter((s) => !s.repeatOf);
    const done = new Map(distributeOwn(own, scenes, keep, cast, bad).map((s) => [s.id, s]));
    return withGlobalLook(applyRepeats(slots.map((s) => done.get(s.id) ?? s)), scenes);
  }
  return withGlobalLook(distributeOwn(slots, scenes, keep, cast, bad), scenes);
}

/**
 * Cor e luz do edit todo: a mediana dos cortes da referência contra a das cenas escolhidas. Edit de outra série
 * quase sempre tem um tratamento de cor próprio (quente, claro, saturado); corte a corte a diferença é ruidosa
 * (e escurecia), mas no edit todo ela é firme. Vale em todo corte sem cor medida no quadro exato.
 */
export function withGlobalLook(slots: Slot[], scenes: Scene[]): Slot[] {
  const byId = new Map(scenes.map((s) => [s.id, s]));
  const pairs = slots.filter((s) => !s.flat && !s.look?.exact && s.refFeat && s.sceneId && byId.get(s.sceneId)?.features)
    .map((s) => [s.refFeat!, byId.get(s.sceneId!)!.features!] as const);
  if (pairs.length < 3) return slots;
  const med = (a: number[]) => [...a].sort((p, q) => p - q)[a.length >> 1];
  const cl = (v: number, a: number, b: number) => +Math.max(a, Math.min(b, v)).toFixed(3);
  const r = (k: 'bright' | 'sat' | 'warm') => med(pairs.map((p) => p[0][k]));
  const s = (k: 'bright' | 'sat' | 'warm') => med(pairs.map((p) => p[1][k]));
  const rc = med(pairs.map((p) => p[0].con ?? 0)), sc = med(pairs.map((p) => p[1].con ?? 0));
  const contrast = cl(rc && sc ? (rc + 0.02) / (sc + 0.02) : 1, 0.9, 1.2);
  // cor de CADA corte: a da referência naquele corte contra a da cena escolhida (corte P&B fica P&B, corte frio fica
  // frio); brilho/saturação/temperatura com a mediana do edit misturada (30%) pra não pular demais entre cortes.
  // Antes era só a mediana com limites curtos (saturação ≥ 0,75, quente ±0,15): edit frio e lavado saía quente.
  const gB = (r('bright') + 0.03) / (s('bright') + 0.03), gS = (r('sat') + 0.02) / (s('sat') + 0.02), gW = r('warm') - s('warm');
  return slots.map((x) => {
    if (x.flat || x.look?.exact) return x;
    const f = x.sceneId ? byId.get(x.sceneId)?.features : undefined, rf = x.refFeat;
    if (!f || !rf) return { ...x, look: { bright: cl(gB, 0.85, 1.6), contrast, saturate: cl(gS, 0, 1.5), warm: cl(gW, -0.3, 0.3), global: true } };
    const bw = rf.sat < 0.04;
    return { ...x, look: {
      bright: cl(0.7 * (rf.bright + 0.03) / (f.bright + 0.03) + 0.3 * gB, 0.85, 1.6),
      contrast,
      saturate: bw ? 0 : cl(0.7 * (rf.sat + 0.02) / (f.sat + 0.02) + 0.3 * gS, 0.2, 1.5),
      warm: cl(0.7 * (rf.warm - f.warm) + 0.3 * gW, -0.3, 0.3),
      global: true,
    } };
  });
}

/**
 * Edit de um ator só: confere no próprio vídeo, no meio do trecho escolhido de cada corte, se o personagem está lá
 * (a cena foi medida só no começo; no meio às vezes já é outra pessoa, ex.: o de bigode). Trecho sem ele, ou com
 * outra pessoa dos vídeos que não pode aparecer, vai pra lista `bad` e as cenas são escolhidas de novo (até 3 vezes).
 */
export async function keepMainOnly(slots: Slot[], scenes: Scene[], recipe: Recipe, fileOf: (clipId: string) => Blob | undefined, onProgress?: (p: number) => void): Promise<Slot[]> {
  const rule = castRule({ ...recipe, slots });
  if (!rule?.solo || rule.main === undefined) return slots;
  const people = recipe.people ?? [];
  const main = people.find((p) => p.id === rule.main);
  if (!main?.d) return slots;
  const others = people.filter((p) => p.inScenes && !rule.allowed.has(p.id) && p.d);
  const { framesAt } = await import('./analyze');
  const { facesIn } = await import('./faces');
  const bad = new Set<string>();
  const ok = new Set<string>();
  let cur = slots;
  for (let round = 0; round < 3; round++) {
    const check = cur.filter((s) => !s.repeatOf && !s.aligned && s.sceneId && s.clipId && !ok.has(`${s.sceneId}@${s.win ?? 0}`));
    if (!check.length) break;
    let found = 0;
    const byClip = new Map<string, Slot[]>();
    for (const s of check) byClip.set(s.clipId!, [...(byClip.get(s.clipId!) ?? []), s]);
    let done = 0;
    for (const [clipId, list] of byClip) {
      const file = fileOf(clipId);
      if (!file) continue;
      // 2 quadros por trecho (a 30% e 75%): o personagem tem que estar nos dois
      const len = (s: Slot) => (s.end - s.start) * (typeof s.speed === 'number' ? s.speed : 1); // trecho do vídeo usado (slowed usa menos)
      const times = list.flatMap((s) => [s.clipOffset + len(s) * 0.3, s.clipOffset + len(s) * 0.75]);
      const seen = new Map<number, boolean>();
      const frames: [number, HTMLCanvasElement][] = [];
      await framesAt(file, times, 640, (t, c) => { const k = document.createElement('canvas'); k.width = c.width; k.height = c.height; k.getContext('2d')!.drawImage(c, 0, 0); frames.push([t, k]); });
      for (const [t, c] of frames) {
        const hits = await facesIn(c);
        const isMain = hits.some((h) => faceDistance(h.d, main.d!) < 0.5 && others.every((o) => faceDistance(h.d, o.d!) > faceDistance(h.d, main.d!)));
        const isOther = hits.some((h) => others.some((o) => faceDistance(h.d, o.d!) < 0.45 && faceDistance(h.d, o.d!) < faceDistance(h.d, main.d!)));
        seen.set(+t.toFixed(2), isMain && !isOther);
      }
      for (const s of list) {
        const a = seen.get(+(s.clipOffset + len(s) * 0.3).toFixed(2));
        const b = seen.get(+(s.clipOffset + len(s) * 0.75).toFixed(2));
        const key = `${s.sceneId}@${s.win ?? 0}`;
        if (a === false && b === false) { bad.add(key); found++; } else ok.add(key);
        onProgress?.(Math.min(1, (round + ++done / check.length) / 3));
      }
    }
    if (!found) break;
    cur = distribute(cur, scenes, 'manual', recipe, bad);
  }
  recipe.badWins = [...bad];
  return cur;
}

function distributeOwn(slots: Slot[], scenes: Scene[], keep: Keep = 'none', cast?: Pick<Recipe, 'people' | 'cast' | 'otherShow'>, bad?: Set<string>): Slot[] {
  const canMatch = slots.length > 0 && slots.every((s) => s.refFeat) && scenes.some((s) => s.enabled && s.features);
  if (canMatch) return matchScenesToReference(slots, scenes, keep, cast, bad);
  const base = keep === 'none' ? slots.map((s) => ({ ...s, sceneId: undefined })) : keep === 'manual' ? slots.map((s) => (s.manual ? s : { ...s, sceneId: undefined })) : slots;
  return assignScenes(base, scenes, keep !== 'none').map((s) => ({ ...s, mismatch: undefined }));
}

/**
 * Correção de cor pra cena ficar com a cor do plano da referência: brilho, contraste, saturação e calor,
 * comparando as medidas dos dois. Limitada pra não estragar a imagem quando os planos são muito diferentes.
 */
export function lookFor(r: ShotFeatures, s: ShotFeatures): Look {
  const cl = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
  return {
    bright: +cl((r.bright + 0.03) / (s.bright + 0.03), 0.88, 1.18).toFixed(3),
    contrast: +cl(r.con && s.con ? (r.con + 0.02) / (s.con + 0.02) : 1, 0.92, 1.12).toFixed(3),
    saturate: +cl((r.sat + 0.03) / (s.sat + 0.03), 0.8, 1.25).toFixed(3),
    warm: +cl(r.warm - s.warm, -0.1, 0.1).toFixed(3),
  };
}

/**
 * Elenco: junta os rostos da referência e das cenas por pessoa (mesmo rosto = distância < 0,47; grupos parecidos juntam depois) e marca em cada
 * corte e cada cena quem aparece. Assim o corte com a ruiva recebe uma cena com a ruiva, e cena com outra
 * pessoa que não está no edit fica de fora.
 */
export function buildCast(slots: Slot[], scenes: Scene[]): { slots: Slot[]; scenes: Scene[]; people: CastMember[] } {
  type G = { id: number; kind: 'ref' | 'sc' | 'both'; sum: number[]; n: number; all: number[][]; crop: string; cropSize: number; inRef: Set<number>; inScenes: Set<string> };
  const groups: G[] = [];
  const mean = (g: G) => g.sum.map((v) => v / g.n);
  // distância média até os rostos do grupo (e não até o "rosto médio": a média de muitos rostos fica parecida
  // com qualquer um e puxava pessoas diferentes pro mesmo grupo, ex.: o loiro e o de bigode viravam um só)
  const avgTo = (g: G, d: number[]) => g.all.reduce((s, x) => s + faceDistance(x, d), 0) / g.all.length;
  // limites: dentro da referência (um edit curto, quase sempre a mesma pessoa em luz e ângulo diferentes) aceita
  // mais diferença; nas cenas, menos; entre referência e cenas só junta rosto bem parecido (mesmo ator), senão
  // atores parecidos de séries diferentes viravam a mesma pessoa
  const SAME_REF = 0.56, SAME = 0.5, CROSS = 0.45, MEAN_SAME = 0.42;
  const limit = (a: G['kind'], b: G['kind']) => (a === 'ref' && b === 'ref' ? SAME_REF : a === 'both' || b === 'both' || a === b ? SAME : CROSS);
  const place = (h: FaceHit, kind: 'ref' | 'sc'): G => {
    let best: G | null = null, bd = Infinity;
    for (const g of groups) { if (g.kind !== kind) continue; const dd = avgTo(g, h.d); if (dd < bd) { bd = dd; best = g; } }
    if (best && bd < limit(kind, kind)) {
      best.sum = best.sum.map((v, i) => v + h.d[i]); best.n++;
      if (best.all.length < 40) best.all.push(h.d);
      if (h.size > best.cropSize) { best.crop = h.crop; best.cropSize = h.size; }
      return best;
    }
    const g: G = { id: groups.length + 1, kind, sum: h.d.slice(), n: 1, all: [h.d], crop: h.crop, cropSize: h.size, inRef: new Set(), inScenes: new Set() };
    groups.push(g);
    return g;
  };
  const linkage = (a: G, b: G) => { let s = 0, n = 0; for (const x of a.all) for (const y of b.all) { s += faceDistance(x, y); n++; } return s / n; };
  const refPeople = slots.map((_s, k) => [...new Set((refHits[k] ?? []).map((h) => { const g = place(h, 'ref'); g.inRef.add(k); return g.id; }))]);
  const scPeople = new Map<string, number[]>();
  for (const sc of scenes) {
    const hits = sceneHits.get(sc.id);
    if (!hits) continue;
    scPeople.set(sc.id, [...new Set(hits.map((h) => { const g = place(h, 'sc'); g.inScenes.add(sc.id); return g.id; }))]);
  }
  // a mesma pessoa em luz ou ângulo diferente às vezes vira 2 grupos: junta grupos com rostos bem parecidos
  // (o par mais parecido primeiro, cada um dentro do seu limite)
  const merged = new Map<number, number>(); // id → id que ficou
  for (let changed = true; changed;) {
    changed = false;
    const live = groups.filter((g) => !merged.has(g.id));
    let pair: [G, G] | null = null, bd = Infinity;
    for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
      const dd = linkage(live[i], live[j]);
      if (dd < limit(live[i].kind, live[j].kind) && dd - limit(live[i].kind, live[j].kind) < bd) { bd = dd - limit(live[i].kind, live[j].kind); pair = [live[i], live[j]]; }
    }
    if (pair) {
      const [a, b] = pair;
      if (a.kind !== b.kind) a.kind = 'both';
      a.sum = a.sum.map((v, i) => v + b.sum[i]); a.n += b.n;
      a.all = [...a.all, ...b.all].slice(0, 60);
      if (b.cropSize > a.cropSize) { a.crop = b.crop; a.cropSize = b.cropSize; }
      b.inRef.forEach((k) => a.inRef.add(k)); b.inScenes.forEach((k) => a.inScenes.add(k));
      merged.set(b.id, a.id);
      changed = true;
    }
  }
  // 2ª junção, pelo rosto médio de cada grupo (nas cenas): o mesmo ator no escuro ou de lado vira vários grupos
  // pequenos (1–2 cenas) que não passam no limite rosto a rosto, mas o rosto médio deles fica bem perto do dele
  // (0,34–0,40), enquanto atores diferentes ficam a 0,5+. Só junta se o grupo pequeno não fica no meio de dois.
  for (let changed = true; changed;) {
    changed = false;
    const live = groups.filter((g) => !merged.has(g.id) && g.kind === 'sc');
    let pick: [G, G] | null = null, bd = Infinity;
    for (const b of live) {
      const ds = live.filter((x) => x !== b).map((x) => ({ x, d: faceDistance(mean(x), mean(b)) })).sort((p, q) => p.d - q.d);
      if (!ds.length) continue;
      const [first, second] = ds;
      if (first.d >= MEAN_SAME || (second && second.d - first.d < 0.06)) continue;
      const big = first.x.inScenes.size >= b.inScenes.size ? first.x : b, small = big === b ? first.x : b;
      if (first.d < bd) { bd = first.d; pick = [big, small]; }
    }
    if (pick) {
      const [a, b] = pick;
      a.sum = a.sum.map((v, i) => v + b.sum[i]); a.n += b.n;
      a.all = [...a.all, ...b.all].slice(0, 60);
      if (b.cropSize > a.cropSize) { a.crop = b.crop; a.cropSize = b.cropSize; }
      b.inRef.forEach((k) => a.inRef.add(k)); b.inScenes.forEach((k) => a.inScenes.add(k));
      merged.set(b.id, a.id);
      changed = true;
    }
  }
  const root = (id: number): number => (merged.has(id) ? root(merged.get(id)!) : id);
  const fix = (ids: number[]) => [...new Set(ids.map(root))];
  refPeople.forEach((ids, k) => { refPeople[k] = fix(ids); });
  scPeople.forEach((ids, k) => scPeople.set(k, fix(ids)));
  // cada rosto das cenas vai pra pessoa de rosto médio mais perto (entre quem aparece em 3+ cenas), quando a
  // diferença é clara: o agrupamento rosto a rosto errava no escuro (o loiro virava o de bigode ou a moça)
  const leads = groups.filter((g) => !merged.has(g.id) && g.kind !== 'ref' && g.inScenes.size >= 3).map((g) => ({ g, m: mean(g) }));
  if (leads.length >= 2) {
    for (const sc of scenes) {
      const hits = sceneHits.get(sc.id);
      if (!hits?.length) continue;
      const ids = hits.map((h, i) => {
        const ds = leads.map((l) => ({ l, d: faceDistance(l.m, h.d) })).sort((a, b) => a.d - b.d);
        const was = scPeople.get(sc.id)?.[i];
        // 0,53 e folga 0,04: no teste real o close do loiro (0,49 contra 0,54 do de bigode) e ele com a moça (0,52)
        // ficavam de fora com 0,5 e folga 0,08
        return ds[0].d < 0.53 && ds[1].d - ds[0].d >= 0.04 ? ds[0].l.g.id : (was ?? -1);
      }).filter((id) => id >= 0);
      const old = scPeople.get(sc.id) ?? [];
      const now = [...new Set(ids)];
      for (const id of old) if (!now.includes(id)) groups.find((g) => g.id === id)?.inScenes.delete(sc.id);
      for (const id of now) groups.find((g) => g.id === id)?.inScenes.add(sc.id);
      scPeople.set(sc.id, now);
    }
  }
  const people: CastMember[] = groups
    .filter((g) => !merged.has(g.id))
    .filter((g) => g.inRef.size + g.inScenes.size >= (g.inRef.size ? 1 : 2)) // rosto que aparece uma vez só nos vídeos: figurante
    .map((g) => ({ id: g.id, crop: g.crop, inRef: g.inRef.size, inScenes: g.inScenes.size, d: mean(g).map((v) => +v.toFixed(4)) }))
    .sort((a, b) => b.inRef - a.inRef || b.inScenes - a.inScenes);
  return {
    slots: slots.map((s, k) => (s.refFeat ? { ...s, refFeat: { ...s.refFeat, people: refPeople[k] } } : s)),
    scenes: scenes.map((sc) => (sc.features && scPeople.has(sc.id) ? { ...sc, features: { ...sc.features, people: scPeople.get(sc.id) } } : sc)),
    people,
  };
}

/**
 * Quem pode aparecer: o que a pessoa escolheu (`recipe.cast`) ou, sem escolha, o elenco da referência que existe
 * nos vídeos. Se ninguém da referência está nos vídeos (outro personagem, mesmo estilo), a pessoa que mais aparece
 * nos vídeos faz o papel de quem mais aparece na referência.
 */
export function castRule(recipe: Pick<Recipe, 'people' | 'cast' | 'otherShow'> & { slots?: Slot[] }) {
  const people = recipe.people ?? [];
  if (!people.length) return null;
  const chosen = recipe.cast?.length ? recipe.cast : null;
  // outra série: rosto parecido entre atores diferentes não é a mesma pessoa
  const inBoth = recipe.otherShow ? [] : people.filter((p) => p.inRef && p.inScenes);
  const allowed = new Set(chosen ?? (inBoth.length ? inBoth.map((p) => p.id) : []));
  // personagem da referência que não está nos vídeos → o principal dos vídeos
  const stand = new Map<number, number>();
  // edit de uma pessoa só (fã-edit de um ator): quase todo corte mostra ele, mesmo quando o rosto não é achado
  let solo = false;
  if (!chosen && !inBoth.length) {
    // elenco de outra série: os principais da referência (quem aparece bastante; até 3) viram os principais dos
    // vídeos, na mesma ordem (casal → casal). Quem aparece pouco nos vídeos (figurante) fica de fora.
    const refMain = people.filter((p) => p.inRef).sort((a, b) => b.inRef - a.inRef);
    const topRef = refMain[0]?.inRef ?? 0;
    // 2ª/3ª pessoa da referência precisa aparecer de verdade (3+ cortes e 35% da 1ª) e ser outra pessoa mesmo:
    // aparece junto com a 1ª em algum corte (casal no mesmo quadro) ou tem o rosto bem diferente. O mesmo rapaz
    // em luz/ângulo diferente vira vários grupos que nunca aparecem juntos: esses fazem o papel da 1ª (antes a
    // ruiva e o de bigode dos vídeos faziam o papel do mesmo rapaz)
    const together = (a: number, b: number) => (recipe.slots ?? []).some((s) => s.refFeat?.people?.includes(a) && s.refFeat.people.includes(b));
    const lead1 = refMain[0];
    // (rosto borrado/de lado dá descritor longe até do mesmo rosto: só "bem diferente" com > 0,75)
    const other = (p: CastMember) => !lead1 || together(p.id, lead1.id) || faceDistance(p.d, lead1.d) > 0.75;
    const refLeads = refMain.filter((p, i) => i === 0 || (p.inRef >= Math.max(3, topRef * 0.35) && other(p))).slice(0, 3);
    const vidMain = people.filter((p) => p.inScenes).sort((a, b) => b.inScenes - a.inScenes);
    const topVid = vidMain[0]?.inScenes ?? 0;
    // quem pode fazer o papel: os principais dos vídeos (60% das cenas do 1º); entre eles, o rosto mais parecido
    // com o da referência (rapaz no lugar de rapaz, moça no lugar de moça); figurante fica fora
    const vidLeads = vidMain.filter((p, i) => i === 0 || p.inScenes >= Math.max(2, topVid * 0.6));
    const taken = new Set<number>();
    for (const p of refLeads) {
      const free = vidLeads.filter((v) => !taken.has(v.id));
      if (!free.length) { if (vidLeads[0]) stand.set(p.id, vidLeads[0].id); continue; }
      const to = p.d?.length ? free.reduce((a, b) => (faceDistance(p.d!, b.d ?? []) < faceDistance(p.d!, a.d ?? []) ? b : a)) : free[0];
      taken.add(to.id); allowed.add(to.id); stand.set(p.id, to.id);
    }
    if (!allowed.size && vidLeads[0]) allowed.add(vidLeads[0].id);
    solo = refLeads.length === 1;
    // o resto da referência (pedaços do rosto dos principais): o papel de quem tem o rosto mais parecido
    for (const p of refMain) {
      if (stand.has(p.id)) continue;
      const near = refLeads.filter((l) => !together(p.id, l.id)).sort((a, b) => faceDistance(p.d, a.d) - faceDistance(p.d, b.d))[0];
      if (near && stand.has(near.id) && faceDistance(p.d, near.d) < 0.7) stand.set(p.id, stand.get(near.id)!);
    }
  }
  if (chosen) {
    // escolhido à mão: quem da referência não foi escolhido é substituído pelo 1º escolhido
    const first = chosen[0];
    for (const p of people) if (p.inRef && !allowed.has(p.id)) stand.set(p.id, first);
  }
  // o principal do edit (quem faz o papel de quem mais aparece na referência): corte sem rosto achado (borrado,
  // de costas) prefere ele, como no edit de verdade
  const top = people.filter((p) => p.inRef).sort((a, b) => b.inRef - a.inRef)[0];
  const main = top ? (stand.get(top.id) ?? (allowed.has(top.id) ? top.id : undefined)) : undefined;
  return { allowed, stand, main, solo };
}

/** Custo extra de pessoas: cena com quem não pode aparecer, ou sem quem o corte da referência mostra. */
function castCost(rule: ReturnType<typeof castRule>, r: ShotFeatures, s: ShotFeatures) {
  if (!rule) return 0;
  const want = (r.people ?? []).map((id) => rule.stand.get(id) ?? id).filter((id) => rule.allowed.has(id));
  const has = s.people ?? [];
  let c = 0;
  // outra pessoa: praticamente fora (no edit de um ator só, com ele no quadro, outra pessoa junto custa menos)
  const withMain = rule.solo && rule.main !== undefined && has.includes(rule.main);
  for (const id of has) if (!rule.allowed.has(id)) c += withMain ? 1 : 3;
  for (const id of want) if (!has.includes(id)) c += 1.6;  // falta quem está no corte
  // corte sem ninguém reconhecido: cena com outra pessoa que não o principal custa um pouco
  if (!want.length && rule.main !== undefined && has.some((id) => id !== rule.main)) c += 0.8;
  // edit de uma pessoa só: rosto do ator de lado/borrado não é achado, mas ele está lá. Cena sem ninguém (mãos,
  // tapete, pés) custa um pouco, pra ficar com as cenas do principal
  if (rule.solo && !want.length && rule.main !== undefined && !has.includes(rule.main)) c += 0.6;
  return c;
}


/**
 * Movimento de cada momento dos vídeos, pelo índice de miniaturas cinza (64x36, a cada ~0,15 s) guardado ao
 * cortar as cenas: diferença média entre miniaturas seguidas. `at` = média no trecho (-1 sem índice);
 * `high` = 85% dos momentos das cenas mexem menos que isso (régua do que é mexer bastante).
 */
/**
 * Trecho da cena que mexe menos que o corte da referência custa (até 1,6); bem mais que uma referência parada, até 0,4.
 * Os dois na mesma medida (cinza 64x36 em 0,15 s). Sem a medida nova (projeto antigo): o jeito antigo (até 0,8).
 */
function moveCost(rf: ShotFeatures, m: number, high: number, refMid: number, mid: number) {
  if (m < 0) return 0;
  if (rf.rate === undefined || refMid <= 0 || mid <= 0) return 0.8 * Math.max(0, rf.motion) * (1 - Math.min(1, m / high));
  // relativo: o edit (com efeitos) mexe muito mais que cena de série; o que conta é mexer mais ou menos que o normal
  // de cada lado. Só desempate (até 0,3): com 1,0 vinham plano aberto, chão e outra pessoa (teste ref2 + honey2); o
  // movimento do edit vem da câmera medida (`camOn`), que mexe a cena boa sem trocar por uma pior.
  const r = rf.rate / refMid, s = m / mid;
  if (r > s) return 0.3 * Math.min(1, (r - s) / r);
  return 0.1 * Math.min(1, (s - r) / s);
}

export function motionTrack(pool: Scene[]) {
  const per = new Map<string, { t: number; m: number }[]>();
  const all: number[] = [];
  for (const id of new Set(pool.map((s) => s.clipId))) {
    const idx = videoIndex.get(id);
    if (!idx || idx.length < 3) continue;
    const out: { t: number; m: number }[] = [];
    for (let i = 1; i < idx.length; i++) {
      const a = idx[i - 1].g, b = idx[i].g, dt = idx[i].t - idx[i - 1].t;
      if (dt <= 0 || dt > 0.5) continue;
      let d = 0;
      for (let k = 0; k < a.length; k++) d += Math.abs(a[k] - b[k]);
      out.push({ t: (idx[i].t + idx[i - 1].t) / 2, m: d / a.length / (dt / 0.15) });
    }
    per.set(id, out);
  }
  for (const sc of pool) for (const p of per.get(sc.clipId) ?? []) if (p.t > sc.start + 0.05 && p.t < sc.end - 0.05) all.push(p.m);
  all.sort((a, b) => a - b);
  const high = all.length ? Math.max(0.5, all[Math.floor(all.length * 0.85)]) : 1;
  const mid = all.length ? Math.max(0.2, all[all.length >> 1]) : 1;
  const at = (sc: Scene, off: number, span: number) => {
    const list = per.get(sc.clipId);
    if (!list) return -1;
    const end = Math.min(sc.end - 0.05, off + span);
    let s = 0, n = 0;
    for (const p of list) if (p.t >= Math.max(sc.start + 0.05, off) && p.t <= end) { s += p.m; n++; }
    return n ? s / n : -1;
  };
  return { at, high, mid };
}
