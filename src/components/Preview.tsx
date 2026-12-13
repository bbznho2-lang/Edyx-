import { useEffect, useRef } from 'react';
import { totalDuration, useStore } from '../store';
import { Engine } from '../render/engine';
import { engineRef, fmt, seekTo } from '../render/engineRef';
import { IconPause, IconPlay } from './Icons';

export function Preview() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const recipe = useStore((s) => s.recipe);
  const clips = useStore((s) => s.clips);
  const audio = useStore((s) => s.audio);
  const time = useStore((s) => s.time);
  const previewOverlay = useStore((s) => s.previewOverlay);
  const playing = useStore((s) => s.playing);
  const dur = totalDuration(recipe);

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
  useEffect(() => { if (!playing) engineRef.current?.drawStill(useStore.getState().time); }, [recipe, clips, audio, playing, previewOverlay]);

  useEffect(() => {
    const e = engineRef.current;
    if (!e) return;
    if (playing) e.play(useStore.getState().time);
    else e.stop();
  }, [playing]);

  return (
    <section className="stage" aria-label="Preview">
      <div className="stage-head"><span>Player</span><span className="hint">9:16 · {recipe.slots.length} cortes</span></div>
      <canvas ref={canvas} width={540} height={960} />
      <div className="transport">
        <span>{fmt(time)}</span>
        <button className="play" onClick={() => useStore.getState().setPlaying(!playing)} aria-label={playing ? 'Pausar' : 'Reproduzir'}>
          {playing ? <IconPause /> : <IconPlay />}
        </button>
        <span>{fmt(dur)}</span>
        <button className="btn small ghost" onClick={() => seekTo(0)}>Voltar ao início</button>
      </div>
    </section>
  );
}
