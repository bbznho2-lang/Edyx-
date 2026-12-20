// Medida de cada quadro lido (histograma de cor, brilho por bloco, quanto mudou do anterior).
// Sem nada da página: usada na tela (analyze.ts) e no Worker que corta as cenas (scanWorker.ts).
export const BINS = 16;

export function measurePixels(d: Uint8ClampedArray, w: number, h: number, prev: Float32Array | null) {
  const hist = new Float32Array(BINS * 3 + 64);
  let lum = 0;
  const bw = w / 8, bh = h / 8;
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    hist[(d[i] * BINS) >> 8]++;
    hist[BINS + ((d[i + 1] * BINS) >> 8)]++;
    hist[2 * BINS + ((d[i + 2] * BINS) >> 8)]++;
    const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    lum += l;
    const x = p % w, y = (p / w) | 0;
    hist[BINS * 3 + ((y / bh) | 0) * 8 + ((x / bw) | 0)] += l;
  }
  const n = w * h;
  const per = n / 64;
  if (prev) {
    let hd = 0;
    for (let i = 0; i < BINS * 3; i++) hd += Math.abs(hist[i] - prev[i]);
    hd /= n * 3; // 0..2
    let bd = 0;
    for (let i = BINS * 3; i < hist.length; i++) bd += Math.abs(hist[i] - prev[i]) / per;
    bd /= 64 * 255; // 0..1: quanto a imagem mudou de lugar
    return { hist, diff: hd, layout: bd, luma: lum / n / 255 };
  }
  return { hist, diff: 0, layout: 0, luma: lum / n / 255 };
}

/** Cinza 64x36 (pra achar cortes pela forma e o índice dos vídeos). */
export function grayOf(d: Uint8ClampedArray) {
  const gray = new Uint8Array(d.length / 4);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) gray[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
  return gray;
}

/**
 * Quais quadros guardar das cenas: 2 de cada plano (0,4 s e 1,6 s depois do corte), no formato do próprio vídeo.
 * Mesma regra na tela e no Worker. `first` = é o 1º quadro guardado do plano (vai pra tela de espera).
 */
export function sceneKeeper(width: number, height: number) {
  let lastCut = 0;
  let wants = [0.4, 1.6];
  return (t: number, diff: number): { w: number; h: number; first: boolean } | null => {
    if (diff > 0.3 && t - lastCut >= 0.6) { lastCut = t; wants = [t + 0.4, t + 1.6]; }
    const first = wants.length === 2 && t >= wants[0];
    if (wants.length && t >= wants[0]) {
      wants.shift();
      const k = 640 / Math.max(width, height);
      return { w: Math.round(width * k), h: Math.round(height * k), first };
    }
    return null;
  };
}
