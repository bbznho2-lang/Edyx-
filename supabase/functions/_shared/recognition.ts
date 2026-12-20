// SceneDetectionService, TransitionRecognitionService e EffectRecognitionService.
// Regra: o que o aparelho MEDIU quadro a quadro (cortes exatos, transição confirmada pela biblioteca) vale mais que a
// opinião de uma IA. A IA preenche só o que não foi medido, e só com id da biblioteca e confiança suficiente.
import type { EditMap, Library, MapItem } from './editMap.ts';

/** Medidas que o aparelho já fez (enviadas na criação da tarefa). */
export type DeviceMeasure = {
  duration: number;
  fps: number;
  cuts: number[];                                   // instantes dos cortes (s), exatos (scanFile)
  beats?: number[];
  transitions?: { at: number; id: string; score: number }[]; // confirmadas pela comparação com a biblioteca (trMatch)
  speeds?: { at: number; speed: number }[];
};

const MIN_CONF = 0.5;

export const SceneDetectionService = {
  /** Trechos da referência: pelos cortes medidos no aparelho; sem eles, pelos da IA. */
  segments(dev: DeviceMeasure, model: MapItem[]): { start: number; end: number }[] {
    const cuts = [...new Set(dev.cuts.filter((c) => c > 0 && c < dev.duration))].sort((a, b) => a - b);
    if (cuts.length || !model.length) {
      const pts = [0, ...cuts, dev.duration];
      return pts.slice(0, -1).map((s, i) => ({ start: s, end: pts[i + 1] }));
    }
    return model.map((m) => ({ start: m.timestamp_start, end: m.timestamp_end }));
  },
};

/** Item da IA que corresponde a um trecho (começo mais perto, até meio segundo). */
function match(model: MapItem[], start: number, fps: number) {
  let best: MapItem | null = null, d = Infinity;
  for (const m of model) {
    const e = Math.abs(m.timestamp_start - start);
    if (e < d) { d = e; best = m; }
  }
  return best && d <= Math.max(0.5, 3 / fps) ? best : null;
}

export const TransitionRecognitionService = {
  pick(dev: DeviceMeasure, start: number, m: MapItem | null, lib: Library, notes: string[], i: number) {
    const near = (dev.transitions ?? []).find((t) => Math.abs(t.at - start) <= 2 / dev.fps);
    if (near && lib.transitions.some((t) => t.id === near.id)) return { id: near.id, conf: Math.min(1, 0.6 + near.score), source: 'device' as const };
    if (!m || i === 0) return { id: 'cut', conf: 1, source: 'device' as const };
    if (m.transition_type !== 'unknown' && m.confidence >= MIN_CONF) return { id: m.transition_type, conf: m.confidence, source: m.source };
    if (m.transition_type !== 'cut') notes.push(`corte ${i + 1}: transição sem certeza (${m.transition_type}, ${m.confidence.toFixed(2)})`);
    return { id: 'cut', conf: m.confidence, source: m.source };
  },
};

export const EffectRecognitionService = {
  pick(m: MapItem | null, notes: string[], i: number) {
    if (!m || m.effect_type === 'none') return { id: 'none', params: {}, intensity: 1 };
    if (m.confidence < MIN_CONF) {
      notes.push(`corte ${i + 1}: efeito sem certeza (${m.effect_type}, ${m.confidence.toFixed(2)})`);
      return { id: 'none', params: {}, intensity: 1 };
    }
    return { id: m.effect_type, params: m.effect_parameters, intensity: m.intensity };
  },
};

/** Junta medidas do aparelho e a leitura da IA num mapa só. */
export function mergeMap(dev: DeviceMeasure, model: EditMap | null, lib: Library): EditMap {
  const items = model?.items ?? [];
  const notes = [...(model?.notes ?? [])];
  const segs = SceneDetectionService.segments(dev, items);
  const beats = (dev.beats ?? []).slice().sort((a, b) => a - b);
  const out: MapItem[] = segs.map((s, i) => {
    const m = match(items, s.start, dev.fps);
    const tr = TransitionRecognitionService.pick(dev, s.start, m, lib, notes, i);
    const fx = EffectRecognitionService.pick(m, notes, i);
    const sp = (dev.speeds ?? []).find((x) => x.at >= s.start - 1e-3 && x.at < s.end);
    let beat: number | null = null;
    for (const b of beats) if (Math.abs(b - s.start) <= 0.25 && (beat == null || Math.abs(b - s.start) < Math.abs(beat - s.start))) beat = b;
    return {
      scene_id: i,
      timestamp_start: s.start,
      timestamp_end: s.end,
      duration: s.end - s.start,
      transition_type: tr.id,
      transition_duration: tr.id === 'cut' ? 0 : m?.transition_duration ?? 0,
      effect_type: fx.id,
      effect_parameters: fx.params,
      intensity: fx.intensity,
      speed: sp?.speed ?? m?.speed ?? 1,
      keyframes: m?.keyframes ?? [],
      easing: m?.easing ?? 'linear',
      audio_sync: { beat, offset: beat == null ? null : +(s.start - beat).toFixed(3) },
      description: m?.description ?? '',
      // transição medida no aparelho vale por si; a da IA nunca passa da confiança dela
      confidence: !m || tr.source === 'device' ? tr.conf : Math.min(m.confidence, tr.conf),
      source: m?.source ?? 'device',
    };
  });
  return { version: 1, duration: dev.duration, fps: dev.fps, items: out, texts: model?.texts ?? [], notes };
}
