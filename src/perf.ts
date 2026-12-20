// Medidor de desempenho (liga com localStorage EDYX_PERF = 1, ou ?perf na URL): qps do player, travadas da tela
// (tarefas longas), tempo entre uma mudança no edit e ela aparecer, memória, e a duração da prévia lisa e do export.
// Fica num cantinho da tela e em window.__edyxPerf (pra testes automáticos).
import { useStore } from './store';

export type PerfStats = {
  fps: number; longTasks: number; worstMs: number; commitMs: number; heapMB: number;
  smoothMs: number; exportMs: number;
};
const stats: PerfStats = { fps: 0, longTasks: 0, worstMs: 0, commitMs: 0, heapMB: 0, smoothMs: 0, exportMs: 0 };
/** Marca o fim de um trabalho medido (prévia lisa, export). */
export function perfMark(kind: 'smoothMs' | 'exportMs', ms: number) { stats[kind] = Math.round(ms); }

export function startPerf() {
  let on = false;
  try { on = !!localStorage.getItem('EDYX_PERF') || /[?&]perf\b/.test(location.search); } catch { /* sem localStorage */ }
  (window as any).__edyxPerf = stats;
  if (!on) return;
  const box = document.createElement('div');
  box.setAttribute('aria-hidden', 'true');
  box.style.cssText = 'position:fixed;right:6px;bottom:6px;z-index:9999;font:11px/1.35 monospace;padding:4px 6px;border-radius:6px;'
    + 'background:var(--surface);color:var(--text);border:1px solid var(--border);pointer-events:none;opacity:.9;white-space:pre';
  document.body.appendChild(box);
  // tarefas longas (> 50 ms): janela dos últimos 10 s
  const recent: { at: number; d: number }[] = [];
  try {
    new PerformanceObserver((l) => l.getEntries().forEach((e) => recent.push({ at: e.startTime, d: e.duration })))
      .observe({ entryTypes: ['longtask'] });
  } catch { /* Safari não tem */ }
  // qps: quadros que o navegador entregou no último segundo
  let frames = 0;
  const tick = () => { frames++; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  // mudança no edit → próximo quadro pintado
  useStore.subscribe((s, p) => {
    if (s.recipe === p.recipe) return;
    const t0 = performance.now();
    requestAnimationFrame(() => setTimeout(() => { stats.commitMs = Math.round(performance.now() - t0); }, 0));
  });
  setInterval(() => {
    stats.fps = frames; frames = 0;
    const now = performance.now();
    while (recent.length && now - recent[0].at > 10000) recent.shift();
    stats.longTasks = recent.length;
    stats.worstMs = Math.round(Math.max(0, ...recent.map((r) => r.d)));
    const mem = (performance as any).memory;
    stats.heapMB = mem ? Math.round(mem.usedJSHeapSize / 1e6) : 0;
    box.textContent = `${stats.fps} qps · travadas 10s: ${stats.longTasks} (pior ${stats.worstMs} ms)\n`
      + `mudança→tela ${stats.commitMs} ms · memória ${stats.heapMB || '?'} MB\n`
      + `prévia lisa ${stats.smoothMs ? (stats.smoothMs / 1000).toFixed(1) + ' s' : '—'} · export ${stats.exportMs ? (stats.exportMs / 1000).toFixed(1) + ' s' : '—'}`;
  }, 1000);
}
