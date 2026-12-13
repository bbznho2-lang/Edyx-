export type EffectId =
  | 'none' | 'zoom_in' | 'zoom_out' | 'shake' | 'speed_ramp'
  | 'glitch' | 'rgb_split' | 'blur_in' | 'beat_pulse' | 'mirror' | 'spin_in';

export type TransitionId = 'cut' | 'flash_white' | 'flash_black' | 'blur' | 'glitch';

export type ColorGrade = 'none' | 'teal_orange' | 'bw' | 'vintage' | 'high_contrast';

export type TextAnim = 'pop' | 'fade' | 'type';

export type SlotOverlay = { id: string; opacity: number };

export type Slot = {
  id: string;
  start: number;            // segundos na timeline final
  end: number;
  clipId?: string;          // clipe do usuário encaixado
  clipOffset: number;       // segundo do clipe onde começa
  effect: EffectId;
  intensity: number;        // 0 a 2
  speed: 'auto' | number;   // auto = câmera lenta se o clipe for curto
  transitionOut: TransitionId;
  overlay?: SlotOverlay;
  text?: { content: string; anim: TextAnim };
};

export type Recipe = {
  bpm?: number;
  beats: number[];
  colorGrade: ColorGrade;
  slots: Slot[];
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

export type AudioSource = { kind: 'none' } | { kind: 'reference' } | { kind: 'file'; url: string; name: string };

export type Reference = { name: string; url: string; duration: number };
