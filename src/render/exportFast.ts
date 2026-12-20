// Export quadro a quadro (sem tempo real): cada quadro do edit é montado exatamente em 1/fps s, com o quadro
// certo do vídeo de origem lido direto do arquivo, e codificado em MP4 pelo codificador do navegador (WebCodecs).
// O miolo fica em renderCore.ts (também usado pela prévia lisa num Worker); aqui entram os arquivos e o som da página.
// Se o navegador não tiver WebCodecs, o ExportModal volta pro export em tempo real (exportVideo).
import type { Quality } from './engine';
import { renderTrack } from './sound';
import { fileOf } from '../projects';
import { proxyBlob } from '../proxy';
import { renderEdit, type ExportInfo, type Snapshot } from './renderCore';

export { NoWebCodecs, type ExportInfo } from './renderCore';

export async function exportFast(
  snap: Snapshot,
  quality: Quality,
  onProgress: (p: number) => void,
  /** gate: chamado a cada quadro (a prévia lisa espera aí enquanto a pessoa mexe no editor) */
  signal: { cancelled: boolean; gate?: () => Promise<void> },
  /** lado menor do quadro (prévia lisa usa o tamanho do player); padrão = o da qualidade */
  short?: number,
): Promise<{ blob: Blob; ext: string; info: ExportInfo }> {
  const audioUrl = snap.audio.kind === 'reference' ? snap.referenceUrl : snap.audio.kind === 'file' ? snap.audio.url : undefined;
  const duration = snap.recipe.slots.length ? snap.recipe.slots[snap.recipe.slots.length - 1].end : 0;
  return renderEdit(snap, quality, onProgress, signal, short, {
    // prévia lisa (short dado) lê a cópia leve, bem mais rápida; o export de verdade, o original
    clipBlob: async (c) => (short && proxyBlob(c.id)) || (await fileOf(c.url)),
    fileBlob: (url) => fileOf(url),
    music: async () => (audioUrl ? await renderTrack(audioUrl, duration, snap.recipe) : undefined),
  });
}
