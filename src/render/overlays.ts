// Overlays desenhados por código: sem arquivo, sem licença, leves e escaláveis.
// Cada overlay recebe o contexto, o tamanho, o tempo (s) e a força (0..1).

export type OverlayDef = {
  id: string;
  name: string;
  category: 'Luz' | 'Textura' | 'Retrô' | 'Glitch' | 'Moldura';
  tags: string;
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number, t: number, a: number) => void;
};

const rand = (seed: number) => {
  let s = Math.floor(seed) * 9301 + 49297;
  return () => ((s = (s * 9301 + 49297) % 233280) / 233280);
};

let noiseCanvas: HTMLCanvasElement | null = null;
function noise(t: number) {
  if (!noiseCanvas) { noiseCanvas = document.createElement('canvas'); noiseCanvas.width = 160; noiseCanvas.height = 284; }
  const nctx = noiseCanvas.getContext('2d')!;
  const img = nctx.createImageData(160, 284);
  const r = rand(t * 24);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = r() * 255;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  nctx.putImageData(img, 0, 0);
  return noiseCanvas;
}

function leak(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, a: number, colors: string[]) {
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  colors.forEach((c, i) => {
    const x = w * (0.5 + 0.55 * Math.sin(t * 0.7 + i * 2.1));
    const y = h * (0.5 + 0.5 * Math.cos(t * 0.5 + i * 1.7));
    const r = Math.max(w, h) * (0.45 + 0.1 * Math.sin(t + i));
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, c);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalAlpha = a * 0.85;
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });
  ctx.restore();
}

export const OVERLAYS: OverlayDef[] = [
  { id: 'leak_warm', name: 'Light leak quente', category: 'Luz', tags: 'luz laranja vermelho vazamento sol filme',
    draw: (c, w, h, t, a) => leak(c, w, h, t, a, ['rgba(255,120,40,0.9)', 'rgba(255,40,90,0.7)']) },
  { id: 'leak_cool', name: 'Light leak frio', category: 'Luz', tags: 'luz azul roxo neon noite',
    draw: (c, w, h, t, a) => leak(c, w, h, t, a, ['rgba(60,120,255,0.85)', 'rgba(170,60,255,0.7)']) },
  { id: 'leak_rainbow', name: 'Arco-íris', category: 'Luz', tags: 'luz cores colorido prisma',
    draw: (c, w, h, t, a) => leak(c, w, h, t, a, [`hsla(${(t * 60) % 360},100%,60%,0.8)`, `hsla(${(t * 60 + 140) % 360},100%,60%,0.7)`, `hsla(${(t * 60 + 260) % 360},100%,60%,0.6)`]) },
  { id: 'glow', name: 'Brilho suave', category: 'Luz', tags: 'luz glow sonho dreamy bloom',
    draw: (c, w, h, _t, a) => {
      c.save(); c.globalCompositeOperation = 'screen';
      const g = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * 0.6);
      g.addColorStop(0, `rgba(255,255,255,${0.35 * a})`); g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g; c.fillRect(0, 0, w, h); c.restore();
    } },
  { id: 'bokeh', name: 'Bokeh', category: 'Luz', tags: 'luz bolinhas desfoque festa brilho',
    draw: (c, w, h, t, a) => {
      c.save(); c.globalCompositeOperation = 'screen';
      const r = rand(7);
      for (let i = 0; i < 18; i++) {
        const x = (r() * w + t * 20 * (r() - 0.5) * 4 + w) % w;
        const y = (r() * h - t * 30 * (0.5 + r()) + h * 10) % h;
        const s = (0.03 + r() * 0.06) * w;
        c.globalAlpha = a * (0.25 + r() * 0.35);
        c.fillStyle = `hsl(${30 + r() * 30},100%,75%)`;
        c.beginPath(); c.arc(x, y, s, 0, Math.PI * 2); c.fill();
      }
      c.restore();
    } },
  { id: 'grain', name: 'Grão de filme', category: 'Textura', tags: 'textura grão ruído filme analógico',
    draw: (c, w, h, t, a) => {
      c.save(); c.globalCompositeOperation = 'overlay'; c.globalAlpha = 0.55 * a;
      c.imageSmoothingEnabled = false; c.drawImage(noise(t), 0, 0, w, h); c.restore();
    } },
  { id: 'dust', name: 'Poeira e riscos', category: 'Textura', tags: 'textura poeira risco filme antigo',
    draw: (c, w, h, t, a) => {
      const r = rand(t * 12);
      c.save(); c.globalAlpha = 0.7 * a; c.fillStyle = '#fff'; c.strokeStyle = 'rgba(255,255,255,0.6)';
      for (let i = 0; i < 26; i++) { const s = 1 + r() * 3 * (w / 540); c.fillRect(r() * w, r() * h, s, s); }
      if (r() > 0.4) { const x = r() * w; c.lineWidth = 1.2; c.beginPath(); c.moveTo(x, 0); c.lineTo(x + (r() - 0.5) * 20, h); c.stroke(); }
      c.restore();
    } },
  { id: 'vignette', name: 'Vinheta', category: 'Textura', tags: 'textura escuro bordas cinema foco',
    draw: (c, w, h, _t, a) => {
      const g = c.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.max(w, h) * 0.75);
      g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, `rgba(0,0,0,${0.85 * a})`);
      c.fillStyle = g; c.fillRect(0, 0, w, h);
    } },
  { id: 'vhs', name: 'VHS', category: 'Retrô', tags: 'retrô vhs fita anos 90 vintage',
    draw: (c, w, h, t, a) => {
      c.save();
      c.globalAlpha = 0.25 * a; c.fillStyle = '#000';
      for (let y = 0; y < h; y += 4 * (w / 540)) c.fillRect(0, y, w, 1.5 * (w / 540));
      const r = rand(t * 8); const by = r() * h;
      c.globalAlpha = 0.35 * a; c.fillStyle = 'rgba(255,255,255,0.5)'; c.fillRect(0, by, w, 6 * (w / 540));
      c.globalAlpha = a; c.fillStyle = '#fff'; c.font = `700 ${Math.round(w * 0.05)}px monospace`;
      c.fillText('PLAY ▶', w * 0.07, h * 0.07);
      const s = Math.floor(t); c.fillText(`00:${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`, w * 0.07, h * 0.95);
      c.restore();
    } },
  { id: 'scanlines', name: 'Linhas de TV', category: 'Retrô', tags: 'retrô tv crt linhas monitor',
    draw: (c, w, h, t, a) => {
      c.save(); c.globalAlpha = 0.3 * a; c.fillStyle = '#000';
      const off = (t * 40) % 6;
      for (let y = off; y < h; y += 6 * (w / 540)) c.fillRect(0, y, w, 2 * (w / 540));
      c.restore();
    } },
  { id: 'film_burn', name: 'Queima de filme', category: 'Retrô', tags: 'retrô queima fogo laranja transição',
    draw: (c, w, h, t, a) => {
      c.save(); c.globalCompositeOperation = 'screen';
      const x = w * (1.1 - ((t * 0.4) % 1.4));
      const g = c.createLinearGradient(x - w * 0.5, 0, x + w * 0.3, 0);
      g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(0.6, `rgba(255,110,20,${0.9 * a})`); g.addColorStop(1, `rgba(255,240,200,${a})`);
      c.fillStyle = g; c.fillRect(0, 0, w, h); c.restore();
    } },
  { id: 'glitch_bars', name: 'Barras glitch', category: 'Glitch', tags: 'glitch barras erro digital cor',
    draw: (c, w, h, t, a) => {
      const r = rand(t * 15); if (r() > 0.7) return;
      c.save(); c.globalCompositeOperation = 'screen';
      for (let i = 0; i < 5; i++) {
        c.globalAlpha = 0.5 * a; c.fillStyle = ['#ff0040', '#00e5ff', '#a3ff12'][i % 3];
        c.fillRect(0, r() * h, w, (2 + r() * 14) * (w / 540));
      }
      c.restore();
    } },
  { id: 'pixel', name: 'Blocos digitais', category: 'Glitch', tags: 'glitch pixel blocos digital erro',
    draw: (c, w, h, t, a) => {
      const r = rand(t * 10); if (r() > 0.6) return;
      c.save(); c.globalAlpha = 0.6 * a;
      for (let i = 0; i < 8; i++) {
        c.fillStyle = `hsl(${r() * 360},90%,55%)`;
        const s = (10 + r() * 50) * (w / 540);
        c.fillRect(r() * w, r() * h, s * (1 + r() * 3), s);
      }
      c.restore();
    } },
  { id: 'letterbox', name: 'Faixas de cinema', category: 'Moldura', tags: 'moldura cinema faixas preto filme',
    draw: (c, w, h, _t, a) => { const b = h * 0.12 * a; c.fillStyle = '#000'; c.fillRect(0, 0, w, b); c.fillRect(0, h - b, w, b); } },
  { id: 'rec', name: 'Câmera REC', category: 'Moldura', tags: 'moldura câmera rec gravando vlog',
    draw: (c, w, h, t, a) => {
      c.save(); c.globalAlpha = a; c.strokeStyle = '#fff'; c.lineWidth = 3 * (w / 540);
      const m = w * 0.06, L = w * 0.1;
      [[m, m, 1, 1], [w - m, m, -1, 1], [m, h - m, 1, -1], [w - m, h - m, -1, -1]].forEach(([x, y, dx, dy]) => {
        c.beginPath(); c.moveTo(x, y + L * dy); c.lineTo(x, y); c.lineTo(x + L * dx, y); c.stroke();
      });
      if (Math.floor(t * 2) % 2 === 0) { c.fillStyle = '#ff2d2d'; c.beginPath(); c.arc(m + w * 0.06, m + w * 0.09, w * 0.02, 0, 7); c.fill(); }
      c.fillStyle = '#fff'; c.font = `700 ${Math.round(w * 0.045)}px Sora, sans-serif`; c.fillText('REC', m + w * 0.1, m + w * 0.105);
      c.restore();
    } },
  { id: 'sparkles', name: 'Brilhos', category: 'Luz', tags: 'luz brilho estrela glitter cintilante festa',
    draw: (c, w, h, t, a) => {
      const r = rand(11);
      c.save(); c.globalCompositeOperation = 'screen';
      for (let i = 0; i < 22; i++) {
        const x = r() * w, y = r() * h, ph = r() * 6.28, sp = 2 + r() * 4;
        const tw = Math.max(0, Math.sin(t * sp + ph));
        const s = (4 + r() * 10) * (w / 540) * tw;
        if (s < 0.5) continue;
        c.globalAlpha = a * tw; c.strokeStyle = '#fff'; c.lineWidth = 1.5 * (w / 540);
        c.beginPath(); c.moveTo(x - s, y); c.lineTo(x + s, y); c.moveTo(x, y - s); c.lineTo(x, y + s); c.stroke();
        c.fillStyle = '#fff'; c.beginPath(); c.arc(x, y, s * 0.18, 0, 7); c.fill();
      }
      c.restore();
    } },
  { id: 'flare', name: 'Lens flare', category: 'Luz', tags: 'luz flare lente sol reflexo cinema',
    draw: (c, w, h, t, a) => {
      const x = w * (0.2 + 0.6 * ((Math.sin(t * 0.6) + 1) / 2)), y = h * 0.22;
      c.save(); c.globalCompositeOperation = 'screen';
      const g = c.createRadialGradient(x, y, 0, x, y, w * 0.45);
      g.addColorStop(0, `rgba(255,250,230,${0.95 * a})`); g.addColorStop(0.15, `rgba(255,200,120,${0.45 * a})`); g.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = g; c.fillRect(0, 0, w, h);
      c.globalAlpha = 0.5 * a; c.fillStyle = 'rgba(255,230,200,0.6)'; c.fillRect(0, y - 2 * (w / 540), w, 4 * (w / 540));
      const cx = w / 2, cy = h / 2;
      [[0.5, 0.05, '120,180,255'], [1.3, 0.03, '255,140,200'], [1.7, 0.07, '180,255,180']].forEach(([k, rr, col]) => {
        const fx = cx + (cx - x) * (k as number), fy = cy + (cy - y) * (k as number);
        c.globalAlpha = 0.35 * a; c.fillStyle = `rgb(${col})`;
        c.beginPath(); c.arc(fx, fy, w * (rr as number), 0, 7); c.fill();
      });
      c.restore();
    } },
  { id: 'sunset', name: 'Pôr do sol', category: 'Luz', tags: 'luz pôr do sol quente laranja rosa degradê',
    draw: (c, w, h, _t, a) => {
      c.save(); c.globalCompositeOperation = 'soft-light'; c.globalAlpha = a;
      const g = c.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, '#ff7a3d'); g.addColorStop(0.5, '#ff3d7f'); g.addColorStop(1, '#5b21b6');
      c.fillStyle = g; c.fillRect(0, 0, w, h); c.restore();
    } },
  { id: 'snow', name: 'Neve', category: 'Textura', tags: 'textura neve inverno flocos partículas natal',
    draw: (c, w, h, t, a) => {
      const r = rand(5);
      c.save(); c.globalAlpha = 0.85 * a; c.fillStyle = '#fff';
      for (let i = 0; i < 60; i++) {
        const sp = 30 + r() * 70, x0 = r() * w, y0 = r() * h, s = (1 + r() * 3) * (w / 540);
        const y = (y0 + t * sp * (w / 540)) % h, x = x0 + Math.sin(t + i) * 12 * (w / 540);
        c.beginPath(); c.arc(x, y, s, 0, 7); c.fill();
      }
      c.restore();
    } },
  { id: 'prism', name: 'Prisma', category: 'Glitch', tags: 'glitch prisma arco-íris borda cor aberração',
    draw: (c, w, h, t, a) => {
      c.save(); c.globalCompositeOperation = 'screen';
      const band = w * 0.18;
      const gl = c.createLinearGradient(0, 0, band, 0);
      gl.addColorStop(0, `hsla(${(t * 90) % 360},100%,60%,${0.6 * a})`); gl.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = gl; c.fillRect(0, 0, band, h);
      const gr = c.createLinearGradient(w, 0, w - band, 0);
      gr.addColorStop(0, `hsla(${(t * 90 + 180) % 360},100%,60%,${0.6 * a})`); gr.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = gr; c.fillRect(w - band, 0, band, h);
      c.restore();
    } },
  { id: 'film_frame', name: 'Película', category: 'Moldura', tags: 'moldura película filme 35mm furos analógico',
    draw: (c, w, h, t, a) => {
      c.save(); c.globalAlpha = a;
      const bw = w * 0.07; c.fillStyle = '#0b0b0b';
      c.fillRect(0, 0, bw, h); c.fillRect(w - bw, 0, bw, h);
      c.fillStyle = '#e8e2d0';
      const gap = h / 14, off = (t * 60 * (w / 540)) % gap;
      for (let y = -gap + off; y < h; y += gap) {
        c.fillRect(bw * 0.28, y, bw * 0.44, gap * 0.5);
        c.fillRect(w - bw * 0.72, y, bw * 0.44, gap * 0.5);
      }
      c.restore();
    } },
];

export const overlayById = (id?: string) => OVERLAYS.find((o) => o.id === id);
export const OVERLAY_CATEGORIES = ['Todos', 'Luz', 'Textura', 'Retrô', 'Glitch', 'Moldura'] as const;
