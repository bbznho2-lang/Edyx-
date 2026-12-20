// VideoAnalysisService: roda uma tarefa de análise da referência, etapa por etapa, gravando o estado na tabela jobs.
// Etapas: baixar a referência do bucket → cada IA pedida → juntar com as medidas do aparelho → validar → salvar
// em analyses → apagar a referência (do bucket e do Gemini). Cancelada no meio = para na próxima etapa.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { type EditMap, type Library, validateMap } from './editMap.ts';
import { GeminiService, geminiModel, type GeminiFile } from './gemini.ts';
import { type DeviceMeasure, mergeMap } from './recognition.ts';
import { MissingKey, type Provider } from './env.ts';

export type Job = {
  id: string;
  user_id: string;
  status: string;
  input: { path: string; mime: string; measure: DeviceMeasure; library: Library; providers: Provider[] };
  providers: Record<string, { state: string; id?: string; error?: string }>;
};

const SYSTEM = `Você é um editor de vídeo profissional analisando um edit curto de TikTok (a REFERÊNCIA).
Responda SÓ com JSON. Use SÓ os ids das listas que receber; se nada da lista combina, use "unknown" (transição) ou "none" (efeito).
Não invente: se não tiver certeza, baixe "confidence" e explique em "notes".`;

function prompt(m: DeviceMeasure, lib: Library) {
  const cuts = [0, ...m.cuts].map((c, i) => `${i}: ${c.toFixed(3)}s`).join(', ');
  return `Duração ${m.duration.toFixed(2)} s, ${m.fps} qps. Os cortes já foram medidos quadro a quadro no aparelho e são exatos.
Cortes (índice: início): ${cuts}.

Para CADA corte (mesmo índice = scene_id, mesmo timestamp_start; timestamp_end = início do próximo ou o fim do vídeo), diga:
- transition_type: como a imagem ENTRA neste corte (passagem do corte anterior pra ele). Lista:
${lib.transitions.map((t) => `  ${t.id}: ${t.desc}`).join('\n')}
- transition_duration (s), effect_type (efeito DENTRO do corte), effect_parameters, intensity (0–2, 1 = normal). Lista de efeitos:
${lib.effects.map((e) => `  ${e.id}: ${e.desc}`).join('\n')}
- speed (1 = normal, 0.5 = câmera lenta), keyframes de câmera [{t (s desde o início do corte), zoom, x, y (-1..1), rot (graus)}] só se a câmera
  andar de forma clara, easing, description (curta, em português: plano, quem aparece, o que mexe), confidence (0–1).
Também: texts (textos na tela com start/end/text/confidence; ignore marca d'água do TikTok e @perfil) e notes (dúvidas).`;
}

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    items: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
      scene_id: { type: 'INTEGER' }, timestamp_start: { type: 'NUMBER' }, timestamp_end: { type: 'NUMBER' },
      transition_type: { type: 'STRING' }, transition_duration: { type: 'NUMBER' },
      effect_type: { type: 'STRING' }, effect_parameters: { type: 'OBJECT', properties: { amount: { type: 'NUMBER' }, direction: { type: 'STRING' } } },
      intensity: { type: 'NUMBER' }, speed: { type: 'NUMBER' },
      keyframes: { type: 'ARRAY', items: { type: 'OBJECT', properties: { t: { type: 'NUMBER' }, zoom: { type: 'NUMBER' }, x: { type: 'NUMBER' }, y: { type: 'NUMBER' }, rot: { type: 'NUMBER' } }, required: ['t'] } },
      easing: { type: 'STRING', enum: ['linear', 'ease_in', 'ease_out', 'ease_in_out'] },
      description: { type: 'STRING' }, confidence: { type: 'NUMBER' },
    }, required: ['scene_id', 'timestamp_start', 'timestamp_end', 'transition_type', 'effect_type', 'confidence'] } },
    texts: { type: 'ARRAY', items: { type: 'OBJECT', properties: { start: { type: 'NUMBER' }, end: { type: 'NUMBER' }, text: { type: 'STRING' }, confidence: { type: 'NUMBER' } }, required: ['start', 'end', 'text'] } },
    notes: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['items', 'notes'],
};

export class Canceled extends Error { constructor() { super('cancelado'); } }

export const VideoAnalysisService = {
  async run(db: SupabaseClient, job: Job) {
    const set = (patch: Record<string, unknown>) => db.from('jobs').update(patch).eq('id', job.id);
    const canceled = async () => (await db.from('jobs').select('status').eq('id', job.id).single()).data?.status === 'canceled';
    const check = async () => { if (await canceled()) throw new Canceled(); };
    const prov = { ...job.providers };
    const raw: Record<string, unknown> = {};
    const models: string[] = ['device'];
    let model: EditMap | null = null;
    let gfile: GeminiFile | null = null;
    const { measure, library } = job.input;
    try {
      await set({ status: 'running', step: 'Baixando a referência', progress: 0.05 });
      let bytes: Uint8Array | null = null;
      if (job.input.providers.length) {
        const { data, error } = await db.storage.from('refs').download(job.input.path);
        if (error || !data) throw new Error(`não achei a referência no servidor (${error?.message ?? 'vazio'})`);
        bytes = new Uint8Array(await data.arrayBuffer());
      }
      await check();

      if (job.input.providers.includes('gemini') && bytes) {
        prov.gemini = { state: 'running' };
        await set({ step: 'Enviando pro Gemini', progress: 0.15, providers: prov });
        gfile = await GeminiService.upload(bytes, job.input.mime, `edyx-${job.id}`);
        await set({ step: 'Gemini processando o vídeo', progress: 0.3 });
        gfile = await GeminiService.waitActive(gfile, { canceled });
        await check();
        await set({ step: 'Gemini lendo cortes, transições e efeitos', progress: 0.45 });
        const fps = Math.max(1, Math.min(24, Math.floor(900 / Math.max(1, measure.duration))));
        const res = await GeminiService.askVideo(gfile, SYSTEM, prompt(measure, library), { fps, schema: SCHEMA });
        raw.gemini = { response: res.json, usage: res.usage, fps, model: geminiModel() };
        model = validateMap(res.json, library, measure.duration, measure.fps, 'gemini');
        models.push(geminiModel());
        prov.gemini = { state: 'done' };
        await set({ providers: prov, progress: 0.85 });
        await check();
      }

      await set({ step: 'Montando o mapa da edição', progress: 0.9 });
      const map = mergeMap(measure, model, library);
      const { error: e2 } = await db.from('analyses').upsert({ job_id: job.id, user_id: job.user_id, map, raw, models });
      if (e2) throw new Error(`não consegui salvar a análise (${e2.message})`);
      await set({ status: 'done', step: 'Pronto', progress: 1, providers: prov, error: null });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      for (const k of Object.keys(prov)) if (prov[k].state === 'running') prov[k] = { state: e instanceof Canceled ? 'canceled' : 'failed', error: msg };
      if (e instanceof Canceled) await set({ step: 'Cancelado', providers: prov });
      else await set({ status: 'failed', step: 'Falhou', error: e instanceof MissingKey ? e.message : msg, providers: prov });
    } finally {
      if (gfile) await GeminiService.remove(gfile);
      await db.storage.from('refs').remove([job.input.path]).catch(() => {});
    }
  },
};
