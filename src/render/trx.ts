// Transições do catálogo estilo After Effects que usam DUAS imagens (a última do corte que sai, `snap`, e a do
// corte que entra, já desenhada no ctx) e efeitos de pixel no corte. Ideias do catálogo da skill replicar-edit,
// reescritas pro canvas do Edyx (sem OpenCV). Tudo funciona na página e no Worker (OffscreenCanvas via mkCanvas).
import { mkCanvas } from './canvas';
import type { TransitionId } from '../types';

/** Revelam a cena nova por uma máscara (forma que cresce). */
export const MASKS = new Set<TransitionId>([
  'wipe_left', 'wipe_right', 'wipe_up', 'wipe_down', 'wipe_diag', 'barn_h', 'barn_v', 'iris_open', 'iris_close',
  'clock', 'blinds', 'diamond', 'heart', 'star', 'blocks', 'burn', 'ink', 'lumafade_bright', 'lumafade_dark',
]);
/** Todas as que misturam as duas imagens depois do corte (precisam do último quadro do corte anterior). */
export const OVERLAP = new Set<TransitionId>([
  ...MASKS, 'slide_left', 'slide_right', 'slide_up', 'slide_down', 'split_h', 'split_v', 'door_h', 'door_v',
  'slices_h', 'slices_v', 'cube_left', 'cube_right', 'add', 'crosszoom', 'glitchmix',
]);

const cv = { cur: mkCanvas(), mask: mkCanvas(), a: mkCanvas(), glow: mkCanvas(), small: mkCanvas() };
const fit = (c: HTMLCanvasElement, w: number, h: number) => { if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } return c.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D; };

/** número pseudo-aleatório repetível */
function rng(seed: number) { let s = (seed * 9301 + 49297) % 233280; return () => ((s = (s * 9301 + 49297) % 233280) / 233280); }

let rampKey = '';
let ramp: Float32Array = new Float32Array(0);
/** Onde cada ponto troca (0 = primeiro, 1 = último), numa grade pequena (mw x mh). */
function rampOf(id: TransitionId, mw: number, mh: number, W: number, H: number, snap: HTMLCanvasElement, snapId: string) {
  const key = `${id}:${mw}x${mh}:${id.startsWith('lumafade') ? snapId : ''}`;
  if (key === rampKey) return ramp;
  const R = new Float32Array(mw * mh);
  const ar = W / H, mn = Math.min(W, H);
  if (id === 'blocks') {
    const n = 6, m = Math.max(1, Math.round(n / ar)), r = rng(5), order = Array.from({ length: n * m }, (_, i) => i);
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) R[y * mw + x] = order[Math.min(m - 1, Math.floor((y / mh) * m)) * n + Math.min(n - 1, Math.floor((x / mw) * n))] / (n * m);
  } else if (id === 'burn' || id === 'ink') {
    // ruído em várias escalas (fogo/tinta irregular)
    const r = rng(id === 'burn' ? 3 : 11);
    for (let o = 0; o < 5; o++) {
      const gw = 5 * 2 ** o + 1, gh = 4 * 2 ** o + 1, g = Array.from({ length: gw * gh }, () => r());
      for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) {
        const fx = (x / mw) * (gw - 1), fy = (y / mh) * (gh - 1), ix = Math.floor(fx), iy = Math.floor(fy), u = fx - ix, v = fy - iy;
        const at = (a: number, b: number) => g[Math.min(gh - 1, b) * gw + Math.min(gw - 1, a)];
        R[y * mw + x] += ((at(ix, iy) * (1 - u) + at(ix + 1, iy) * u) * (1 - v) + (at(ix, iy + 1) * (1 - u) + at(ix + 1, iy + 1) * u) * v) / 2 ** o;
      }
    }
  } else if (id.startsWith('lumafade')) {
    // some primeiro o claro (bright) ou o escuro (dark) da imagem que sai
    const c = fit(cv.small, mw, mh); c.filter = `blur(${Math.max(1, mw / 120)}px)`; c.drawImage(snap, 0, 0, mw, mh); c.filter = 'none';
    const d = c.getImageData(0, 0, mw, mh).data;
    for (let i = 0; i < mw * mh; i++) R[i] = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) / 255;
    const s = [...R].filter((_, i) => i % 7 === 0).sort((a, b) => a - b), lo = s[Math.floor(s.length * 0.02)], hi = s[Math.floor(s.length * 0.98)];
    for (let i = 0; i < R.length; i++) { const g = Math.min(1, Math.max(0, (R[i] - lo) / (hi - lo + 1e-3))); R[i] = id === 'lumafade_dark' ? g : 1 - g; }
  } else {
    for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) {
      const X = (x + 0.5) / mw, Y = (y + 0.5) / mh;
      let v = 0;
      switch (id) {
        case 'wipe_left': v = 1 - X; break;
        case 'wipe_right': v = X; break;
        case 'wipe_up': v = 1 - Y; break;
        case 'wipe_down': v = Y; break;
        case 'wipe_diag': v = (X + Y) / 2; break;
        case 'barn_h': v = Math.abs(X - 0.5) * 2; break;
        case 'barn_v': v = Math.abs(Y - 0.5) * 2; break;
        case 'iris_open': case 'iris_close': { const d = Math.hypot((X - 0.5) * W, (Y - 0.5) * H) / Math.hypot(W / 2, H / 2); v = id === 'iris_open' ? d : 1 - d; break; }
        case 'clock': v = ((Math.atan2(X - 0.5, -(Y - 0.5)) / (2 * Math.PI)) % 1 + 1) % 1; break;
        case 'blinds': v = (X * 8) % 1; break;
        case 'diamond': v = (Math.abs(X - 0.5) * W + Math.abs(Y - 0.5) * H) / ((W + H) / 2); break;
        case 'heart': { const px = ((X - 0.5) * W / mn) * 1.1, py = ((0.5 - Y) * H / mn) * 1.1 + 0.05; v = Math.hypot(px, py - Math.sqrt(Math.abs(px) + 1e-6) * 0.45); break; }
        case 'star': { const px = (X - 0.5) * W / mn, py = (0.5 - Y) * H / mn, an = Math.atan2(px, py); v = Math.hypot(px, py) * (1 + 0.9 * Math.abs((((an / (2 * Math.PI)) * 5 + 0.5) % 1 + 1) % 1 - 0.5) * 2); break; }
        default: v = X;
      }
      R[y * mw + x] = v;
    }
  }
  let lo = Infinity, hi = -Infinity;
  for (const v of R) { if (v < lo) lo = v; if (v > hi) hi = v; }
  for (let i = 0; i < R.length; i++) R[i] = (R[i] - lo) / (hi - lo || 1);
  rampKey = key; ramp = R;
  return R;
}

/**
 * Desenha a parte de duas imagens da transição `id` no ctx (que já tem a cena nova). `e` = progresso com curva (0 → 1
 * depois do corte), `p` = progresso linear (serve de semente pro glitch). `snap` = último quadro do corte anterior.
 */
export function drawOverlap(ctx: CanvasRenderingContext2D, id: TransitionId, e: number, p: number, snap: HTMLCanvasElement, snapId: string, W: number, H: number) {
  const dir = (s: string): [number, number] => (s.endsWith('left') ? [-1, 0] : s.endsWith('right') ? [1, 0] : s.endsWith('up') ? [0, -1] : [0, 1]);
  const keepB = () => { const c = fit(cv.cur, W, H); c.clearRect(0, 0, W, H); c.drawImage(ctx.canvas, 0, 0); return cv.cur; };
  ctx.save();
  if (MASKS.has(id)) {
    const mw = 128, mh = Math.max(8, Math.round((128 * H) / W));
    const R = rampOf(id, mw, mh, W, H, snap, snapId);
    const s = id === 'burn' || id === 'ink' ? 0.15 : 0.04;
    const m = fit(cv.mask, mw, mh), img = m.createImageData(mw, mh), d = img.data;
    const glow = id === 'burn' ? new Uint8ClampedArray(mw * mh * 4) : null;
    for (let i = 0; i < R.length; i++) {
      const b = Math.min(1, Math.max(0, (e * (1 + s) - R[i]) / s)); // peso da cena nova
      d[i * 4 + 3] = Math.round((1 - b) * 255);
      if (glow) { const g = 4 * b * (1 - b); glow[i * 4] = 255; glow[i * 4 + 1] = 130; glow[i * 4 + 2] = 40; glow[i * 4 + 3] = Math.round(g * 255); }
    }
    m.putImageData(img, 0, 0);
    const a = fit(cv.a, W, H);
    a.globalCompositeOperation = 'source-over'; a.clearRect(0, 0, W, H); a.drawImage(snap, 0, 0);
    a.globalCompositeOperation = 'destination-in'; a.imageSmoothingEnabled = true; a.drawImage(cv.mask, 0, 0, W, H);
    a.globalCompositeOperation = 'source-over';
    ctx.drawImage(cv.a, 0, 0);
    if (glow) {
      const g = fit(cv.glow, mw, mh); g.putImageData(new ImageData(glow, mw, mh), 0, 0);
      ctx.globalCompositeOperation = 'lighter'; ctx.filter = `blur(${Math.max(1, W / 160)}px)`;
      ctx.drawImage(cv.glow, 0, 0, W, H); ctx.filter = 'none';
    }
  } else if (id.startsWith('slide')) {
    const [dx, dy] = dir(id), B = keepB();
    ctx.drawImage(snap, 0, 0);
    ctx.drawImage(B, -dx * (1 - e) * W, -dy * (1 - e) * H);
  } else if (id === 'split_h' || id === 'split_v') {
    // a cena que sai abre ao meio
    if (id === 'split_h') { const c = W / 2, k = c * e; ctx.drawImage(snap, 0, 0, c, H, -k, 0, c, H); ctx.drawImage(snap, c, 0, c, H, c + k, 0, c, H); }
    else { const c = H / 2, k = c * e; ctx.drawImage(snap, 0, 0, W, c, 0, -k, W, c); ctx.drawImage(snap, 0, c, W, c, 0, c + k, W, c); }
  } else if (id === 'door_h' || id === 'door_v') {
    // a cena que entra fecha ao meio por cima da antiga
    const B = keepB(); ctx.drawImage(snap, 0, 0);
    if (id === 'door_h') { const c = W / 2, k = c * (1 - e); ctx.drawImage(B, 0, 0, c, H, -k, 0, c, H); ctx.drawImage(B, c, 0, c, H, c + k, 0, c, H); }
    else { const c = H / 2, k = c * (1 - e); ctx.drawImage(B, 0, 0, W, c, 0, -k, W, c); ctx.drawImage(B, 0, c, W, c, 0, c + k, W, c); }
  } else if (id === 'slices_h' || id === 'slices_v') {
    const n = 6;
    for (let i = 0; i < n; i++) {
      const g = i % 2 ? 1 : -1;
      if (id === 'slices_h') { const a = (H * i) / n, h = H / n + 1; ctx.drawImage(snap, 0, a, W, h, g * W * e, a, W, h); }
      else { const a = (W * i) / n, w = W / n + 1; ctx.drawImage(snap, a, 0, w, H, a, g * H * e, w, H); }
    }
  } else if (id === 'cube_left' || id === 'cube_right') {
    // cubo girando: as duas faces dividem o quadro, a que está de lado fica mais escura
    const B = keepB(), x = id === 'cube_right' ? W * e : W * (1 - e);
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
    const [L, Rr, shareL] = id === 'cube_right' ? [B, snap, e] : [snap, B, 1 - e];
    if (x > 1) { ctx.drawImage(L, 0, 0, W, H, 0, 0, x, H); ctx.fillStyle = `rgba(0,0,0,${(0.45 * (1 - shareL)).toFixed(3)})`; ctx.fillRect(0, 0, x, H); }
    if (W - x > 1) { ctx.drawImage(Rr, 0, 0, W, H, x, 0, W - x, H); ctx.fillStyle = `rgba(0,0,0,${(0.45 * shareL).toFixed(3)})`; ctx.fillRect(x, 0, W - x, H); }
  } else if (id === 'add') {
    // dissolver somando a luz (Additive Dissolve): fica mais claro no meio
    const B = keepB();
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
    ctx.globalAlpha = Math.min(1, 2 - 2 * e); ctx.drawImage(snap, 0, 0);
    ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = Math.min(1, 2 * e); ctx.drawImage(B, 0, 0);
  } else if (id === 'crosszoom') {
    const B = keepB();
    const z = (img: HTMLCanvasElement, k: number) => ctx.drawImage(img, (W - W * k) / 2, (H - H * k) / 2, W * k, H * k);
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
    z(B, 1 + 0.5 * (1 - e));
    ctx.globalAlpha = 1 - e; z(snap, 1 + e);
  } else if (id === 'glitchmix') {
    // faixas horizontais deslocadas, cada uma da cena velha ou da nova (a nova vai tomando conta)
    const B = keepB(), r = rng(Math.floor(p * 10) + 7);
    let y = 0;
    while (y < H) {
      const h = Math.round(H / 60 + r() * (H / 9)), src = r() < e ? B : snap, sx = Math.round((r() - 0.5) * W * 0.24);
      ctx.drawImage(src, 0, y, W, h, sx, y, W, h);
      ctx.drawImage(src, 0, y, W, h, sx - Math.sign(sx || 1) * W, y, W, h);
      y += h;
    }
  }
  ctx.restore();
}

/** Efeitos de pixel das transições numa imagem só. `q` = força (pico no corte), `p` = 0 → 1 pela transição toda. */
export function drawPixelTr(ctx: CanvasRenderingContext2D, id: TransitionId, q: number, p: number, W: number, H: number) {
  if (q <= 0.01) return;
  ctx.save();
  if (id === 'pixelate') {
    const n = Math.max(1, Math.round((2 + 60 * Math.sin(Math.PI * p)) * W / 1080));
    if (n > 1) {
      const sw = Math.max(1, Math.round(W / n)), sh = Math.max(1, Math.round(H / n)), s = fit(cv.small, sw, sh);
      s.imageSmoothingEnabled = true; s.drawImage(ctx.canvas, 0, 0, sw, sh);
      ctx.imageSmoothingEnabled = false; ctx.drawImage(cv.small, 0, 0, sw, sh, 0, 0, W, H); ctx.imageSmoothingEnabled = true;
    }
  } else if (id === 'strobe') {
    const k = Math.floor(p * 8);
    if (k % 2) { ctx.fillStyle = k % 4 === 1 ? '#000' : '#fff'; ctx.fillRect(0, 0, W, H); }
  } else if (id === 'leak') {
    // luz quente passando pelo quadro (light leak)
    const c = (-0.3 + 1.6 * p) * W, g = ctx.createLinearGradient(c - W * 0.35, 0, c + W * 0.35, 0);
    g.addColorStop(0, 'rgba(255,150,70,0)'); g.addColorStop(0.5, `rgba(255,170,90,${Math.min(1, q).toFixed(3)})`); g.addColorStop(1, 'rgba(255,150,70,0)');
    ctx.globalCompositeOperation = 'screen'; ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  } else if (id === 'vhs') {
    ctx.fillStyle = `rgba(0,0,0,${(0.3 * Math.min(1, 2 * q)).toFixed(3)})`;
    const step = Math.max(2, Math.round(H / 240));
    for (let y = 0; y < H; y += step * 2) ctx.fillRect(0, y, W, step);
  }
  ctx.restore();
}
