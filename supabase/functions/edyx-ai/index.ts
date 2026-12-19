// Edge function do Edyx: a única porta pra IA (Claude) no app publicado.
// - A chave da Anthropic fica só aqui (secret ANTHROPIC_API_KEY), nunca no navegador.
// - Só quem está logado (JWT do Supabase) usa; cada chamada gasta 1 crédito do plano (tabela profiles).
// - Mesmo pedido = mesma resposta: cache por SHA-256 do corpo (tabela ai_cache), não gasta crédito de novo.
// - Modelo fixo e resposta só em JSON (o app valida o formato).
// Vídeos nunca chegam aqui: o app manda só quadros JPEG pequenos (como já faz no modo local).
//
// Deploy:  supabase functions deploy edyx-ai
// Secret:  supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
import { createClient } from 'npm:@supabase/supabase-js@2';

// Sonnet: lê letra pequena, fonte, cor e transição nos quadros bem melhor que o Haiku
const MODEL = 'claude-sonnet-5-5';
// Gemini (2ª opinião, opcional): secret GEMINI_API_KEY; modelo trocável no secret GEMINI_MODEL
const GEMINI_MODEL = () => Deno.env.get('GEMINI_MODEL') || 'gemini-2.5-flash';
const MAX_BODY = 6_000_000; // ~6 MB de quadros por chamada
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'content-type': 'application/json' } });

async function sha256(text: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'método' }, 405);

  const raw = await req.text();
  if (raw.length > MAX_BODY) return json({ error: 'pedido grande demais' }, 413);
  let body: { system?: string; content?: unknown[]; max_tokens?: number; provider?: string };
  try { body = JSON.parse(raw); } catch { return json({ error: 'json inválido' }, 400); }
  if (typeof body.system !== 'string' || !Array.isArray(body.content)) return json({ error: 'formato' }, 400);

  // quem está pedindo
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: auth } = await admin.auth.getUser(jwt);
  const user = auth?.user;
  if (!user) return json({ error: 'faça login pra usar a IA' }, 401);

  // cache: mesmo pedido, mesma resposta, sem gastar crédito
  const gemini = body.provider === 'gemini';
  if (gemini && !Deno.env.get('GEMINI_API_KEY')) return json({ error: 'Gemini não configurado no servidor' }, 501);
  const hash = await sha256(JSON.stringify({ m: gemini ? GEMINI_MODEL() : MODEL, s: body.system, c: body.content, t: body.max_tokens }));
  const { data: hit } = await admin.from('ai_cache').select('response').eq('hash', hash).maybeSingle();
  if (hit) return json({ text: hit.response, cached: true });

  // plano e créditos (checa ANTES de chamar a IA)
  const { data: prof } = await admin.from('profiles').select('plan, credits, is_admin').eq('id', user.id).maybeSingle();
  const boss = !!prof?.is_admin; // admin testa sem plano e sem gastar crédito
  if (!boss && (!prof || prof.plan === 'free')) return json({ error: 'a IA faz parte do plano pago' }, 402);
  if (!boss && (prof!.credits ?? 0) <= 0) return json({ error: 'sem créditos de IA neste período' }, 402);

  let text = '';
  if (gemini) {
    // mesmo pedido no formato do Gemini (texto + imagens JPEG em base64)
    const parts = (body.content as { type: string; text?: string; source?: { media_type: string; data: string } }[]).map((p) =>
      p.type === 'image' && p.source ? { inline_data: { mime_type: p.source.media_type, data: p.source.data } } : { text: p.text ?? '' });
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL()}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': Deno.env.get('GEMINI_API_KEY')! },
      body: JSON.stringify({ system_instruction: { parts: [{ text: body.system }] }, contents: [{ role: 'user', parts }], generationConfig: { maxOutputTokens: Math.min(4000, body.max_tokens ?? 2000), responseMimeType: 'application/json' } }),
    });
    if (!res.ok) return json({ error: `Gemini respondeu ${res.status}` }, 502);
    const data = await res.json();
    text = (data.candidates?.[0]?.content?.parts ?? []).map((c: { text?: string }) => c.text ?? '').join('');
  } else {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': Deno.env.get('ANTHROPIC_API_KEY')!, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODEL, max_tokens: Math.min(4000, body.max_tokens ?? 2000), system: body.system, messages: [{ role: 'user', content: body.content }] }),
    });
    if (!res.ok) return json({ error: `IA respondeu ${res.status}` }, 502);
    const data = await res.json();
    text = (data.content ?? []).map((c: { text?: string }) => c.text ?? '').join('');
  }
  // só JSON
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return json({ error: 'resposta fora do formato' }, 502);
  try { JSON.parse(m[0]); } catch { return json({ error: 'resposta fora do formato' }, 502); }

  if (!boss) await admin.from('profiles').update({ credits: prof!.credits - 1 }).eq('id', user.id);
  await admin.from('ai_cache').insert({ hash, response: m[0] });
  return json({ text: m[0], cached: false });
});
