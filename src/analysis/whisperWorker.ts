// Whisper (IA que ouve e escreve) rodando num processo à parte, pra tela não travar enquanto ouve a música.
// Recebe o som em 16 kHz mono e devolve cada palavra com o tempo em que ela é cantada.
// O modelo vem do Hugging Face na 1ª vez (~80 MB o menor, ~250 MB o maior) e fica guardado no navegador; o som nunca sai do aparelho.
import { env, pipeline } from '@huggingface/transformers';

const MODELS = { base: 'onnx-community/whisper-base_timestamped', small: 'onnx-community/whisper-small_timestamped' } as const;
env.allowLocalModels = false;
// sem isolamento entre origens não há threads no wasm
if (env.backends.onnx.wasm) env.backends.onnx.wasm.numThreads = 1;

type Msg = { audio: Float32Array; language?: string; size?: keyof typeof MODELS };
let asr: Promise<any> | null = null;
let asrSize = '';

function load(size: keyof typeof MODELS, progress: (p: number) => void) {
  if (asr && asrSize === size) return asr;
  asrSize = size;
  const MODEL = MODELS[size];
  const files = new Map<string, { loaded: number; total: number }>();
  const cb = (e: any) => {
    if (e.status === 'progress' && e.file) {
      files.set(e.file, { loaded: e.loaded ?? 0, total: e.total ?? 0 });
      let l = 0, t = 0;
      files.forEach((f) => { l += f.loaded; t += f.total; });
      if (t) progress(l / t);
    }
  };
  const make = (device: 'webgpu' | 'wasm') => pipeline('automatic-speech-recognition', MODEL, {
    device,
    dtype: device === 'webgpu' ? { encoder_model: 'fp32', decoder_model_merged: 'q4' } as any : 'q8',
    progress_callback: cb,
  });
  asr = (async () => {
    // GPU quando o navegador tem (bem mais rápido); senão processador
    if ((self.navigator as any).gpu) {
      try { return await make('webgpu'); } catch { /* cai pro wasm */ }
    }
    return make('wasm');
  })();
  asr.catch(() => { asr = null; });
  return asr;
}

self.onmessage = async (ev: MessageEvent<Msg>) => {
  const post = (m: any) => (self as any).postMessage(m);
  try {
    const run = await load(ev.data.size ?? 'base', (p) => post({ type: 'download', p }));
    post({ type: 'hearing' });
    const out = await run(ev.data.audio, {
      return_timestamps: 'word',
      chunk_length_s: 30,
      stride_length_s: 5,
      ...(ev.data.language ? { language: ev.data.language } : {}),
      task: 'transcribe',
    });
    const chunks = (out?.chunks ?? []) as { text: string; timestamp: [number, number | null] }[];
    const words = chunks
      .map((c) => ({ w: c.text.trim(), s: c.timestamp[0], e: c.timestamp[1] ?? c.timestamp[0] + 0.3 }))
      .filter((x) => x.w && isFinite(x.s));
    post({ type: 'done', words, text: out?.text ?? '' });
  } catch (e: any) {
    post({ type: 'error', message: e?.message ?? String(e) });
  }
};
