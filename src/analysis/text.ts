// Lê os textos escritos no edit de referência ao longo do tempo (OCR no próprio navegador, sem IA e sem crédito)
// e devolve blocos de texto editáveis: o que está escrito, quando entra e sai, posição, tamanho, cor, contorno,
// peso da letra e animação aproximada. O que não deu pra ler com segurança vem marcado pra conferir.
// Usa o Tesseract (tesseract.js), com o motor e os idiomas guardados dentro do app em public/tesseract.
import { loadVideo, seek } from './analyze';
import { uid } from '../store';
import { DEFAULT_TEXT_STYLE, type TextAnim, type TextItem } from '../types';

const base = () => new URL('tesseract/', document.baseURI).href;
const STEP = 0.25; // segundos entre leituras

type Box = { x0: number; y0: number; x1: number; y1: number };
type Line = { text: string; confidence: number; bbox: Box; words: { text: string; confidence: number }[] };
/** Um bloco de texto visto num quadro (linhas vizinhas juntas). */
type Seen = { t: number; text: string; conf: number; box: Box; lineH: number; caps: number; fill: string; stroke: boolean; glow: boolean; weight: number; condensed: boolean; lum: number };

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
function similar(a: string, b: string) {
  const x = norm(a), y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.startsWith(y) || y.startsWith(x)) return 0.85; // texto sendo digitado (letra por letra)
  const m = x.length, n = y.length;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
  return 1 - d[m][n] / Math.max(m, n);
}

/** Cor da letra, se tem contorno escuro e se a letra é grossa: olhando os pixels dentro da caixa do texto. */
function styleOf(ctx: CanvasRenderingContext2D, b: Box, key: RGB | null = null) {
  const w = Math.max(1, Math.round(b.x1 - b.x0)), h = Math.max(1, Math.round(b.y1 - b.y0));
  const d = ctx.getImageData(Math.round(b.x0), Math.round(b.y0), w, h).data;
  const px: [number, number, number, number][] = [];
  for (let i = 0; i < d.length; i += 4) px.push([d[i], d[i + 1], d[i + 2], 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]]);
  const keyed = key ? px.filter((p) => cdist(p, key) < 80) : [];
  const useKey = !!key && keyed.length > px.length * 0.03;
  px.sort((p, q) => q[3] - p[3]);
  const top = useKey ? keyed : px.slice(0, Math.max(1, Math.floor(px.length * 0.18)));
  const avg = [0, 1, 2].map((c) => Math.round(top.reduce((s, p) => s + p[c], 0) / top.length));
  const lum = 0.3 * avg[0] + 0.59 * avg[1] + 0.11 * avg[2];
  const p10 = px[Math.floor(px.length * 0.9)][3];
  // quanto da caixa tem a cor da letra: letra grossa enche mais a caixa (com a cor conhecida, só a letra conta;
  // o brilho em volta não engrossa a letra)
  const ink = useKey ? keyed.length / px.length : px.filter((p) => cdist(p, avg) < 90).length / px.length;
  // brilho (glow): em volta da letra, pixels da mesma cor só que mais escuros (mesmo tom, não o fundo)
  let glow = false;
  if (useKey) {
    const kl = Math.max(...key!);
    const tint = px.filter((p) => {
      const m = Math.max(p[0], p[1], p[2]);
      if (m < 40 || cdist(p, key!) < 80) return false;
      const s = kl / m; // escurecido na mesma proporção que a letra
      return cdist([p[0] * s, p[1] * s, p[2] * s], key!) < 70;
    }).length / px.length;
    glow = tint > 0.12;
  }
  const hex = '#' + avg.map((v) => v.toString(16).padStart(2, '0')).join('');
  return { fill: !useKey && Math.min(...avg) > 215 ? '#ffffff' : hex, stroke: !glow && lum > 150 && p10 < 45, glow,
    weight: useKey ? (ink > 0.36 ? 800 : ink > 0.27 ? 700 : 400) : ink > 0.3 ? 800 : ink > 0.2 ? 700 : 500, lum };
}

/** Junta linhas que estão uma embaixo da outra (o mesmo bloco de texto, como duas linhas de uma letra de música). */
function blocks(lines: Line[]) {
  const sorted = [...lines].sort((a, b) => a.bbox.y0 - b.bbox.y0);
  const out: Line[][] = [];
  for (const ln of sorted) {
    const h = ln.bbox.y1 - ln.bbox.y0;
    const cx = (ln.bbox.x0 + ln.bbox.x1) / 2;
    const g = out.find((grp) => {
      const last = grp[grp.length - 1];
      const lh = last.bbox.y1 - last.bbox.y0;
      const lcx = (last.bbox.x0 + last.bbox.x1) / 2;
      return ln.bbox.y0 - last.bbox.y1 < Math.max(h, lh) * 0.8 && Math.abs(cx - lcx) < Math.max(last.bbox.x1 - last.bbox.x0, ln.bbox.x1 - ln.bbox.x0) * 0.6 && Math.abs(h - lh) < Math.max(h, lh) * 0.5;
    });
    if (g) g.push(ln); else out.push([ln]);
  }
  return out;
}

/**
 * Acha onde pode ter texto no quadro: letra tem muitas bordas verticais fortes, umas do lado das outras,
 * formando faixas horizontais. Devolve caixas (no tamanho do quadro) pra ler uma por uma.
 */
function findTextBoxes(src: HTMLCanvasElement): Box[] {
  const w = 360, h = Math.round((src.height / src.width) * 360);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(src, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const L = new Float32Array(w * h);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) L[j] = 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
  // bordas verticais fortes
  const edge = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; if (Math.abs(L[i + 1] - L[i - 1]) > 70) edge[i] = 1; }
  // muitas bordas numa janela de 13 px na mesma linha = traço de letra
  const cand = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let run = 0;
    for (let x = 0; x < w; x++) {
      run += edge[y * w + x] - (x >= 13 ? edge[y * w + x - 13] : 0);
      if (run >= 4) for (let k = Math.max(0, x - 12); k <= x; k++) cand[y * w + k] = 1;
    }
  }
  // fecha os buracos entre letras e palavras (horizontal) e entre linhas de pixel (vertical)
  const dil = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!cand[y * w + x]) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -7; dx <= 7; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy >= 0 && yy < h && xx >= 0 && xx < w) dil[yy * w + xx] = 1;
    }
  }
  // pedaços ligados
  const seenPx = new Uint8Array(w * h);
  const boxes: Box[] = [];
  const stack: number[] = [];
  for (let i = 0; i < w * h; i++) {
    if (!dil[i] || seenPx[i]) continue;
    let x0 = w, y0 = h, x1 = 0, y1 = 0, n = 0;
    stack.push(i); seenPx[i] = 1;
    while (stack.length) {
      const p = stack.pop()!;
      const x = p % w, y = (p / w) | 0;
      n++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const q of [p - 1, p + 1, p - w, p + w]) {
        if (q < 0 || q >= w * h || seenPx[q] || !dil[q]) continue;
        if ((q === p - 1 && x === 0) || (q === p + 1 && x === w - 1)) continue;
        seenPx[q] = 1; stack.push(q);
      }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (bh < h * 0.012 || bh > h * 0.25 || bw < bh * 1.2 || n / (bw * bh) < 0.35) continue;
    const k = src.width / w, pad = bh * 0.35;
    boxes.push({ x0: Math.max(0, (x0 - pad) * k), y0: Math.max(0, (y0 - pad) * k), x1: Math.min(src.width, (x1 + pad) * k), y1: Math.min(src.height, (y1 + pad) * k) });
  }
  // pedaços da mesma linha (palavras separadas): junta
  boxes.sort((a, b) => a.x0 - b.x0);
  const merged: Box[] = [];
  for (const b of boxes) {
    const m = merged.find((a) => {
      const ov = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      const hh = Math.min(a.y1 - a.y0, b.y1 - b.y0);
      return ov > hh * 0.5 && b.x0 - a.x1 < hh * 1.2;
    });
    if (m) { m.x0 = Math.min(m.x0, b.x0); m.y0 = Math.min(m.y0, b.y0); m.x1 = Math.max(m.x1, b.x1); m.y1 = Math.max(m.y1, b.y1); }
    else merged.push({ ...b });
  }
  return merged.slice(0, 8);
}

type RGB = [number, number, number];
const cdist = (a: ArrayLike<number>, b: ArrayLike<number>) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);

/**
 * Cor da letra do edit (quando é colorida, ex.: amarelo neon): nas áreas com cara de texto de vários quadros, a
 * cor viva e clara que mais se repete. O fundo muda de um quadro pro outro; a letra fica igual. Letra branca
 * (sem cor) devolve null e a leitura segue pelo jeito de antes (pixels mais claros).
 */
export function keyColor(frames: HTMLCanvasElement[]): RGB | null {
  const bins = new Map<number, { n: number; r: number; g: number; b: number; frames: Set<number> }>();
  let total = 0;
  frames.forEach((c, fi) => {
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    for (const bx of findTextBoxes(c)) {
      const w = Math.max(1, Math.round(bx.x1 - bx.x0)), h = Math.max(1, Math.round(bx.y1 - bx.y0));
      const d = ctx.getImageData(Math.round(bx.x0), Math.round(bx.y0), w, h).data;
      // a letra é o mais claro da área: só os 15% mais claros de cada área contam (o fundo fica de fora)
      const lum: number[] = [];
      for (let i = 0; i < d.length; i += 4) lum.push(0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]);
      const cut = [...lum].sort((a, c) => c - a)[Math.floor(lum.length * 0.15)];
      for (let i = 0, j = 0; i < d.length; i += 4, j++) {
        if (lum[j] < cut) continue;
        const r = d[i], g = d[i + 1], b = d[i + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        if (mx < 150 || (mx - mn) / mx < 0.45) continue; // só cor viva e clara
        const k = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
        const e = bins.get(k) ?? { n: 0, r: 0, g: 0, b: 0, frames: new Set<number>() };
        e.n++; e.r += r; e.g += g; e.b += b; e.frames.add(fi);
        bins.set(k, e);
        total++;
      }
    }
  });
  // a cor que aparece em mais quadros (a letra está em quase todos), desempate pela quantidade
  // só cores com quantidade de verdade (um logo pequeno colorido aparece em todo quadro, mas é pouco)
  const list = [...bins.values()].filter((e) => e.n >= total * 0.02);
  const best = list.sort((p, q) => q.frames.size - p.frames.size || q.n - p.n)[0];
  if (!best || best.frames.size < Math.max(3, frames.length * 0.25)) return null;
  // junta as caixinhas vizinhas da mesma cor (amarelo mais claro/escuro)
  const c0: RGB = [best.r / best.n, best.g / best.n, best.b / best.n];
  let n = 0, r = 0, g = 0, b = 0;
  for (const e of bins.values()) if (cdist([e.r / e.n, e.g / e.n, e.b / e.n], c0) < 60) { n += e.n; r += e.r; g += e.g; b += e.b; }
  if (n < total * 0.08) return null;
  return [r / n, g / n, b / n];
}

/**
 * Prepara um pedaço do quadro pra leitura: ampliado e, numa das versões, só a cor da letra em preto no branco
 * (tira o fundo e o contorno, que confundem a leitura em vídeo movimentado). Com a cor da letra conhecida
 * (`key`), separa por ela; senão, pelos pixels mais claros.
 */
function crops(frame: CanvasRenderingContext2D, b: Box, key: RGB | null = null) {
  const w = Math.max(1, Math.round(b.x1 - b.x0)), h = Math.max(1, Math.round(b.y1 - b.y0));
  const sc = Math.max(1, Math.min(4, 90 / h));
  const M = 12;
  const W2 = Math.round(w * sc) + M * 2, H2 = Math.round(h * sc) + M * 2;
  const make = () => { const c = document.createElement('canvas'); c.width = W2; c.height = H2; const x = c.getContext('2d', { willReadFrequently: true })!; x.fillStyle = '#fff'; x.fillRect(0, 0, W2, H2); return { c, x }; };
  const plain = make();
  plain.x.filter = 'grayscale(1) contrast(1.4)';
  plain.x.drawImage(frame.canvas, b.x0, b.y0, w, h, M, M, w * sc, h * sc);
  plain.x.filter = 'none';
  const mask = make();
  mask.x.drawImage(frame.canvas, b.x0, b.y0, w, h, M, M, w * sc, h * sc);
  const img = mask.x.getImageData(M, M, Math.round(w * sc), Math.round(h * sc));
  const d = img.data;
  // cor da letra: os pixels mais claros (texto de edit quase sempre é claro)
  const lum: number[] = [];
  for (let i = 0; i < d.length; i += 4) lum.push(0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]);
  let r = 0, g = 0, bl = 0, n = 0;
  const cut = [...lum].sort((a, c) => c - a)[Math.floor(lum.length * 0.12)];
  for (let i = 0, j = 0; i < d.length; i += 4, j++) if (lum[j] >= cut) { r += d[i]; g += d[i + 1]; bl += d[i + 2]; n++; }
  r /= n; g /= n; bl /= n;
  // 3ª versão: com a cor da letra conhecida, só ela fica preta (o brilho em volta, mais escuro, fica de fora)
  let keyMask: HTMLCanvasElement | undefined;
  if (key) {
    let keyed = 0;
    for (let i = 0; i < d.length; i += 4) if (cdist([d[i], d[i + 1], d[i + 2]], key) < 80) keyed++;
    if (keyed > (d.length / 4) * 0.03) {
      const km = make();
      const kimg = new ImageData(new Uint8ClampedArray(d), img.width, img.height);
      const kd = kimg.data;
      for (let i = 0; i < kd.length; i += 4) { const v = cdist([kd[i], kd[i + 1], kd[i + 2]], key) < 80 ? 0 : 255; kd[i] = kd[i + 1] = kd[i + 2] = v; kd[i + 3] = 255; }
      km.x.putImageData(kimg, M, M);
      keyMask = km.c;
    }
  }
  for (let i = 0; i < d.length; i += 4) {
    const dist = Math.abs(d[i] - r) + Math.abs(d[i + 1] - g) + Math.abs(d[i + 2] - bl);
    const v = dist < 95 ? 0 : 255;
    d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255;
  }
  mask.x.putImageData(img, M, M);
  return { plain: plain.c, mask: mask.c, keyMask, toFrame: (bb: Box): Box => ({ x0: b.x0 + (bb.x0 - M) / sc, y0: b.y0 + (bb.y0 - M) / sc, x1: b.x0 + (bb.x1 - M) / sc, y1: b.y0 + (bb.y1 - M) / sc }) };
}

export type TextRead = { items: TextItem[]; drafts: TextItem[]; review: number };

/**
 * Lê o vídeo de referência a cada 0,25 s e monta os blocos de texto. `cuts` (início de cada corte) serve pra
 * acertar a entrada e a saída do texto no corte mais perto, como num edit de verdade.
 */
export async function readReferenceTexts(url: string, cuts: number[], onProgress: (done: number, total: number) => void): Promise<TextRead> {
  const T = await import('tesseract.js');
  const scheduler = T.createScheduler();
  const nWorkers = Math.min(2, Math.max(1, (navigator.hardwareConcurrency ?? 2) - 1));
  for (let i = 0; i < nWorkers; i++) {
    const w = await T.createWorker(['por', 'eng'], 1, {
      workerPath: base() + 'edyx-worker.js',
      workerBlobURL: false, // o worker abre direto do arquivo, então acha o worker.min.js ao lado
      corePath: base(),
      langPath: base(),
      gzip: true,
    });
    await w.setParameters({ tessedit_pageseg_mode: T.PSM.SINGLE_BLOCK });
    scheduler.addWorker(w);
  }
  const v = await loadVideo(url);
  const W0 = v.videoWidth, H0 = v.videoHeight, duration = v.duration;
  // letra grande lê melhor: o quadro vai pra 1280 no lado maior
  const k = 1280 / Math.max(W0, H0);
  const W = Math.round(W0 * k), H = Math.round(H0 * k);
  const times: number[] = [];
  for (let t = STEP / 2; t < duration; t += STEP) times.push(t);
  const seen: Seen[] = [];
  const tiny = document.createElement('canvas');
  tiny.width = 96; tiny.height = 96;
  const tctx = tiny.getContext('2d', { willReadFrequently: true })!;
  let lastTiny: Uint8ClampedArray | null = null;
  let done = 0;
  const jobs = new Set<Promise<void>>();
  // leituras repetidas: quadro quase igual ao anterior reusa o resultado (quando ele chegar)
  const reuse: { t: number; from: number }[] = [];
  const byTime = new Map<number, Seen[]>();
  let lastRead = -1;
  // cor da letra do edit, olhando ~16 quadros espalhados antes de ler
  let key: RGB | null = null;
  try {
    const probe: HTMLCanvasElement[] = [];
    const every = Math.max(1, Math.floor(times.length / 16));
    for (let i = 0; i < times.length; i += every) {
      await seek(v, times[i]);
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      c.getContext('2d', { willReadFrequently: true })!.drawImage(v, 0, 0, W, H);
      probe.push(c);
    }
    key = keyColor(probe);
  } catch { key = null; }
  (globalThis as any).__edyxTextKey = key;
  try {
    for (const t of times) {
      await seek(v, t);
      // compara por blocos: um texto que aparece muda só um pedaço da imagem
      tctx.drawImage(v, 0, 0, 96, 96);
      const cur = tctx.getImageData(0, 0, 96, 96).data;
      let diff = Infinity;
      if (lastTiny) {
        diff = 0;
        for (let by = 0; by < 8; by++) for (let bx = 0; bx < 8; bx++) {
          let d = 0;
          for (let y = by * 12; y < by * 12 + 12; y++) for (let x = bx * 12; x < bx * 12 + 12; x++) { const i = (y * 96 + x) * 4; d += Math.abs(cur[i] - lastTiny[i]) + Math.abs(cur[i + 1] - lastTiny[i + 1]) + Math.abs(cur[i + 2] - lastTiny[i + 2]); }
          diff = Math.max(diff, d / (144 * 3));
        }
      }
      lastTiny = cur;
      if (diff < 2 && lastRead >= 0 && t - lastRead < 1) { reuse.push({ t, from: lastRead }); onProgress(++done, times.length); continue; }
      lastRead = t;
      const c = document.createElement('canvas');
      c.width = W; c.height = H;
      const ctx = c.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(v, 0, 0, W, H);
      const g = document.createElement('canvas');
      g.width = W; g.height = H;
      const gctx = g.getContext('2d')!;
      gctx.filter = 'grayscale(1) contrast(1.5)';
      gctx.drawImage(c, 0, 0);
      const regions = findTextBoxes(c);
      // cada pedaço é lido de dois jeitos (só a cor da letra / cinza); fica a leitura mais confiante
      const job: Promise<void> = Promise.all(regions.map(async (bx) => {
        const cr = crops(ctx, bx, key);
        const reads = await Promise.all([cr.mask, cr.plain, ...(cr.keyMask ? [cr.keyMask] : [])].map((im) => scheduler.addJob('recognize', im))) as any[];
        const score = (r: any) => { const ls: Line[] = r.data.lines ?? []; return ls.length ? ls.reduce((s2, l) => s2 + l.confidence * l.text.trim().length, 0) / Math.max(1, ls.reduce((s2, l) => s2 + l.text.trim().length, 0)) : 0; };
        const best = reads.reduce((p, q) => (score(q) > score(p) ? q : p));
        return (best.data.lines ?? []).map((l: Line) => ({ ...l, bbox: cr.toFrame(l.bbox) }));
      })).then((rs: Line[][]) => {
        const raw: Line[] = rs.flat();
        const lines: Line[] = raw.filter((ln: Line) => {
          const txt = ln.text.trim();
          const h = ln.bbox.y1 - ln.bbox.y0, w = ln.bbox.x1 - ln.bbox.x0;
          const letters = (txt.match(/[\p{L}\p{N}]/gu) ?? []).length;
          const good = ln.words.some((wd) => wd.confidence > 55 && /[\p{L}\p{N}]{2,}/u.test(wd.text));
          const corner = w < W * 0.18 && (ln.bbox.y0 < H * 0.1 || ln.bbox.y1 > H * 0.92); // logo de canal
          return ln.confidence > 55 && good && letters >= 2 && letters / Math.max(1, txt.length) > 0.55 && h > H * 0.018 && !corner;
        });
        const found: Seen[] = blocks(lines).map((grp) => {
          const box = { x0: Math.min(...grp.map((l) => l.bbox.x0)), y0: Math.min(...grp.map((l) => l.bbox.y0)), x1: Math.max(...grp.map((l) => l.bbox.x1)), y1: Math.max(...grp.map((l) => l.bbox.y1)) };
          const text = grp.map((l) => l.text.trim().replace(/\s+/g, ' ')).join('\n');
          const letters = text.replace(/[^\p{L}]/gu, '');
          const caps = letters ? letters.replace(/[^\p{Lu}]/gu, '').length / letters.length : 0;
          const hs = grp.map((l) => l.bbox.y1 - l.bbox.y0).sort((a, b) => a - b);
          const lineH = hs[Math.floor(hs.length / 2)];
          const widest = grp.reduce((a, l) => (l.bbox.x1 - l.bbox.x0 > a.bbox.x1 - a.bbox.x0 ? l : a), grp[0]);
          const perChar = (widest.bbox.x1 - widest.bbox.x0) / Math.max(1, widest.text.trim().length);
          const st = styleOf(ctx, widest.bbox, key);
          return { t, text, conf: grp.reduce((s, l) => s + l.confidence, 0) / grp.length, box, lineH, caps, condensed: caps > 0.8 && perChar / lineH < 0.5, ...st };
        });
        byTime.set(t, found);
        onProgress(++done, times.length);
      });
      jobs.add(job);
      job.finally(() => jobs.delete(job));
      // não deixa acumular quadro demais na memória
      while (jobs.size >= nWorkers * 2) await Promise.race(jobs);
    }
    await Promise.all(jobs);
  } finally {
    await scheduler.terminate();
    v.removeAttribute('src');
  }
  const seen0: Seen[] = [];
  for (const [, f] of byTime) seen0.push(...f);
  for (const r of reuse) for (const s of byTime.get(r.from) ?? []) seen0.push({ ...s, t: r.t });
  seen.push(...seen0);

  // --- junta as leituras no tempo: o mesmo texto no mesmo lugar em leituras seguidas vira um bloco
  seen.sort((a, b) => a.t - b.t);
  type Track = { all: Seen[]; last: number };
  const tracks: Track[] = [];
  for (const s of seen) {
    const cy = (s.box.y0 + s.box.y1) / 2;
    const tr = tracks.find((k2) => {
      const l = k2.all[k2.all.length - 1];
      if (l.t === s.t) return false;
      const lcy = (l.box.y0 + l.box.y1) / 2;
      if (Math.abs(cy - lcy) >= H * 0.08) return false;
      const sim = similar(s.text, l.text);
      // letra crescendo (a anterior é o começo desta): aguenta até 3 leituras perdidas no meio (fundo agitado)
      const grows = norm(s.text).startsWith(norm(l.text)) && norm(l.text).length >= 2;
      return sim >= 0.6 && s.t - k2.last <= STEP * (grows ? 4.1 : 2.1);
    });
    if (tr) { tr.all.push(s); tr.last = s.t; } else tracks.push({ all: [s], last: s.t });
  }

  const snap = (t: number) => { const c = cuts.find((x) => Math.abs(x - t) <= 0.15); return c ?? t; };
  type Cand = { item: TextItem; strong: boolean; seen: number; conf: number; s: Seen };
  const cands: Cand[] = [];
  const styleFrom = (s: Seen): TextItem['style'] => {
    const box = s.box;
    const cx = (box.x0 + box.x1) / 2 / W;
    const align: 'left' | 'center' | 'right' = box.x0 / W < 0.12 && cx < 0.4 ? 'left' : box.x1 / W > 0.88 && cx > 0.6 ? 'right' : 'center';
    const size = (s.caps > 0.6 ? s.lineH / 0.72 : s.lineH / 0.95) / H;
    return {
      ...DEFAULT_TEXT_STYLE,
      // letra condensada em caixa alta → Bebas; bem grossa → Montserrat; o resto (o mais comum em letra de
      // música) → Arimo, igual à Arial
      font: s.condensed ? 'Bebas Neue' : s.weight >= 800 ? 'Montserrat' : 'Arimo',
      weight: s.condensed ? 400 : s.weight >= 800 ? 800 : s.weight >= 700 ? 700 : 400,
      size: Math.max(0.015, Math.min(0.16, size)),
      color: s.fill,
      stroke: s.stroke ? { color: '#000000', width: 0.12 } : undefined,
      shadow: s.glow ? { color: s.fill, blur: 0.35 } : undefined,
      x: align === 'left' ? box.x0 / W : align === 'right' ? box.x1 / W : cx,
      y: (box.y0 + box.y1) / 2 / H,
      align,
      upper: s.caps > 0.8,
    };
  };
  const push = (group: Seen[], start: number, end: number, anim: TextAnim, why: string[], trusted = false) => {
    const votes = new Map<string, { n: number; s: Seen }>();
    for (const s of group) { const v0 = votes.get(s.text) ?? { n: 0, s }; v0.n++; if (s.conf > v0.s.conf) v0.s = s; votes.set(s.text, v0); }
    const best = [...votes.values()].sort((p, q) => q.n - p.n || q.s.conf - p.s.conf)[0];
    const content = clean(best.s.text);
    if (!content || end - start < 0.12) return;
    const conf = group.reduce((x, y) => x + y.conf, 0) / group.length;
    cands.push({
      item: { id: uid(), start, end, content, anim, fromReference: true, style: styleFrom(best.s), review: why.length ? why.join(', ') : undefined },
      strong: trusted || (group.length >= 2 && conf >= 70 && realWords(content) >= 1),
      seen: group.length, conf, s: best.s,
    });
  };
  for (const tr of tracks) {
    const a = tr.all;
    const start = Math.max(0, snap(a[0].t - STEP / 2));
    const end = Math.min(duration, snap(a[a.length - 1].t + STEP / 2));
    // letra que vai crescendo palavra por palavra (karaokê): cada etapa vira um texto, no tempo em que aparece
    let grow = 0;
    for (let i = 1; i < a.length; i++) { const p0 = norm(a[i - 1].text), p1 = norm(a[i].text); if (p1 === p0 || p1.startsWith(p0)) grow++; }
    const growing = a.length >= 3 && grow / (a.length - 1) >= 0.7 && norm(a[a.length - 1].text).length > norm(a[0].text).length + 2;
    if (growing) {
      const stages: Seen[][] = [];
      for (const s of a) {
        const last = stages[stages.length - 1];
        if (last && norm(last[0].text) === norm(s.text)) last.push(s); else stages.push([s]);
      }
      // a letra crescendo em várias leituras seguidas já é prova de que é texto do edit
      const trackConf = a.reduce((x, y) => x + y.conf, 0) / a.length;
      const trusted = trackConf >= 65 && realWords(a[a.length - 1].text) >= 1;
      stages.forEach((g, k) => {
        const s0 = k === 0 ? start : snap(g[0].t - STEP / 2);
        const e0 = k === stages.length - 1 ? end : snap(stages[k + 1][0].t - STEP / 2);
        push(g, s0, e0, 'none', [], trusted);
      });
      continue;
    }
    const meanConf = a.reduce((x, y) => x + y.conf, 0) / a.length;
    const why: string[] = [];
    if (meanConf < 75) why.push('leitura incerta');
    if (a.length === 1) why.push('apareceu muito rápido');
    // animação: começa menor (pop) ou começa apagado (suave)
    let anim: TextAnim = 'none';
    if (a.length >= 3) {
      const w0 = a[0].box.x1 - a[0].box.x0, w1 = a[1].box.x1 - a[1].box.x0;
      if (w0 < w1 * 0.85) anim = 'pop';
      else if (a[0].lum < a[1].lum - 35) anim = 'fade';
    }
    push(a, start, end, anim, why);
  }

  // estilo das letras do edit: o jeito (lugar, tamanho e cor) da maioria dos textos firmes
  const strong = cands.filter((c) => c.strong);
  const med = (xs: number[]) => { const v = [...xs].sort((p, q) => p - q); return v[Math.floor(v.length / 2)] ?? 0; };
  const main = strong.length >= 2 ? { x: med(strong.map((c) => c.item.style.x)), y: med(strong.map((c) => c.item.style.y)), size: med(strong.map((c) => c.item.style.size)), rgb: hexRgb(med(strong.map((c) => hexRgb(c.item.style.color)[0])), med(strong.map((c) => hexRgb(c.item.style.color)[1])), med(strong.map((c) => hexRgb(c.item.style.color)[2]))) } : null;
  const likeMain = (c: Cand) => {
    if (!main) return false;
    const st = c.item.style, rgb = hexRgb(st.color);
    const dc = Math.abs(rgb[0] - main.rgb[0]) + Math.abs(rgb[1] - main.rgb[1]) + Math.abs(rgb[2] - main.rgb[2]);
    return Math.abs(st.y - main.y) < 0.08 && Math.abs(st.x - main.x) < 0.2 && st.size / main.size < 1.6 && main.size / st.size < 1.6 && dc < 120;
  };
  const items: TextItem[] = [];
  const drafts: TextItem[] = [];
  for (const c of cands) {
    // entra no vídeo: texto firme, ou com o mesmo jeito das letras do edit e com cara de palavra
    if ((c.strong && (!main || likeMain(c) || c.conf >= 85)) || (likeMain(c) && realWords(c.item.content, 2) >= 1)) items.push({ ...c.item, review: likeMain(c) || c.strong ? (c.conf < 75 ? 'leitura incerta' : undefined) : c.item.review });
    else drafts.push({ ...c.item, review: c.item.review ?? 'não parece letra do edit' });
  }
  // pedaços da mesma linha ao mesmo tempo (palavras lidas separadas): junta numa linha só
  items.sort((p, q) => p.start - q.start || p.style.x - q.style.x);
  const merged: TextItem[] = [];
  const confOf = new Map(cands.map((c) => [c.item.id, c.conf]));
  for (const it of items) {
    const m = merged.find((o) => Math.min(o.end, it.end) - Math.max(o.start, it.start) > 0.5 * Math.min(o.end - o.start, it.end - it.start) && Math.abs(o.style.y - it.style.y) < 0.025 && !o.content.includes('\n') && !it.content.includes('\n') && norm(o.content) !== norm(it.content) && !norm(o.content).includes(norm(it.content)) && !norm(it.content).includes(norm(o.content)));
    if (m && (similar(m.content, it.content) >= 0.35 || Math.abs(m.style.x - it.style.x) < 0.08)) {
      // a mesma frase lida de dois jeitos (uma delas errada): fica a leitura mais confiante, nada de emendar
      if ((confOf.get(it.id) ?? 0) > (confOf.get(m.id) ?? 0)) { m.content = it.content; m.style = it.style; }
      m.start = Math.min(m.start, it.start); m.end = Math.max(m.end, it.end);
    } else if (m) { m.content = m.style.x <= it.style.x ? `${m.content} ${it.content}` : `${it.content} ${m.content}`; m.start = Math.min(m.start, it.start); m.end = Math.max(m.end, it.end); }
    else merged.push({ ...it });
  }
  // as letras do edit têm um estilo só: fonte, peso, brilho e cor vão pela maioria dos textos com o jeito do edit
  // (palavra curta engana a medida de peso, ex.: "on" saía grossa e o resto fina)
  const lyric = merged.filter((it) => { const c = cands.find((x) => x.item.id === it.id); return c ? likeMain(c) : false; });
  if (lyric.length >= 3) {
    const mode = <T,>(xs: T[]) => { const m2 = new Map<string, { v: T; n: number }>(); for (const x of xs) { const k = JSON.stringify(x); const e = m2.get(k) ?? { v: x, n: 0 }; e.n++; m2.set(k, e); } return [...m2.values()].sort((p, q) => q.n - p.n)[0].v; };
    const font = mode(lyric.map((x) => x.style.font)), weight = mode(lyric.filter((x) => x.style.font === font).map((x) => x.style.weight));
    const glow = lyric.filter((x) => x.style.shadow).length >= lyric.length / 2;
    const rgb = hexRgb(med(lyric.map((x) => hexRgb(x.style.color)[0])), med(lyric.map((x) => hexRgb(x.style.color)[1])), med(lyric.map((x) => hexRgb(x.style.color)[2])));
    const color = '#' + rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
    // tamanho também é um só (palavra sem letra alta, como "ta-", media menor; frase longa, maior)
    const size = med(lyric.map((x) => x.style.size));
    for (const it of lyric) it.style = { ...it.style, font, weight, color, size, shadow: glow ? { color, blur: 0.35 } : undefined };
  }
  // o mesmo texto lido duas vezes ao mesmo tempo: fica um
  const dedup = merged.filter((it, k) => !merged.some((o, j) => j !== k && Math.min(o.end, it.end) - Math.max(o.start, it.start) > 0.5 * (it.end - it.start) && norm(o.content).includes(norm(it.content)) && (norm(o.content) !== norm(it.content) || j < k)));
  // logo depois de uma frase, no mesmo lugar, uma leitura parecida que não é ela crescendo (letra sumindo devagar,
  // fundo agitado): é a mesma frase lida errado → a frase fica mais tempo e a leitura errada sai
  dedup.sort((p, q) => p.start - q.start);
  const final: TextItem[] = [];
  for (const it of dedup) {
    const prev = [...final].reverse().find((o) => Math.abs(o.style.y - it.style.y) < 0.04 && it.start - o.end < 0.3 && it.start >= o.start);
    const grows = prev && norm(it.content).startsWith(norm(prev.content));
    if (prev && !grows && similar(prev.content, it.content) >= 0.5 && (confOf.get(it.id) ?? 0) <= (confOf.get(prev.id) ?? 100)) { prev.end = Math.max(prev.end, it.end); continue; }
    final.push(it);
  }
  return { items: final, drafts, review: final.filter((x) => x.review).length };
}

/** Limpa erros comuns de leitura: barra no lugar de "I", pontos soltos, espaços. */
function clean(t: string) {
  return t.split('\n').map((l) => l.replace(/^[[\]|]\s?(?=\p{Ll})/u, 'I ').replace(/^\|\s/, 'I ').replace(/\s\|\s/g, ' I ').replace(/\s+[.,·•|]+$/g, '').replace(/^[.,·•|]+\s+/, '').replace(/\s{2,}/g, ' ').trim()).filter(Boolean).join('\n');
}
/** Quantas palavras de verdade (letras e vogal, tamanho mínimo). */
function realWords(t: string, min = 3) {
  return (t.match(/\p{L}+/gu) ?? []).filter((w) => w.length >= min && /[aeiouyáéíóúâêôãõàAEIOUYÁÉÍÓÚÂÊÔÃÕ]/.test(w) && !/^(.)\1+$/i.test(w)).length;
}
function hexRgb(r: number | string, g?: number, b?: number): [number, number, number] {
  if (typeof r === 'number') return [r, g!, b!];
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(r);
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [255, 255, 255];
}
