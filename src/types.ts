export type EffectId =
  | 'none' | 'zoom_in' | 'zoom_out' | 'zoom_slow' | 'zoom_punch' | 'radial_blur'
  | 'shake' | 'shake_soft' | 'shake_beat' | 'sway' | 'speed_ramp'
  | 'glitch' | 'rgb_split' | 'blur_in' | 'beat_pulse' | 'mirror' | 'spin_in'
  | 'strobe' | 'contrast_pop' | 'glow' | 'echo' | 'stutter';

export type TransitionId =
  | 'cut' | 'flash_white' | 'flash_black' | 'double_flash' | 'exposure'
  | 'whip_left' | 'whip_right' | 'whip_up' | 'whip_down'
  | 'push_left' | 'push_right' | 'push_up' | 'push_down'
  | 'zoom_thru' | 'zoom_back' | 'spin' | 'shake' | 'blur' | 'glitch' | 'dissolve';

export type ColorGrade = 'none' | 'teal_orange' | 'bw' | 'vintage' | 'high_contrast';

export type TextAnim = 'none' | 'pop' | 'fade' | 'type';

export type Aspect = '9:16' | '4:5' | '1:1' | '16:9';

export type SlotOverlay = { id: string; opacity: number };

/** Overlay como bloco na faixa da timeline (estilo CapCut): começa, termina e pode cobrir vários cortes. */
export type OverlayItem = { id: string; overlayId: string; start: number; end: number; opacity: number };

/** Enquadramento da cena dentro do quadro: x/y de -1 a 1 (posição), zoom a partir de 1. */
export type Frame = { x: number; y: number; zoom: number };

export type Slot = {
  id: string;
  start: number;            // segundos na timeline final
  end: number;
  clipId?: string;          // vídeo de origem (episódio ou clipe)
  sceneId?: string;         // cena detectada que está nesse corte
  clipOffset: number;       // segundo do vídeo de origem onde começa
  clipEnd?: number;         // fim da cena no vídeo de origem (não invade a próxima cena)
  effect: EffectId;
  intensity: number;        // 0 a 2
  speed: 'auto' | number;   // auto = câmera lenta se a cena for curta
  transitionOut: TransitionId;
  /** y = centro do texto (0 topo, 1 base); size = altura da letra em fração da altura do quadro */
  text?: { content: string; anim: TextAnim; y?: number; size?: number; color?: string; fromReference?: boolean };
  frame?: Frame;
  curve?: import('./render/speed').CurveId; // curva de velocidade (slowed suave, montagem…)
  smooth?: boolean;                          // câmera lenta suave: mistura quadros pra não travar
};

export type Recipe = {
  bpm?: number;
  beats: number[];
  colorGrade: ColorGrade;
  aspect: Aspect;
  slots: Slot[];
  overlays: OverlayItem[];
};

export type Clip = {
  id: string;
  name: string;
  url: string;      // object URL (o arquivo nunca sai do aparelho)
  duration: number;
  width: number;
  height: number;
  thumb: string;    // dataURL
};

/** Um trecho contínuo de um vídeo de origem, entre dois cortes. */
export type Scene = {
  id: string;
  clipId: string;
  start: number;
  end: number;
  thumb: string;
  aiFrame?: string;  // quadro pra IA reconhecer personagens
  frames?: string[]; // quadros 640x360 da cena (rostos)
  enabled: boolean;
};

export type AudioSource = { kind: 'none' } | { kind: 'reference' } | { kind: 'file'; url: string; name: string };

export type Reference = { name: string; url: string; duration: number };

export const ASPECTS: { id: Aspect; name: string; ratio: number }[] = [
  { id: '9:16', name: 'TikTok / Reels', ratio: 9 / 16 },
  { id: '4:5', name: 'Feed', ratio: 4 / 5 },
  { id: '1:1', name: 'Quadrado', ratio: 1 },
  { id: '16:9', name: 'YouTube', ratio: 16 / 9 },
];

/** Tamanho do quadro: `short` é o lado menor (540 no preview, 720 a 2160 no export). */
export function frameSize(aspect: Aspect, short: number) {
  const r = ASPECTS.find((a) => a.id === aspect)!.ratio;
  const even = (n: number) => Math.round(n / 2) * 2;
  return r <= 1 ? { w: even(short), h: even(short / r) } : { w: even(short * r), h: even(short) };
}
