// Curvas de velocidade (como no CapCut): a velocidade muda suave ao longo do corte em vez de pular.
// Cada curva é uma lista de pontos de velocidade ao longo do corte (0% → 100%), ligados com transição suave.
// O Edyx normaliza a curva pra média 1, então ela não muda quanto da cena é usado: só como o tempo corre.

export type CurveId = 'none' | 'suave' | 'montagem' | 'heroi' | 'bala' | 'salto' | 'flash_in' | 'flash_out';

export const CURVES: { id: CurveId; name: string; desc: string; points: number[] }[] = [
  { id: 'none', name: 'Normal', desc: 'Velocidade constante', points: [1, 1] },
  { id: 'suave', name: 'Slowed suave', desc: 'Entra normal e desacelera devagar', points: [1.6, 1, 0.45, 0.35, 0.35] },
  { id: 'montagem', name: 'Montagem', desc: 'Rápido, lento no meio, rápido', points: [2, 1.8, 0.35, 0.35, 1.8, 2] },
  { id: 'heroi', name: 'Herói', desc: 'Câmera lenta dramática no meio', points: [1.4, 0.25, 0.2, 0.25, 1.4] },
  { id: 'bala', name: 'Bala', desc: 'Para quase total e volta', points: [1.8, 1.8, 0.12, 0.12, 1.8] },
  { id: 'salto', name: 'Salto', desc: 'Acelera num pulo no meio', points: [0.7, 0.7, 3, 0.7, 0.7] },
  { id: 'flash_in', name: 'Flash in', desc: 'Começa rápido e cai pra lento', points: [3, 2.2, 0.4, 0.35] },
  { id: 'flash_out', name: 'Flash out', desc: 'Começa lento e dispara no fim', points: [0.35, 0.4, 2.2, 3] },
];

type Table = { cum: Float32Array; mult: Float32Array };
const N = 200;
const cache = new Map<CurveId, Table>();

function raw(points: number[], p: number) {
  const x = p * (points.length - 1);
  const i = Math.min(points.length - 2, Math.floor(x));
  const f = x - i;
  const k = (1 - Math.cos(f * Math.PI)) / 2; // liga os pontos com curva suave (sem quina)
  return points[i] * (1 - k) + points[i + 1] * k;
}

function table(id: CurveId): Table {
  const hit = cache.get(id);
  if (hit) return hit;
  const points = CURVES.find((c) => c.id === id)?.points ?? [1, 1];
  const v = new Float32Array(N + 1);
  for (let i = 0; i <= N; i++) v[i] = raw(points, i / N);
  let mean = 0;
  for (let i = 0; i < N; i++) mean += (v[i] + v[i + 1]) / 2;
  mean /= N;
  const cum = new Float32Array(N + 1), mult = new Float32Array(N + 1);
  for (let i = 0; i <= N; i++) {
    mult[i] = v[i] / mean;
    if (i) cum[i] = cum[i - 1] + (v[i - 1] + v[i]) / 2 / mean / N;
  }
  const t = { cum, mult };
  cache.set(id, t);
  return t;
}

/** Para o ponto p (0..1) do corte: quanto do trecho da cena já passou (0..1) e a velocidade relativa naquele instante. */
export function curveAt(id: CurveId, p: number) {
  const t = table(id);
  const x = Math.max(0, Math.min(1, p)) * N;
  const i = Math.min(N - 1, Math.floor(x)), f = x - i;
  return { cum: t.cum[i] * (1 - f) + t.cum[i + 1] * f, mult: t.mult[i] * (1 - f) + t.mult[i + 1] * f };
}

/** Desenho da curva pra mostrar no painel (pontos normalizados). */
export function curvePath(id: CurveId, w: number, h: number) {
  const pts: string[] = [];
  for (let i = 0; i <= 40; i++) {
    const p = i / 40;
    const m = curveAt(id, p).mult;
    const y = h - Math.min(1, Math.log2(m * 4) / 4) * h; // escala log: 0,25x embaixo, 4x em cima
    pts.push(`${(p * w).toFixed(1)},${Math.max(1, Math.min(h - 1, y)).toFixed(1)}`);
  }
  return `M${pts.join(' L')}`;
}
