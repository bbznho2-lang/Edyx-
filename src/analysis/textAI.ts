/**
 * Letras da referência lidas pela Claude (com a IA ligada). Lê melhor que o OCR letra estilizada, com brilho,
 * contorno, torta ou em movimento. Olha a referência a cada 0,5 s (quadros pequenos, em lotes) e junta as leituras
 * no tempo: mesmo texto no mesmo lugar vira um bloco só. Texto que cresce (palavra por palavra) vira digitação.
 * Se algo falhar, devolve null e o app fica com a leitura do OCR.
 */
import { framesAt } from './analyze';
import { ask, txt, type Part } from '../ai';
import { DEFAULT_TEXT_STYLE, type TextAnim, type TextItem, type TextStyle } from '../types';

type Seen = { t: number; content: string; x: number; y: number; h: number; color: string; stroke?: string; weight: number; font: string; upper: boolean; box?: string };

const STEP = 0.5;
const MAX_FRAMES = 60;
const BATCH = 12;

/** tipo de letra que a IA descreve → fonte que o Edyx tem */
function fontFor(kind: string): string {
  const k = kind.toLowerCase();
  if (/manuscr|cursiv|script|caligr/.test(k)) return 'Pacifico';
  if (/marcador|pincel|brush|grafit/.test(k)) return 'Permanent Marker';
  if (/serif|serifa/.test(k) && !/sem serif|sans/.test(k)) return 'Playfair Display';
  if (/mono|maquina|máquina|typewriter/.test(k)) return 'Courier Prime';
  if (/condens|alta|estreit|impact|anton/.test(k)) return 'Anton';
  if (/bebas|display/.test(k)) return 'Bebas Neue';
  if (/oswald/.test(k)) return 'Oswald';
  if (/geom|redond|montserrat/.test(k)) return 'Montserrat';
  return 'Sora';
}
const hex = (c: string | undefined, d: string) => (c && /^#[0-9a-f]{6}$/i.test(c.trim()) ? c.trim() : d);
const clamp = (v: any, a: number, b: number, d: number) => (typeof v === 'number' && isFinite(v) ? Math.max(a, Math.min(b, v)) : d);
const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();

async function jpeg(c: HTMLCanvasElement): Promise<string> {
  return c.toDataURL('image/jpeg', 0.72);
}

export async function readTextsAI(ref: Blob | string, duration: number, cuts: number[], onProgress: (p: number) => void): Promise<TextItem[] | null> {
  try {
    const n = Math.min(MAX_FRAMES, Math.max(1, Math.floor(duration / STEP)));
    const step = duration / n;
    const times = Array.from({ length: n }, (_, i) => +(i * step + step / 2).toFixed(3));
    const shots: { t: number; url: string }[] = [];
    await framesAt(ref, times, 384, async (t, c) => { shots.push({ t, url: await jpeg(c) }); });
    const seen: Seen[] = [];
    for (let i = 0; i < shots.length; i += BATCH) {
      const part = shots.slice(i, i + BATCH);
      const content: Part[] = [txt(`${part.length} quadros de um edit de vídeo vertical, em ordem, com o tempo de cada um.`)];
      part.forEach((s) => { content.push(txt(`Quadro t=${s.t.toFixed(2)}s:`)); content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: s.url.split(',')[1] } }); });
      content.push(txt(
        'Para cada quadro, liste os textos escritos POR CIMA do vídeo pelo editor (letras, legendas, títulos). ' +
        'Ignore texto que faz parte da cena filmada (placas, roupas, telas, logos de canal no canto). ' +
        'Copie o texto exatamente como aparece (maiúsculas, acentos, quebras de linha com \\n). ' +
        'Responda só JSON: {"quadros":[{"t":0.25,"textos":[{"texto":"...","x":0.5,"y":0.7,"altura":0.05,"cor":"#ffffff",' +
        '"contorno":"#000000 ou null","peso":400-900,"fonte":"sem serifa|serifa|condensada|manuscrita|marcador|máquina|display","maiusculas":true,"caixa":"#000000 ou null"}]}]} ' +
        'x,y = centro do texto de 0 a 1; altura = altura de uma linha de letra em fração da altura do quadro. Quadro sem texto: "textos":[].'));
      const out = await ask('Você lê os textos sobrepostos em quadros de edits de vídeo com precisão, como um editor que vai recriar o edit.', content, 2500);
      for (const q of out?.quadros ?? []) {
        const t = typeof q.t === 'number' ? q.t : NaN;
        if (!isFinite(t)) continue;
        for (const x of q.textos ?? []) {
          const content = String(x.texto ?? '').trim();
          if (!content) continue;
          seen.push({
            t, content,
            x: clamp(x.x, 0.02, 0.98, 0.5), y: clamp(x.y, 0.02, 0.98, 0.7), h: clamp(x.altura, 0.012, 0.25, 0.045),
            color: hex(x.cor, '#ffffff'), stroke: x.contorno ? hex(x.contorno, '#000000') : undefined,
            weight: Math.round(clamp(x.peso, 300, 900, 700) / 100) * 100, font: fontFor(String(x.fonte ?? '')),
            upper: !!x.maiusculas, box: x.caixa ? hex(x.caixa, '#000000') : undefined,
          });
        }
      }
      onProgress(Math.min(1, (i + BATCH) / shots.length));
    }
    if (!seen.length) return [];
    return merge(seen, step, duration, cuts);
  } catch (e) {
    console.warn('[edyx] leitura de letras pela IA falhou', e);
    return null;
  }
}

/** Junta as leituras: mesmo texto, mesmo lugar, quadros seguidos → um bloco. Texto que cresce → digitação. */
function merge(seen: Seen[], step: number, duration: number, cuts: number[]): TextItem[] {
  seen.sort((a, b) => a.t - b.t);
  type Run = { items: Seen[] };
  const runs: Run[] = [];
  for (const s of seen) {
    const k = norm(s.content);
    const run = runs.find((r) => {
      const last = r.items[r.items.length - 1];
      if (s.t - last.t > step * 1.6) return false;
      if (Math.hypot(last.x - s.x, last.y - s.y) > 0.12) return false;
      const lk = norm(last.content);
      return lk === k || k.startsWith(lk) || lk.startsWith(k); // igual ou crescendo
    });
    if (run) run.items.push(s); else runs.push({ items: [s] });
  }
  const snap = (t: number) => {
    const c = cuts.reduce((best, x) => (Math.abs(x - t) < Math.abs(best - t) ? x : best), Infinity);
    return Math.abs(c - t) <= step * 0.6 ? c : t;
  };
  const out: TextItem[] = [];
  for (const r of runs) {
    const first = r.items[0], last = r.items[r.items.length - 1];
    const full = r.items.reduce((a, b) => (b.content.length > a.content.length ? b : a));
    const growing = r.items.length >= 2 && r.items[0].content.length < full.content.length * 0.8;
    const anim: TextAnim = growing ? 'type' : 'pop';
    const start = Math.max(0, snap(first.t - step / 2));
    const end = Math.min(duration, snap(last.t + step / 2));
    const style: TextStyle = {
      ...DEFAULT_TEXT_STYLE,
      font: full.font, weight: full.weight, size: full.h, color: full.color,
      stroke: full.stroke ? { color: full.stroke, width: 0.12 } : undefined,
      bg: full.box, x: full.x, y: full.y, upper: full.upper,
    };
    out.push({ id: Math.random().toString(36).slice(2, 10), start, end: Math.max(start + 0.2, end), content: full.content, anim, style, fromReference: true });
  }
  return out;
}
