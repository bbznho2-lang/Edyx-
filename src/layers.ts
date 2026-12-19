// Sobreposição (como no CapCut): vídeo ou foto da pessoa por cima do edit. Entra na agulha, no meio do quadro,
// com 60% do tamanho; a pessoa arrasta no player, muda tamanho, giro, opacidade, mistura e anima com losangos.
import { live, liveEnd, totalDuration, uid, useStore } from './store';
import { keepFile } from './projects';
import { KEY_PRESETS } from './keyframes';
import type { Layer } from './types';

export async function addLayerFile(file: File) {
  const url = URL.createObjectURL(file);
  keepFile(url, file);
  const image = file.type.startsWith('image/');
  let w = 0, h = 0, dur: number | undefined;
  if (image) {
    const bmp = await createImageBitmap(file);
    w = bmp.width; h = bmp.height; bmp.close();
  } else {
    const v = document.createElement('video');
    v.muted = true; v.preload = 'metadata'; v.playsInline = true;
    await new Promise<void>((res, rej) => {
      v.onloadedmetadata = () => res();
      v.onerror = () => rej(new Error('Esse vídeo não abre neste navegador. Tente um MP4 (H.264).'));
      setTimeout(() => rej(new Error('O vídeo demorou demais pra abrir.')), 20000);
      v.src = url;
    });
    w = v.videoWidth; h = v.videoHeight; dur = isFinite(v.duration) ? v.duration : undefined;
    v.removeAttribute('src'); v.load();
  }
  if (!w || !h) throw new Error('Não consegui abrir esse arquivo.');
  const st = useStore.getState();
  const total = totalDuration(st.recipe);
  const start = Math.max(0, Math.min(st.time, total - 0.5));
  const len = image ? 3 : Math.min(dur ?? 5, 5);
  const L: Layer = {
    id: uid(), kind: image ? 'image' : 'video', url, name: file.name, w, h, dur,
    start, end: Math.min(total, start + len), offset: 0, x: 0, y: 0, scale: 0.6, rot: 0, opacity: 1, blend: 'normal',
  };
  st.commit((r) => ({ ...r, layers: [...(r.layers ?? []), L] }));
  st.selectLayer(L.id);
  return L;
}

const map = (id: string, f: (L: Layer) => Layer) => (r: { layers?: Layer[] }) => ({ ...r, layers: (r.layers ?? []).map((L) => (L.id === id ? f(L) : L)) });

/** muda ao vivo (arrastando); `liveEnd` ao soltar grava o passo do desfazer */
export function setLayer(id: string, patch: Partial<Layer>) { live((r) => ({ ...r, ...map(id, (L) => ({ ...L, ...patch }))(r) })); }
export const endLayerEdit = liveEnd;
export function commitLayer(id: string, patch: Partial<Layer>) { useStore.getState().commit((r) => ({ ...r, ...map(id, (L) => ({ ...L, ...patch }))(r) })); }

export function deleteLayer(id: string) {
  const st = useStore.getState();
  st.commit((r) => ({ ...r, layers: (r.layers ?? []).filter((L) => L.id !== id) }));
  st.selectLayer(undefined);
}
export function duplicateLayer(id: string) {
  const st = useStore.getState();
  const L = st.recipe.layers?.find((x) => x.id === id);
  if (!L) return;
  const total = totalDuration(st.recipe), len = L.end - L.start;
  const copy: Layer = { ...L, id: uid(), start: Math.min(L.end, total - 0.2), end: Math.min(total, L.end + len) };
  st.commit((r) => ({ ...r, layers: [...(r.layers ?? []), copy] }));
  st.selectLayer(copy.id);
}
/** animação pronta (os mesmos movimentos dos cortes), do começo ao fim da sobreposição */
export function layerPreset(id: string, presetId: string) {
  const p = KEY_PRESETS.find((x) => x.id === presetId);
  if (!p) return;
  useStore.getState().commit((r) => ({ ...r, ...map(id, (L) => ({ ...L, kf: p.make(+(L.end - L.start).toFixed(3)) }))(r) }));
}
