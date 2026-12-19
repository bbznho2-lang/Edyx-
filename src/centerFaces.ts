// Centralizar o rosto em todos os cortes de uma vez (sem ajeitar um por um): acha o maior rosto no meio do trecho
// que cada corte usa e muda o enquadramento (`frame`: posição e, se precisar, um pouco de zoom) pra ele ficar no
// meio do quadro. Um `commit` só (desfaz tudo junto). Corte com keyframes medidos (recorte copiado da referência)
// e corte de cor pura ficam como estão.
import { useStore } from './store';
import { framesAt } from './analysis/analyze';
import { faceInfo } from './analysis/faces';
import { fileOf } from './projects';
import { aspectRatio, type Frame, type Slot } from './types';

const MAX_ZOOM = 1.35;

/** Enquadramento que põe o ponto (fx, fy) do vídeo (0 a 1, dentro da área com imagem) no meio do quadro. */
export function frameFor(fx: number, fy: number, cw: number, ch: number, ar: number, base?: Frame): Frame {
  const W = ar, H = 1;
  const s0 = Math.max(W / cw, H / ch);
  const dx = fx - 0.5, dy = fy - 0.5;
  // zoom mínimo pra ter folga de levar o rosto até o meio (limitado: mais que isso perde qualidade)
  const need = (span: number, side: number, d: number) => (Math.abs(d) < 0.49 ? side / (span * s0 * (1 - 2 * Math.abs(d))) : MAX_ZOOM);
  const zoom = Math.min(MAX_ZOOM, Math.max(base?.zoom ?? 1, 1, need(cw, W, dx), need(ch, H, dy)));
  const dw = cw * s0 * zoom, dh = ch * s0 * zoom;
  const pos = (d: number, size: number, side: number) => (size - side > 1e-6 ? Math.max(-1, Math.min(1, (2 * d * size) / (size - side))) : 0);
  return { ...(base ?? {}), x: +pos(dx, dw, W).toFixed(3), y: +pos(dy, dh, H).toFixed(3), zoom: +zoom.toFixed(3) };
}

export async function centerFaces(onProgress?: (done: number, total: number) => void): Promise<number> {
  const st = useStore.getState();
  const r = st.recipe;
  const ar = aspectRatio(r.aspect);
  const todo = r.slots.filter((s) => s.clipId && !s.flat && !(s.keys?.length && s.keysOn !== false));
  const byClip = new Map<string, Slot[]>();
  for (const s of todo) byClip.set(s.clipId!, [...(byClip.get(s.clipId!) ?? []), s]);
  const mid = (s: Slot) => s.clipOffset + ((s.end - s.start) * (typeof s.speed === 'number' ? s.speed : 1)) / 2;
  const frames = new Map<string, Frame>();
  let done = 0;
  for (const [clipId, list] of byClip) {
    const clip = st.clips.find((c) => c.id === clipId);
    if (!clip) continue;
    const box = clip.box ?? { x: 0, y: 0, w: 1, h: 1 };
    const cw = clip.width * box.w, ch = clip.height * box.h;
    const want = new Map<number, Slot[]>();
    for (const s of list) { const t = +mid(s).toFixed(3); want.set(t, [...(want.get(t) ?? []), s]); }
    const crop = document.createElement('canvas');
    await framesAt(await fileOf(clip.url), [...want.keys()], 640, async (t, c) => {
      // só a área com imagem (sem as faixas pretas do próprio vídeo): o rosto sai na mesma medida do enquadramento
      crop.width = Math.round(c.width * box.w); crop.height = Math.round(c.height * box.h);
      crop.getContext('2d')!.drawImage(c, c.width * box.x, c.height * box.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
      const f = await faceInfo(crop).catch(() => ({ size: 0, x: -1, y: -1 }));
      const slots = want.get(+t.toFixed(3)) ?? [];
      for (const s of slots) {
        if (f.x >= 0) frames.set(s.id, frameFor(f.x, f.y, cw, ch, ar, s.frame));
        onProgress?.(++done, todo.length);
      }
    });
  }
  if (frames.size) {
    useStore.getState().commit((x) => ({ ...x, slots: x.slots.map((s) => (frames.has(s.id) ? { ...s, frame: frames.get(s.id)!, keysOn: s.keys?.length ? false : s.keysOn } : s)) }));
  }
  return frames.size;
}
