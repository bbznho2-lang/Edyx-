// ReplicateService: modelos de GPU (ex.: TransVLM) rodando em segundo plano. A previsão é criada com um webhook
// (função edyx-webhook) que avisa quando termina; o resultado é guardado na tarefa.
// Secrets: REPLICATE_API_TOKEN e REPLICATE_TRANSVLM_MODEL ("dono/modelo" ou "dono/modelo:versão").
import { env, requireProvider } from './env.ts';

const API = 'https://api.replicate.com/v1';
const auth = () => ({ authorization: `Bearer ${env('REPLICATE_API_TOKEN')}`, 'content-type': 'application/json' });

export type Prediction = { id: string; status: 'starting' | 'processing' | 'succeeded' | 'failed' | 'canceled'; output?: unknown; error?: string | null };

async function call(path: string, init: RequestInit = {}) {
  const res = await fetch(`${API}${path}`, { ...init, headers: { ...auth(), ...(init.headers ?? {}) } });
  if (!res.ok) throw new Error(`Replicate respondeu ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`);
  return res.json();
}

let secret: string | null = null;

export const ReplicateService = {
  /** Cria a previsão. `model` = "dono/modelo" (versão mais nova) ou "dono/modelo:versão". */
  async create(model: string, input: Record<string, unknown>, webhook: string): Promise<Prediction> {
    requireProvider('replicate');
    const [name, version] = model.split(':');
    const body = { input, webhook, webhook_events_filter: ['completed'] };
    return version
      ? call('/predictions', { method: 'POST', body: JSON.stringify({ ...body, version }) })
      : call(`/models/${name}/predictions`, { method: 'POST', body: JSON.stringify(body) });
  },
  get: (id: string): Promise<Prediction> => call(`/predictions/${id}`),
  cancel: (id: string): Promise<Prediction> => call(`/predictions/${id}/cancel`, { method: 'POST' }),

  /** Confere a assinatura do webhook (webhook-id.webhook-timestamp.corpo, HMAC-SHA256 com o segredo da conta). */
  async verify(headers: Headers, body: string): Promise<boolean> {
    const id = headers.get('webhook-id'), ts = headers.get('webhook-timestamp'), sigs = headers.get('webhook-signature');
    if (!id || !ts || !sigs) return false;
    if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false; // velho demais: pode ser repetição
    secret ??= ((await call('/webhooks/default/secret')) as { key: string }).key;
    const raw = Uint8Array.from(atob(secret.replace(/^whsec_/, '')), (c) => c.charCodeAt(0));
    const k = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(`${id}.${ts}.${body}`)));
    const want = btoa(String.fromCharCode(...mac));
    return sigs.split(' ').some((s) => s.split(',')[1] === want);
  },
};
