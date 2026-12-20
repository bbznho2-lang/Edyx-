// Canvas que funciona na página e dentro de um Worker (OffscreenCanvas). O motor de desenho (engine.ts) só usa
// canvas comum; no Worker da prévia lisa ele recebe OffscreenCanvas, que tem os mesmos métodos de desenho.
import type { Clip } from '../types';

export function mkCanvas(w = 300, h = 150): HTMLCanvasElement {
  if (typeof document !== 'undefined') { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  return new OffscreenCanvas(w, h) as unknown as HTMLCanvasElement;
}

/** Ligações que só existem na página (o Worker não importa projetos, store nem a cópia leve). */
export const hooks: {
  /** endereço que o player toca pra um clipe (a cópia leve, quando existe) */
  playUrl: (clip: Clip) => string;
  /** div invisível onde os <video> ficam (celular só decodifica vídeo dentro da página) */
  holder: () => HTMLElement;
} = {
  playUrl: (clip) => clip.url,
  holder: () => document.body,
};
