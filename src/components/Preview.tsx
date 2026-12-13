import { useEffect, useRef, useState } from 'react';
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
  const compare = useStore((s) => s.compare);
  const refUrl = useStore((s) => s.reference?.url);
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

  const ar = size.w / size.h;
  const cmp = compare !== 'off' && refUrl ? compare : 'off';
  return (
    <section className="stage" aria-label="Preview">
      <div className="stage-head"><span>Player</span><span className="hint">arraste a imagem pra enquadrar</span></div>
      <div className={`cmp ${cmp}`} style={{ ['--ar' as string]: ar }}>
        {cmp === 'side' && (
          <figure key="ref" className="cmp-box"><figcaption>Referência</figcaption><RefVideo url={refUrl!} /></figure>
        )}
        <figure key="out" className="cmp-box out">
          {cmp === 'side' && <figcaption>Edyx</figcaption>}
          <div className="cmp-frame">
            <canvas ref={canvas} width={size.w} height={size.h} style={{ aspectRatio: `${size.w} / ${size.h}` }}
              className={size.w > size.h ? 'wide' : ''} onPointerDown={onPointerDown} />
            {cmp === 'wipe' && <Wipe url={refUrl!} />}
          </div>
        </figure>
      </div>
      <div className="player-bar">
        <span className="time"><b>{fmt(time)}</b> / {fmt(dur)}</span>
        <div className="row" style={{ gap: 6 }}>
          <button className="icon-btn" onClick={() => seekTo(0)} aria-label="Voltar ao início" title="Voltar ao início">⏮</button>
          <button className="play" onClick={() => useStore.getState().setPlaying(!playing)} aria-label={playing ? 'Pausar' : 'Reproduzir'}>
            {playing ? <IconPause /> : <IconPlay />}
          </button>
        </div>
        <div className="pb-right">
        {refUrl && (
          <button className={`btn small cmp-btn${compare !== 'off' ? ' on' : ''}`} onClick={() => useStore.setState({ compare: compare === 'off' ? 'side' : compare === 'side' ? 'wipe' : 'off' })}
            title="Comparar com a referência (toque pra trocar: lado a lado, cortina, desligado)">
            {compare === 'off' ? 'Comparar' : compare === 'side' ? 'Lado a lado' : 'Cortina'}
          </button>
        )}
        <label className="ratio">
          <span className="hint">Proporção</span>
          <select value={recipe.aspect} aria-label="Proporção do quadro"
            onChange={(e) => useStore.getState().commit((r) => ({ ...r, aspect: e.target.value as Aspect }))}>
            {ASPECTS.map((a) => <option key={a.id} value={a.id}>{mobile ? a.id : `${a.id} ${a.name}`}</option>)}
          </select>
        </label>
        </div>
      </div>
    </section>
  );
}

/** Vídeo da referência preso ao relógio do edit (mesmo tempo, tocando ou parado). */
function RefVideo({ url }: { url: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const time = useStore((s) => s.time);
  const playing = useStore((s) => s.playing);
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    if (playing) {
      if (Math.abs(v.currentTime - time) > 0.08) v.currentTime = time;
      if (v.paused) v.play().catch(() => {});
    } else {
      if (!v.paused) v.pause();
      if (Math.abs(v.currentTime - time) > 0.02) v.currentTime = time;
    }
  }, [time, playing]);
  return <video ref={video} src={url} muted playsInline preload="auto" aria-label="Edit de referência" />;
}

/** Cortina: a referência por cima do resultado, cortada na linha que a pessoa arrasta. */
function Wipe({ url }: { url: string }) {
  const [split, setSplit] = useState(50);
  function drag(e: React.PointerEvent<HTMLDivElement>) {
    e.stopPropagation();
    const box = e.currentTarget.parentElement!.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => setSplit(Math.max(0, Math.min(100, ((ev.clientX - box.left) / box.width) * 100)));
    move(e.nativeEvent);
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }
  return (
    <>
      <div className="cmp-over" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}><RefVideo url={url} /></div>
      <div className="cmp-line" style={{ left: `${split}%` }} onPointerDown={drag} role="slider" aria-label="Divisão entre referência e Edyx"
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(split)} tabIndex={0}
        onKeyDown={(e) => { if (e.key === 'ArrowLeft') setSplit((v) => Math.max(0, v - 5)); if (e.key === 'ArrowRight') setSplit((v) => Math.min(100, v + 5)); }} />
      <span className="cmp-tag l">Referência</span><span className="cmp-tag r">Edyx</span>
    </>
  );
}
