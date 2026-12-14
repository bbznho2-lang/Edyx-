// O que foi colocado por cima da imagem na referência (overlays), medido e não adivinhado.
//
// Só funciona nos cortes achados quadro a quadro (align.ts): temos o quadro da referência e o MESMO quadro no vídeo
// original. Igualamos a cor dos dois (ganho e deslocamento por canal, ignorando o que destoa) e olhamos a sobra:
//  - sobra clara, larga e suave vindo de um lado → light leak (quente ou frio pela cor da sobra)
//  - sobra clara acompanhando as partes claras da imagem → brilho (glow)
//  - cantos mais escuros que o meio → vinheta
//  - chuvisco fino em toda a imagem → grão de filme
//  - pontinhos claros espalhados → brilhos / brasas (laranja) / poeira na luz
//  - riscos finos verticais → poeira e riscos
//  - faixas pretas em cima e embaixo que o original não tem → faixas de cinema
// Letras escritas na referência formam pontinhos alinhados numa faixa: essa faixa é ignorada.

export type Found = { id: string; strength: number };

type Img = { w: number; h: number; r: Float32Array; g: Float32Array; b: Float32Array };

function readRGB(c: HTMLCanvasElement): Img {
  const w = c.width, h = c.height;
  const d = c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, w, h).data;
  const n = w * h, r = new Float32Array(n), g = new Float32Array(n), b = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) { r[i] = d[j]; g[i] = d[j + 1]; b[i] = d[j + 2]; }
  return { w, h, r, g, b };
}

/** Ganho e deslocamento que levam o canal `s` pro canal `t` (2 passadas, sem os pontos que destoam). */
function fit(s: Float32Array, t: Float32Array) {
  let keep: Uint8Array | null = null;
  let a = 1, o = 0;
  for (let pass = 0; pass < 2; pass++) {
    let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let i = 0; i < s.length; i++) {
      if (keep && !keep[i]) continue;
      n++; sx += s[i]; sy += t[i]; sxx += s[i] * s[i]; sxy += s[i] * t[i];
    }
    const den = n * sxx - sx * sx;
    a = den > 1e-6 ? (n * sxy - sx * sy) / den : 1;
    a = Math.max(0.3, Math.min(3, a));
    o = (sy - a * sx) / Math.max(1, n);
    // fora: o que sobra muito (overlay, texto) não entra no ajuste
    let e2 = 0;
    for (let i = 0; i < s.length; i++) { const e = t[i] - (a * s[i] + o); e2 += e * e; }
    const lim = 2.2 * Math.sqrt(e2 / s.length) + 4;
    keep = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) keep[i] = Math.abs(t[i] - (a * s[i] + o)) < lim ? 1 : 0;
  }
  return { a, o };
}

function boxDown(px: Float32Array, w: number, h: number, k: number) {
  const W = Math.floor(w / k), H = Math.floor(h / k), out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0;
    for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) s += px[(y * k + j) * w + x * k + i];
    out[y * W + x] = s / (k * k);
  }
  return { w: W, h: H, px: out };
}

/**
 * `ref`: quadro da referência; `src`: o mesmo quadro do vídeo original já recortado/espelhado como na referência,
 * no mesmo tamanho. Devolve os overlays que aparecem e a força de cada um (0 a 1).
 */
export function overlaysIn(ref: HTMLCanvasElement, src: HTMLCanvasElement): Found[] {
  const R = readRGB(ref), S = readRGB(src);
  const { w, h } = R;
  const n = w * h;
  // 1) cor igualada canal a canal
  const fr = fit(S.r, R.r), fg = fit(S.g, R.g), fb = fit(S.b, R.b);
  const dR = new Float32Array(n), dG = new Float32Array(n), dB = new Float32Array(n), dL = new Float32Array(n), sL = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    dR[i] = R.r[i] - (fr.a * S.r[i] + fr.o);
    dG[i] = R.g[i] - (fg.a * S.g[i] + fg.o);
    dB[i] = R.b[i] - (fb.a * S.b[i] + fb.o);
    dL[i] = 0.299 * dR[i] + 0.587 * dG[i] + 0.114 * dB[i];
    sL[i] = 0.299 * S.r[i] + 0.587 * S.g[i] + 0.114 * S.b[i];
  }
  const out: Found[] = [];
  const cl01 = (v: number) => Math.max(0, Math.min(1, v));

  // 2) faixas pretas (só na referência)
  const band = Math.max(2, Math.round(h * 0.07));
  const rowMean = (img: Float32Array, y0: number, y1: number) => { let s = 0; for (let y = y0; y < y1; y++) for (let x = 0; x < w; x++) s += img[y * w + x]; return s / ((y1 - y0) * w); };
  const refL = new Float32Array(n);
  for (let i = 0; i < n; i++) refL[i] = 0.299 * R.r[i] + 0.587 * R.g[i] + 0.114 * R.b[i];
  const topR = rowMean(refL, 0, band), botR = rowMean(refL, h - band, h), topS = rowMean(sL, 0, band), botS = rowMean(sL, h - band, h);
  const rowStd = (img: Float32Array, y0: number, y1: number) => { const m = rowMean(img, y0, y1); let s = 0; for (let y = y0; y < y1; y++) for (let x = 0; x < w; x++) s += (img[y * w + x] - m) ** 2; return Math.sqrt(s / ((y1 - y0) * w)); };
  const bars = topR < 10 && botR < 10 && topS > 28 && botS > 28 && rowStd(refL, 0, band) < 4 && rowStd(refL, h - band, h) < 4;

  // 3) o que é largo e suave (luz, vinheta): sobra em blocos de 8 px
  const k = 8;
  const C = boxDown(dL, w, h, k), CR = boxDown(dR, w, h, k), CB = boxDown(dB, w, h, k), CS = boxDown(sL, w, h, k);
  const cells = C.w * C.h;
  // vinheta: quanto a borda escureceu em relação ao meio (razão referência/original, não depende da cor geral)
  const RL = boxDown(refL, w, h, k);
  // original já com a cor igualada (tira brilho/contraste geral, que mexe mais no escuro das bordas)
  const fitL = new Float32Array(n);
  for (let i = 0; i < n; i++) fitL[i] = Math.max(0, refL[i] - dL[i]);
  const FS = boxDown(fitL, w, h, k);
  let rr = 0, rs = 0, mr = 0, ms = 0, rn = 0;
  for (let y = 0; y < C.h; y++) for (let x = 0; x < C.w; x++) {
    const dx = (x + 0.5) / C.w - 0.5, dy = (y + 0.5) / C.h - 0.5;
    const r = Math.hypot(dx, dy);
    const i = y * C.w + x;
    if (r > 0.42) { rr += RL.px[i]; rs += FS.px[i]; rn++; } else if (r < 0.22) { mr += RL.px[i]; ms += FS.px[i]; }
  }
  const vig = rs > 1 && ms > 1 && mr > 1 ? (rr / rs) / (mr / ms) : 1;
  // borda escura demais no original (noite) não dá pra medir
  const vignette = vig < 0.78 && !bars && rs / Math.max(1, rn) > 25;
  if (vignette) out.push({ id: 'vignette', strength: cl01((0.95 - vig) / 0.45) });
  if (bars) out.push({ id: 'letterbox', strength: 1 });

  // luz: blocos claros a mais
  let pos = 0, sumPos = 0, sx = 0, sy = 0, warm = 0, corrN = 0, corrD = 0;
  const meanS = CS.px.reduce((a, b) => a + b, 0) / cells;
  for (let y = 0; y < C.h; y++) for (let x = 0; x < C.w; x++) {
    const i = y * C.w + x, v = C.px[i];
    if (v > 12) { pos++; sumPos += v; sx += (x + 0.5) / C.w * v; sy += (y + 0.5) / C.h * v; warm += CR.px[i] - CB.px[i]; }
    corrN += Math.max(0, v) * (CS.px[i] - meanS); corrD += Math.max(0, v) * Math.abs(CS.px[i] - meanS);
  }
  const area = pos / cells;
  if (pos && area > 0.06 && area < 0.9 && sumPos / pos > 16) {
    const cx = sx / sumPos, cy = sy / sumPos, off = Math.hypot(cx - 0.5, cy - 0.5);
    const tint = warm / pos;
    const withLight = corrD > 0 ? corrN / corrD : 0; // sobra onde a imagem já é clara = brilho
    const strength = cl01(((sumPos / pos) - 10) / 50);
    if (vignette || vig < 0.9) { /* meio mais claro que a borda: é (um pouco de) vinheta, não luz */ }
    else if (withLight > 0.55 && off < 0.22) out.push({ id: 'glow', strength });
    else if (tint < -10) out.push({ id: 'leak_cool', strength });
    else out.push({ id: 'leak_warm', strength });
  }

  // 4) o que é fino (grão, pontinhos, riscos): sobra menos a média em volta (3x3)
  const hp = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    let s = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) s += dL[(y + j) * w + x + i];
    hp[y * w + x] = dL[y * w + x] - s / 9;
  }
  // pontinhos claros e riscos: manchas pequenas na sobra fina
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) mask[i] = hp[i] > 28 && dL[i] > 25 ? 1 : 0;
  const seen = new Uint8Array(n);
  type Blob = { x0: number; y0: number; x1: number; y1: number; a: number; r: number; g: number; b: number; l: number };
  const blobs: Blob[] = [];
  const stack: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!mask[i] || seen[i]) continue;
    const bl: Blob = { x0: w, y0: h, x1: 0, y1: 0, a: 0, r: 0, g: 0, b: 0, l: 0 };
    stack.push(i); seen[i] = 1;
    while (stack.length) {
      const p = stack.pop()!, x = p % w, y = (p - x) / w;
      bl.a++; bl.r += R.r[p]; bl.g += R.g[p]; bl.b += R.b[p]; bl.l += refL[p];
      if (x < bl.x0) bl.x0 = x; if (x > bl.x1) bl.x1 = x; if (y < bl.y0) bl.y0 = y; if (y > bl.y1) bl.y1 = y;
      for (const q2 of [p - 1, p + 1, p - w, p + w]) {
        if (q2 < 0 || q2 >= n || seen[q2] || !mask[q2]) continue;
        if (Math.abs((q2 % w) - x) > 1) continue;
        seen[q2] = 1; stack.push(q2);
      }
    }
    if (bl.a <= n * 0.004) blobs.push(bl);
  }
  // letras: muitas manchas na mesma faixa de altura → fora
  const rows = new Map<number, number>();
  for (const b of blobs) { const key = Math.round(((b.y0 + b.y1) / 2) / (h * 0.06)); rows.set(key, (rows.get(key) ?? 0) + 1); }
  const isText = (b: Blob) => (rows.get(Math.round(((b.y0 + b.y1) / 2) / (h * 0.06))) ?? 0) >= 5;
  const scratches = blobs.filter((b) => b.y1 - b.y0 > h * 0.15 && (b.y1 - b.y0 + 1) > 5 * (b.x1 - b.x0 + 1));
  if (scratches.length >= 1) out.push({ id: 'dust', strength: cl01(scratches.length / 4) });
  // ponto de verdade: mais claro que tudo em volta na referência, num lugar liso do original (não é borda mal alinhada)
  const flatAndPeak = (b: Blob) => {
    const x = Math.round((b.x0 + b.x1) / 2), y = Math.round((b.y0 + b.y1) / 2);
    if (x < 3 || y < 3 || x >= w - 3 || y >= h - 3) return false;
    let ring = 0, rn = 0, grad = 0;
    for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) {
      if (Math.max(Math.abs(i), Math.abs(j)) < 3) continue;
      ring += refL[(y + j) * w + x + i]; rn++;
    }
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) {
      const p = (y + j) * w + x + i;
      grad = Math.max(grad, Math.abs(sL[p + 1] - sL[p - 1]) + Math.abs(sL[p + w] - sL[p - w]));
    }
    return refL[y * w + x] - ring / rn > 25 && grad < 40;
  };
  const dots = blobs.filter((b) => !isText(b) && !scratches.includes(b) && (b.x1 - b.x0 + 1) <= 3 * (b.y1 - b.y0 + 1) && (b.y1 - b.y0 + 1) <= 3 * (b.x1 - b.x0 + 1) && flatAndPeak(b));
  const spread = new Set(dots.map((b) => `${Math.floor(((b.x0 + b.x1) / 2) / w * 3)}${Math.floor(((b.y0 + b.y1) / 2) / h * 3)}`)).size;
  if (dots.length >= 8 && spread >= 3) {
    const a = dots.reduce((s, b) => s + b.a, 0);
    const r = dots.reduce((s, b) => s + b.r, 0) / a, bb = dots.reduce((s, b) => s + b.b, 0) / a, l = dots.reduce((s, b) => s + b.l, 0) / a;
    const strength = cl01(dots.length / 40);
    if (r - bb > 45) out.push({ id: 'embers', strength });
    else if (l > 190) out.push({ id: 'sparkles', strength });
    else out.push({ id: 'dust_light', strength });
  }
  return out;
}

/** Quadro do vídeo original recortado/espelhado igual à referência, no tamanho pedido. */
export function cropLike(src: CanvasImageSource & { width: number; height: number }, crop: { hf: number; cx: number; cy: number; flip: boolean }, refAr: number, w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  const Cw = src.width, Ch = src.height;
  const wf = (crop.hf * refAr) / (Cw / Ch);
  const sx = w / (wf * Cw), sy = h / (crop.hf * Ch);
  if (crop.flip) { ctx.translate(w, 0); ctx.scale(-1, 1); }
  ctx.translate(-(crop.cx - wf / 2) * w / wf, -(crop.cy - crop.hf / 2) * h / crop.hf);
  ctx.scale(sx, sy);
  ctx.drawImage(src, 0, 0);
  return c;
}

/**
 * Grão: chuvisco que muda a cada quadro. Compara 2 quadros seguidos (a imagem quase não anda, o grão sim) e mede o
 * chuvisco fino nas partes mais paradas (quarto mais baixo dos blocos: movimento de verdade não entra).
 */
export function grainLevel(a: HTMLCanvasElement, b: HTMLCanvasElement) {
  const w = a.width, h = a.height;
  if (b.width !== w || b.height !== h) return 0;
  const da = a.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, w, h).data;
  const db = b.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, w, h).data;
  const d = new Float32Array(w * h);
  for (let i = 0, j = 0; i < d.length; i++, j += 4) d[i] = (0.299 * (da[j] - db[j]) + 0.587 * (da[j + 1] - db[j + 1]) + 0.114 * (da[j + 2] - db[j + 2]));
  const B = 24, stds: number[] = [];
  for (let by = 1; by + B < h - 1; by += B) for (let bx = 1; bx + B < w - 1; bx += B) {
    let s = 0, s2 = 0, n = 0;
    for (let y = by; y < by + B; y++) for (let x = bx; x < bx + B; x++) {
      const i = y * w + x;
      const hp = d[i] - (d[i - 1] + d[i + 1] + d[i - w] + d[i + w]) / 4;
      s += hp; s2 += hp * hp; n++;
    }
    stds.push(Math.sqrt(Math.max(0, s2 / n - (s / n) ** 2)));
  }
  stds.sort((x, y) => x - y);
  return stds.length ? stds[Math.floor(stds.length * 0.25)] : 0;
}
