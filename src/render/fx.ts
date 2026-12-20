// Efeitos e transições no estilo dos edits de After Effects / CapCut (TikTok).
// Valores calibrados pra ficarem sutis com intensidade 1; a intensidade (0 a 2) aumenta ou diminui.
import type { EffectId, TransitionId } from '../types';

export const easeInOut = (p: number) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);
export const easeIn = (p: number) => p * p * p;
export const easeOut = (p: number) => 1 - Math.pow(1 - p, 3);
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export type FxGroup = 'Básico' | 'Zoom' | 'Tremor' | 'Luz' | 'Distorção' | 'Tempo';
export type TrGroup = 'Básico' | 'Flash' | 'Deslizar' | 'Empurrar' | 'Zoom e giro' | 'Outras';

export const EFFECTS: { id: EffectId; name: string; desc: string; group: FxGroup }[] = [
  { id: 'none', name: 'Nenhum', desc: 'Clipe limpo', group: 'Básico' },
  { id: 'zoom_in', name: 'Zoom in', desc: 'Fecha devagar no corte', group: 'Zoom' },
  { id: 'zoom_out', name: 'Zoom out', desc: 'Abre devagar no corte', group: 'Zoom' },
  { id: 'zoom_slow', name: 'Zoom lento', desc: 'Aproximação contínua (Ken Burns)', group: 'Zoom' },
  { id: 'zoom_punch', name: 'Zoom de impacto', desc: 'Entra perto e assenta', group: 'Zoom' },
  { id: 'beat_pulse', name: 'Pulso na batida', desc: 'Zoom curto em cada batida', group: 'Zoom' },
  { id: 'radial_blur', name: 'Zoom blur', desc: 'Desfoque radial que some', group: 'Zoom' },
  { id: 'shake', name: 'Tremor forte', desc: 'Câmera tremendo', group: 'Tremor' },
  { id: 'shake_soft', name: 'Tremor suave', desc: 'Câmera na mão (wiggle)', group: 'Tremor' },
  { id: 'shake_beat', name: 'Tremor na batida', desc: 'Sacode em cada batida (S_Shake)', group: 'Tremor' },
  { id: 'sway', name: 'Balanço', desc: 'Inclina de leve, vai e volta', group: 'Tremor' },
  { id: 'strobe', name: 'Brilho na batida', desc: 'Exposição pisca no ritmo', group: 'Luz' },
  { id: 'contrast_pop', name: 'Contraste na batida', desc: 'Cor e contraste pulsam', group: 'Luz' },
  { id: 'glow', name: 'Glow', desc: 'Brilho difuso (bloom)', group: 'Luz' },
  { id: 'rgb_split', name: 'Aberração cromática', desc: 'Bordas com cor separada', group: 'Distorção' },
  { id: 'glitch', name: 'Glitch', desc: 'Fatias deslocadas', group: 'Distorção' },
  { id: 'blur_in', name: 'Entra desfocado', desc: 'Foca no começo do corte', group: 'Distorção' },
  { id: 'spin_in', name: 'Entra girando', desc: 'Gira e assenta', group: 'Distorção' },
  { id: 'mirror', name: 'Espelho', desc: 'Imagem invertida', group: 'Distorção' },
  { id: 'speed_ramp', name: 'Velocidade', desc: 'Lento, rápido, lento', group: 'Tempo' },
  { id: 'echo', name: 'Rastro', desc: 'Eco de quadros (time echo)', group: 'Tempo' },
  { id: 'stutter', name: 'Travadinha', desc: 'Poucos quadros por segundo', group: 'Tempo' },
];

export const TRANSITIONS: { id: TransitionId; name: string; group: TrGroup }[] = [
  { id: 'cut', name: 'Corte seco', group: 'Básico' },
  { id: 'dissolve', name: 'Dissolver', group: 'Básico' },
  { id: 'flash_white', name: 'Flash branco', group: 'Flash' },
  { id: 'double_flash', name: 'Flash duplo', group: 'Flash' },
  { id: 'flash_black', name: 'Flash preto', group: 'Flash' },
  { id: 'exposure', name: 'Flash de luz', group: 'Flash' },
  { id: 'whip_left', name: 'Passar pra esquerda', group: 'Deslizar' },
  { id: 'whip_right', name: 'Passar pra direita', group: 'Deslizar' },
  { id: 'whip_up', name: 'Passar pra cima', group: 'Deslizar' },
  { id: 'whip_down', name: 'Passar pra baixo', group: 'Deslizar' },
  { id: 'push_left', name: 'Empurrar ←', group: 'Empurrar' },
  { id: 'push_right', name: 'Empurrar →', group: 'Empurrar' },
  { id: 'push_up', name: 'Empurrar ↑', group: 'Empurrar' },
  { id: 'push_down', name: 'Empurrar ↓', group: 'Empurrar' },
  { id: 'zoom_thru', name: 'Zoom in', group: 'Zoom e giro' },
  { id: 'zoom_back', name: 'Zoom out', group: 'Zoom e giro' },
  { id: 'spin', name: 'Giro', group: 'Zoom e giro' },
  { id: 'shake', name: 'Impacto', group: 'Outras' },
  { id: 'glitch', name: 'Glitch', group: 'Outras' },
  { id: 'glitch_color', name: 'Glitch colorido', group: 'Outras' },
  { id: 'rgb_blur', name: 'RGB borrado', group: 'Outras' },
  { id: 'blur_dark', name: 'Escurecer desfocando', group: 'Outras' },
  { id: 'blur', name: 'Desfoque', group: 'Outras' },
];

/** Duração (s) da parte da transição no fim do corte que sai e no começo do corte que entra. */
export const TRANS_DUR: Record<TransitionId, { out: number; in: number }> = {
  cut: { out: 0, in: 0 },
  flash_white: { out: 0.08, in: 0.12 },
  flash_black: { out: 0.08, in: 0.12 },
  double_flash: { out: 0.14, in: 0.14 },
  exposure: { out: 0.12, in: 0.18 },
  whip_left: { out: 0.1, in: 0.14 },
  whip_right: { out: 0.1, in: 0.14 },
  whip_up: { out: 0.1, in: 0.14 },
  whip_down: { out: 0.1, in: 0.14 },
  push_left: { out: 0, in: 0.22 },
  push_right: { out: 0, in: 0.22 },
  push_up: { out: 0, in: 0.22 },
  push_down: { out: 0, in: 0.22 },
  zoom_thru: { out: 0.12, in: 0.16 },
  zoom_back: { out: 0.12, in: 0.16 },
  spin: { out: 0.12, in: 0.18 },
  shake: { out: 0.04, in: 0.28 },
  glitch: { out: 0.1, in: 0.12 },
  glitch_color: { out: 0.1, in: 0.1 },
  rgb_blur: { out: 0.16, in: 0.12 },
  blur_dark: { out: 0.1, in: 0.16 },
  blur: { out: 0.12, in: 0.14 },
  dissolve: { out: 0, in: 0.3 },
};

/** Transições que mostram as duas imagens ao mesmo tempo: precisam do último quadro do corte que sai. */
export const NEEDS_SNAP = new Set<TransitionId>(['push_left', 'push_right', 'push_up', 'push_down', 'dissolve', 'glitch_color']);

export const DIR: Partial<Record<TransitionId, [number, number]>> = {
  whip_left: [-1, 0], whip_right: [1, 0], whip_up: [0, -1], whip_down: [0, 1],
  push_left: [-1, 0], push_right: [1, 0], push_up: [0, -1], push_down: [0, 1],
};
