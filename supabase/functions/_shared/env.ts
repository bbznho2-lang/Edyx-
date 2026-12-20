// Chaves das integrações: só em secret do Supabase (supabase secrets set NOME=valor). Nada aqui tem valor.
// Sem a chave, a integração NÃO finge: responde exatamente qual secret falta.

export type Provider = 'claude' | 'gemini' | 'replicate' | 'huggingface';

/** Secrets que cada integração precisa (os opcionais têm valor padrão no código). */
export const NEEDS: Record<Provider, string[]> = {
  claude: ['ANTHROPIC_API_KEY'],
  gemini: ['GEMINI_API_KEY'],
  replicate: ['REPLICATE_API_TOKEN', 'REPLICATE_TRANSVLM_MODEL'],
  huggingface: ['HF_TOKEN', 'HF_ENDPOINT_URL'],
};

export const env = (name: string) => Deno.env.get(name) ?? '';

/** Secrets que faltam pra uma integração ([] = pronta). */
export const missing = (p: Provider) => NEEDS[p].filter((n) => !env(n));

export class MissingKey extends Error {
  constructor(public provider: Provider, public keys: string[]) {
    super(`${provider}: falta configurar ${keys.join(', ')} nos secrets do Supabase`);
  }
}

/** Joga MissingKey se a integração não está configurada. */
export function requireProvider(p: Provider) {
  const m = missing(p);
  if (m.length) throw new MissingKey(p, m);
}

/** Estado de todas as integrações (sem nunca mostrar valor de chave). */
export function integrations() {
  const out: Record<string, { ready: boolean; missing: string[] }> = {};
  for (const p of Object.keys(NEEDS) as Provider[]) out[p] = { ready: missing(p).length === 0, missing: missing(p) };
  return out;
}

export const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'content-type': 'application/json' } });
