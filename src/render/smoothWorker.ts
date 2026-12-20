// Prévia lisa fora da tela: o edit é renderizado quadro a quadro aqui (OffscreenCanvas + WebCodecs), longe da
// thread que desenha a interface. Antes rodava na página e cada quadro travava toque e rolagem por 50–240 ms.
// A página manda os arquivos, o som já montado e o CSS das fontes; aqui não há store, projetos nem <video>.
import { renderEdit, type Music, type Snapshot } from './renderCore';

type Run = {
  type: 'run'; id: number; snap: Snapshot; short: number;
  clips: Record<string, Blob>; files: Record<string, Blob>;
  music?: { channels: Float32Array[]; sampleRate: number } | null; hasMusic: boolean;
  fontCss?: string; families: string[];
};
type Msg = Run | { type: 'cancel'; id: number } | { type: 'pause'; on: boolean };

const cancelled = new Set<number>();
let paused = false;
const loadedFonts = new Set<string>();

/** Carrega no Worker as fontes das letras (o Worker não vê as fontes da página). */
async function loadFonts(css: string, families: string[]) {
  const fonts = (self as any).fonts as FontFaceSet | undefined;
  if (!fonts || typeof FontFace === 'undefined') throw new Error('sem fontes no Worker');
  const want = new Set(families.map((f) => f.toLowerCase()));
  const jobs: Promise<unknown>[] = [];
  for (const m of css.matchAll(/@font-face\s*{([^}]*)}/g)) {
    const block = m[1];
    const fam = /font-family:\s*['"]?([^;'"]+)['"]?;/.exec(block)?.[1]?.trim();
    const url = /src:\s*url\(([^)]+)\)/.exec(block)?.[1]?.replace(/['"]/g, '');
    if (!fam || !url || !want.has(fam.toLowerCase())) continue;
    const style = /font-style:\s*([^;]+);/.exec(block)?.[1]?.trim() ?? 'normal';
    const weight = /font-weight:\s*([^;]+);/.exec(block)?.[1]?.trim() ?? '400';
    const unicodeRange = /unicode-range:\s*([^;]+);/.exec(block)?.[1]?.trim();
    const key = `${fam}|${style}|${weight}|${unicodeRange ?? ''}`;
    if (loadedFonts.has(key)) continue;
    loadedFonts.add(key);
    const face = new FontFace(fam, `url(${url})`, { style, weight, ...(unicodeRange ? { unicodeRange } : {}) });
    jobs.push(face.load().then((f) => fonts.add(f)).catch(() => loadedFonts.delete(key)));
  }
  await Promise.all(jobs);
}

self.onmessage = async (e: MessageEvent<Msg>) => {
  const m = e.data;
  if (m.type === 'cancel') { cancelled.add(m.id); return; }
  if (m.type === 'pause') { paused = m.on; return; }
  const signal = {
    get cancelled() { return cancelled.has(m.id); },
    // o player tocando ao vivo usa o decodificador: a prévia espera (no celular os dois juntos engasgavam)
    gate: async () => { while (paused && !cancelled.has(m.id)) await new Promise((r) => setTimeout(r, 200)); },
  };
  try {
    if (m.fontCss && m.families.length) await loadFonts(m.fontCss, m.families);
    const r = await renderEdit(m.snap, '720p', (p) => (self as any).postMessage({ type: 'progress', id: m.id, p }), signal, m.short, {
      clipBlob: async (c) => { const b = m.clips[c.id]; if (!b) throw new Error('vídeo do corte não veio'); return b; },
      fileBlob: async (url) => m.files[url] ?? null,
      music: async () => (m.hasMusic ? ((m.music ?? null) as Music | null) : undefined),
    });
    (self as any).postMessage({ type: 'done', id: m.id, blob: r.blob });
  } catch (err) {
    (self as any).postMessage({ type: 'error', id: m.id, message: String((err as Error)?.message ?? err) });
  } finally {
    cancelled.delete(m.id);
  }
};
