import type { Engine } from './engine';
import { useStore } from '../store';

/** O motor do preview é único; qualquer painel pode pedir um redesenho ou pular pra um tempo. */
export const engineRef: { current: Engine | null } = { current: null };

export function seekTo(t: number) {
  const st = useStore.getState();
  const dur = st.recipe.slots.length ? st.recipe.slots[st.recipe.slots.length - 1].end : 0;
  const tt = Math.max(0, Math.min(dur - 0.01, t));
  st.setTime(tt);
  const e = engineRef.current;
  if (!e) return;
  if (st.playing) { e.stop(); e.play(tt); } else e.drawStill(tt);
}

export const fmt = (t: number) => {
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
};

// acesso pra testes automáticos no navegador
if (typeof window !== 'undefined') (window as any).__seekTo = seekTo;
