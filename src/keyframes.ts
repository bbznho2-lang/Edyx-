// Keyframes da pessoa (os losangos do CapCut): em cada ponto do corte guarda zoom, posição, giro e opacidade, e o
// engine anda suave de um pro outro. Mexer num valor com a agulha fora de um losango cria um losango ali.
import { live, liveEnd, useStore } from './store';
import type { Recipe, Slot, UserKey } from './types';
import { KEY_BASE, keyValues } from './render/userKeys';
export { KEY_BASE, keyValues };

/** perto o bastante da agulha pra contar como "o losango daqui" (s) */
export const KEY_TOL = 0.04;

export const keyIndexAt = (slot: Slot, local: number) => (slot.kf ?? []).findIndex((k) => Math.abs(k.t - local) <= KEY_TOL);

const withSlot = (r: Recipe, id: string, f: (s: Slot) => Slot): Recipe => ({ ...r, slots: r.slots.map((s) => (s.id === id ? f(s) : s)) });

/** tempo da agulha dentro do corte (preso nas bordas) */
export function localOf(slot: Slot, time = useStore.getState().time) {
  return Math.max(0, Math.min(slot.end - slot.start, time - slot.start));
}

/** põe ou tira o losango na agulha (como o botão ◇ do CapCut) */
export function toggleKey(slotId: string) {
  const st = useStore.getState();
  const slot = st.recipe.slots.find((s) => s.id === slotId);
  if (!slot) return;
  const local = localOf(slot);
  const i = keyIndexAt(slot, local);
  st.commit((r) => withSlot(r, slotId, (s) => {
    const kf = [...(s.kf ?? [])];
    if (i >= 0) kf.splice(i, 1);
    else kf.push({ t: +local.toFixed(3), ...keyValues(s.kf, local) });
    return { ...s, kf: kf.length ? kf.sort((a, b) => a.t - b.t) : undefined };
  }));
}

/**
 * Muda um valor na agulha (arrastando um controle: ao vivo; `liveEnd` ao soltar grava o passo do desfazer).
 * Sem losango ali: cria um (com os valores de agora) e muda nele.
 */
export function setKeyValue(slotId: string, patch: Partial<Omit<UserKey, 't'>>) {
  live((r) => withSlot(r, slotId, (s) => {
    const local = localOf(s);
    const kf = [...(s.kf ?? [])];
    const i = kf.findIndex((k) => Math.abs(k.t - local) <= KEY_TOL);
    if (i >= 0) kf[i] = { ...kf[i], ...patch };
    else kf.push({ t: +local.toFixed(3), ...keyValues(s.kf, local), ...patch });
    return { ...s, kf: kf.sort((a, b) => a.t - b.t) };
  }));
}
export const endKeyEdit = liveEnd;

export function clearKeys(slotId: string) {
  useStore.getState().commit((r) => withSlot(r, slotId, (s) => ({ ...s, kf: undefined })));
}

/** move um losango pra outro tempo dentro do corte (arrastando na timeline) */
export function moveKey(slotId: string, from: number, to: number) {
  live((r) => withSlot(r, slotId, (s) => {
    const d = s.end - s.start;
    const kf = (s.kf ?? []).map((k) => (Math.abs(k.t - from) < 1e-4 ? { ...k, t: +Math.max(0, Math.min(d, to)).toFixed(3) } : k));
    return { ...s, kf: kf.sort((a, b) => a.t - b.t) };
  }));
}

/** movimentos prontos (um toque): já vêm com os losangos no começo e no fim do corte */
export const KEY_PRESETS: { id: string; name: string; make: (d: number) => UserKey[] }[] = [
  { id: 'zin', name: 'Zoom in', make: (d) => [{ t: 0, ...KEY_BASE }, { t: d, ...KEY_BASE, zoom: 1.3 }] },
  { id: 'zout', name: 'Zoom out', make: (d) => [{ t: 0, ...KEY_BASE, zoom: 1.3 }, { t: d, ...KEY_BASE }] },
  { id: 'punch', name: 'Zoom rápido', make: (d) => [{ t: 0, ...KEY_BASE, zoom: 1.45 }, { t: Math.min(d, 0.25), ...KEY_BASE, zoom: 1.05 }, { t: d, ...KEY_BASE, zoom: 1.12 }] },
  { id: 'left', name: 'Ir pra esquerda', make: (d) => [{ t: 0, ...KEY_BASE, zoom: 1.25, x: 0.18 }, { t: d, ...KEY_BASE, zoom: 1.25, x: -0.18 }] },
  { id: 'right', name: 'Ir pra direita', make: (d) => [{ t: 0, ...KEY_BASE, zoom: 1.25, x: -0.18 }, { t: d, ...KEY_BASE, zoom: 1.25, x: 0.18 }] },
  { id: 'up', name: 'Subir', make: (d) => [{ t: 0, ...KEY_BASE, zoom: 1.25, y: 0.18 }, { t: d, ...KEY_BASE, zoom: 1.25, y: -0.18 }] },
  { id: 'tilt', name: 'Girar e aproximar', make: (d) => [{ t: 0, ...KEY_BASE, zoom: 1.15, rot: -6 }, { t: d, ...KEY_BASE, zoom: 1.35, rot: 4 }] },
  { id: 'fadein', name: 'Aparecer', make: (d) => [{ t: 0, ...KEY_BASE, opacity: 0 }, { t: Math.min(d, 0.5), ...KEY_BASE }] },
  { id: 'fadeout', name: 'Sumir', make: (d) => [{ t: Math.max(0, d - 0.5), ...KEY_BASE }, { t: d, ...KEY_BASE, opacity: 0 }] },
];

export function applyPreset(slotId: string, presetId: string) {
  const p = KEY_PRESETS.find((x) => x.id === presetId);
  if (!p) return;
  useStore.getState().commit((r) => withSlot(r, slotId, (s) => ({ ...s, kf: p.make(+(s.end - s.start).toFixed(3)) })));
}
