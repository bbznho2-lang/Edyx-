// Abrir o clipe (como no CapCut): a cena inteira em quadros, com o trecho que o corte usa marcado.
// Tocar num quadro faz o corte começar ali (o tempo, os efeitos e a transição do corte ficam iguais);
// assim dá pra fugir de pedaço parado, de outra pessoa entrando ou de corte escondido no meio da cena.
import { useEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import { framesAt } from '../analysis/analyze';
import { fileOf } from '../projects';
import { seekTo } from '../render/engineRef';

const fmt = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

export function ClipViewer() {
  const slotId = useStore((s) => s.selectedSlotId);
  const slot = useStore((s) => s.recipe.slots.find((x) => x.id === s.selectedSlotId));
  const scene = useStore((s) => s.scenes.find((x) => x.id === slot?.sceneId));
  const clip = useStore((s) => s.clips.find((c) => c.id === slot?.clipId));
  const [frames, setFrames] = useState<{ t: number; url: string }[]>([]);
  const [big, setBig] = useState<string>();
  const [busy, setBusy] = useState(false);
  const job = useRef(0);

  // trecho mostrado: a cena toda (ou 6 s em volta do ponto, sem cena)
  const a = scene ? scene.start : Math.max(0, (slot?.clipOffset ?? 0) - 3);
  const b = scene ? scene.end : Math.min(clip?.duration ?? 0, (slot?.clipOffset ?? 0) + 3);
  const need = slot ? (slot.end - slot.start) * (typeof slot.speed === 'number' ? slot.speed : 1) : 0;
  const from = slot?.clipOffset ?? a;

  useEffect(() => {
    if (!clip || b - a < 0.1) return;
    const my = ++job.current;
    const n = Math.max(6, Math.min(30, Math.ceil((b - a) / 0.25)));
    const times = Array.from({ length: n }, (_, i) => a + ((b - a) * (i + 0.5)) / n);
    setFrames([]); setBusy(true);
    void (async () => {
      try {
        const out: { t: number; url: string }[] = [];
        await framesAt(await fileOf(clip.url), times, 200, (t, c) => {
          if (my !== job.current) return;
          out.push({ t, url: c.toDataURL('image/jpeg', 0.7) });
          setFrames([...out]);
        });
      } catch { /* sem quadros: fica só a régua */ }
      if (my === job.current) setBusy(false);
    })();
  }, [clip?.id, a, b]);

  if (!slot || !slotId) return <p className="hint">Toque num clipe da timeline pra abrir a cena dele.</p>;
  if (!clip) return <p className="hint">Este corte não tem vídeo.</p>;

  const startAt = (t: number) => {
    // o trecho cabe na cena: começa no quadro tocado, mas não passa do fim
    const s0 = Math.max(a, Math.min(t, b - need));
    const st = useStore.getState();
    st.commit((r) => ({ ...r, slots: r.slots.map((x) => (x.id === slotId ? { ...x, clipOffset: +s0.toFixed(3), clipEnd: scene ? scene.end : x.clipEnd, aligned: undefined, keys: undefined, manual: true, mismatch: undefined } : x)) }));
    seekTo(slot.start + 0.01);
  };

  return (
    <div className="clip-viewer">
      {big && <img className="cv-big" src={big} alt="" />}
      <p className="hint">
        Cena de <b>{fmt(a)}</b> a <b>{fmt(b)}</b> em {clip.name}. O corte usa {need.toFixed(1)} s a partir de <b>{fmt(from)}</b> (marcado).
        Toque num quadro pra o corte começar nele.
      </p>
      <div className="cv-strip" role="list">
        {frames.map((f) => {
          const used = f.t >= from - 0.01 && f.t <= from + Math.max(need, 0.12);
          return (
            <button key={f.t} role="listitem" className={`cv-frame${used ? ' used' : ''}`} onClick={() => startAt(f.t)}
              onPointerEnter={() => setBig(f.url)} onFocus={() => setBig(f.url)} aria-label={`Começar o corte em ${fmt(f.t)}`}>
              <img src={f.url} alt="" />
              <span>{fmt(f.t)}</span>
            </button>
          );
        })}
        {busy && <span className="hint">Abrindo os quadros…</span>}
      </div>
    </div>
  );
}
