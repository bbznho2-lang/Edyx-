// HuggingFaceService: chama um Inference Endpoint do Hugging Face (modelo hospedado em GPU própria, ex.: TransVLM
// como alternativa ao Replicate). Secrets: HF_TOKEN e HF_ENDPOINT_URL.
import { env, requireProvider } from './env.ts';

export const HuggingFaceService = {
  async infer(payload: unknown, timeoutMs = 120_000): Promise<unknown> {
    requireProvider('huggingface');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(env('HF_ENDPOINT_URL'), {
        method: 'POST',
        headers: { authorization: `Bearer ${env('HF_TOKEN')}`, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctl.signal,
      });
      // 503 = endpoint acordando (escala do zero): quem chamou tenta de novo depois
      if (res.status === 503) throw new Error('Hugging Face: o endpoint está ligando, tente de novo em 1 minuto');
      if (!res.ok) throw new Error(`Hugging Face respondeu ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  },
};
