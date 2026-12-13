import { useEffect, useRef } from 'react';
import { useMobile } from './MobileEditor';
import { totalDuration, useStore } from '../store';
import { Engine, slotAt } from '../render/engine';
import { engineRef, fmt, seekTo } from '../render/engineRef';
import { frameSize, ASPECTS, type Aspect } from '../types';
import { IconPause, IconPlay } from './Icons';

export function Preview() {
  const mobile = useMobile();
  const canvas = useRef<HTMLCanvasElement>(null);
  const recipe = useStore((s) => s.recipe);
  const clips = useStore((s) => s.clips);
  const audio = useStore((s) => s.audio);
  const time = useStore((s) => s.time);
  const playing = useStore((s) => s.playing);
  const previewOverlay = useStore((s) => s.previewOverlay);
  const dur = totalDuration(recipe);
  const size = frameSize(recipe.aspect, 540);

  useEffect(() => {
    const e = new Engine(canvas.current!, () => {
      const st = useStore.getState();
      return { recipe: st.recipe, clips: st.clips, audio: st.audio, referenceUrl: st.reference?.url, previewOverlay: st.previewOverlay };
    });
    e.onTime = (t) => useStore.getState().setTime(t);
    e.onEnd = () => useStore.getState().setPlaying(false);
    engineRef.current = e;
    e.drawStill(useStore.getState().time);
    return () => { e.destroy(); engineRef.current = null; };
  }, []);

  // redesenha quando algo muda com o vídeo parado
  useEffect(() => { if (!playing) engineRef.current?.drawStill(useStore.getState().time); }, [recipe, clips, audio, playing, previewOverlay, size.w, size.h]);

  useEffect(() => {
    const e = engineRef.current;
    if (!e) return;
    if (playing) e.play(useStore.getState().time);
    else e.stop();
  }, [playing]);

  /** Arrastar no preview move a cena dentro do quadro (enquadramento). */
  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const st = useStore.getState();
    // texto selecionado e na tela: arrastar move o texto
    const tx = st.selectedTextId ? st.recipe.texts?.find((x) => x.id === st.selectedTextId) : undefined;
    if (tx && st.time >= tx.start && st.time < tx.end) {
      if (st.playing) st.setPlaying(false);
      const before = st.recipe;
      const rect = e.currentTarget.getBoundingClientRect();
      const x0 = e.clientX, y0 = e.clientY, s0 = tx.style;
      e.currentTarget.setPointerCapture(e.pointerId);
      const cl = (v: number) => Math.max(0.02, Math.min(0.98, v));
      const move = (ev: PointerEvent) => {
        const x = cl(s0.x + (ev.clientX - x0) / rect.width), y = cl(s0.y + (ev.clientY - y0) / rect.height);
        useStore.setState({ recipe: { ...before, texts: (before.texts ?? []).map((t) => (t.id === tx.id ? { ...t, style: { ...t.style, x, y } } : t)) } });
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        const s = useStore.getState();
        if (s.recipe !== before) useStore.setState({ past: [...s.past, before], future: [] });
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      return;
    }
    const slot = st.recipe.slots[slotAt(st.recipe, st.time)];
    if (!slot?.clipId) return;
    if (st.playing) st.setPlaying(false);
    st.select(slot.id);
    const before = st.recipe;
    const f0 = slot.frame ?? { x: 0, y: 0, zoom: 1 };
    const rect = e.currentTarget.getBoundingClientRect();
    const x0 = e.clientX, y0 = e.clientY;
    e.currentTarget.setPointerCapture(e.pointerId);
    const clamp = (v: number) => Math.max(-1, Math.min(1, v));
    const move = (ev: PointerEvent) => {
      const fx = clamp(f0.x - ((ev.clientX - x0) / rect.width) * 2.2);
      const fy = clamp(f0.y - ((ev.clientY - y0) / rect.height) * 2.2);
      useStore.setState({ recipe: { ...before, slots: before.slots.map((s) => (s.id === slot.id ? { ...s, frame: { ...f0, x: fx, y: fy } } : s)) } });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const s = useStore.getState();
      if (s.recipe !== before) useStore.setState({ past: [...s.past, before], future: [] });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  return (
    <section className="stage" aria-label="Preview">
      <div className="stage-head"><span>Player</span><span className="hint">arraste a imagem pra enquadrar</span></div>
      <canvas ref={canvas} width={size.w} height={size.h} style={{ aspectRatio: `${size.w} / ${size.h}` }}
        className={size.w > size.h ? 'wide' : ''} onPointerDown={onPointerDown} />
      <div className="player-bar">
        <span className="time"><b>{fmt(time)}</b> / {fmt(dur)}</span>
        <div className="row" style={{ gap: 6 }}>
          <button className="icon-btn" onClick={() => seekTo(0)} aria-label="Voltar ao início" title="Voltar ao início">⏮</button>
          <button className="play" onClick={() => useStore.getState().setPlaying(!playing)} aria-label={playing ? 'Pausar' : 'Reproduzir'}>
            {playing ? <IconPause /> : <IconPlay />}
          </button>
        </div>
        <label className="ratio">
          <span className="hint">Proporção</span>
          <select value={recipe.aspect} aria-label="Proporção do quadro"
            onChange={(e) => useStore.getState().commit((r) => ({ ...r, aspect: e.target.value as Aspect }))}>
            {ASPECTS.map((a) => <option key={a.id} value={a.id}>{mobile ? a.id : `${a.id} ${a.name}`}</option>)}
          </select>
        </label>
      </div>
    </section>
  );
}
