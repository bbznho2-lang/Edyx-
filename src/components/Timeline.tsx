import { useEffect, useRef, useState } from 'react';
import { totalDuration, useStore, uid } from '../store';
import { sourceTime, slotAt } from '../render/engine';
import { overlayById } from '../render/overlays';
import { seekTo } from '../render/engineRef';
import { effectName } from './Panels';
import { splitAt } from './Inspector';
import { placeScene } from '../analysis/analyze';
import { IconMedia, IconOverlay, IconRedo, IconSplit, IconText, IconTrash, IconUndo } from './Icons';
import { deleteSlot } from './Inspector';
import type { Recipe } from '../types';

const MIN = 0.15;

export function Timeline() {
  const recipe = useStore((s) => s.recipe);
  const clips = useStore((s) => s.clips);
  const scenes = useStore((s) => s.scenes);
  const selId = useStore((s) => s.selectedSlotId);
  const time = useStore((s) => s.time);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const [pps, setPps] = useState(120); // pixels por segundo
  const zoomed = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);
  const [dropId, setDropId] = useState<string>();
  const inner = useRef<HTMLDivElement>(null);
  const resizing = useRef(false);
  const [ovOver, setOvOver] = useState(false);
  const selOv = useStore((s) => s.selectedOverlayId);
  const dur = totalDuration(recipe);
  const width = Math.max(dur * pps + 40, 300);

  // começa com o edit inteiro cabendo na tela
  useEffect(() => {
    if (zoomed.current || !dur || !scroller.current) return;
    const w = scroller.current.clientWidth - 64;
    setPps(Math.max(40, Math.min(400, w / dur)));
  }, [dur]);

  const xToT = (clientX: number) => {
    const r = inner.current!.getBoundingClientRect();
    return (clientX - r.left) / pps;
  };

  function scrub(e: React.PointerEvent) {
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    seekTo(xToT(e.clientX));
    const move = (ev: PointerEvent) => seekTo(xToT(ev.clientX));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  function resize(e: React.PointerEvent, idx: number) {
    e.stopPropagation();
    resizing.current = true;
    const st = useStore.getState();
    const before = st.recipe;
    const s0 = before.slots[idx];
    const x0 = e.clientX;
    const move = (ev: PointerEvent) => {
      let end = s0.end + (ev.clientX - x0) / pps;
      end = Math.max(s0.start + MIN, end);
      const near = before.beats.find((b) => Math.abs(b - end) * pps < 8);
      if (near !== undefined && near > s0.start + MIN) end = near; // ímã na batida
      const delta = end - s0.end;
      const slots = before.slots.map((s, k) => (k < idx ? s : k === idx ? { ...s, end } : { ...s, start: s.start + delta, end: s.end + delta }));
      useStore.setState({ recipe: { ...before, slots } });
    };
    const up = () => {
      resizing.current = false;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const s = useStore.getState();
      if (s.recipe !== before) useStore.setState({ past: [...s.past, before], future: [] });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  function onDrop(e: React.DragEvent, id: string) {
    e.preventDefault();
    setDropId(undefined);
    const st = useStore.getState();
    const clip = e.dataTransfer.getData('edyx/clip');
    const ov = e.dataTransfer.getData('edyx/overlay');
    const fx = e.dataTransfer.getData('edyx/effect');
    const tr = e.dataTransfer.getData('edyx/transition');
    if (tr) st.updateSlot(id, { transitionOut: tr as any });
    const from = e.dataTransfer.getData('edyx/slot');
    const sceneId = e.dataTransfer.getData('edyx/scene');
    const scene = st.scenes.find((x) => x.id === sceneId);
    if (scene) st.commit((r) => ({ ...r, slots: r.slots.map((x) => (x.id === id ? placeScene(x, scene) : x)) }));
    const slot = st.recipe.slots.find((s) => s.id === id);
    if (from && from !== id) {
      // arrastar um corte sobre outro troca os clipes entre eles
      st.commit((r) => {
        const a = r.slots.find((s) => s.id === from)!, b = r.slots.find((s) => s.id === id)!;
        const pick = (x: typeof a) => ({ clipId: x.clipId, clipOffset: x.clipOffset, clipEnd: x.clipEnd, sceneId: x.sceneId, frame: x.frame });
        return { ...r, slots: r.slots.map((s) => s.id === from ? { ...s, ...pick(b) } : s.id === id ? { ...s, ...pick(a) } : s) };
      });
    }
    if (clip) st.updateSlot(id, { clipId: clip, clipOffset: 0, clipEnd: undefined, sceneId: undefined });
    if (ov && slot) addOverlay(ov, slot.start, slot.end);
    if (fx) st.updateSlot(id, { effect: fx as any });
    st.select(id);
    if (slot) seekTo(slot.start + 0.01);
  }

  function addOverlay(overlayId: string, start: number, end: number) {
    const st = useStore.getState();
    const item = { id: uid(), overlayId, start: Math.max(0, start), end: Math.min(dur, end), opacity: 0.8 };
    if (item.end - item.start < 0.1) return;
    st.commit((r) => ({ ...r, overlays: [...r.overlays, item] }));
    st.selectOverlay(item.id);
  }

  /** Move ou estica um bloco de overlay (como no CapCut). mode: mover, borda esquerda ou borda direita. */
  function dragOverlay(e: React.PointerEvent, id: string, mode: 'move' | 'left' | 'right') {
    e.stopPropagation();
    e.preventDefault();
    const st = useStore.getState();
    st.selectOverlay(id);
    const before = st.recipe;
    const it = before.overlays.find((o) => o.id === id)!;
    const x0 = e.clientX;
    const snap = (t: number) => {
      const marks = [...before.slots.map((s) => s.start), dur, ...before.beats];
      const near = marks.find((m) => Math.abs(m - t) * pps < 7);
      return near ?? t;
    };
    const move = (ev: PointerEvent) => {
      const dt = (ev.clientX - x0) / pps;
      let { start, end } = it;
      if (mode === 'move') {
        const len = it.end - it.start;
        start = Math.max(0, Math.min(dur - len, snap(it.start + dt)));
        end = start + len;
      } else if (mode === 'left') start = Math.max(0, Math.min(it.end - 0.15, snap(it.start + dt)));
      else end = Math.min(dur, Math.max(it.start + 0.15, snap(it.end + dt)));
      useStore.setState({ recipe: { ...before, overlays: before.overlays.map((o) => (o.id === id ? { ...o, start, end } : o)) } });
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

  function deleteSelected() {
    const st = useStore.getState();
    if (st.selectedOverlayId) { const id = st.selectedOverlayId; st.commit((r) => ({ ...r, overlays: r.overlays.filter((o) => o.id !== id) })); st.selectOverlay(undefined); }
    else if (st.selectedSlotId) deleteSlot(st.selectedSlotId);
  }

  function snapAll() {
    useStore.getState().commit((r): Recipe => {
      if (!r.beats.length) return r;
      const bounds = r.slots.map((s) => s.end);
      const snapped = bounds.map((b, k) => {
        if (k === bounds.length - 1) return b;
        const near = r.beats.reduce((a, x) => (Math.abs(x - b) < Math.abs(a - b) ? x : a), r.beats[0]);
        return Math.abs(near - b) < 0.25 ? near : b;
      });
      let start = 0;
      const slots = r.slots.map((s, k) => {
        const end = Math.max(start + MIN, snapped[k]);
        const n = { ...s, start, end };
        start = end;
        return n;
      });
      return { ...r, slots };
    });
  }

  const ticks: number[] = [];
  const step = pps < 60 ? 5 : pps < 140 ? 1 : pps < 400 ? 0.5 : 0.25;
  for (let t = 0; t <= dur + 0.001; t += step) ticks.push(t);
  const cur = slotAt(recipe, time);

  return (
    <section className="timeline" aria-label="Timeline">
      <div className="tl-tools">
        <button className="icon-btn" onClick={() => useStore.getState().undo()} disabled={!canUndo} aria-label="Desfazer" title="Desfazer (Ctrl+Z)"><IconUndo size={18} /></button>
        <button className="icon-btn" onClick={() => useStore.getState().redo()} disabled={!canRedo} aria-label="Refazer" title="Refazer (Ctrl+Shift+Z)"><IconRedo size={18} /></button>
        <span className="sep" />
        <button className="icon-btn" onClick={() => recipe.slots[cur] && splitAt(recipe.slots[cur].id, time)} aria-label="Dividir na agulha" title="Dividir (S)"><IconSplit size={18} /></button>
        <button className="icon-btn" onClick={deleteSelected} aria-label="Apagar selecionado" title="Apagar (Delete)"><IconTrash size={18} /></button>
        <span className="sep" />
        <button className="btn small ghost" onClick={snapAll} disabled={!recipe.beats.length}>Encaixar na batida</button>
        <span className="hint tl-info">{recipe.slots.length} cortes{recipe.bpm ? ` · ${recipe.bpm} BPM` : ''}</span>
        <div className="zoom">
          <button className="icon-btn" onClick={() => { zoomed.current = true; setPps((p) => Math.max(30, p / 1.4)); }} aria-label="Afastar timeline">−</button>
          <input type="range" min={Math.log(30)} max={Math.log(800)} step={0.01} value={Math.log(pps)} aria-label="Zoom da timeline"
            onChange={(e) => { zoomed.current = true; setPps(Math.exp(+e.target.value)); }} />
          <button className="icon-btn" onClick={() => { zoomed.current = true; setPps((p) => Math.min(800, p * 1.4)); }} aria-label="Aproximar timeline">+</button>
        </div>
      </div>
      <div className="tl-body">
      <div className="tl-heads" aria-hidden="true">
        <div style={{ height: 26 }} />
        <div className="tl-head" style={{ height: 84 }}><IconMedia size={16} /> Vídeo</div>
        <div className="tl-head" style={{ height: 40 }}><IconOverlay size={16} /> Overlay</div>
        {recipe.slots.some((s) => s.text?.content) && <div className="tl-head" style={{ height: 32 }}><IconText size={16} /> Texto</div>}
      </div>
      <div className="tl-scroll" ref={scroller}>
        <div className="tl-inner" ref={inner} style={{ width }}>
          <div className="ruler" onPointerDown={scrub}>
            {ticks.map((t) => <span key={t} className="tick" style={{ left: t * pps }}>{Number.isInteger(t) ? `${t}s` : '·'}</span>)}
            {recipe.beats.map((b, k) => <span key={k} className="beat" style={{ left: b * pps }} />)}
          </div>

          <div className="track" onPointerDown={(e) => { if (e.target === e.currentTarget) scrub(e); }}>
            {recipe.slots.map((s, idx) => {
              const clip = clips.find((c) => c.id === s.clipId);
              const slow = clip ? sourceTime(s, clip, 0).slowmo : false;
              return (
                <div key={s.id}
                  className={`slot${selId === s.id ? ' sel' : ''}${dropId === s.id ? ' drop-over' : ''}`}
                  style={{ left: s.start * pps, width: Math.max(6, (s.end - s.start) * pps - 3) }}
                  draggable
                  onDragStart={(e) => { if (resizing.current) { e.preventDefault(); return; } e.dataTransfer.setData('edyx/slot', s.id); }}
                  onDragOver={(e) => { e.preventDefault(); setDropId(s.id); }}
                  onDragLeave={() => setDropId(undefined)}
                  onDrop={(e) => onDrop(e, s.id)}>
                  <button style={{ all: 'unset', position: 'absolute', inset: 0, cursor: 'pointer' }}
                    aria-label={`Corte ${idx + 1}, ${(s.end - s.start).toFixed(2)} segundos`}
                    onClick={() => { useStore.getState().select(s.id); seekTo(s.start + 0.01); }} />
                  {clip ? <div className="film" style={{ backgroundImage: `url(${scenes.find((x) => x.id === s.sceneId)?.thumb ?? clip.thumb})` }} /> : <div className="empty">vazio</div>}
                  <div className="meta">
                    {s.effect !== 'none' && <span className="tag">{effectName(s.effect)}</span>}
                    {slow && <span className="tag acc">lento</span>}
                  </div>
                  <span className="handle" onPointerDown={(e) => resize(e, idx)} aria-hidden="true" />
                </div>
              );
            })}
          </div>

          <div className={`track ov-track${ovOver ? ' drop-over' : ''}`}
            onPointerDown={(e) => { if (e.target === e.currentTarget) { useStore.getState().selectOverlay(undefined); scrub(e); } }}
            onDragOver={(e) => { e.preventDefault(); setOvOver(true); }}
            onDragLeave={() => setOvOver(false)}
            onDrop={(e) => {
              e.preventDefault(); setOvOver(false);
              const ov = e.dataTransfer.getData('edyx/overlay');
              if (!ov) return;
              const t = Math.max(0, xToT(e.clientX));
              addOverlay(ov, t, t + 2);
            }}>
            {recipe.overlays.map((o) => (
              <div key={o.id} className={`ov-item${selOv === o.id ? ' sel' : ''}`}
                style={{ left: o.start * pps, width: Math.max(10, (o.end - o.start) * pps - 2) }}
                onPointerDown={(e) => dragOverlay(e, o.id, 'move')}
                role="button" tabIndex={0} aria-label={`Overlay ${overlayById(o.overlayId)?.name}`}
                onKeyDown={(e) => e.key === 'Enter' && useStore.getState().selectOverlay(o.id)}>
                <span className="ov-edge l" onPointerDown={(e) => dragOverlay(e, o.id, 'left')} />
                <span className="ov-name">{overlayById(o.overlayId)?.name}</span>
                <span className="ov-edge r" onPointerDown={(e) => dragOverlay(e, o.id, 'right')} />
              </div>
            ))}
          </div>

          {recipe.slots.some((s) => s.text?.content) && (
            <>
              <div className="track small">
                {recipe.slots.map((s) => s.text?.content ? (
                  <button key={s.id} className="ov-bar" style={{ left: s.start * pps, width: Math.max(6, (s.end - s.start) * pps - 3) }}
                    onClick={() => { useStore.getState().select(s.id); seekTo(s.start + 0.01); }}>“{s.text.content}”</button>
                ) : null)}
              </div>
            </>
          )}

          <div className="playhead" style={{ left: time * pps }} />
        </div>
      </div>
      </div>
    </section>
  );
}
