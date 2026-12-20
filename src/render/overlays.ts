import { mkCanvas } from './canvas';
// Overlays desenhados por código: sem arquivo, sem licença, leves e escaláveis.
// Cada overlay recebe o contexto, o tamanho, o tempo (s) e a força (0..1).

export type OverlayDef = {
  id: string;
  name: string;
  category: 'Luz' | 'Partículas' | 'Movimento' | 'Textura' | 'Retrô' | 'Glitch' | 'Moldura';
  tags: string;
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number, t: number, a: number) => void;
};

const rand = (seed: number) => {
  let s = Math.floor(seed) * 9301 + 49297;
  return () => ((s = (s * 9301 + 49297) % 233280) / 233280);
};

let noiseCanvas: HTMLCanvasElement | null = null;
function noise(t: number) {
  if (!noiseCanvas) { noiseCanvas = mkCanvas(); noiseCanvas.width = 160; noiseCanvas.height = 284; }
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
  { id: 'snow', name: 'Neve', category: 'Partículas', tags: 'textura neve inverno flocos partículas natal',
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
  // ---- estilo After Effects ----
  { id: 'light_sweep', name: 'Brilho que passa', category: 'Luz', tags: 'luz brilho reflexo passando faixa shine sweep',
    draw: (c, w, h, t, a) => {
      const cyc = (t % 2.2) / 2.2; // passa a cada 2,2 s
      const x = -w * 0.6 + cyc * w * 2.2;
      c.save(); c.globalCompositeOperation = 'screen'; c.globalAlpha = a;
      c.translate(x, h / 2); c.rotate(-0.35);
      const g = c.createLinearGradient(-w * 0.18, 0, w * 0.18, 0);
      g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.5, 'rgba(255,255,255,0.55)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g; c.fillRect(-w * 0.18, -h, w * 0.36, h * 2);
      c.restore();
    } },
  { id: 'god_rays', name: 'Raios de luz', category: 'Luz', tags: 'luz raios sol feixe god rays céu divino',
    draw: (c, w, h, t, a) => {
      const ox = w * 0.15, oy = -h * 0.05, L = Math.hypot(w, h) * 1.2;
      c.save(); c.globalCompositeOperation = 'screen';
      for (let i = 0; i < 9; i++) {
        const ang = 0.35 + i * 0.11 + Math.sin(t * 0.4 + i) * 0.025, spread = 0.025 + (i % 3) * 0.012;
        const g = c.createLinearGradient(ox, oy, ox + Math.cos(ang) * L, oy + Math.sin(ang) * L);
        g.addColorStop(0, `rgba(255,240,210,${0.32 * a * (0.6 + 0.4 * Math.sin(t * 1.3 + i * 2))})`); g.addColorStop(1, 'rgba(255,240,210,0)');
        c.fillStyle = g; c.beginPath(); c.moveTo(ox, oy);
        c.lineTo(ox + Math.cos(ang - spread) * L, oy + Math.sin(ang - spread) * L);
        c.lineTo(ox + Math.cos(ang + spread) * L, oy + Math.sin(ang + spread) * L); c.closePath(); c.fill();
      }
      c.restore();
    } },
  { id: 'flicker', name: 'Luz piscando', category: 'Luz', tags: 'luz piscar flicker lâmpada falha terror exposição',
    draw: (c, w, h, t, a) => {
      const r = rand(Math.floor(t * 18));
      const v = r();
      c.save();
      if (v > 0.82) { c.globalCompositeOperation = 'screen'; c.globalAlpha = 0.35 * a; c.fillStyle = '#fff'; }
      else if (v < 0.12) { c.globalAlpha = 0.45 * a; c.fillStyle = '#000'; }
      else { c.restore(); return; }
      c.fillRect(0, 0, w, h); c.restore();
    } },
  { id: 'camera_flash', name: 'Flash de câmera', category: 'Luz', tags: 'luz flash câmera paparazzi foto fama clique',
    draw: (c, w, h, t, a) => {
      c.save(); c.globalCompositeOperation = 'screen';
      for (let i = 0; i < 3; i++) {
        const slot = Math.floor(t * 1.7 + i * 0.37), r = rand(slot * 7 + i);
        const ph = ((t * 1.7 + i * 0.37) % 1);
        if (r() > 0.55 || ph > 0.18) continue;
        const x = r() * w, y = r() * h * 0.8, k = 1 - ph / 0.18;
        const g = c.createRadialGradient(x, y, 0, x, y, w * 0.55);
        g.addColorStop(0, `rgba(255,255,255,${0.95 * a * k})`); g.addColorStop(0.3, `rgba(220,235,255,${0.35 * a * k})`); g.addColorStop(1, 'rgba(0,0,0,0)');
        c.fillStyle = g; c.fillRect(0, 0, w, h);
      }
      c.restore();
    } },
  { id: 'lightning', name: 'Relâmpago', category: 'Luz', tags: 'luz raio relâmpago tempestade energia trovão',
    draw: (c, w, h, t, a) => {
      const cyc = t % 2.6, slot = Math.floor(t / 2.6);
      if (cyc > 0.25) return;
      const k = cyc < 0.06 || (cyc > 0.12 && cyc < 0.17) ? 1 : 0.35;
      const r = rand(slot * 13 + 3);
      c.save(); c.globalCompositeOperation = 'screen';
      c.globalAlpha = 0.28 * a * k; c.fillStyle = '#cfe0ff'; c.fillRect(0, 0, w, h);
      c.globalAlpha = a * k; c.strokeStyle = '#eef4ff'; c.lineWidth = 3 * (w / 540); c.shadowColor = '#9cc0ff'; c.shadowBlur = 18 * (w / 540);
      let x = w * (0.25 + r() * 0.5), y = 0;
      c.beginPath(); c.moveTo(x, y);
      while (y < h * 0.75) { x += (r() - 0.5) * w * 0.12; y += h * (0.04 + r() * 0.05); c.lineTo(x, y); }
      c.stroke(); c.restore();
    } },
  { id: 'embers', name: 'Brasas', category: 'Partículas', tags: 'partículas brasa fogo faísca laranja quente cinzas',
    draw: (c, w, h, t, a) => {
      const r = rand(21), u = w / 540;
      c.save(); c.globalCompositeOperation = 'screen';
      for (let i = 0; i < 45; i++) {
        const sp = 40 + r() * 90, x0 = r() * w, y0 = r() * h, s = (1 + r() * 2.5) * u, ph = r() * 6.28;
        const y = h - ((h - y0 + t * sp * u) % (h * 1.1)), x = x0 + Math.sin(t * 1.5 + ph) * 18 * u;
        c.globalAlpha = a * (0.5 + 0.5 * Math.sin(t * 6 + ph));
        c.fillStyle = i % 3 ? '#ff8a2a' : '#ffd27a'; c.shadowColor = '#ff6a00'; c.shadowBlur = 8 * u;
        c.beginPath(); c.arc(x, y, s, 0, 7); c.fill();
      }
      c.restore();
    } },
  { id: 'dust_light', name: 'Poeira na luz', category: 'Partículas', tags: 'partículas poeira flutuando luz sonho dreamy brilho',
    draw: (c, w, h, t, a) => {
      const r = rand(33), u = w / 540;
      c.save(); c.globalCompositeOperation = 'screen';
      for (let i = 0; i < 55; i++) {
        const x = (r() * w + Math.sin(t * 0.3 + i) * 30 * u + t * 6 * u) % w, y = (r() * h + Math.cos(t * 0.25 + i * 1.3) * 25 * u) % h;
        const s = (0.8 + r() * 2.2) * u;
        c.globalAlpha = a * (0.3 + 0.5 * Math.abs(Math.sin(t * 0.9 + i)));
        c.fillStyle = '#fff6e0'; c.beginPath(); c.arc(x, y, s, 0, 7); c.fill();
      }
      c.restore();
    } },
  { id: 'rain', name: 'Chuva', category: 'Partículas', tags: 'partículas chuva gotas triste noite tempestade',
    draw: (c, w, h, t, a) => {
      const r = rand(8), u = w / 540;
      c.save(); c.strokeStyle = 'rgba(210,225,255,0.55)'; c.lineWidth = 1.2 * u; c.globalAlpha = a;
      c.beginPath();
      for (let i = 0; i < 90; i++) {
        const sp = 700 + r() * 500, x0 = r() * w * 1.2, y0 = r() * h, len = (14 + r() * 22) * u;
        const y = (y0 + t * sp * u) % (h + len), x = x0 - (y / h) * w * 0.12;
        c.moveTo(x, y - len); c.lineTo(x - len * 0.12, y);
      }
      c.stroke(); c.restore();
    } },
  { id: 'hearts', name: 'Corações', category: 'Partículas', tags: 'partículas coração amor romance casal ship',
    draw: (c, w, h, t, a) => {
      const r = rand(44), u = w / 540;
      c.save();
      for (let i = 0; i < 16; i++) {
        const sp = 30 + r() * 50, x0 = r() * w, y0 = r() * h, s = (8 + r() * 14) * u, ph = r() * 6.28;
        const y = h - ((h - y0 + t * sp * u) % (h * 1.15)), x = x0 + Math.sin(t + ph) * 20 * u;
        c.globalAlpha = a * 0.75; c.fillStyle = i % 2 ? '#ff4d7d' : '#ff9ab5';
        c.beginPath(); c.moveTo(x, y + s * 0.3);
        c.bezierCurveTo(x - s, y - s * 0.4, x - s * 0.5, y - s, x, y - s * 0.45);
        c.bezierCurveTo(x + s * 0.5, y - s, x + s, y - s * 0.4, x, y + s * 0.3); c.fill();
      }
      c.restore();
    } },
  { id: 'speed_lines', name: 'Linhas de velocidade', category: 'Movimento', tags: 'movimento velocidade linhas anime impacto foco zoom',
    draw: (c, w, h, t, a) => {
      const r = rand(Math.floor(t * 14)), cx = w / 2, cy = h / 2, R = Math.hypot(w, h) / 2;
      c.save(); c.globalAlpha = 0.6 * a; c.fillStyle = '#fff';
      for (let i = 0; i < 70; i++) {
        const ang = r() * Math.PI * 2, inner = R * (0.45 + r() * 0.25), sp = 0.004 + r() * 0.01;
        c.beginPath();
        c.moveTo(cx + Math.cos(ang - sp) * R * 1.1, cy + Math.sin(ang - sp) * R * 1.1);
        c.lineTo(cx + Math.cos(ang) * inner, cy + Math.sin(ang) * inner);
        c.lineTo(cx + Math.cos(ang + sp) * R * 1.1, cy + Math.sin(ang + sp) * R * 1.1); c.fill();
      }
      c.restore();
    } },
  { id: 'wind_streaks', name: 'Rastros de vento', category: 'Movimento', tags: 'movimento vento rastro velocidade passando lateral',
    draw: (c, w, h, t, a) => {
      const r = rand(17), u = w / 540;
      c.save(); c.globalCompositeOperation = 'screen';
      for (let i = 0; i < 14; i++) {
        const sp = 900 + r() * 900, y = r() * h, len = (80 + r() * 160) * u, off = r() * w * 3;
        const x = ((t * sp * u + off) % (w * 3)) - w;
        const g = c.createLinearGradient(x - len, 0, x, 0);
        g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(1, `rgba(255,255,255,${0.5 * a})`);
        c.fillStyle = g; c.fillRect(x - len, y, len, 2 * u);
      }
      c.restore();
    } },
  { id: 'fog', name: 'Névoa', category: 'Textura', tags: 'textura névoa fumaça neblina mistério sonho',
    draw: (c, w, h, t, a) => {
      const r = rand(61);
      c.save(); c.globalCompositeOperation = 'screen';
      for (let i = 0; i < 7; i++) {
        const x = ((r() * w + t * (12 + r() * 20) * (w / 540)) % (w * 1.6)) - w * 0.3, y = h * (0.35 + r() * 0.7), rad = w * (0.35 + r() * 0.35);
        const g = c.createRadialGradient(x, y, 0, x, y, rad);
        g.addColorStop(0, `rgba(220,225,235,${0.22 * a})`); g.addColorStop(1, 'rgba(220,225,235,0)');
        c.fillStyle = g; c.fillRect(0, 0, w, h);
      }
      c.restore();
    } },
  { id: 'halftone', name: 'Retícula', category: 'Textura', tags: 'textura pontos retícula quadrinho pop art halftone',
    draw: (c, w, h, _t, a) => {
      const step = 9 * (w / 540);
      c.save(); c.globalCompositeOperation = 'multiply'; c.globalAlpha = 0.35 * a; c.fillStyle = '#000';
      for (let y = 0; y < h; y += step) for (let x = (y / step) % 2 ? step / 2 : 0; x < w; x += step) {
        c.beginPath(); c.arc(x, y, step * 0.22, 0, 7); c.fill();
      }
      c.restore();
    } },
  { id: 'tv_static', name: 'Chiado de TV', category: 'Retrô', tags: 'retrô chiado estática tv ruído sem sinal',
    draw: (c, w, h, t, a) => {
      c.save(); c.globalCompositeOperation = 'overlay'; c.globalAlpha = 0.3 * a;
      c.imageSmoothingEnabled = false; c.drawImage(noise(t * 2), 0, 0, w, h);
      c.restore();
    } },
  { id: 'digital_tear', name: 'Rasgo digital', category: 'Glitch', tags: 'glitch rasgo distorção imagem deslocada tremido digital',
    draw: (c, w, h, t, a) => {
      const r = rand(Math.floor(t * 12));
      if (r() > 0.55) return;
      const src = c.canvas;
      for (let i = 0; i < 4; i++) {
        const y = r() * h, hh = (4 + r() * 28) * (w / 540), dx = (r() - 0.5) * 50 * (w / 540) * a;
        c.drawImage(src, 0, y, w, hh, dx, y, w, hh);
      }
    } },
  { id: 'neon_border', name: 'Borda neon', category: 'Moldura', tags: 'moldura neon borda brilho contorno cor',
    draw: (c, w, h, t, a) => {
      const u = w / 540, m = 14 * u;
      c.save(); c.globalAlpha = a * (0.75 + 0.25 * Math.sin(t * 4));
      c.strokeStyle = `hsl(${(t * 40) % 360},100%,62%)`; c.lineWidth = 4 * u; c.shadowColor = c.strokeStyle as string; c.shadowBlur = 22 * u;
      c.strokeRect(m, m, w - 2 * m, h - 2 * m); c.restore();
    } },

];

export const overlayById = (id?: string) => OVERLAYS.find((o) => o.id === id);
export const OVERLAY_CATEGORIES = ['Todos', 'Luz', 'Partículas', 'Movimento', 'Textura', 'Retrô', 'Glitch', 'Moldura'] as const;
