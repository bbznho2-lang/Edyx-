// Escolhe pra cada corte da referência a cena mais parecida: mesmo tipo de plano (tamanho do rosto: close,
// médio, aberto), mesma quantidade de movimento, brilho e cor parecidos e duração que cabe no corte.
// Tudo medido no navegador, sem IA. Quando nenhuma cena parece, usa a mais próxima e marca o corte.
import { assignScenes, loadVideo, seek } from './analyze';
import { faceInfo } from './faces';
import type { Look, Scene, ShotFeatures, Slot } from '../types';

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
const loadImg = (src: string) => new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });

/** Mede os cortes da referência (quadro do meio pra rosto e cor; 25% e 75% pra movimento). */
export async function referenceFeatures(url: string, slots: Slot[], onProgress: (p: number) => void, useFaces = true): Promise<ShotFeatures[]> {
  const v = await loadVideo(url);
  const small = document.createElement('canvas'); small.width = SW; small.height = SH;
  const sctx = small.getContext('2d', { willReadFrequently: true })!;
  const big = document.createElement('canvas');
  big.width = 640; big.height = Math.round((v.videoHeight / v.videoWidth) * 640);
  const bctx = big.getContext('2d')!;
  const out: ShotFeatures[] = [];
  let faces = useFaces;
  for (let k = 0; k < slots.length; k++) {
    const s = slots[k], d = s.end - s.start;
    // movimento medido em 1,2 s (como nas cenas); corte curto: no que der e proporcional
    const iv = Math.min(1.2, d * 0.8);
    const t1 = s.start + (d - iv) / 2;
    await seek(v, t1);
    sctx.drawImage(v, 0, 0, SW, SH);
    const a = colorStats(sctx).px.slice();
    await seek(v, t1 + iv);
    sctx.drawImage(v, 0, 0, SW, SH);
    const b = colorStats(sctx);
    await seek(v, s.start + d * 0.5);
    sctx.drawImage(v, 0, 0, SW, SH);
    const m = colorStats(sctx);
    let fi = { size: 0, x: -1, y: -1 };
    if (faces) {
      bctx.drawImage(v, 0, 0, big.width, big.height);
      try { fi = await faceInfo(big); } catch { faces = false; } // sem os modelos de rosto: compara só o resto
    }
    out.push({ face: fi.size, fx: fi.x, fy: fi.y, faceOk: faces, motion: Math.min(1, motionOf(a, b.px) * Math.sqrt(1.2 / Math.max(0.1, iv))), bright: m.bright, sat: m.sat, warm: m.warm, con: m.con });
    onProgress((k + 1) / slots.length);
  }
  v.removeAttribute('src');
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
    if (sc.features && (sc.features.faceOk || !faces) || !sc.frames?.length) { out.push(sc); continue; }
    const imgs = await Promise.all(sc.frames.slice(0, 2).map(loadImg));
    sctx.drawImage(imgs[0], 0, 0, SW, SH);
    const a = colorStats(sctx);
    let motion = -1; // cena curta (só 1 quadro guardado): movimento desconhecido
    if (imgs[1]) { sctx.drawImage(imgs[1], 0, 0, SW, SH); motion = motionOf(a.px, colorStats(sctx).px); }
    let fi = { size: 0, x: -1, y: -1 };
    if (faces) {
      try { fi = await faceInfo(imgs[0]); } catch { faces = false; } // 1 quadro por cena: metade do tempo
    }
    out.push({ ...sc, features: { face: fi.size, fx: fi.x, fy: fi.y, faceOk: faces, motion, bright: a.bright, sat: a.sat, warm: a.warm, con: a.con } });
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
    if ((fr > 0) !== (fs > 0)) d += 1.2;
    else d += Math.abs(Math.log((fr + 0.04) / (fs + 0.04))) * 1.1;
    // personagem no mesmo lugar do quadro (esquerda, meio, direita; em cima ou embaixo)
    if (fr > 0 && fs > 0 && (r.fx ?? -1) >= 0 && (s.fx ?? -1) >= 0) d += Math.abs(r.fx! - s.fx!) * 0.8 + Math.abs((r.fy ?? 0.5) - (s.fy ?? 0.5)) * 0.5;
  }
  if (r.motion >= 0 && s.motion >= 0) d += Math.abs(r.motion - s.motion) * 1.4;
  d += Math.abs(r.bright - s.bright) * 1.2;
  d += Math.abs(r.sat - s.sat) * 0.6;
  d += Math.abs(r.warm - s.warm) * 0.6;
  return d;
}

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
export function matchScenesToReference(slots: Slot[], scenes: Scene[], keep: Keep = 'none'): Slot[] {
  const pool = scenes.filter((s) => s.enabled && s.features);
  if (!pool.length || slots.some((s) => !s.refFeat)) return slots;
  const result = slots.map((s) => ({ ...s }));
  const kept = (s: Slot) => !!s.sceneId && (keep === 'assigned' || (keep === 'manual' && !!s.manual)) && pool.some((p) => p.id === s.sceneId);
  const todo = result.map((_s, i) => i).filter((i) => !kept(result[i]));
  const used = new Set<string>(result.filter(kept).map((s) => s.sceneId!));
  while (todo.length) {
    // pares possíveis com as cenas ainda livres (se acabaram, libera todas de novo)
    let free = pool.filter((p) => !used.has(p.id));
    if (!free.length) { used.clear(); free = pool; }
    let best = { i: -1, j: -1, cost: Infinity };
    for (const i of todo) {
      const sl = result[i], need = sl.end - sl.start;
      for (let j = 0; j < free.length; j++) {
        const sc = free[j], len = sc.end - sc.start;
        const cost = shotDistance(sl.refFeat!, sc.features!) + (len < need ? Math.min(1.5, (need - len) / need * 1.5) : 0);
        if (cost < best.cost) best = { i, j, cost };
      }
    }
    const sl = result[best.i], sc = free[best.j];
    const need = sl.end - sl.start, len = sc.end - sc.start;
    const offset = len > need ? sc.start + (len - need) / 2 : sc.start;
    result[best.i] = {
      ...sl, clipId: sc.clipId, sceneId: sc.id, clipOffset: +offset.toFixed(3), clipEnd: sc.end,
      mismatch: best.cost > 1.1 ? mismatchReason(sl.refFeat!, sc.features!) : undefined,
      look: lookFor(sl.refFeat!, sc.features!),
    };
    used.add(sc.id);
    todo.splice(todo.indexOf(best.i), 1);
  }
  return result;
}

/** Distribui as cenas: pela semelhança com a referência quando já dá pra comparar; senão, em ordem. */
export function distribute(slots: Slot[], scenes: Scene[], keep: Keep = 'none'): Slot[] {
  const canMatch = slots.length > 0 && slots.every((s) => s.refFeat) && scenes.some((s) => s.enabled && s.features);
  if (canMatch) return matchScenesToReference(slots, scenes, keep);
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
    bright: +cl((r.bright + 0.03) / (s.bright + 0.03), 0.7, 1.45).toFixed(3),
    contrast: +cl(r.con && s.con ? (r.con + 0.02) / (s.con + 0.02) : 1, 0.75, 1.4).toFixed(3),
    saturate: +cl((r.sat + 0.03) / (s.sat + 0.03), 0.3, 1.7).toFixed(3),
    warm: +cl(r.warm - s.warm, -0.25, 0.25).toFixed(3),
  };
}
