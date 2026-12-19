import { create } from 'zustand';
import { DEFAULT_TEXT_STYLE, setRefRatio, type AudioSource, type Clip, type Recipe, type Reference, type Scene, type Slot, type TextItem } from './types';
import { lyricGroup, rewriteLyric } from './lyrics';

export const uid = () => Math.random().toString(36).slice(2, 10);

type Theme = 'dark' | 'light';
type Screen = 'home' | 'start' | 'analyzing' | 'review' | 'editor' | 'admin';
export type LeftTab = 'scenes' | 'audio' | 'text' | 'overlays' | 'effects' | 'transitions' | 'filters';

type State = {
  screen: Screen;
  /** projeto salvo no aparelho (aba Projetos) */
  projectId?: string;
  projectName: string;
  /** comparação com a referência no player: desligada, lado a lado ou cortina */
  compare: 'off' | 'side' | 'wipe' | 'ref';
  theme: Theme;
  reference?: Reference;
  progress: { label: string; value: number };
  recipe: Recipe;
  past: Recipe[];
  future: Recipe[];
  clips: Clip[];
  scenes: Scene[];
  brief: string;
  audio: AudioSource;
  selectedSlotId?: string;
  leftTab: LeftTab;
  time: number;
  playing: boolean;
  exporting: boolean;
  previewOverlay?: { id: string };
  selectedOverlayId?: string;
  selectedLayerId?: string;
  selectedTextId?: string;
  aiOpen: boolean;
  people: import('./analysis/faces').Person[];
  picking: boolean;
  pickSceneId?: string;
  faceBusy: string;
  notice: string[];
  /** vídeos do projeto aberto que não estão neste aparelho (reconectar escolhendo os arquivos) */
  missingVideos?: { key: string; name: string; sig?: string }[];
  /** cópia leve pra editar sendo feita: clip.id → 0..1 */
  proxy: Record<string, number>;
  setProxyProgress: (clipId: string, p: number | undefined) => void;

  setScreen: (s: Screen) => void;
  toggleTheme: () => void;
  setReference: (r?: Reference) => void;
  setProgress: (label: string, value: number) => void;
  setRecipe: (r: Recipe) => void;            // sem histórico (carregar)
  commit: (fn: (r: Recipe) => Recipe) => void; // com histórico (desfazer)
  updateSlot: (id: string, patch: Partial<Slot>) => void;
  undo: () => void;
  redo: () => void;
  addClips: (c: Clip[]) => void;
  removeClip: (id: string) => void;
  addScenes: (s: Scene[]) => void;
  toggleScene: (id: string) => void;
  setBrief: (b: string) => void;
  reset: () => void;
  setAudio: (a: AudioSource) => void;
  select: (id?: string) => void;
  setLeftTab: (t: LeftTab) => void;
  setTime: (t: number) => void;
  setPlaying: (p: boolean) => void;
  setExporting: (e: boolean) => void;
  setPreviewOverlay: (p?: { id: string }) => void;
  selectOverlay: (id?: string) => void;
  selectText: (id?: string) => void;
  selectLayer: (id?: string) => void;
  updateText: (id: string, patch: Partial<TextItem>) => void;
  setAiOpen: (o: boolean) => void;
  setNotice: (n: string[]) => void;
};

const initialTheme = (): Theme => {
  try {
    const saved = localStorage.getItem('edyx-theme');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {}
  // identidade do Edyx: preto e carvão com verde neon (o claro só se a pessoa escolher)
  return 'dark';
};

/**
 * Deixa a receita no formato atual: textos antigos (um por corte, em slot.text) viram blocos da faixa de texto.
 */
export function normalizeRecipe(r: Recipe): Recipe {
  setRefRatio(r.refAr);
  const texts = [...(r.texts ?? [])];
  let changed = !r.texts;
  const slots = r.slots.map((s) => {
    if (!s.text?.content) return s;
    changed = true;
    texts.push({
      id: uid(), start: s.start, end: s.end, content: s.text.content, anim: s.text.anim, fromReference: s.text.fromReference,
      style: { ...DEFAULT_TEXT_STYLE, ...(s.text.y !== undefined ? { y: s.text.y } : {}), ...(s.text.size ? { size: s.text.size } : {}), ...(s.text.color ? { color: s.text.color } : {}) },
    });
    const { text: _t, ...rest } = s;
    return rest as Slot;
  });
  return changed ? { ...r, slots, texts } : r;
}

export const totalDuration = (r: Recipe) => (r.slots.length ? r.slots[r.slots.length - 1].end : 0);

export const useStore = create<State>((set, get) => ({
  screen: 'home',
  compare: 'off',
  projectName: '',
  theme: initialTheme(),
  progress: { label: '', value: 0 },
  recipe: { beats: [], colorGrade: 'none', aspect: '9:16', slots: [], overlays: [] },
  past: [],
  future: [],
  clips: [],
  scenes: [],
  brief: '',
  audio: { kind: 'none' },
  leftTab: 'scenes',
  time: 0,
  playing: false,
  exporting: false,

  setScreen: (screen) => set({ screen }),
  toggleTheme: () => {
    const theme = get().theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('edyx-theme', theme); } catch {}
    set({ theme });
  },
  setReference: (reference) => set({ reference }),
  setProgress: (label, value) => set({ progress: { label, value } }),
  setRecipe: (recipe) => set({ recipe: normalizeRecipe(recipe), past: [], future: [] }),
  commit: (fn) => {
    const prev = get().recipe;
    const next = fn(prev);
    set({ recipe: next, past: [...get().past.slice(-80), prev], future: [] });
  },
  updateSlot: (id, patch) =>
    get().commit((r) => ({ ...r, slots: r.slots.map((s) => (s.id === id ? { ...s, ...patch } : s)) })),
  undo: () => {
    const { past, recipe, future } = get();
    if (!past.length) return;
    set({ recipe: past[past.length - 1], past: past.slice(0, -1), future: [recipe, ...future] });
  },
  redo: () => {
    const { past, recipe, future } = get();
    if (!future.length) return;
    set({ recipe: future[0], future: future.slice(1), past: [...past, recipe] });
  },
  addClips: (c) => set({ clips: [...get().clips, ...c] }),
  removeClip: (id) => {
    set({ clips: get().clips.filter((c) => c.id !== id), scenes: get().scenes.filter((s) => s.clipId !== id) });
    get().commit((r) => ({ ...r, slots: r.slots.map((s) => (s.clipId === id ? { ...s, clipId: undefined, sceneId: undefined, clipEnd: undefined } : s)) }));
  },
  addScenes: (s) => set({ scenes: [...get().scenes, ...s] }),
  toggleScene: (id) => set({ scenes: get().scenes.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s)) }),
  setBrief: (brief) => set({ brief }),
  reset: () => set({ projectId: undefined, projectName: '', people: [], picking: false, pickSceneId: undefined, clips: [], scenes: [], reference: undefined, selectedSlotId: undefined, selectedOverlayId: undefined, selectedTextId: undefined, selectedLayerId: undefined, time: 0, playing: false, past: [], future: [], audio: { kind: 'none' }, missingVideos: undefined }),
  setAudio: (audio) => set({ audio }),
  select: (selectedSlotId) => set({ selectedSlotId, selectedLayerId: selectedSlotId ? undefined : get().selectedLayerId, selectedOverlayId: selectedSlotId ? undefined : get().selectedOverlayId, selectedTextId: selectedSlotId ? undefined : get().selectedTextId }),
  setLeftTab: (leftTab) => set({ leftTab }),
  setTime: (time) => set({ time }),
  setPlaying: (playing) => set({ playing }),
  setExporting: (exporting) => set({ exporting }),
  setPreviewOverlay: (previewOverlay) => set({ previewOverlay }),
  selectOverlay: (selectedOverlayId) => set({ selectedOverlayId, selectedLayerId: selectedOverlayId ? undefined : get().selectedLayerId, selectedSlotId: selectedOverlayId ? undefined : get().selectedSlotId, selectedTextId: selectedOverlayId ? undefined : get().selectedTextId }),
  selectLayer: (selectedLayerId) => set({ selectedLayerId, ...(selectedLayerId ? { selectedSlotId: undefined, selectedOverlayId: undefined, selectedTextId: undefined } : {}) }),
  selectText: (selectedTextId) => set({ selectedTextId, selectedLayerId: selectedTextId ? undefined : get().selectedLayerId, selectedSlotId: selectedTextId ? undefined : get().selectedSlotId, selectedOverlayId: selectedTextId ? undefined : get().selectedOverlayId }),
  // etapa de letra de música (a frase crescendo): texto novo = a frase inteira, e estilo/lugar valem pra todas as etapas
  updateText: (id, patch) => get().commit((r) => {
    let texts = r.texts ?? [];
    const group = new Set(lyricGroup(texts, id));
    if (patch.content !== undefined && group.size > 1) texts = rewriteLyric(texts, id, patch.content);
    const { content, ...rest } = patch;
    return { ...r, texts: texts.map((x) => {
      if (x.id === id) return { ...x, ...rest, ...(content !== undefined && group.size < 2 ? { content } : {}), style: { ...x.style, ...(patch.style ?? {}) } };
      if (group.has(x.id) && (patch.style || patch.review === undefined && 'review' in patch)) return { ...x, ...(patch.style ? { style: { ...x.style, ...patch.style } } : {}), ...('review' in patch ? { review: patch.review } : {}) };
      return x;
    }) };
  }),
  setAiOpen: (aiOpen) => set({ aiOpen }),
  aiOpen: false,
  people: [],
  picking: false,
  faceBusy: '',
  notice: [],
  proxy: {},
  setProxyProgress: (clipId, p) => set((s) => { const proxy = { ...s.proxy }; if (p === undefined) delete proxy[clipId]; else proxy[clipId] = p; return { proxy }; }),
  setNotice: (notice) => set({ notice }),
}));

// acesso pra testes automáticos no navegador
if (typeof window !== 'undefined') (window as any).__edyx = useStore;

/**
 * Mudança ao vivo (arrastar um controle, um keyframe): atualiza na hora sem encher o histórico e, ao soltar
 * (`liveEnd`), grava UM passo de desfazer com o edit de antes do arraste.
 */
let liveBase: Recipe | null = null;
export function live(fn: (r: Recipe) => Recipe) {
  const st = useStore.getState();
  if (!liveBase) liveBase = st.recipe;
  useStore.setState({ recipe: fn(st.recipe) });
}
export function liveEnd() {
  const base = liveBase;
  liveBase = null;
  const st = useStore.getState();
  if (base && base !== st.recipe) useStore.setState({ past: [...st.past.slice(-80), base], future: [] });
}
