// Mapa da edição: o JSON que a análise entrega e o motor do app usa direto.
// Cada corte da referência é um item. Transição/efeito só com id da biblioteca do app (ou 'unknown');
// nada de nome livre: o motor só desenha o que conhece.

export type Key = { t: number; zoom?: number; x?: number; y?: number; rot?: number; opacity?: number };
export type Easing = 'linear' | 'ease_in' | 'ease_out' | 'ease_in_out';
export type Source = 'device' | 'gemini' | 'transvlm' | 'huggingface';

export type MapItem = {
  scene_id: number;            // índice do corte na referência (0, 1, 2...)
  timestamp_start: number;     // s
  timestamp_end: number;       // s
  duration: number;            // s
  transition_type: string;     // id da biblioteca na ENTRADA deste corte ('cut' = seco, 'unknown' = não deu pra saber)
  transition_duration: number; // s
  effect_type: string;         // id da biblioteca ('none' = sem efeito)
  effect_parameters: Record<string, number | string | boolean>;
  intensity: number;           // 0..2
  speed: number;               // 1 = normal, 0.5 = slowed
  keyframes: Key[];
  easing: Easing;
  audio_sync: { beat: number | null; offset: number | null }; // batida mais perto do início do corte e a distância (s)
  description: string;         // o que acontece no corte (curto), pra mostrar na tela
  confidence: number;          // 0..1
  source: Source;
};

export type EditMap = {
  version: 1;
  duration: number;
  fps: number;
  items: MapItem[];
  texts: { start: number; end: number; text: string; confidence: number }[];
  notes: string[];             // o que a IA não teve certeza (vai pra "Pra conferir")
};

export type Library = { transitions: { id: string; desc: string }[]; effects: { id: string; desc: string }[] };

const num = (v: unknown, d: number, a = -Infinity, b = Infinity) => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(+v) ? +v : d;
  return Math.max(a, Math.min(b, n));
};
const str = (v: unknown, d = '') => (typeof v === 'string' ? v.slice(0, 300) : d);
const EASE: Easing[] = ['linear', 'ease_in', 'ease_out', 'ease_in_out'];

/** Confere e limpa um mapa vindo de fora. Id fora da biblioteca vira 'unknown'/'none' (com nota), nunca outro id. */
export function validateMap(raw: unknown, lib: Library, duration: number, fps: number, source: Source): EditMap {
  const r = (raw ?? {}) as Record<string, unknown>;
  const trIds = new Set(lib.transitions.map((t) => t.id));
  const fxIds = new Set(lib.effects.map((e) => e.id));
  const notes: string[] = Array.isArray(r.notes) ? (r.notes as unknown[]).map((n) => str(n)).filter(Boolean).slice(0, 40) : [];
  const items: MapItem[] = (Array.isArray(r.items) ? (r.items as Record<string, unknown>[]) : []).slice(0, 400).map((it, i) => {
    const t0 = num(it.timestamp_start, 0, 0, duration);
    const t1 = num(it.timestamp_end, t0, t0, duration);
    let tr = str(it.transition_type, 'cut');
    if (!trIds.has(tr) && tr !== 'unknown') { notes.push(`corte ${i + 1}: transição "${tr}" não existe na biblioteca`); tr = 'unknown'; }
    let fx = str(it.effect_type, 'none');
    if (!fxIds.has(fx)) { if (fx !== 'none') notes.push(`corte ${i + 1}: efeito "${fx}" não existe na biblioteca`); fx = 'none'; }
    const params: Record<string, number | string | boolean> = {};
    if (it.effect_parameters && typeof it.effect_parameters === 'object') {
      for (const [k, v] of Object.entries(it.effect_parameters as Record<string, unknown>).slice(0, 12)) {
        if (typeof v === 'number' || typeof v === 'boolean') params[k.slice(0, 40)] = v;
        else if (typeof v === 'string') params[k.slice(0, 40)] = v.slice(0, 80);
      }
    }
    const keys: Key[] = (Array.isArray(it.keyframes) ? (it.keyframes as Record<string, unknown>[]) : []).slice(0, 60).map((k) => ({
      t: num(k.t, 0, 0, t1 - t0),
      ...(k.zoom != null ? { zoom: num(k.zoom, 1, 0.5, 3) } : {}),
      ...(k.x != null ? { x: num(k.x, 0, -1, 1) } : {}),
      ...(k.y != null ? { y: num(k.y, 0, -1, 1) } : {}),
      ...(k.rot != null ? { rot: num(k.rot, 0, -45, 45) } : {}),
      ...(k.opacity != null ? { opacity: num(k.opacity, 1, 0, 1) } : {}),
    }));
    const as = (it.audio_sync ?? {}) as Record<string, unknown>;
    return {
      scene_id: Math.round(num(it.scene_id, i, 0, 10000)),
      timestamp_start: t0,
      timestamp_end: t1,
      duration: t1 - t0,
      transition_type: tr,
      transition_duration: num(it.transition_duration, 0, 0, 2),
      effect_type: fx,
      effect_parameters: params,
      intensity: num(it.intensity, 1, 0, 2),
      speed: num(it.speed, 1, 0.1, 4),
      keyframes: keys,
      easing: EASE.includes(it.easing as Easing) ? (it.easing as Easing) : 'linear',
      audio_sync: { beat: as.beat == null ? null : num(as.beat, 0, 0, duration), offset: as.offset == null ? null : num(as.offset, 0, -5, 5) },
      description: str(it.description),
      confidence: num(it.confidence, 0, 0, 1),
      source,
    };
  }).sort((a, b) => a.timestamp_start - b.timestamp_start);
  const texts = (Array.isArray(r.texts) ? (r.texts as Record<string, unknown>[]) : []).slice(0, 200).map((t) => ({
    start: num(t.start, 0, 0, duration), end: num(t.end, 0, 0, duration), text: str(t.text), confidence: num(t.confidence, 0, 0, 1),
  })).filter((t) => t.text && t.end > t.start);
  return { version: 1, duration, fps, items, texts, notes };
}
