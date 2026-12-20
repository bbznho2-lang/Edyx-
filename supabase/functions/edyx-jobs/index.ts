// Edge function edyx-jobs: tarefas de IA do Edyx (análise da referência).
// Ações (POST JSON {action, ...}):
//   health  → quais integrações estão configuradas (sem mostrar chave)
//   create  → {path, mime, measure, library, providers} cria a tarefa e roda em segundo plano
//   status  → {id} estado da tarefa (tarefa parada há muito tempo vira "falhou")
//   cancel  → {id} cancela (e cancela no Replicate, se houver)
//   result  → {id} mapa da edição pronto
// Só quem está logado. A referência fica em refs/<id da conta>/... e é apagada quando a tarefa termina.
// Deploy: supabase functions deploy edyx-jobs
import { createClient } from 'npm:@supabase/supabase-js@2';
import { cors, env, integrations, json, missing, type Provider } from '../_shared/env.ts';
import { type Job, VideoAnalysisService } from '../_shared/videoAnalysis.ts';
import { ReplicateService } from '../_shared/replicate.ts';

/** IAs que a análise já sabe usar (as outras entram nas próximas fases; pedir antes = erro, não simulação). */
const USABLE: Provider[] = ['gemini'];
const COST = 5;            // créditos por análise com IA (vídeo inteiro custa mais que uma pergunta)
const STALE_MS = 7 * 60_000; // tarefa sem mudança há 7 min = o servidor parou no meio
const MAX_RUNNING = 2;

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };

const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'método' }, 405);
  let body: Record<string, any>;
  try { body = await req.json(); } catch { return json({ error: 'json inválido' }, 400); }

  const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'));
  const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: auth } = await db.auth.getUser(jwt);
  const user = auth?.user;
  if (!user) return json({ error: 'faça login pra usar a IA' }, 401);

  const own = async (id: unknown) => {
    if (typeof id !== 'string') return null;
    const { data } = await db.from('jobs').select('*').eq('id', id).eq('user_id', user.id).maybeSingle();
    return data as (Job & { updated_at: string; step: string; progress: number; error: string | null }) | null;
  };

  switch (body.action) {
    case 'health':
      return json({ integrations: integrations(), usable: USABLE });

    case 'create': {
      const { path, mime, measure, library } = body;
      const providers: Provider[] = Array.isArray(body.providers) ? body.providers : [];
      const drop = () => db.storage.from('refs').remove([path]).catch(() => {});
      if (typeof path !== 'string' || !path.startsWith(`${user.id}/`) || path.includes('..')) return json({ error: 'caminho da referência inválido' }, 400);
      if (!['video/mp4', 'video/quicktime', 'video/webm'].includes(mime)) return json({ error: 'formato de vídeo não aceito' }, 400);
      if (!measure || !isNum(measure.duration) || measure.duration <= 0 || measure.duration > 120 || !isNum(measure.fps) || !Array.isArray(measure.cuts) || measure.cuts.length > 2000 || !measure.cuts.every(isNum))
        return json({ error: 'medidas da referência inválidas (até 120 s)' }, 400);
      if (!library || !Array.isArray(library.transitions) || !Array.isArray(library.effects)) return json({ error: 'biblioteca de efeitos ausente' }, 400);
      const unknown = providers.filter((p) => !USABLE.includes(p));
      if (unknown.length) { await drop(); return json({ error: `ainda não ligado na análise: ${unknown.join(', ')}` }, 400); }
      const lacking = Object.fromEntries(providers.map((p) => [p, missing(p)]).filter(([, m]) => m.length));
      if (Object.keys(lacking).length) {
        await drop();
        return json({ error: `integração sem configurar: ${Object.entries(lacking).map(([p, m]) => `${p} (${(m as string[]).join(', ')})`).join('; ')}`, missing: lacking }, 501);
      }
      if (providers.length) {
        const { data: prof } = await db.from('profiles').select('plan, credits, is_admin').eq('id', user.id).maybeSingle();
        const boss = !!prof?.is_admin;
        if (!boss && (!prof || prof.plan === 'free')) { await drop(); return json({ error: 'a IA faz parte do plano pago' }, 402); }
        if (!boss && (prof!.credits ?? 0) < COST) { await drop(); return json({ error: `sem créditos de IA (precisa de ${COST})` }, 402); }
        if (!boss) await db.from('profiles').update({ credits: prof!.credits - COST }).eq('id', user.id);
      }
      const { count } = await db.from('jobs').select('id', { count: 'exact', head: true }).eq('user_id', user.id).in('status', ['queued', 'running', 'waiting']);
      if ((count ?? 0) >= MAX_RUNNING) { await drop(); return json({ error: 'já tem análise rodando; espere ou cancele' }, 429); }
      const input = { path, mime, measure, library, providers };
      const { data: job, error } = await db.from('jobs').insert({ user_id: user.id, input, step: 'Na fila', providers: {} }).select('*').single();
      if (error || !job) { await drop(); return json({ error: `não consegui criar a tarefa (${error?.message})` }, 500); }
      EdgeRuntime.waitUntil(VideoAnalysisService.run(db, job as Job));
      return json({ id: job.id });
    }

    case 'status': {
      const job = await own(body.id);
      if (!job) return json({ error: 'tarefa não encontrada' }, 404);
      if (['queued', 'running'].includes(job.status) && Date.now() - Date.parse(job.updated_at) > STALE_MS) {
        await db.from('jobs').update({ status: 'failed', step: 'Falhou', error: 'o servidor parou no meio (tempo esgotado); tente de novo' }).eq('id', job.id);
        await db.storage.from('refs').remove([job.input.path]).catch(() => {});
        return json({ ...job, status: 'failed', error: 'o servidor parou no meio (tempo esgotado); tente de novo' });
      }
      return json(job);
    }

    case 'cancel': {
      const job = await own(body.id);
      if (!job) return json({ error: 'tarefa não encontrada' }, 404);
      if (!['queued', 'running', 'waiting'].includes(job.status)) return json({ ok: true, status: job.status });
      await db.from('jobs').update({ status: 'canceled', step: 'Cancelado' }).eq('id', job.id);
      for (const p of Object.values(job.providers ?? {})) if (p.id && p.state === 'running') await ReplicateService.cancel(p.id).catch(() => {});
      await db.storage.from('refs').remove([job.input.path]).catch(() => {});
      return json({ ok: true, status: 'canceled' });
    }

    case 'result': {
      const { data } = await db.from('analyses').select('map, models, created_at').eq('job_id', body.id).eq('user_id', user.id).maybeSingle();
      if (!data) return json({ error: 'análise não encontrada' }, 404);
      return json(data);
    }
  }
  return json({ error: 'ação desconhecida' }, 400);
});
