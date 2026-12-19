// Interpolação dos keyframes da pessoa (sem depender do store: o engine usa direto).
import type { UserKey } from '../types';

export const KEY_BASE: Omit<UserKey, 't'> = { zoom: 1, x: 0, y: 0, rot: 0, opacity: 1 };
const ease = (p: number) => (p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2);

/** valores no tempo `local` (segundos dentro do corte): suave entre os vizinhos, parado antes do 1º e depois do último */
export function keyValues(keys: UserKey[] | undefined, local: number): Omit<UserKey, 't'> {
  if (!keys?.length) return KEY_BASE;
  const k = [...keys].sort((a, b) => a.t - b.t);
  if (local <= k[0].t) return k[0];
  const last = k[k.length - 1];
  if (local >= last.t) return last;
  let i = 0;
  while (i < k.length - 2 && k[i + 1].t <= local) i++;
  const a = k[i], b = k[i + 1];
  const p = ease((local - a.t) / Math.max(1e-6, b.t - a.t));
  const mix = (u: number, v: number) => u + (v - u) * p;
  return { zoom: mix(a.zoom, b.zoom), x: mix(a.x, b.x), y: mix(a.y, b.y), rot: mix(a.rot, b.rot), opacity: mix(a.opacity, b.opacity) };
}

