// Tarefas de IA no servidor (função edyx-jobs do Supabase): enviar a referência, acompanhar, cancelar e pegar o mapa.
// Só a REFERÊNCIA sobe (bucket privado refs/<conta>/..., até 50 MB) e o servidor apaga quando termina.
// Os vídeos da série nunca saem do aparelho. Chaves das IAs ficam só no servidor: aqui só se vê se estão configuradas.
import { supabase, currentAccount } from '../account';
import { DESC } from '../analysis/transAI';
import { EFFECTS } from '../render/fx';

export type Provider = 'claude' | 'gemini' | 'replicate' | 'huggingface';
export type Health = { integrations: Record<Provider, { ready: boolean; missing: string[] }>; usable: Provider[] };
export type JobState = {
  id: string;
  status: 'queued' | 'running' | 'waiting' | 'done' | 'failed' | 'canceled';
  step: string | null;
  progress: number;
  error: string | null;
  providers: Record<string, { state: string; error?: string }>;
};
export type Measure = {
  duration: number;
  fps: number;
  cuts: number[];
  beats?: number[];
  transitions?: { at: number; id: string; score: number }[];
  speeds?: { at: number; speed: number }[];
};

export const MAX_REF_BYTES = 50 * 1024 * 1024;
export const MAX_REF_SECONDS = 120;

/** Erro do servidor com a mensagem dele (e, quando falta chave, quais). */
export class JobError extends Error {
  constructor(msg: string, public status = 0, public missing?: Record<string, string[]>) { super(msg); }
}

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const c = supabase();
  if (!c) throw new JobError('Contas desligadas neste site (sem Supabase).');
  if (!currentAccount()) throw new JobError('Entre na sua conta pra usar a IA.', 401);
  const { data, error } = await c.functions.invoke('edyx-jobs', { body });
  if (error) {
    // FunctionsHttpError traz a resposta: lê a mensagem do servidor
    const res: Response | undefined = (error as { context?: Response }).context;
    let info: { error?: string; missing?: Record<string, string[]> } = {};
    try { info = res ? await res.clone().json() : {}; } catch { /* sem corpo */ }
    throw new JobError(info.error ?? error.message, res?.status ?? 0, info.missing);
  }
  return data as T;
}

/** Biblioteca de transições e efeitos do app (a IA só pode responder com estes ids). */
export function library() {
  return {
    transitions: Object.entries(DESC).map(([id, desc]) => ({ id, desc })),
    effects: EFFECTS.map((e) => ({ id: e.id, desc: `${e.name}: ${e.desc}` })),
  };
}

export const health = () => call<Health>({ action: 'health' });

/** Envia a referência pro bucket privado e devolve o caminho. */
export async function uploadReference(file: File | Blob, name = 'referencia.mp4'): Promise<{ path: string; mime: string }> {
  const c = supabase();
  const acc = currentAccount();
  if (!c || !acc) throw new JobError('Entre na sua conta pra usar a IA.', 401);
  if (file.size > MAX_REF_BYTES) throw new JobError(`A referência tem ${(file.size / 1048576).toFixed(0)} MB; o limite é 50 MB.`);
  const mime = file.type || (/\.mov$/i.test(name) ? 'video/quicktime' : /\.webm$/i.test(name) ? 'video/webm' : 'video/mp4');
  const ext = mime === 'video/quicktime' ? 'mov' : mime === 'video/webm' ? 'webm' : 'mp4';
  const path = `${acc.id}/${crypto.randomUUID()}.${ext}`;
  const { error } = await c.storage.from('refs').upload(path, file, { contentType: mime, upsert: false });
  if (error) throw new JobError(`Não consegui enviar a referência: ${error.message}`);
  return { path, mime };
}

/** Cria a tarefa de análise (providers vazio = só guarda as medidas do aparelho como mapa). */
export async function startAnalysis(ref: { path: string; mime: string }, measure: Measure, providers: Provider[]): Promise<string> {
  if (measure.duration > MAX_REF_SECONDS) throw new JobError(`A referência tem ${measure.duration.toFixed(0)} s; o limite é ${MAX_REF_SECONDS} s.`);
  const { id } = await call<{ id: string }>({ action: 'create', ...ref, measure, library: library(), providers });
  return id;
}

export const jobStatus = (id: string) => call<JobState>({ action: 'status', id });
export const cancelJob = (id: string) => call<{ ok: boolean; status: string }>({ action: 'cancel', id });
export const jobResult = (id: string) => call<{ map: unknown; models: string[] }>({ action: 'result', id });

/** Acompanha a tarefa até terminar (a cada 2 s). Devolve uma função pra parar de acompanhar. */
export function watchJob(id: string, onState: (s: JobState) => void, every = 2000): () => void {
  let stop = false;
  const tick = async () => {
    if (stop) return;
    try {
      const s = await jobStatus(id);
      if (stop) return;
      onState(s);
      if (['done', 'failed', 'canceled'].includes(s.status)) return;
    } catch (e) {
      onState({ id, status: 'failed', step: 'Falhou', progress: 0, error: e instanceof Error ? e.message : String(e), providers: {} });
      return;
    }
    setTimeout(tick, every);
  };
  void tick();
  return () => { stop = true; };
}

/** Envia, cria e acompanha: o fluxo inteiro. */
export async function analyzeReference(file: File | Blob, measure: Measure, providers: Provider[], onState: (s: JobState) => void) {
  onState({ id: '', status: 'queued', step: 'Enviando a referência', progress: 0, error: null, providers: {} });
  const ref = await uploadReference(file, (file as File).name);
  const id = await startAnalysis(ref, measure, providers);
  return { id, stop: watchJob(id, onState) };
}
