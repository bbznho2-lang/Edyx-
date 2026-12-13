import { create } from 'zustand';
import type { AudioSource, Clip, Recipe, Reference, Scene, Slot } from './types';

export const uid = () => Math.random().toString(36).slice(2, 10);

type Theme = 'dark' | 'light';
type Screen = 'home' | 'start' | 'analyzing' | 'editor';
export type LeftTab = 'scenes' | 'audio' | 'text' | 'overlays' | 'effects' | 'transitions' | 'filters';

type State = {
  screen: Screen;
  /** projeto salvo no aparelho (aba Projetos) */
  projectId?: string;
  projectName: string;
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
  aiOpen: boolean;
  people: import('./analysis/faces').Person[];
  picking: boolean;
  pickSceneId?: string;
  faceBusy: string;
  notice: string[];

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
  setAiOpen: (o: boolean) => void;
  setNotice: (n: string[]) => void;
};

const initialTheme = (): Theme => {
  try {
    const saved = localStorage.getItem('edyx-theme');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {}
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
};

export const totalDuration = (r: Recipe) => (r.slots.length ? r.slots[r.slots.length - 1].end : 0);

export const useStore = create<State>((set, get) => ({
  screen: 'home',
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
  setRecipe: (recipe) => set({ recipe, past: [], future: [] }),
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
  reset: () => set({ projectId: undefined, projectName: '', people: [], picking: false, pickSceneId: undefined, clips: [], scenes: [], reference: undefined, selectedSlotId: undefined, selectedOverlayId: undefined, time: 0, playing: false, past: [], future: [], audio: { kind: 'none' } }),
  setAudio: (audio) => set({ audio }),
  select: (selectedSlotId) => set({ selectedSlotId, selectedOverlayId: selectedSlotId ? undefined : get().selectedOverlayId }),
  setLeftTab: (leftTab) => set({ leftTab }),
  setTime: (time) => set({ time }),
  setPlaying: (playing) => set({ playing }),
  setExporting: (exporting) => set({ exporting }),
  setPreviewOverlay: (previewOverlay) => set({ previewOverlay }),
  selectOverlay: (selectedOverlayId) => set({ selectedOverlayId, selectedSlotId: selectedOverlayId ? undefined : get().selectedSlotId }),
  setAiOpen: (aiOpen) => set({ aiOpen }),
  aiOpen: false,
  people: [],
  picking: false,
  faceBusy: '',
  notice: [],
  setNotice: (notice) => set({ notice }),
}));

// acesso pra testes automáticos no navegador
if (typeof window !== 'undefined') (window as any).__edyx = useStore;
