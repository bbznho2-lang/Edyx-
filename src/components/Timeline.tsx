import { useEffect, useRef, useState } from 'react';
import { totalDuration, useStore, uid } from '../store';
import { sourceTime, slotAt } from '../render/engine';
import { overlayById } from '../render/overlays';
import { seekTo } from '../render/engineRef';
import { effectName } from './Panels';
import { splitAt } from './Inspector';
import { placeScene } from '../analysis/analyze';
import { decodeAudio } from '../analysis/audio';
import { IconFx, IconAudio, IconMedia, IconOverlay, IconRedo, IconSplit, IconText, IconTrash, IconUndo } from './Icons';
import { deleteText } from './Panels';
import { lookFor } from '../analysis/match';
import { deleteSlot } from './Inspector';
import type { Recipe } from '../types';
import { soundOf } from '../render/sound';
import { useMobile } from './MobileEditor';

const MIN = 0.15;

export function Timeline() {
  const recipe = useStore((s) => s.recipe);
  const clips = useStore((s) => s.clips);
  const scenes = useStore((s) => s.scenes);
  const selId = useStore((s) => s.selectedSlotId);
  // tocando, o tempo muda a cada quadro: só a rolagem e a agulha andam (as faixas não redesenham). Parado, segue o tempo
  const time = useStore((s) => (s.playing ? -1 : s.time));
  const playhead = useRef<HTMLDivElement>(null);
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
  const selTx = useStore((s) => s.selectedTextId);
  const selLy = useStore((s) => s.selectedLayerId);
  const layers = useStore((s) => s.recipe.layers ?? []);
  const audio = useStore((s) => s.audio);
  const refUrl = useStore((s) => s.reference?.url);
  const audioUrl = audio.kind === 'reference' ? refUrl : audio.kind === 'file' ? audio.url : undefined;
  const dur = totalDuration(recipe);
  // celular: agulha fixa no meio (como o CapCut) e a timeline anda por baixo dela.
  // As sobras dos dois lados deixam chegar em 00:00 e no fim.
  const mobile = useMobile();
  const [half, setHalf] = useState(0);
  const pad = mobile ? half : 0;
  const width = Math.max(dur * pps + (mobile ? 0 : 40), mobile ? 0 : 300);
  const playing = useStore((s) => s.playing);
  const programmatic = useRef(false);

  useEffect(() => {
    if (!scroller.current) return;
    const el = scroller.current;
    const ro = new ResizeObserver(() => setHalf(Math.round(el.clientWidth / 2)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // a timeline acompanha a agulha: no celular sempre (agulha no meio); no computador quando a agulha sai da tela
  useEffect(() => {
    const follow = (t: number, isPlaying: boolean) => {
      const el = scroller.current;
      if (!el) return;
      if (playhead.current) playhead.current.style.left = `${t * pps}px`;
      if (mobile) {
        const target = t * pps;
        if (Math.abs(el.scrollLeft - target) > 1) { programmatic.current = true; el.scrollLeft = target; }
      } else if (isPlaying) {
        const x = t * pps;
        if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - 40) el.scrollLeft = Math.max(0, x - 40);
      }
    };
    const st = useStore.getState();
    follow(st.time, st.playing);
    return useStore.subscribe((s, p) => { if (s.time !== p.time || s.playing !== p.playing) follow(s.time, s.playing); });
  }, [pps, mobile, half]);

  /** Celular: arrastar a timeline com o dedo move a agulha (o tempo é o que está embaixo do meio). */
  function onScroll() {
    const el = scroller.current;
    if (!el || !mobile) return;
    if (programmatic.current) { programmatic.current = false; return; }
    const st = useStore.getState();
    if (st.playing) st.setPlaying(false);
    const t = Math.max(0, Math.min(dur - 0.01, el.scrollLeft / pps));
    if (Math.abs(t - st.time) > 0.005) seekTo(t);
  }

  /**
   * Celular: o dedo arrasta a timeline (com embalo ao soltar), toque rápido seleciona, dois dedos dão zoom.
   * Feito à mão em vez da rolagem do navegador: assim funciona igual em iPhone e Android, por cima dos clipes.
   */
  const touch = useRef<{ pts: Map<number, { x: number; y: number }>; startX: number; startScroll: number; moved: boolean; pinchD: number; pinchPps: number; v: number; lastX: number; lastT: number; hold?: string; holdTimer?: number } | null>(null);
  // segurar um clipe (~0,4 s) e arrastar: troca a cena com o clipe onde soltar (como no CapCut)
  const [liftId, setLiftId] = useState<string>();
  const dropRef = useRef<string>();
  const inertia = useRef(0);
  function onPointerDownCapture(e: React.PointerEvent) {
    if (!mobile) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // aparar um corte ou mover o overlay selecionado: o arraste é deles, não da timeline
    if ((e.target as HTMLElement).closest('.handle, .ov-edge, .ov-item.sel')) return;
    const el = scroller.current!;
    cancelAnimationFrame(inertia.current);
    // 1º dedo de um toque novo: começa do zero (um "soltar" perdido deixava dedo fantasma e a timeline parava de responder)
    if (touch.current && e.isPrimary) { clearTimeout(touch.current.holdTimer); touch.current = null; setLiftId(undefined); setDropId(undefined); }
    if (!touch.current) touch.current = { pts: new Map(), startX: e.clientX, startScroll: el.scrollLeft, moved: false, pinchD: 0, pinchPps: pps, v: 0, lastX: e.clientX, lastT: performance.now() };
    const t = touch.current;
    t.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    // dedo parado em cima de um clipe: vira "levantar o clipe"
    const slotEl = (e.target as HTMLElement).closest('.slot[data-id]') as HTMLElement | null;
    if (t.pts.size === 1 && slotEl) {
      const id = slotEl.dataset.id!;
      t.holdTimer = window.setTimeout(() => {
        if (!touch.current || touch.current.moved) return;
        touch.current.hold = id;
        try { scroller.current!.setPointerCapture(e.pointerId); } catch { /* ok */ }
        try { navigator.vibrate?.(15); } catch { /* ok */ }
        setLiftId(id);
        const st = useStore.getState();
        if (st.playing) st.setPlaying(false);
      }, 420);
    }
    if (t.pts.size === 2) {
      clearTimeout(t.holdTimer);
      const [a, b] = [...t.pts.values()];
      t.pinchD = Math.max(20, Math.abs(a.x - b.x)); t.pinchPps = pps; t.moved = true;
    }
  }
  function onPointerMoveCapture(e: React.PointerEvent) {
    const t = touch.current;
    if (!mobile || !t || !t.pts.has(e.pointerId)) return;
    const el = scroller.current!;
    t.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (t.hold) {
      // levantou o clipe: marca o clipe embaixo do dedo; perto da borda a timeline anda
      const under = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest('.slot[data-id]') as HTMLElement | null;
      const over = under?.dataset.id;
      dropRef.current = over && over !== t.hold ? over : undefined;
      setDropId(dropRef.current);
      const r = el.getBoundingClientRect();
      if (e.clientX < r.left + 40) el.scrollLeft -= 12; else if (e.clientX > r.right - 40) el.scrollLeft += 12;
      return;
    }
    if (t.pts.size >= 2) {
      const [a, b] = [...t.pts.values()];
      const d = Math.max(20, Math.abs(a.x - b.x));
      zoomed.current = true;
      setPps(Math.max(20, Math.min(800, t.pinchPps * (d / t.pinchD))));
      return;
    }
    const dx = e.clientX - t.startX;
    if (!t.moved && Math.abs(dx) < 6) return;
    clearTimeout(t.holdTimer);
    if (!t.moved) { t.moved = true; try { el.setPointerCapture(e.pointerId); } catch { /* ok */ } const st = useStore.getState(); if (st.playing) st.setPlaying(false); }
    el.scrollLeft = t.startScroll - dx;
    const now = performance.now();
    t.v = 0.8 * t.v + 0.2 * ((t.lastX - e.clientX) / Math.max(1, now - t.lastT)); // px por ms
    t.lastX = e.clientX; t.lastT = now;
  }
  function onPointerUpCapture(e: React.PointerEvent) {
    const t = touch.current;
    if (!mobile || !t) return;
    t.pts.delete(e.pointerId);
    if (t.pts.size > 0) return;
    clearTimeout(t.holdTimer);
    if (t.hold) {
      // soltou o clipe levantado: troca com o clipe de baixo (ou nada, se soltou nele mesmo)
      const from = t.hold, to = dropRef.current;
      touch.current = null;
      setLiftId(undefined); setDropId(undefined); dropRef.current = undefined;
      const block = (ev: Event) => { ev.stopPropagation(); ev.preventDefault(); };
      window.addEventListener('click', block, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', block, { capture: true }), 50);
      if (to) swapScenes(from, to);
      return;
    }
    const moved = t.moved;
    let v = t.v;
    touch.current = null;
    if (moved) {
      // arrastou: não vale como toque (não seleciona nada) e segue no embalo
      const block = (ev: Event) => { ev.stopPropagation(); ev.preventDefault(); };
      window.addEventListener('click', block, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', block, { capture: true }), 50);
      const el = scroller.current!;
      let last = performance.now();
      const step = (now: number) => {
        const dt = now - last; last = now;
        el.scrollLeft += v * dt;
        v *= Math.pow(0.94, dt / 16);
        if (Math.abs(v) > 0.02) inertia.current = requestAnimationFrame(step);
      };
      if (Math.abs(v) > 0.1) inertia.current = requestAnimationFrame(step);
    }
  }

  // começa como o CapCut: uns 6 s na tela no celular (clipes e letras legíveis; a agulha fica no meio e a timeline
  // anda), o edit inteiro no computador
  useEffect(() => {
    if (zoomed.current || !dur || !scroller.current) return;
    const w = scroller.current.clientWidth - (mobile ? 24 : 64);
    setPps(Math.max(40, Math.min(400, mobile ? Math.max(w / dur, w / 6) : w / dur)));
  }, [dur]);

  const xToT = (clientX: number) => {
    const r = inner.current!.getBoundingClientRect();
    return (clientX - r.left - pad) / pps;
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
    if (scene) st.commit((r) => ({ ...r, slots: r.slots.map((x) => (x.id === id ? { ...placeScene(x, scene), manual: true, mismatch: undefined, look: x.refFeat && scene.features ? lookFor(x.refFeat, scene.features) : undefined } : x)) }));
    const slot = st.recipe.slots.find((s) => s.id === id);
    if (from && from !== id) swapScenes(from, id);
    if (clip) st.updateSlot(id, { clipId: clip, clipOffset: 0, clipEnd: undefined, sceneId: undefined });
    if (ov && slot) addOverlay(ov, slot.start, slot.end);
    if (fx) st.updateSlot(id, { effect: fx as any });
    st.select(id);
    if (slot) seekTo(slot.start + 0.01);
  }

  /** Arrastar um corte sobre outro troca as cenas entre eles (o tempo e os efeitos de cada corte ficam). */
  function swapScenes(from: string, id: string) {
    const st = useStore.getState();
    st.commit((r) => {
      const a = r.slots.find((s) => s.id === from)!, b = r.slots.find((s) => s.id === id)!;
      if (!a || !b) return r;
      const pick = (x: typeof a) => ({ clipId: x.clipId, clipOffset: x.clipOffset, clipEnd: x.clipEnd, sceneId: x.sceneId, frame: x.frame, win: x.win, look: x.look, anchor: x.anchor, aligned: undefined, keys: undefined, mismatch: undefined, manual: true });
      return { ...r, slots: r.slots.map((s) => s.id === from ? { ...s, ...pick(b) } : s.id === id ? { ...s, ...pick(a) } : s) };
    });
    const target = useStore.getState().recipe.slots.find((s) => s.id === id);
    st.select(id);
    if (target) seekTo(target.start + 0.01);
  }

  function addOverlay(overlayId: string, start: number, end: number) {
    const st = useStore.getState();
    const item = { id: uid(), overlayId, start: Math.max(0, start), end: Math.min(dur, end), opacity: 0.8 };
    if (item.end - item.start < 0.1) return;
    st.commit((r) => ({ ...r, overlays: [...r.overlays, item] }));
    st.selectOverlay(item.id);
  }

  /** Move ou estica um bloco de overlay (como no CapCut). mode: mover, borda esquerda ou borda direita. */
  function dragOverlay(e: React.PointerEvent, id: string, mode: 'move' | 'left' | 'right') { dragItem('overlays', e, id, mode); }
  function dragText(e: React.PointerEvent, id: string, mode: 'move' | 'left' | 'right') { dragItem('texts', e, id, mode); }
  /** Move ou estica um bloco (overlay ou texto) na faixa dele. */
  function dragItem(kind: 'overlays' | 'texts' | 'layers', e: React.PointerEvent, id: string, mode: 'move' | 'left' | 'right') {
    e.stopPropagation();
    e.preventDefault();
    const st = useStore.getState();
    if (kind === 'overlays') st.selectOverlay(id); else if (kind === 'layers') st.selectLayer(id); else st.selectText(id);
    const before = st.recipe;
    const list = (kind === 'overlays' ? before.overlays : kind === 'layers' ? before.layers ?? [] : before.texts ?? []) as { id: string; start: number; end: number }[];
    const it = list.find((o) => o.id === id)!;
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
      useStore.setState({ recipe: { ...before, [kind]: list.map((o) => (o.id === id ? { ...o, start, end } : o)) } });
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
    if (st.selectedTextId) { deleteText(st.selectedTextId); return; }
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
  const cur = slotAt(recipe, Math.max(0, time));
  // no celular só aparecem as faixas que têm alguma coisa (como no CapCut): vídeo e áudio sempre
  const showFx = !mobile || recipe.slots.some((s) => s.effect !== 'none' || s.fx?.length || (s.keys?.length && s.keysOn !== false) || (s.cam?.length && s.camOn === true) || (s.transitionOut && s.transitionOut !== 'cut'));
  const showOv = !mobile || recipe.overlays.length > 0;
  const showTx = !mobile || (recipe.texts?.length ?? 0) > 0;

  return (
    <section className="timeline" aria-label="Timeline">
      <div className="tl-tools">
        <button className="icon-btn" onClick={() => { const t = useStore.getState().time; const c = recipe.slots[slotAt(recipe, t)]; if (c) splitAt(c.id, t); }} aria-label="Dividir na agulha" title="Dividir (S)"><IconSplit size={18} /></button>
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
        <div className="tl-head" style={{ height: "var(--h-video)" }}><IconMedia size={16} /> Vídeo</div>
        {showFx && <div className="tl-head" style={{ height: "var(--h-fx)" }}><IconFx size={16} /> Efeitos</div>}
        {layers.length > 0 && <div className="tl-head" style={{ height: "var(--h-ly)" }}><IconMedia size={16} /> Sobrepos.</div>}
        {showOv && <div className="tl-head" style={{ height: "var(--h-ov)" }}><IconOverlay size={16} /> Overlay</div>}
        {showTx && <div className="tl-head" style={{ height: "var(--h-txt)" }}><IconText size={16} /> Texto</div>}
        {audioUrl && <div className="tl-head" style={{ height: "var(--h-au)" }}><IconAudio size={16} /> Áudio</div>}
      </div>
      <div className="tl-viewport">
      {mobile && <div className="center-head" aria-hidden="true" />}
      <div className={`tl-scroll${mobile ? ' centered' : ''}`} ref={scroller} onScroll={onScroll}
        onPointerDownCapture={onPointerDownCapture} onPointerMoveCapture={onPointerMoveCapture}
        onPointerUpCapture={onPointerUpCapture} onPointerCancelCapture={onPointerUpCapture}>
        <div className="tl-inner" ref={inner} style={{ width: width + pad * 2, paddingLeft: pad, paddingRight: pad, boxSizing: 'border-box' }}>
          <div className="ruler" onPointerDown={mobile ? undefined : scrub}>
            {ticks.map((t) => <span key={t} className="tick" style={{ left: t * pps }}>{Number.isInteger(t) ? `${t}s` : '·'}</span>)}
            {recipe.beats.map((b, k) => <span key={k} className="beat" style={{ left: b * pps }} />)}
          </div>

          <div className="track vid-track" onPointerDown={(e) => { if (!mobile && e.target === e.currentTarget) scrub(e); }}>
            {recipe.slots.map((s, idx) => {
              const clip = clips.find((c) => c.id === s.clipId);
              const slow = clip ? sourceTime(s, clip, 0).slowmo : false;
              return (
                <div key={s.id}
                  data-id={s.id}
                  className={`slot${selId === s.id ? ' sel' : ''}${dropId === s.id ? ' drop-over' : ''}${liftId === s.id ? ' lifted' : ''}${s.mismatch ? ' mismatch' : ''}`}
                  style={{ left: s.start * pps, width: Math.max(6, (s.end - s.start) * pps - 3) }}
                  draggable={!mobile}
                  onDragStart={(e) => { if (resizing.current) { e.preventDefault(); return; } e.dataTransfer.setData('edyx/slot', s.id); }}
                  onDragOver={(e) => { e.preventDefault(); setDropId(s.id); }}
                  onDragLeave={() => setDropId(undefined)}
                  onDrop={(e) => onDrop(e, s.id)}>
                  <button style={{ all: 'unset', position: 'absolute', inset: 0, cursor: 'pointer' }}
                    aria-label={`Corte ${idx + 1}, ${(s.end - s.start).toFixed(2)} segundos`}
                    onClick={() => { useStore.getState().select(s.id); seekTo(s.start + 0.01); }} />
                  {clip ? <div className="film" style={{ backgroundImage: `url(${scenes.find((x) => x.id === s.sceneId)?.thumb ?? clip.thumb})` }} /> : <div className="empty">vazio</div>}
                  <div className="meta">
                    {/* corte estreito: só o aviso (as etiquetas cobriam a imagem toda) */}
                    {s.effect !== 'none' && (s.end - s.start) * pps >= 56 && <span className="tag">{effectName(s.effect)}</span>}
                    {slow && (s.end - s.start) * pps >= 56 && <span className="tag acc">lento</span>}
                    {s.mismatch && (s.end - s.start) * pps >= 56 && <span className="tag warn" title={`Sem cena parecida: ${s.mismatch}`}>!</span>}
                  </div>
                  {/* losangos (keyframes da pessoa): tocar leva a agulha até ele */}
                  {s.kf?.map((k, ki) => (
                    <button key={ki} className={`kf-dia${selId === s.id ? ' on' : ''}`} style={{ left: Math.max(8, Math.min(Math.max(8, (s.end - s.start) * pps - 11), k.t * pps)) }}
                      aria-label={`Losango em ${k.t.toFixed(2)} s do corte ${idx + 1}`}
                      onClick={(e) => { e.stopPropagation(); useStore.getState().select(s.id); seekTo(s.start + k.t); }} />
                  ))}
                  {(!mobile || selId === s.id) && <span className="handle" onPointerDown={(e) => resize(e, idx)} aria-hidden="true" />}
                </div>
              );
            })}
          </div>

          {/* efeitos e transições de cada corte (pilha + keyframes medidos + passagem pro próximo) */}
          {showFx && <div className="track fx-track" onPointerDown={(e) => { if (!mobile && e.target === e.currentTarget) scrub(e); }}>
            {recipe.slots.flatMap((s, idx) => {
              const pick = () => { useStore.getState().select(s.id); seekTo(s.start + 0.01); };
              const items: JSX.Element[] = [];
              const rows = [
                ...(s.effect !== 'none' ? [{ id: 'm', name: effectName(s.effect), a: 0, b: s.end - s.start }] : []),
                ...(s.fx ?? []).map((f) => ({ id: f.id, name: effectName(f.effect), a: f.start, b: f.end })),
                ...(s.keys?.length && s.keysOn !== false ? [{ id: 'k', name: 'medido', a: 0, b: s.end - s.start }] : []),
                ...(s.cam?.length && s.camOn === true && !(s.keys?.length && s.keysOn !== false) ? [{ id: 'k', name: 'câmera', a: 0, b: s.end - s.start }] : []),
              ];
              rows.forEach((r, n) => items.push(
                <button key={`${s.id}-${r.id}`} className={`fx-chip${r.id === 'k' ? ' kf' : ''}`} onClick={() => { pick(); openSheet(r.id === 'k' ? 'adjust' : 'effects'); }}
                  style={{ left: (s.start + r.a) * pps, width: Math.max(8, (r.b - r.a) * pps - 3), top: 2 + (n % 2) * 12 }}
                  aria-label={`Corte ${idx + 1}: ${r.name}`}>{r.name}</button>,
              ));
              if (s.transitionOut && s.transitionOut !== 'cut' && idx < recipe.slots.length - 1) items.push(
                <button key={`${s.id}-tr`} className="tr-mark" onClick={() => { pick(); openSheet('transitions'); }} style={{ left: s.end * pps - 7 }}
                  aria-label={`Transição depois do corte ${idx + 1}: ${s.transitionOut}`} title={`Transição: ${s.transitionOut}`} />,
              );
              return items;
            })}
          </div>}

          {layers.length > 0 && (
            <div className="track ly-track" onPointerDown={(e) => { if (e.target === e.currentTarget) { useStore.getState().selectLayer(undefined); if (!mobile) scrub(e); } }}>
              {layers.map((L) => (
                <div key={L.id} className={`ov-item ly-item${selLy === L.id ? ' sel' : ''}`}
                  style={{ left: L.start * pps, width: Math.max(10, (L.end - L.start) * pps - 2) }}
                  onPointerDown={(e) => { if (mobile && selLy !== L.id) return; dragItem('layers', e, L.id, 'move'); }}
                  onClick={() => { useStore.getState().selectLayer(L.id); if (mobile) seekTo(L.start + 0.01); }}
                  role="button" tabIndex={0} aria-label={`Sobreposição ${L.name}`}
                  onKeyDown={(e) => e.key === 'Enter' && useStore.getState().selectLayer(L.id)}>
                  <span className="ov-edge l" onPointerDown={(e) => { if (mobile && selLy !== L.id) return; dragItem('layers', e, L.id, 'left'); }} />
                  <span className="ov-name">{L.kind === 'image' ? '🖼 ' : '▶ '}{L.name}</span>
                  <span className="ov-edge r" onPointerDown={(e) => { if (mobile && selLy !== L.id) return; dragItem('layers', e, L.id, 'right'); }} />
                </div>
              ))}
            </div>
          )}

          {showOv && <div className={`track ov-track${ovOver ? ' drop-over' : ''}`}
            onPointerDown={(e) => { if (e.target === e.currentTarget) { useStore.getState().selectOverlay(undefined); if (!mobile) scrub(e); } }}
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
                onPointerDown={(e) => { if (mobile && selOv !== o.id) return; dragOverlay(e, o.id, 'move'); }}
                onClick={() => { if (mobile) { useStore.getState().selectOverlay(o.id); seekTo(o.start + 0.01); } }}
                role="button" tabIndex={0} aria-label={`Overlay ${overlayById(o.overlayId)?.name}`}
                onKeyDown={(e) => e.key === 'Enter' && useStore.getState().selectOverlay(o.id)}>
                <span className="ov-edge l" onPointerDown={(e) => { if (mobile && selOv !== o.id) return; dragOverlay(e, o.id, 'left'); }} />
                <span className="ov-name">{overlayById(o.overlayId)?.name}</span>
                <span className="ov-edge r" onPointerDown={(e) => { if (mobile && selOv !== o.id) return; dragOverlay(e, o.id, 'right'); }} />
              </div>
            ))}
          </div>}

          {showTx && <div className="track txt-track"
            onPointerDown={(e) => { if (e.target === e.currentTarget) { useStore.getState().selectText(undefined); if (!mobile) scrub(e); } }}>
            {(recipe.texts ?? []).map((t) => (
              <div key={t.id} className={`ov-item txt-item${selTx === t.id ? ' sel' : ''}${t.review ? ' review' : ''}`}
                style={{ left: t.start * pps, width: Math.max(10, (t.end - t.start) * pps - 2) }}
                onPointerDown={(e) => { if (mobile && selTx !== t.id) return; dragText(e, t.id, 'move'); }}
                onClick={() => { useStore.getState().selectText(t.id); if (mobile) seekTo(t.start + 0.01); }}
                role="button" tabIndex={0} aria-label={`Texto ${t.content}${t.review ? ', conferir' : ''}`}
                onKeyDown={(e) => e.key === 'Enter' && useStore.getState().selectText(t.id)}>
                <span className="ov-edge l" onPointerDown={(e) => { if (mobile && selTx !== t.id) return; dragText(e, t.id, 'left'); }} />
                <span className="ov-name">{t.review ? '! ' : ''}{t.content.replace(/\n/g, ' ')}</span>
                <span className="ov-edge r" onPointerDown={(e) => { if (mobile && selTx !== t.id) return; dragText(e, t.id, 'right'); }} />
              </div>
            ))}
          </div>}

          {audioUrl && (
            <div className="track audio-track" role="button" tabIndex={0} aria-label="Ajustar o áudio (trilha e volume)"
              onClick={() => openSheet('audio')} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSheet('audio'); } }}>
              <Waveform url={audioUrl} pps={pps} dur={dur} beats={recipe.beats} snd={soundOf(recipe)} />
            </div>
          )}

          {!mobile && <div className="playhead" ref={playhead} style={{ left: useStore.getState().time * pps }} />}
        </div>
      </div>
      </div>
      </div>
    </section>
  );
}

/* ---------- forma de onda da música ---------- */
const peaksCache = new Map<string, Promise<Float32Array>>();
/** Picos do áudio a cada 10 ms (decodifica uma vez por arquivo). */
function peaksOf(url: string): Promise<Float32Array> {
  let p = peaksCache.get(url);
  if (!p) {
    p = (async () => {
      const audio = await decodeAudio(url);
      if (!audio) return new Float32Array(0);
      const ch = audio.getChannelData(0), step = Math.round(audio.sampleRate / 100);
      const out = new Float32Array(Math.ceil(ch.length / step));
      for (let i = 0; i < out.length; i++) {
        let m = 0;
        for (let j = i * step, e = Math.min(ch.length, j + step); j < e; j++) { const a = Math.abs(ch[j]); if (a > m) m = a; }
        out[i] = m;
      }
      return out;
    })();
    peaksCache.set(url, p);
    p.catch(() => peaksCache.delete(url));
  }
  return p;
}

function Waveform({ url, pps, dur, beats, snd }: { url: string; pps: number; dur: number; beats: number[]; snd: ReturnType<typeof soundOf> }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [peaks, setPeaks] = useState<Float32Array>();
  useEffect(() => { let on = true; peaksOf(url).then((p) => on && setPeaks(p)).catch(() => {}); return () => { on = false; }; }, [url]);
  const w = Math.max(1, Math.round(dur * pps));
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = Math.min(16000, w * dpr); c.height = 30 * dpr;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, c.width, c.height);
    const css = getComputedStyle(c);
    ctx.fillStyle = css.color;
    if (peaks) {
      const k = c.width / w;
      for (let x = 0; x < c.width; x++) {
        const t0 = (x / k) / pps, t1 = ((x + 1) / k) / pps;
        // a música como ela toca: começo escolhido, velocidade, volume e fades
        const s0 = snd.start + t0 * snd.speed, s1 = snd.start + t1 * snd.speed;
        let m = 0;
        for (let i = Math.floor(s0 * 100), e = Math.max(Math.floor(s0 * 100) + 1, Math.ceil(s1 * 100)); i < e && i < peaks.length; i++) if (peaks[i] > m) m = peaks[i];
        const env = Math.min(1, snd.fadeIn ? t0 / snd.fadeIn : 1, snd.fadeOut ? (dur - t0) / snd.fadeOut : 1);
        const h = Math.max(1, Math.min(1, m * snd.volume * Math.max(0, env)) * c.height * 0.95);
        ctx.fillRect(x, (c.height - h) / 2, 1, h);
      }
    }
    ctx.fillStyle = css.getPropertyValue('--accent') || '#a3ff12';
    for (const b of beats) ctx.fillRect(Math.round(b * pps * (c.width / w)) - dpr, 0, 2 * dpr, 5 * dpr);
  }, [peaks, w, pps, beats, snd.start, snd.speed, snd.volume, snd.fadeIn, snd.fadeOut, dur]);
  return <canvas ref={ref} className="wave" style={{ width: w, height: 30 }} aria-label="Forma de onda da música" />;
}

/** Abre a gaveta de uma ferramenta no editor (efeitos, transições, corte). */
function openSheet(id: string) {
  window.dispatchEvent(new CustomEvent('edyx:open-sheet', { detail: id }));
}
