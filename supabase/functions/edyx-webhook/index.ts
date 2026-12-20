// Edge function edyx-webhook: o Replicate chama aqui quando uma previsão termina.
// URL: .../functions/v1/edyx-webhook?job=<id>&p=<integração>. Sem login (quem chama é o Replicate); a assinatura
// do webhook é conferida com o segredo da conta do Replicate. Deploy: supabase functions deploy edyx-webhook --no-verify-jwt
import { createClient } from 'npm:@supabase/supabase-js@2';
import { env, json } from '../_shared/env.ts';
import { ReplicateService } from '../_shared/replicate.ts';

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'método' }, 405);
  const body = await req.text();
  if (!env('REPLICATE_API_TOKEN')) return json({ error: 'replicate sem configurar' }, 501);
  if (!(await ReplicateService.verify(req.headers, body))) return json({ error: 'assinatura inválida' }, 401);
  const url = new URL(req.url);
  const id = url.searchParams.get('job');
  const p = url.searchParams.get('p') ?? 'replicate';
  let pred: { id: string; status: string; output?: unknown; error?: string | null };
  try { pred = JSON.parse(body); } catch { return json({ error: 'json inválido' }, 400); }
  if (!id) return json({ error: 'sem tarefa' }, 400);

  const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'));
  const { data: job } = await db.from('jobs').select('id, status, providers').eq('id', id).maybeSingle();
  if (!job) return json({ error: 'tarefa não encontrada' }, 404);
  if (job.providers?.[p]?.id !== pred.id) return json({ error: 'previsão não é desta tarefa' }, 409);
  if (job.status === 'canceled') return json({ ok: true });
  const state = pred.status === 'succeeded' ? 'done' : pred.status === 'canceled' ? 'canceled' : 'failed';
  const providers = { ...job.providers, [p]: { ...job.providers[p], state, output: pred.output ?? null, error: pred.error ?? undefined } };
  await db.from('jobs').update({ providers }).eq('id', id);
  return json({ ok: true });
});
