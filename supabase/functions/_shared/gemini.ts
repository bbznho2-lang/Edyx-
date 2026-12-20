// GeminiService: vídeo inteiro pela File API do Gemini (upload retomável → espera ficar ACTIVE → pergunta → apaga).
// Chave: secret GEMINI_API_KEY. Modelo: secret GEMINI_MODEL (padrão gemini-2.5-flash).
import { env, requireProvider } from './env.ts';

const BASE = 'https://generativelanguage.googleapis.com';
export const geminiModel = () => env('GEMINI_MODEL') || 'gemini-2.5-flash';
const key = () => env('GEMINI_API_KEY');

export type GeminiFile = { name: string; uri: string; mimeType: string; state: string };

async function fail(res: Response, what: string): Promise<never> {
  const body = await res.text().catch(() => '');
  throw new Error(`Gemini (${what}) respondeu ${res.status}: ${body.slice(0, 300)}`);
}

export const GeminiService = {
  /** Envia o vídeo (bytes) e devolve o arquivo no Gemini. */
  async upload(bytes: Uint8Array, mimeType: string, displayName: string): Promise<GeminiFile> {
    requireProvider('gemini');
    const start = await fetch(`${BASE}/upload/v1beta/files`, {
      method: 'POST',
      headers: {
        'x-goog-api-key': key(),
        'X-Goog-Upload-Protocol': 'resumable',
        'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(bytes.byteLength),
        'X-Goog-Upload-Header-Content-Type': mimeType,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ file: { display_name: displayName } }),
    });
    if (!start.ok) await fail(start, 'início do envio');
    const url = start.headers.get('x-goog-upload-url');
    if (!url) throw new Error('Gemini não devolveu o endereço de envio');
    const up = await fetch(url, {
      method: 'POST',
      headers: { 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize', 'content-length': String(bytes.byteLength) },
      body: new Blob([bytes as BlobPart]),
    });
    if (!up.ok) await fail(up, 'envio');
    const { file } = await up.json();
    return file as GeminiFile;
  },

  /** Espera o Gemini terminar de processar o vídeo (estado ACTIVE). */
  async waitActive(file: GeminiFile, signal?: { canceled: () => Promise<boolean> }, timeoutMs = 120_000): Promise<GeminiFile> {
    const t0 = Date.now();
    let f = file;
    while (f.state !== 'ACTIVE') {
      if (f.state === 'FAILED') throw new Error('Gemini não conseguiu processar o vídeo');
      if (Date.now() - t0 > timeoutMs) throw new Error('Gemini demorou demais pra processar o vídeo');
      if (signal && (await signal.canceled())) throw new Error('cancelado');
      await new Promise((r) => setTimeout(r, 2000));
      const res = await fetch(`${BASE}/v1beta/${f.name}`, { headers: { 'x-goog-api-key': key() } });
      if (!res.ok) await fail(res, 'estado do arquivo');
      f = await res.json();
    }
    return f;
  },

  /** Pergunta sobre o vídeo e devolve o JSON da resposta (responseMimeType JSON + schema). */
  async askVideo(file: GeminiFile, system: string, prompt: string, opts: { fps: number; schema?: unknown; maxTokens?: number }) {
    requireProvider('gemini');
    const res = await fetch(`${BASE}/v1beta/models/${geminiModel()}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key() },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [
          { file_data: { mime_type: file.mimeType, file_uri: file.uri }, video_metadata: { fps: opts.fps } },
          { text: prompt },
        ] }],
        generationConfig: {
          responseMimeType: 'application/json',
          ...(opts.schema ? { responseSchema: opts.schema } : {}),
          maxOutputTokens: opts.maxTokens ?? 16000,
          temperature: 0.1,
        },
      }),
    });
    if (!res.ok) await fail(res, 'análise');
    const data = await res.json();
    const text = (data.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? '').join('');
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error(`Gemini respondeu fora do formato (${data.candidates?.[0]?.finishReason ?? 'sem motivo'})`);
    return { json: JSON.parse(m[0]), usage: data.usageMetadata ?? null };
  },

  async remove(file: GeminiFile) {
    await fetch(`${BASE}/v1beta/${file.name}`, { method: 'DELETE', headers: { 'x-goog-api-key': key() } }).catch(() => {});
  },
};
