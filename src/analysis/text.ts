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

/** Quanto `a` parece um pedaço de `b` (melhor semelhança com um trecho de `b` do mesmo tamanho; 0 se `a` é maior). */
function fuzzyIn(a: string, b: string) {
  const x = norm(a), y = norm(b);
  if (x.length < 3 || x.length >= y.length) return 0;
  let best = 0;
  for (let L = x.length - 1; L <= x.length + 1; L++) for (let i = 0; i + L <= y.length; i++) best = Math.max(best, similar(x, y.slice(i, i + L)));
  return best;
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
export function findTextBoxes(src: HTMLCanvasElement, key: RGB | null = null): Box[] {
  const w = 360, h = Math.round((src.height / src.width) * 360);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(src, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const L = new Float32Array(w * h);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) L[j] = 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
  // com a cor da letra conhecida: entrar/sair da cor da letra também é borda (letra amarela em fundo claro,
  // como chão laranja ou camisa xadrez, quase não tem diferença de brilho)
  const K = key ? new Uint8Array(w * h) : null;
  if (K) for (let i = 0, j = 0; i < d.length; i += 4, j++) K[j] = cdist([d[i], d[i + 1], d[i + 2]], key!) < 60 ? 1 : 0;
  // bordas verticais fortes
  const edge = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; if (Math.abs(L[i + 1] - L[i - 1]) > 70 || (K && K[i + 1] !== K[i - 1])) edge[i] = 1; }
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
export function crops(frame: CanvasRenderingContext2D, b: Box, key: RGB | null = null) {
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
      clearEdges(kd, img.width, img.height);
      keepLetters(kd, img.width, img.height);
      km.x.putImageData(kimg, M, M);
      keyMask = km.c;
    }
  }
  for (let i = 0; i < d.length; i += 4) {
    const dist = Math.abs(d[i] - r) + Math.abs(d[i + 1] - g) + Math.abs(d[i + 2] - bl);
    const v = dist < 95 ? 0 : 255;
    d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255;
  }
  clearEdges(d, img.width, img.height);
  mask.x.putImageData(img, M, M);
  // 4ª versão: traço fino e mais claro que a volta (letra de qualquer cor, até com o miolo branco pelo brilho);
  // área clara larga (camisa branca, céu) não é traço e fica de fora
  const thin = make();
  {
    const src = thin.x; // reaproveita o canvas: desenha o pedaço e lê
    src.drawImage(frame.canvas, b.x0, b.y0, w, h, M, M, w * sc, h * sc);
    const ti = src.getImageData(M, M, img.width, img.height);
    const td = ti.data, TW = img.width, TH = img.height, N = TW * TH;
    const Lm = new Float32Array(N);
    for (let i = 0, j = 0; j < N; i += 4, j++) Lm[j] = 0.3 * td[i] + 0.59 * td[i + 1] + 0.11 * td[i + 2];
    const r = Math.max(3, Math.round(TH * 0.06) + 1);
    const pass = (a: Float32Array, horiz: boolean, mx: boolean) => {
      const o = new Float32Array(N);
      for (let y = 0; y < TH; y++) for (let x = 0; x < TW; x++) {
        let v = mx ? -1 : 999;
        for (let k = -r; k <= r; k++) {
          const xx = horiz ? x + k : x, yy = horiz ? y : y + k;
          if (xx < 0 || yy < 0 || xx >= TW || yy >= TH) continue;
          const q = a[yy * TW + xx];
          v = mx ? Math.max(v, q) : Math.min(v, q);
        }
        o[y * TW + x] = v;
      }
      return o;
    };
    // abertura (tira o que é mais fino que o raio) → o que sobra da imagem menos ela = traço fino claro
    const open = pass(pass(pass(pass(Lm, true, false), false, false), true, true), false, true);
    for (let i = 0, j = 0; j < N; i += 4, j++) { const v = Lm[j] - open[j] > 35 && Lm[j] > 110 ? 0 : 255; td[i] = td[i + 1] = td[i + 2] = v; td[i + 3] = 255; }
    clearEdges(td, TW, TH);
    keepLetters(td, TW, TH);
    src.fillStyle = '#fff'; src.fillRect(0, 0, W2, H2);
    src.putImageData(ti, M, M);
  }
  return { plain: plain.c, mask: mask.c, keyMask, thin: thin.c, toFrame: (bb: Box): Box => ({ x0: b.x0 + (bb.x0 - M) / sc, y0: b.y0 + (bb.y0 - M) / sc, x1: b.x0 + (bb.x1 - M) / sc, y1: b.y0 + (bb.y1 - M) / sc }) };
}

/**
 * Tira da máscara (preto = letra) o que encosta em cima ou embaixo da área: a área tem folga em volta da letra,
 * então mancha que chega na borda é fundo da mesma cor (chão, parede, cabelo), não letra.
 */
function clearEdges(d: Uint8ClampedArray, w: number, h: number) {
  const stack: number[] = [];
  for (let x = 0; x < w; x++) for (const y of [0, h - 1]) if (d[(y * w + x) * 4] === 0) stack.push(y * w + x);
  while (stack.length) {
    const p = stack.pop()!;
    if (d[p * 4] !== 0) continue;
    d[p * 4] = d[p * 4 + 1] = d[p * 4 + 2] = 255;
    const x = p % w;
    if (x > 0) stack.push(p - 1);
    if (x < w - 1) stack.push(p + 1);
    if (p >= w) stack.push(p - w);
    if (p + w < w * h) stack.push(p + w);
  }
}

/**
 * Na máscara (preto = letra) fica só a linha de letras: pedaços com a altura das letras (a mais comum), mais os
 * pontinhos em cima deles (pingo do i), e só o grupo principal (pedaços separados por espaço grande são sujeira).
 */
function keepLetters(d: Uint8ClampedArray, w: number, h: number) {
  const lab = new Int32Array(w * h).fill(-1);
  type C = { x0: number; x1: number; y0: number; y1: number; n: number; px: number[] };
  const comps: C[] = [];
  const st: number[] = [];
  for (let i = 0; i < w * h; i++) {
    if (d[i * 4] !== 0 || lab[i] >= 0) continue;
    const c: C = { x0: w, x1: 0, y0: h, y1: 0, n: 0, px: [] };
    lab[i] = comps.length; st.push(i);
    while (st.length) {
      const p = st.pop()!, x = p % w, y = (p / w) | 0;
      c.n++; c.px.push(p);
      if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
        if (q < 0 || q >= w * h || lab[q] >= 0 || d[q * 4] !== 0) continue;
        lab[q] = comps.length; st.push(q);
      }
    }
    comps.push(c);
  }
  if (comps.length < 2) return;
  // altura de letra: mediana das alturas pesada pela tinta (pontinhos de sujeira são muitos, mas têm pouca tinta)
  const hs = comps.filter((c) => c.n > 15).map((c) => ({ h: c.y1 - c.y0 + 1, n: c.n })).sort((a, b) => a.h - b.h);
  if (!hs.length) return;
  const tot = hs.reduce((s, c) => s + c.n, 0);
  let acc = 0, med = hs[0].h;
  for (const c of hs) { acc += c.n; if (acc >= tot / 2) { med = c.h; break; } }
  const isLetter = (c: C) => { const ch = c.y1 - c.y0 + 1; return ch >= med * 0.45 && ch <= med * 1.7 && c.n > 6; };
  const letters = comps.filter(isLetter).sort((a, b) => a.x0 - b.x0);
  if (!letters.length) return;
  // grupos separados por espaço maior que 1,6 letra: fica o grupo com mais letras (sujeira é uma mancha grande
  // ou poucos pedaços; frase são muitas letras do mesmo tamanho, na mesma linha)
  const groups: C[][] = [];
  for (const c of letters) {
    const g = groups[groups.length - 1];
    if (g && c.x0 - Math.max(...g.map((q) => q.x1)) < med * 1.6) g.push(c); else groups.push([c]);
  }
  const lineScore = (g: C[]) => {
    const mids = g.map((c) => (c.y0 + c.y1) / 2).sort((a, b) => a - b);
    const m = mids[Math.floor(mids.length / 2)];
    return g.filter((c) => Math.abs((c.y0 + c.y1) / 2 - m) < med * 0.35).length; // letras alinhadas
  };
  const main = groups.reduce((a, b) => (lineScore(b) > lineScore(a) ? b : a));
  const keep = new Set<C>(main);
  const gx0 = Math.min(...main.map((c) => c.x0)), gx1 = Math.max(...main.map((c) => c.x1));
  const gy0 = Math.min(...main.map((c) => c.y0));
  // pingo do i / acento: pequeno, logo acima da linha, dentro do grupo
  for (const c of comps) if (!keep.has(c) && c.x0 >= gx0 && c.x1 <= gx1 && c.y1 <= gy0 + med * 0.4 && c.y0 >= gy0 - med * 0.6) keep.add(c);
  for (const c of comps) if (!keep.has(c)) for (const p of c.px) d[p * 4] = d[p * 4 + 1] = d[p * 4 + 2] = 255;
}

export type TextRead = { items: TextItem[]; drafts: TextItem[]; review: number };

/**
 * Lê o vídeo de referência a cada 0,25 s e monta os blocos de texto. `cuts` (início de cada corte) serve pra
 * acertar a entrada e a saída do texto no corte mais perto, como num edit de verdade.
 */
/**
 * Quadros do vídeo no tamanho de leitura (1280 no lado maior). Primeiro decodificando o arquivo (Mediabunny,
 * quadro exato); se o navegador não decodificar, pulando no <video> como antes.
 */
async function openFrames(url: string): Promise<{ W: number; H: number; duration: number; at: (t: number) => Promise<CanvasImageSource | null>; close: () => void }> {
  try {
    const { ALL_FORMATS, BlobSource, CanvasSink, Input } = await import('mediabunny');
    const input = new Input({ source: new BlobSource(await (await fetch(url)).blob()), formats: ALL_FORMATS });
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) throw new Error('sem decodificador');
    const k = 1280 / Math.max(track.displayWidth, track.displayHeight);
    const W = Math.round(track.displayWidth * k), H = Math.round(track.displayHeight * k);
    const duration = await track.computeDuration();
    const sink = new CanvasSink(track, { width: W, height: H, fit: 'fill' });
    return { W, H, duration, at: async (t) => ((await sink.getCanvas(t))?.canvas as any) ?? null, close: () => (input as any).dispose?.() };
  } catch {
    const v = await loadVideo(url);
    const k = 1280 / Math.max(v.videoWidth, v.videoHeight);
    return { W: Math.round(v.videoWidth * k), H: Math.round(v.videoHeight * k), duration: v.duration, at: async (t) => { await seek(v, t); return v; }, close: () => v.removeAttribute('src') };
  }
}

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
  // quadros decodificados direto do arquivo (Mediabunny): o quadro certo em todo pedido. Pular no <video> às
  // vezes devolvia o quadro velho ou nenhum, e a leitura saía diferente a cada vez (letras faltando no fim)
  const src = await openFrames(url);
  const { W, H, duration } = src;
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
      const fr = await src.at(times[i]);
      if (!fr) continue;
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      c.getContext('2d', { willReadFrequently: true })!.drawImage(fr, 0, 0, W, H);
      probe.push(c);
    }
    key = keyColor(probe);
  } catch { key = null; }
  (globalThis as any).__edyxTextKey = key;
  // leitura com limite de tempo: o leitor às vezes para de responder (pouca memória) e a leitura ficava presa pra
  // sempre. Passou do limite, conta como "não leu"; depois de 3 assim, o leitor é dado como parado e o resto
  // termina na hora com o que já foi lido. O limite conta do COMEÇO da leitura: a fila é nossa (uma leitura por
  // leitor de cada vez); antes contava desde a entrada na fila e leitura só esperando a vez virava "travou", o
  // leitor era dado como parado no meio do vídeo e as letras do fim sumiam
  let stalls = 0;
  const EMPTY = { data: { lines: [] } };
  let busy = 0;
  const waiting: (() => void)[] = [];
  const slot = () => (busy < nWorkers ? (busy++, Promise.resolve()) : new Promise<void>((r) => waiting.push(() => { busy++; r(); })));
  const free = () => { busy--; waiting.shift()?.(); };
  const job = async (im: unknown): Promise<any> => {
    await slot();
    if (stalls >= 3) { free(); return EMPTY; }
    return new Promise((res) => {
      let over = false;
      const t = setTimeout(() => { over = true; stalls++; console.warn('[edyx] leitor de letras travou', stalls); res(EMPTY); }, 20000);
      // a vaga só volta quando o leitor termina de verdade (se travou, ele segue ocupado)
      scheduler.addJob('recognize', im as any).then((r) => { clearTimeout(t); if (!over) res(r); }, () => { clearTimeout(t); if (!over) res(EMPTY); }).finally(free);
    });
  };
  // cada pedaço é lido de até 4 jeitos (claros / cinza / traço fino / só a cor da letra); fica a mais confiante
  const readRegion = async (ctx: CanvasRenderingContext2D, bx: Box, light = false): Promise<Line[]> => {
    const cr = crops(ctx, bx, key);
    // `light` (faixa da letra): só traço fino e cor da letra, as duas que leem a faixa inteira sem sujeira
    const reads = await Promise.all([...(light ? [] : [cr.mask, cr.plain]), cr.thin, ...(cr.keyMask ? [cr.keyMask] : [])].map((im) => job(im))) as any[];
    const score = (r: any) => { const ls: Line[] = r.data.lines ?? []; return ls.length ? ls.reduce((s2, l) => s2 + l.confidence * l.text.trim().length, 0) / Math.max(1, ls.reduce((s2, l) => s2 + l.text.trim().length, 0)) : 0; };
    let best = reads.reduce((p, q) => (score(q) > score(p) ? q : p));
    // outra leitura boa que tem a mesma frase e mais (a cor da letra perdeu o "h" de "his", que ficou branco
    // pelo brilho): fica a mais completa
    const txt = (r: any) => norm((r.data.lines ?? []).map((l: Line) => l.text).join(' '));
    for (const r of reads) if (r !== best && score(r) >= 70 && txt(best).length >= 2 && txt(r).length > txt(best).length && txt(r).includes(txt(best))) best = r;
    return (best.data.lines ?? []).map((l: Line) => ({ ...l, bbox: cr.toFrame(l.bbox) }));
  };
  // linhas lidas → blocos de texto do quadro (sem lixo e sem logo de canal no canto)
  const toSeen = (t: number, ctx: CanvasRenderingContext2D, raw: Line[]): Seen[] => {
    const lines: Line[] = raw.filter((ln: Line) => {
      const txt = ln.text.trim();
      const h = ln.bbox.y1 - ln.bbox.y0, w = ln.bbox.x1 - ln.bbox.x0;
      const letters = (txt.match(/[\p{L}\p{N}]/gu) ?? []).length;
      const good = ln.words.some((wd) => wd.confidence > 55 && /[\p{L}\p{N}]{2,}/u.test(wd.text));
      const corner = w < W * 0.18 && (ln.bbox.y0 < H * 0.1 || ln.bbox.y1 > H * 0.92); // logo de canal
      return ln.confidence > 55 && good && letters >= 2 && letters / Math.max(1, txt.length) > 0.55 && h > H * 0.018 && !corner;
    });
    return blocks(lines).map((grp) => {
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
  };
  try {
    for (const t of times) {
      const fr = await src.at(t);
      if (!fr) { onProgress(++done, times.length); continue; }
      // compara por blocos: um texto que aparece muda só um pedaço da imagem
      tctx.drawImage(fr, 0, 0, 96, 96);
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
      ctx.drawImage(fr, 0, 0, W, H);
      const g = document.createElement('canvas');
      g.width = W; g.height = H;
      const gctx = g.getContext('2d')!;
      gctx.filter = 'grayscale(1) contrast(1.5)';
      gctx.drawImage(c, 0, 0);
      const regions = findTextBoxes(c, key);
      const job: Promise<void> = Promise.all(regions.map((bx) => readRegion(ctx, bx))).then((rs: Line[][]) => {
        byTime.set(t, toSeen(t, ctx, rs.flat()));
        onProgress(++done, times.length);
      });
      jobs.add(job);
      job.finally(() => jobs.delete(job));
      // não deixa acumular quadro demais na memória
      while (jobs.size >= nWorkers * 2) await Promise.race(jobs);
    }
    await Promise.all(jobs);
    // 2ª passada (letra colorida de música): a letra fica sempre na mesma faixa. Lê a faixa inteira, de ponta a
    // ponta, em todo quadro: a área achada pela borda às vezes corta o começo/fim da frase (fundo claro) ou nem
    // acha a letra (camisa xadrez). Fica a leitura mais confiante/completa
    if (key) {
      const lyr = [...byTime.values()].flat().filter((s) => s.conf > 70 && !s.text.includes('\n') && cdist(hexRgb(s.fill), key!) < 80);
      if (lyr.length >= 4) {
        const mid = (a: number[]) => a.sort((p, q) => p - q)[Math.floor(a.length / 2)];
        const cy = mid(lyr.map((s) => (s.box.y0 + s.box.y1) / 2)), lh = mid(lyr.map((s) => s.lineH));
        const band: Box = { x0: 0, x1: W, y0: Math.max(0, cy - lh * 1.2), y1: Math.min(H, cy + lh * 1.2) };
        const inBand = (s: Seen) => Math.abs((s.box.y0 + s.box.y1) / 2 - cy) < lh * 0.8;
        const letters = (s: string) => norm(s).length;
        for (const t of byTime.keys()) {
          const fr = await src.at(t);
          if (!fr) continue;
          const c = document.createElement('canvas');
          c.width = W; c.height = H;
          const ctx = c.getContext('2d', { willReadFrequently: true })!;
          ctx.drawImage(fr, 0, 0, W, H);
          const job: Promise<void> = readRegion(ctx, band, true).then((ls) => {
            const got = toSeen(t, ctx, ls).filter((s) => inBand(s) && !s.text.includes('\n') && cdist(hexRgb(s.fill), key!) < 80);
            if (!got.length) return;
            const b = got.reduce((p, q) => (q.conf * letters(q.text) > p.conf * letters(p.text) ? q : p));
            const old = byTime.get(t) ?? [];
            const here = old.filter(inBand);
            const best = here.reduce((m, s) => Math.max(m, s.conf), 0);
            const text = here.map((s) => norm(s.text)).join('');
            // a faixa vence se lê tão bem quanto, ou lê mais da frase (o que já estava contido nela)
            if (!here.length || b.conf >= best - 4 || (letters(b.text) > text.length && b.conf > 70 && norm(b.text).includes(text.slice(-3))))
              byTime.set(t, [...old.filter((s) => !inBand(s)), b]);
          });
          jobs.add(job);
          job.finally(() => jobs.delete(job));
          while (jobs.size >= nWorkers * 2) await Promise.race(jobs);
        }
        await Promise.all(jobs);
      }
    }
  } catch (e) {
    await scheduler.terminate();
    throw e;
  } finally {
    src.close();
  }
  const seen0: Seen[] = [];
  for (const [, f] of byTime) seen0.push(...f);
  for (const r of reuse) for (const s of byTime.get(r.from) ?? []) seen0.push({ ...s, t: r.t });
  seen.push(...seen0);
  (globalThis as any).__edyxTextSeen = seen; // pra conferir a leitura no console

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
    // frase final = a leitura mais completa e confiante do fim; cada leitura é uma etapa (começo da frase final)
    // ou, se não bate com o começo dela, uma leitura errada que fica na etapa de antes
    const tail = a.slice(Math.floor(a.length * 0.5));
    const fin = tail.reduce((p, q) => (q.conf * Math.min(norm(q.text).length, 40) > p.conf * Math.min(norm(p.text).length, 40) ? q : p));
    const F = norm(fin.text);
    // etapa: começo da frase final (aceita uma letra lida errada: "al reason a" = "all reason a")
    const stageOf = (s: Seen) => {
      const x = norm(s.text);
      if (!x) return null;
      if (F.startsWith(x)) return x;
      if (similar(x, F) >= 0.8) return F;
      if (x.length >= 4 && x.length < F.length) {
        for (const L of [x.length, x.length + 1, x.length - 1]) if (L < F.length && similar(x, F.slice(0, L)) >= 0.8) return F.slice(0, L);
      }
      return null;
    };
    const keys: (string | null)[] = [];
    let longest = '';
    for (const s of a) { let k = stageOf(s); if (k && k.length < longest.length) k = null; if (k) longest = k; keys.push(k); }
    const distinct = new Set(keys.filter(Boolean));
    const growing = a.length >= 3 && distinct.size >= 2 && a.filter((s, i) => keys[i] || fuzzyIn(s.text, F) >= 0.65).length >= a.length * 0.6 && F.length > norm(a[0].text).length + 2;
    if (growing) {
      const stages: Seen[][] = [];
      let cur = '';
      // cada etapa escrita igual à frase final (mesmas maiúsculas e pontuação): "SO I guess" → "so I guess"
      const cut = (full: string, n: number) => {
        let c = 0, i = 0;
        for (; i < full.length && c < n; i++) if (norm(full[i])) c++;
        return full.slice(0, i).trim();
      };
      a.forEach((s0, i) => {
        const k = keys[i];
        const s = k ? { ...s0, text: cut(fin.text, k.length) } : s0;
        const last = stages[stages.length - 1];
        if (!last || (k && k !== cur)) { stages.push([s]); cur = k ?? cur; }
        else last.push(k ? s : { ...s, text: last[0].text }); // leitura errada no meio: conta como a etapa
      });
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
    let size = med(lyric.map((x) => x.style.size));
    // tamanho e largura pela tinta da letra: a caixa lida (largura ÷ altura) comparada com a mesma frase escrita na
    // fonte escolhida. Letra mais estreita que a fonte = Arial Narrow (Arial apertada) → `stretch`
    let stretch = 1, inkDy = 0;
    try {
      await document.fonts.load(`${weight} 100px "${font}"`);
      const mc = document.createElement('canvas').getContext('2d')!;
      mc.font = `${weight} 100px "${font}", sans-serif`;
      mc.textBaseline = 'middle'; // igual ao desenho (drawText): o meio da tinta fica um pouco abaixo do "middle"
      const fits = lyric.map((it) => {
        const c = cands.find((x) => x.item.id === it.id);
        const txt = c?.s.text.split('\n')[0] ?? '';
        if (!c || norm(txt).length < 5) return null;
        const m = mc.measureText(txt);
        const hr = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent, wr = m.actualBoundingBoxLeft + m.actualBoundingBoxRight;
        const ha = c.s.box.y1 - c.s.box.y0, wa = c.s.box.x1 - c.s.box.x0;
        if (hr <= 0 || wr <= 0 || ha <= 0) return null;
        // dy: quanto o meio da tinta fica abaixo do ponto de desenho, em fração do quadro
        const k = ha / hr;
        return { st: (wa / ha) / (wr / hr), size: (k * 100) / H, dy: (((m.actualBoundingBoxDescent - m.actualBoundingBoxAscent) / 2) * k) / H };
      }).filter(Boolean) as { st: number; size: number; dy: number }[];
      if (fits.length >= 3) {
        const st0 = med(fits.map((f) => f.st));
        if (st0 < 0.93) stretch = +Math.max(0.6, st0).toFixed(3);
        size = +med(fits.map((f) => f.size)).toFixed(4);
        inkDy = med(fits.map((f) => f.dy));
      }
    } catch { /* sem medida: fica a largura normal */ }
    // lugar: um só pra letra (a leitura de cada etapa varia uns pixels e a letra "pulava" de uma pra outra)
    const lx = med(lyric.map((x) => x.style.x)), ly = med(lyric.map((x) => x.style.y));
    for (const it of lyric) {
      const near = Math.abs(it.style.x - lx) < 0.08 && Math.abs(it.style.y - ly) < 0.05;
      // y lido é o meio da tinta; o desenho usa o meio da letra: desconta a diferença
      it.style = { ...it.style, font, weight, color, size, stretch, shadow: glow ? { color, blur: 0.35 } : undefined, ...(near ? { x: lx, y: +(ly - inkDy).toFixed(4), align: 'center' as const } : {}) };
    }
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
    // pedaço da frase de antes (só o fim lido, "son aside" de "all reason aside"): é ela ainda na tela
    if (prev && !grows && fuzzyIn(it.content, prev.content) >= 0.65) { prev.end = Math.max(prev.end, it.end); continue; }
    final.push(it);
  }
  // letra de música quadro a quadro: o quadro exato de cada sílaba (a leitura a cada 0,25 s chegava atrasada)
  let out = final;
  try {
    const lyricIds = new Set(lyric.map((x) => x.id));
    const readLyric = async (c: HTMLCanvasElement, st: TextItem['style']) => {
      const ctx = c.getContext('2d', { willReadFrequently: true })!;
      const band: Box = { x0: 0, x1: W, y0: Math.max(0, (st.y - st.size * 0.9) * H), y1: Math.min(H, (st.y + st.size * 0.9) * H) };
      const got = toSeen(0, ctx, await readRegion(ctx, band, true)).filter((s) => !s.text.includes('\n'));
      if (!got.length) return null;
      const b = got.reduce((p, q) => (q.conf * norm(q.text).length > p.conf * norm(p.text).length ? q : p));
      return { text: clean(b.text), conf: b.conf };
    };
    if (key && lyricIds.size >= 2) out = await lyricByFrame(url, key, final, lyricIds, confOf, duration, W, H, readLyric);
  } catch (e) {
    console.warn('letra quadro a quadro falhou', e);
  } finally {
    await scheduler.terminate();
  }
  return { items: out, drafts, review: out.filter((x) => x.review).length };
}

/**
 * Letra de música quadro a quadro. A letra cresce sílaba por sílaba ("all" → "all rea-" → "all reason") e cada
 * etapa entra num quadro exato. A largura da tinta da cor da letra, na faixa dela, em todo quadro mostra isso:
 * largura parada = uma etapa; largura que encolhe ou some = frase nova. O texto da frase vem da leitura (refeita
 * no quadro mais completo) e cada etapa é o começo dela com a largura medida (com hífen se corta a palavra e a
 * largura diz que tem hífen).
 */
async function lyricByFrame(
  url: string, key: RGB, items: TextItem[], lyricIds: Set<string>, confOf: Map<string, number>, duration: number,
  W: number, H: number, read: (c: HTMLCanvasElement, st: TextItem['style']) => Promise<{ text: string; conf: number } | null>,
): Promise<TextItem[]> {
  const ly = items.filter((it) => lyricIds.has(it.id));
  const st = ly[0].style;
  const { framesAt } = await import('./analyze');
  const blob = await (await fetch(url)).blob();
  const FPS = 30, WD = 480;
  const n = Math.floor(duration * FPS);
  const times: number[] = [];
  for (let f = 0; f < n; f++) times.push(+(f / FPS).toFixed(4));
  const wid = new Float32Array(n);
  const prof: (Uint16Array | undefined)[] = new Array(n);
  const scratch = document.createElement('canvas');
  const sx = scratch.getContext('2d', { willReadFrequently: true })!;
  const kl = key[0] * 0.3 + key[1] * 0.59 + key[2] * 0.11;
  await framesAt(blob, times, WD, (t, cv) => {
    const w = cv.width, h = cv.height;
    if (scratch.width !== w || scratch.height !== h) { scratch.width = w; scratch.height = h; }
    sx.drawImage(cv as any, 0, 0);
    const y0 = Math.max(0, Math.round((st.y - st.size * 0.6) * h)), y1 = Math.min(h, Math.round((st.y + st.size * 0.6) * h));
    if (y1 <= y0) return;
    const d = sx.getImageData(0, y0, w, y1 - y0).data;
    const col = new Uint16Array(w);
    let ink = 0;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      if (Math.abs(r - key[0]) + Math.abs(g - key[1]) + Math.abs(b - key[2]) < 60 && r * 0.3 + g * 0.59 + b * 0.11 > kl * 0.8) { col[(i >> 2) % w]++; ink++; }
    }
    if (ink < 6) return;
    // grupos de colunas com tinta (espaço entre palavras < 5% da largura); fica o grupo no lugar da letra
    const gs: [number, number][] = [];
    let s = -1, last = -1;
    for (let x = 0; x < w; x++) if (col[x] >= 2) { if (s < 0 || x - last > w * 0.05) { if (s >= 0) gs.push([s, last]); s = x; } last = x; }
    if (s >= 0) gs.push([s, last]);
    const cx = st.x * w;
    const g = gs.find(([a, b]) => a <= cx + w * 0.06 && b >= cx - w * 0.06);
    if (g) { const f = Math.round(t * FPS); wid[f] = (g[1] - g[0] + 1) / w; prof[f] = col.slice(g[0], g[1] + 1); }
  });
  // mesma letra? perfil de tinta coluna a coluna, alinhado pela esquerda (a letra crescendo mantém o começo)
  const same = (p: Uint16Array | undefined, q: Uint16Array | undefined, th = 0.3) => corr(p, q) > th;
  const corr = (p: Uint16Array | undefined, q: Uint16Array | undefined) => {
    if (!p || !q) return 1;
    const m = Math.min(p.length, q.length);
    if (m < 6) return 1;
    // perfil suavizado (3 colunas) e deslocado até 3 colunas: a borda da letra varia um pouco de quadro a quadro
    const sm = (a: Uint16Array) => Array.from(a, (_, i) => (a[i - 1] ?? a[i]) + a[i] * 2 + (a[i + 1] ?? a[i]));
    const P = sm(p), Q = sm(q);
    let bestC = -1;
    for (let sh = -3; sh <= 3; sh++) {
      let sp = 0, sq = 0, k = 0;
      for (let i = 0; i < m; i++) { const j = i + sh; if (j < 0 || j >= Q.length) continue; sp += P[i]; sq += Q[j]; k++; }
      if (k < 6) continue;
      sp /= k; sq /= k;
      let c = 0, vp = 0, vq = 0;
      for (let i = 0; i < m; i++) { const j = i + sh; if (j < 0 || j >= Q.length) continue; const x = P[i] - sp, y = Q[j] - sq; c += x * y; vp += x * x; vq += y * y; }
      if (!vp || !vq) return 1;
      bestC = Math.max(bestC, c / Math.sqrt(vp * vq));
    }
    return bestC;
  };
  // etapas: largura parada. Um quadro diferente sozinho não muda nada; dois seguidos começam outra etapa
  const tol = 0.016;
  const med = (a: number[]) => [...a].sort((p, q) => p - q)[a.length >> 1];
  type Seg = { a: number; b: number; w: number };
  let segs: Seg[] = [];
  let cur: number[] = [], a0 = 0, lastOn = -1, ref0: Uint16Array | undefined;
  const flush = () => { if (cur.length) segs.push({ a: a0, b: lastOn, w: med(cur) }); cur = []; };
  const start = (f: number) => { a0 = f; cur = [wid[f]]; lastOn = f; ref0 = prof[f]; };
  for (let f = 0; f < n; f++) {
    const w = wid[f], on = w > 0.008;
    if (!cur.length) { if (on) start(f); continue; }
    if (!on) { if (f + 1 >= n || wid[f + 1] <= 0.008) flush(); continue; }
    const m = med(cur);
    const next = f + 1 < n ? wid[f + 1] : 0;
    // outra palavra com a mesma largura ("on" → "his"): o perfil da tinta muda
    if (Math.abs(w - m) <= tol && !same(ref0, prof[f], 0.55) && f + 1 < n && Math.abs(next - w) <= tol && !same(ref0, prof[f + 1], 0.55) && !same(ref0, prof[Math.min(n - 1, f + 2)], 0.55)) { flush(); start(f); continue; }
    if (Math.abs(w - m) <= tol) { cur.push(w); lastOn = f; continue; }
    if (f + 1 < n && Math.abs(next - m) > tol && Math.abs(next - w) <= tol * 1.5) { flush(); start(f); }
  }
  flush();
  // pedacinho (≤ 4 quadros) entre duas partes iguais é fundo passando: junta
  const tidy = () => {
    for (let i = 1; i + 1 < segs.length; i++) {
      const p = segs[i - 1], q = segs[i], r = segs[i + 1];
      if (q.b - q.a + 1 <= 5 && q.a - p.b <= 4 && r.a - q.b <= 4 && Math.abs(p.w - r.w) <= tol) { p.b = r.b; segs.splice(i, 2); i--; }
    }
    segs = segs.filter((q) => q.b - q.a + 1 >= 3);
    // vizinhos com a mesma largura e a mesma letra (sobrou depois de tirar o pedacinho): uma etapa só
    for (let i = 1; i < segs.length; i++) {
      const p = segs[i - 1], q = segs[i];
      if (q.a - p.b <= 5 && Math.abs(p.w - q.w) <= tol && same(prof[(p.a + p.b) >> 1], prof[(q.a + q.b) >> 1])) { p.b = q.b; segs.splice(i, 1); i--; }
    }
  };
  tidy();
  // frases: etapas seguidas que só crescem
  const group = (ss: (Seg & { cut?: boolean })[]) => {
    const out: Seg[][] = [];
    for (const q of ss) {
      const ph = out[out.length - 1], p = ph?.[ph.length - 1];
      if (p && !q.cut && q.a - p.b <= 3 && q.w >= p.w - tol * 1.5) ph.push(q); else out.push([q]);
    }
    return out;
  };
  let phrases = group(segs);
  if (phrases.length < 2) return items;
  // leituras: o meio de cada etapa, 4 pontos da etapa mais completa de cada frase (o texto da frase) e 20%/80%
  // das etapas longas (outra palavra com a mesma largura, "on" → "his"). Lidas na hora, sem guardar o quadro
  const at = (f: number) => +(f / FPS).toFixed(4);
  const midOf = (q: Seg) => at(Math.round((q.a + q.b) / 2));
  const want = new Set<number>();
  for (const ph of phrases) {
    for (const q of ph) {
      want.add(midOf(q));
      if (q.b - q.a >= 12) { want.add(at(Math.round(q.a + (q.b - q.a) * 0.2))); want.add(at(Math.round(q.a + (q.b - q.a) * 0.8))); }
    }
    const L = ph[ph.length - 1], len = L.b - L.a;
    for (const p of [0.1, 0.25, 0.75, 0.9]) want.add(at(Math.round(L.a + len * p)));
  }
  const cache = new Map<string, { text: string; conf: number } | null>();
  const shot = document.createElement('canvas'); shot.width = W; shot.height = H;
  const shx = shot.getContext('2d', { willReadFrequently: true })!;
  const fill = async (ts: Iterable<number>) => {
    const miss = [...new Set(ts)].filter((t) => !cache.has(t.toFixed(4))).sort((p, q) => p - q);
    if (!miss.length) return;
    await framesAt(blob, miss, W, async (t, cv) => {
      shx.drawImage(cv as any, 0, 0, W, H);
      cache.set(t.toFixed(4), await read(shot, st));
    });
  };
  await fill(want);
  const readAt = async (t: number) => cache.get(t.toFixed(4)) ?? null;
  (globalThis as any).__edyxLyricReads = cache;
  (globalThis as any).__edyxLyricWid = wid;
  const valid0 = (s: string) => /^[\p{L}\p{N}'’ ,.!?-]+$/u.test(s) && realWords(s, 2) >= 1;
  // etapa longa com duas leituras diferentes que não são uma o começo da outra: são duas palavras. O corte é o
  // quadro em que o perfil da tinta passa a parecer mais com o da 2ª
  const split: (Seg & { cut?: boolean })[] = [];
  for (const q of segs) {
    if (q.b - q.a < 12) { split.push(q); continue; }
    const fa = Math.round(q.a + (q.b - q.a) * 0.2), fb = Math.round(q.a + (q.b - q.a) * 0.8);
    const ra = await readAt(at(fa)), rb = await readAt(at(fb));
    const xa = ra && ra.conf >= 60 && valid0(ra.text) ? norm(ra.text) : '', xb = rb && rb.conf >= 60 && valid0(rb.text) ? norm(rb.text) : '';
    if (!xa || !xb || similar(xa, xb) >= 0.5) { split.push(q); continue; }
    let fc = -1;
    for (let f = fa + 1; f <= fb; f++) if (corr(prof[f], prof[fb]) > corr(prof[f], prof[fa]) && corr(prof[f + 1], prof[fb]) > corr(prof[f + 1], prof[fa])) { fc = f; break; }
    if (fc < 0) { split.push(q); continue; }
    split.push({ a: q.a, b: fc - 1, w: q.w }, { a: fc, b: q.b, w: q.w, cut: true });
  }
  segs = split;
  phrases = group(split);
  // as etapas novas (depois de separar) também são lidas
  const more: number[] = [];
  for (const ph of phrases) {
    for (const q of ph) more.push(midOf(q));
    const L = ph[ph.length - 1], len = L.b - L.a;
    for (const p of [0.1, 0.25, 0.75, 0.9]) more.push(at(Math.round(L.a + len * p)));
  }
  await fill(more);
  (globalThis as any).__edyxLyricSegs = phrases.map((ph) => ph.map((q) => [q.a, q.b, +q.w.toFixed(3)]));
  // o edit corta a palavra com hífen ("all rea-")? basta uma etapa lida assim
  const segReads = await Promise.all(phrases.flat().map((q) => readAt(midOf(q))));
  const hyphen = segReads.some((g) => g && g.conf >= 60 && /\p{L}-$/u.test(g.text.trim()));
  const mc = document.createElement('canvas').getContext('2d')!;
  await document.fonts.load(`${st.weight} 100px "${st.font}"`).catch(() => undefined);
  mc.font = `${st.weight} 100px "${st.font}", sans-serif`;
  const width = (s: string) => { const m = mc.measureText(s); return m.actualBoundingBoxLeft + m.actualBoundingBoxRight; };
  const valid = (s: string) => /^[\p{L}\p{N}'’ ,.!?-]+$/u.test(s) && realWords(s, 2) >= 1;
  const span = (it: TextItem, a: number, b: number) => Math.max(0, Math.min(it.end, b) - Math.max(it.start, a));
  const rebuilt: { a: number; b: number }[] = [];
  const made: TextItem[] = [];
  // texto de cada frase: a leitura de antes (várias leituras) se é boa; a nova se a antiga é ruim ou se ela
  // completa a antiga com palavra de verdade (não com uma letra solta do fundo)
  type Pick = { F: string; alts: { text: string; conf: number }[]; old?: TextItem; review?: string };
  const picks: (Pick | null)[] = [];
  for (const ph of phrases) {
    const L = ph[ph.length - 1], la = L.a / FPS, tb = (L.b + 1) / FPS, lenL = L.b - L.a;
    const old = ly.filter((it) => span(it, la, tb) > 0).sort((p, q) => span(q, la, tb) - span(p, la, tb))[0];
    const all = (await Promise.all([0.1, 0.25, 0.5, 0.75, 0.9].map((p) => readAt(p === 0.5 ? midOf(L) : at(Math.round(L.a + lenL * p))))))
      .filter((g): g is { text: string; conf: number } => !!g)
      .map((g) => ({ text: dropJunkEnd(g.text.replace(/-$/, '').trim()), conf: g.conf }))
      .filter((g) => valid(g.text));
    const reads = all.filter((g) => g.conf >= 75);
    const best = reads.length ? reads.reduce((p, q) => (q.conf * Math.min(norm(q.text).length, 40) > p.conf * Math.min(norm(p.text).length, 40) ? q : p)) : null;
    let F = old?.content.replace(/-$/, '').trim() ?? '';
    const oldOk = !!F && valid(F) && (confOf.get(old!.id) ?? 0) >= 70;
    const bt = best?.text ?? '';
    const extra = norm(F) && norm(bt).startsWith(norm(F)) ? bt.slice(cutLen(bt, norm(F).length)) : '';
    if (best && (!oldOk || realWords(extra, 3) >= 1)) F = bt;
    else if (!best && !(F && valid(F))) { picks.push(null); continue; }
    const alts = [...all];
    if (old && valid(clean(old.content.replace(/[^\p{L}\p{N}'’ ,.!?-]+/gu, ' ')))) alts.push({ text: clean(old.content.replace(/[^\p{L}\p{N}'’ ,.!?-]+/gu, ' ')), conf: confOf.get(old.id) ?? 50 });
    picks.push(F ? { F, alts, old } : null);
  }
  // largura conferida: a frase escrita na fonte tem que ter a largura medida da tinta (proporção típica do edit).
  // Frase curta demais ("his" onde está "his arm") → outra leitura com a largura certa
  const ratio = (s: string, q: Seg) => width(s) / q.w;
  const typical = med(phrases.map((ph, k) => (picks[k] ? ratio(picks[k]!.F, ph[ph.length - 1]) : NaN)).filter((x) => x > 0));
  phrases.forEach((ph, k) => {
    const p = picks[k], L = ph[ph.length - 1];
    if (!p || !typical) return;
    const off = (s: string) => Math.abs(ratio(s, L) / typical - 1);
    if (off(p.F) <= 0.22) return;
    const fit = p.alts.filter((g) => g.conf >= 55 && off(g.text) <= 0.22).sort((x, y) => y.conf - x.conf)[0];
    if (fit) p.F = fit.text; else p.review = 'leitura incerta';
  });
  for (let k = 0; k < phrases.length; k++) {
    const ph = phrases[k], L = ph[ph.length - 1];
    const ta = ph[0].a / FPS, tb = (L.b + 1) / FPS;
    const pk = picks[k];
    if (!pk) continue;
    const F = pk.F, old = pk.old;
    const wF = width(F);
    const Fn = norm(F);
    const cutAt = (nl: number) => { let c = 0, i = 0; for (; i < F.length && c < nl; i++) if (norm(F[i])) c++; return i; };
    let lastI = 0;
    const stages: { seg: Seg; text: string }[] = [];
    for (let j = 0; j < ph.length; j++) {
      const q = ph[j];
      let text = F, iBest = F.length;
      // a leitura da etapa, quando é o começo da frase (aceita 1 letra errada) e a largura confirma
      let byRead = false;
      // largura da frase inteira: é ela (fundo passando atrapalhou)
      if (j < ph.length - 1 && q.w >= L.w - tol) { lastI = F.length; const prev = stages[stages.length - 1]; if (prev && prev.text === F) prev.seg = { ...prev.seg, b: q.b }; else stages.push({ seg: q, text: F }); continue; }
      if (j < ph.length - 1) {
        const g = await readAt(midOf(q));
        const x = g && g.conf >= 50 ? dropJunkEnd(g.text.trim()) : '';
        const nx = norm(x);
        let nl = 0;
        if (nx && Fn.startsWith(nx)) nl = nx.length;
        else if (nx.length >= 3) for (const Ln of [nx.length, nx.length + 1, nx.length - 1]) if (Ln > 0 && Ln < Fn.length && similar(nx, Fn.slice(0, Ln)) >= 0.75) { nl = Ln; break; }
        if (nl === Fn.length && g && g.conf >= 70 && q.w < L.w - tol) {
          // a etapa já tem a frase lida inteira, mas é mais estreita que a última: a frase tem mais palavra que a
          // leitura não pegou. A etapa fica como foi lida
          text = x.replace(/-$/, ''); iBest = F.length; byRead = true;
        } else if (nl > 0 && nl < Fn.length) {
          const i = cutAt(nl);
          // hífen: quando corta a palavra, a largura diz se ele está lá
          const t0 = F.slice(0, i).trim(), r = q.w / L.w;
          const tx = hyphen && norm(F[i] ?? '') && norm(F[i - 1] ?? '') ? t0 + '-' : t0;
          if (i >= lastI && wF > 0 && Math.abs(width(tx) / wF - r) < 0.15) { text = tx; iBest = i; byRead = true; }
        } else if (j === 0 && g && g.conf >= 60 && valid(x) && similar(x, F.slice(0, x.length)) < 0.5 && Math.abs(ratio(x, q) / typical - 1) <= 0.3) {
          // outra palavra antes da frase ("on" antes de "his arm"), com a largura certa: fica como foi lida
          text = x; iBest = lastI; byRead = true;
        }
      }
      if (!byRead && j < ph.length - 1 && wF > 0) {
        const r = q.w / L.w;
        let best = Infinity;
        for (let i = Math.max(1, lastI); i < F.length; i++) {
          if (!norm(F[i - 1])) continue;
          const midWord = !!norm(F[i]);
          for (const tx of [midWord && hyphen ? F.slice(0, i) + '-' : F.slice(0, i)]) {
            const e = Math.abs(width(tx) / wF - r);
            if (e < best) { best = e; text = tx; iBest = i; }
          }
        }
      }
      lastI = iBest;
      const prev = stages[stages.length - 1];
      if (prev && prev.text === text) prev.seg = { ...prev.seg, b: q.b };
      else stages.push({ seg: q, text });
    }
    const style = { ...(old?.style ?? st) };
    stages.forEach((s, j) => {
      const end = j + 1 < stages.length ? stages[j + 1].seg.a / FPS : tb;
      const prev = made[made.length - 1];
      // a mesma frase de novo logo em seguida (fundo atrapalhou a medida): continua a mesma
      if (prev && prev.content === s.text && s.seg.a / FPS - prev.end < 0.15) { prev.end = +end.toFixed(3); return; }
      made.push({ id: uid(), start: +(s.seg.a / FPS).toFixed(3), end: +end.toFixed(3), content: s.text, anim: 'none', fromReference: true, style, review: pk.review });
    });
    rebuilt.push({ a: ta, b: tb });
  }
  if (!made.length) return items;
  // a frase continua depois de um flash/fundo claro que atrapalhou a medida ("his lucky charm" passa pelo flash):
  // enquanto a mesma tinta segue no lugar (largura parecida, falhas de até 4 quadros) e a leitura confirma, estica
  made.sort((p, q) => p.start - q.start);
  const ext: { it: TextItem; last: number }[] = [];
  for (let i = 0; i < made.length; i++) {
    const it = made[i];
    const nextA = i + 1 < made.length ? Math.round(made[i + 1].start * FPS) : n;
    const e0 = Math.round(it.end * FPS);
    const ws: number[] = [];
    for (let f = Math.max(Math.round(it.start * FPS), e0 - 8); f < e0; f++) if (wid[f] > 0.008) ws.push(wid[f]);
    if (ws.length < 3) continue;
    const w0 = med(ws);
    let last = -1, miss = 0;
    for (let f = e0; f < nextA; f++) {
      if (wid[f] > 0.008 && Math.abs(wid[f] - w0) <= Math.max(0.03, w0 * 0.12)) { last = f; miss = 0; }
      else if (++miss > 4) break;
    }
    if (last >= e0 + 3) ext.push({ it, last });
  }
  await fill(ext.map((x) => at(Math.round((Math.round(x.it.end * FPS) + x.last) / 2))));
  for (const { it, last } of ext) {
    const g = await readAt(at(Math.round((Math.round(it.end * FPS) + last) / 2)));
    if (g && g.conf >= 50 && similar(norm(g.text.replace(/-$/, '')), norm(it.content.replace(/-$/, ''))) >= 0.6) it.end = +((last + 1) / FPS).toFixed(3);
  }
  // a tinta some da medida (fundo claro da mesma cor, flash), mas a letra continua lá: a leitura decide. Lê a cada
  // 3 quadros no vão até a próxima frase e estica enquanto lê a mesma frase (falha de leitura de até 2 seguidas)
  const gaps: { it: TextItem; ts: number[] }[] = [];
  for (let i = 0; i < made.length; i++) {
    const it = made[i];
    const e0 = Math.round(it.end * FPS), nextA = i + 1 < made.length ? Math.round(made[i + 1].start * FPS) : Math.min(n, e0 + 60);
    if (nextA - e0 < 6 || i + 1 >= made.length || it.end - it.start < 0.3) continue;
    const ts: number[] = [];
    for (let f = e0 + 1; f < nextA - 1 && ts.length < 14; f += 3) ts.push(at(f));
    gaps.push({ it, ts });
  }
  await fill(gaps.flatMap((x) => x.ts));
  for (const { it, ts } of gaps) {
    let lastT = -1, miss = 0;
    for (const t of ts) {
      const g = await readAt(t);
      if (g && g.conf >= 55 && similar(norm(g.text.replace(/-$/, '')), norm(it.content.replace(/-$/, ''))) >= 0.6) { lastT = t; miss = 0; }
      else if (++miss > 2) break;
    }
    if (lastT > it.end) it.end = +Math.min(lastT + 2 / FPS, ts[ts.length - 1] + 2 / FPS).toFixed(3);
  }
  // apóstrofo que a leitura boa pegou ("It's") vale pra mesma palavra lida sem ele ("Its")
  const apos = new Map<string, string>();
  for (const g of cache.values()) if (g && g.conf >= 85) for (const w of g.text.match(/\p{L}+['’]\p{L}+/gu) ?? []) apos.set(w.replace(/['’]/g, '').toLowerCase(), w);
  for (const it of made) it.content = it.content.replace(/\p{L}+/gu, (w) => apos.get(w.toLowerCase()) ?? w);
  const keep = items.filter((it) => !lyricIds.has(it.id) || !rebuilt.some((r) => span(it, r.a, r.b) > 0.3 * (it.end - it.start)));
  return [...keep, ...made].sort((p, q) => p.start - q.start);
}

/** Tira do fim uma letra solta que não é palavra ("his am é" → "his am"); "a" e "I" ficam. */
function dropJunkEnd(s: string) { return s.replace(/\s+(?![aAI]$)\S$/u, '').trim(); }

/** Posição na frase depois de
 letras/números. */
function cutLen(s: string, n: number) { let c = 0, i = 0; for (; i < s.length && c < n; i++) if (norm(s[i])) c++; return i; }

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
