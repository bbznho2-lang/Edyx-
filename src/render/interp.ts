// Câmera lenta lisa (como o "fluxo óptico" do CapCut ou o minterpolate do ffmpeg): entre dois quadros do vídeo,
// calcula pra onde cada pedaço da imagem andou e desenha os quadros do meio movendo a imagem, em vez de repetir
// o quadro ou só misturar um no outro (que dá rastro). O movimento é medido em miniatura (rápido, em JS) e a
// imagem é montada na placa de vídeo (WebGL2).

const FW = 192;        // lado maior da miniatura onde o movimento é medido
const BS = 8;          // tamanho do bloco
const ENC = 4;         // pixels de movimento ×4 guardados num byte (±32 px na miniatura)

type Gray = { w: number; h: number; px: Float32Array };

function grayOf(src: CanvasImageSource, sw: number, sh: number, w: number, h: number, ctx: CanvasRenderingContext2D): Gray {
  ctx.canvas.width = w; ctx.canvas.height = h;
  ctx.drawImage(src, 0, 0, sw, sh, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const px = new Float32Array(w * h);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) px[j] = 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
  return { w, h, px };
}
function half(g: Gray): Gray {
  const w = g.w >> 1, h = g.h >> 1, px = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = 2 * y * g.w + 2 * x;
    px[y * w + x] = (g.px[i] + g.px[i + 1] + g.px[i + g.w] + g.px[i + g.w + 1]) / 4;
  }
  return { w, h, px };
}

/** Diferença entre um bloco de A e o mesmo bloco de B deslocado (dx, dy). */
function sad(a: Gray, b: Gray, bx: number, by: number, bs: number, dx: number, dy: number) {
  let s = 0;
  for (let y = by; y < by + bs; y++) {
    const yb = Math.min(b.h - 1, Math.max(0, y + dy));
    for (let x = bx; x < bx + bs; x++) {
      const xb = Math.min(b.w - 1, Math.max(0, x + dx));
      s += Math.abs(a.px[y * a.w + x] - b.px[yb * b.w + xb]);
    }
  }
  return s;
}

/**
 * Movimento de A pra B por bloco (em pixels da miniatura), procurando primeiro na metade do tamanho (pega
 * movimento grande) e refinando no tamanho cheio. Prefere "parado" quando empata (sem tremedeira no fundo).
 */
function blockFlow(a: Gray, b: Gray) {
  const a1 = half(a), b1 = half(b);
  const nx = Math.floor(a.w / BS), ny = Math.floor(a.h / BS);
  const fx = new Float32Array(nx * ny), fy = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    // nível grosso: blocos de 4 px na metade do tamanho, busca ±7 (= ±14 no cheio)
    const cx = i * (BS / 2), cy = j * (BS / 2);
    let best = sad(a1, b1, cx, cy, BS / 2, 0, 0) * 0.92, bx = 0, by = 0;
    for (let dy = -7; dy <= 7; dy++) for (let dx = -7; dx <= 7; dx++) {
      if (!dx && !dy) continue;
      const c = sad(a1, b1, cx, cy, BS / 2, dx, dy) + (Math.abs(dx) + Math.abs(dy)) * 2;
      if (c < best) { best = c; bx = dx; by = dy; }
    }
    // nível cheio: refina ±2 em volta
    let rx = bx * 2, ry = by * 2;
    let best2 = sad(a, b, i * BS, j * BS, BS, rx, ry);
    const r0x = rx, r0y = ry;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      if (!dx && !dy) continue;
      const c = sad(a, b, i * BS, j * BS, BS, r0x + dx, r0y + dy);
      if (c < best2) { best2 = c; rx = r0x + dx; ry = r0y + dy; }
    }
    fx[j * nx + i] = rx; fy[j * nx + i] = ry;
  }
  // mediana 3×3: tira vetores soltos (erros de busca) sem borrar bordas de movimento
  const mx = new Float32Array(fx.length), my = new Float32Array(fy.length);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const xs: number[] = [], ys: number[] = [];
    for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) {
      const ii = Math.min(nx - 1, Math.max(0, i + u)), jj = Math.min(ny - 1, Math.max(0, j + v));
      xs.push(fx[jj * nx + ii]); ys.push(fy[jj * nx + ii]);
    }
    xs.sort((p, q) => p - q); ys.sort((p, q) => p - q);
    mx[j * nx + i] = xs[4]; my[j * nx + i] = ys[4];
  }
  return { nx, ny, fx: mx, fy: my };
}

const VS = `#version 300 es
in vec2 p; out vec2 uv;
void main() { uv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5); gl_Position = vec4(p, 0.0, 1.0); }`;
const FS = `#version 300 es
precision highp float;
uniform sampler2D A; uniform sampler2D B; uniform sampler2D F;
uniform float ph; uniform vec2 toUv;
in vec2 uv; out vec4 o;
void main() {
  vec2 f = (texture(F, uv).rg * 255.0 - 128.0) / ${ENC.toFixed(1)} * toUv;
  vec4 ca = texture(A, uv - ph * f);
  vec4 cb = texture(B, uv + (1.0 - ph) * f);
  o = mix(ca, cb, ph);
}`;

export class Interp {
  readonly canvas = document.createElement('canvas');
  private gl: WebGL2RenderingContext;
  private prog: WebGLProgram;
  private tex: WebGLTexture[];
  private uPh: WebGLUniformLocation;
  private uToUv: WebGLUniformLocation;
  private small = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  private pairKey = '';

  constructor() {
    const gl = this.canvas.getContext('webgl2', { preserveDrawingBuffer: true, premultipliedAlpha: false, antialias: false });
    if (!gl) throw new Error('sem WebGL2');
    this.gl = gl;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('link');
    this.prog = prog;
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.tex = [0, 1, 2].map((i) => {
      const t = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.uniform1i(gl.getUniformLocation(prog, ['A', 'B', 'F'][i]), i);
      return t;
    });
    this.uPh = gl.getUniformLocation(prog, 'ph')!;
    this.uToUv = gl.getUniformLocation(prog, 'toUv')!;
  }

  /**
   * Quadro intermediário entre `a` (tempo ta) e `b` (tempo tb) na fração `ph` (0 = a, 1 = b).
   * O movimento só é calculado de novo quando chega um par de quadros novo.
   */
  frame(a: HTMLCanvasElement | OffscreenCanvas, b: HTMLCanvasElement | OffscreenCanvas, ta: number, tb: number, ph: number): HTMLCanvasElement {
    const gl = this.gl;
    const key = `${ta}|${tb}|${a.width}x${a.height}`;
    if (key !== this.pairKey) {
      this.pairKey = key;
      const W = a.width, H = a.height;
      if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; }
      const k = FW / Math.max(W, H);
      const w = Math.max(BS * 2, Math.round((W * k) / BS) * BS), h = Math.max(BS * 2, Math.round((H * k) / BS) * BS);
      const ga = grayOf(a, W, H, w, h, this.small), gb = grayOf(b, b.width, b.height, w, h, this.small);
      const f = blockFlow(ga, gb);
      const enc = new Uint8Array(f.nx * f.ny * 4);
      for (let i = 0; i < f.fx.length; i++) {
        enc[i * 4] = Math.max(0, Math.min(255, Math.round(f.fx[i] * ENC + 128)));
        enc[i * 4 + 1] = Math.max(0, Math.min(255, Math.round(f.fy[i] * ENC + 128)));
        enc[i * 4 + 3] = 255;
      }
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex[0]);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, a as TexImageSource);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.tex[1]);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, b as TexImageSource);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.tex[2]);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, f.nx, f.ny, 0, gl.RGBA, gl.UNSIGNED_BYTE, enc);
      gl.uniform2f(this.uToUv, 1 / w, 1 / h);
    }
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.uniform1f(this.uPh, ph);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return this.canvas;
  }
}
