import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore, uid, totalDuration, live, liveEnd } from '../store';
import { lyricPhrases, placeLyrics } from '../lyricsOverlay';
import { fixLyricsByEar, hearWords, lyricsFromWords, phrasesOf } from '../analysis/hearLyrics';
import { textsToBlackProject } from '../projects';
import { detectScenes, placeScene, readClip } from '../analysis/analyze';
import { distribute, lookFor } from '../analysis/match';
import { OVERLAYS, OVERLAY_CATEGORIES } from '../render/overlays';
import { slotAt } from '../render/engine';
import { keepFile } from '../projects';
import { seekTo } from '../render/engineRef';
import { DEFAULT_TEXT_STYLE, FONTS, type ColorGrade, type EffectId, type SoundFx, type TextAnim, type TextItem, type TextStyle, type TransitionId } from '../types';
import { BriefBox } from './Brief';
import { CharacterBox, openSceneFaces } from './Character';
import { IconCheck, IconClose, IconMagic, IconSearch, IconTrash, IconUpload } from './Icons';
import { lyricGroup, lyricPhrase } from '../lyrics';

export { EFFECTS, TRANSITIONS } from '../render/fx';
import { EFFECTS, TRANSITIONS } from '../render/fx';

export const GRADES: { id: ColorGrade; name: string }[] = [
  { id: 'none', name: 'Original' },
  { id: 'teal_orange', name: 'Cinema' },
  { id: 'bw', name: 'P&B' },
  { id: 'vintage', name: 'Vintage' },
  { id: 'high_contrast', name: 'Contraste' },
];
export const effectName = (id: EffectId) => EFFECTS.find((e) => e.id === id)?.name ?? id;

function Head({ title, children }: { title: string; children?: React.ReactNode }) {
  return <div className="panel-head"><h2>{title}</h2>{children}</div>;
}

/* ---------------- Cenas ---------------- */
export function ScenesPanel() {
  const scenes = useStore((s) => s.scenes);
  const clips = useStore((s) => s.clips);
  const slots = useStore((s) => s.recipe.slots);
  const sel = useStore((s) => s.selectedSlotId);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState('');
  const [placed, setPlaced] = useState('');
  useEffect(() => { if (!placed) return; const id = setTimeout(() => setPlaced(''), 2500); return () => clearTimeout(id); }, [placed]);
  const inEdit = useMemo(() => new Set(slots.map((s) => s.sceneId)), [slots]);
  const enabled = scenes.filter((s) => s.enabled).length;

  async function add(files: FileList | null) {
    if (!files?.length) return;
    for (const f of Array.from(files)) {
      if (!f.type.startsWith('video/')) continue;
      try {
        setBusy(`Abrindo ${f.name}…`);
        const clip = await readClip(f);
        useStore.getState().addClips([clip]);
        const found = await detectScenes(clip, (p) => setBusy(`Cortando ${f.name}… ${Math.round(p * 100)}%`));
        useStore.getState().addScenes(found);
      } catch {}
    }
    setBusy('');
    const st = useStore.getState();
    st.commit((r) => ({ ...r, slots: distribute(r.slots, st.scenes, 'assigned', r) }));
  }

  function redistribute() {
    const st = useStore.getState();
    st.commit((r) => ({ ...r, slots: distribute(r.slots, st.scenes, 'manual', r) }));
  }

  /** Toque numa cena: vai pro corte selecionado ou, sem seleção, pro corte onde a agulha está. */
  function place(sceneId: string) {
    const st = useStore.getState();
    if (st.picking) { openSceneFaces(sceneId); return; }
    const scene = st.scenes.find((x) => x.id === sceneId);
    if (!scene || !st.recipe.slots.length) return;
    const id = st.selectedSlotId ?? st.recipe.slots[slotAt(st.recipe, st.time)]?.id;
    const n = st.recipe.slots.findIndex((x) => x.id === id);
    if (n < 0) return;
    st.commit((r) => ({ ...r, slots: r.slots.map((x) => (x.id === id ? { ...placeScene(x, { ...scene, enabled: true }), manual: true, mismatch: undefined, look: x.refFeat && scene.features ? lookFor(x.refFeat, scene.features) : undefined } : x)) }));
    if (!scene.enabled) st.toggleScene(scene.id);
    st.select(id);
    seekTo(st.recipe.slots[n].start + 0.01);
    setBusy('');
    setPlaced(`Cena colocada no corte ${n + 1}.`);
  }

  /** Tirar uma cena troca só os cortes que usavam ela; usar de novo não mexe no edit. */
  function toggle(sceneId: string) {
    const st = useStore.getState();
    st.toggleScene(sceneId);
    const now = useStore.getState();
    const sc = now.scenes.find((x) => x.id === sceneId);
    if (sc && !sc.enabled && now.recipe.slots.some((x) => x.sceneId === sceneId)) {
      now.commit((r) => ({ ...r, slots: distribute(r.slots.map((x) => (x.sceneId === sceneId ? { ...x, sceneId: undefined, manual: false } : x)), now.scenes, 'assigned', r) }));
    }
  }

  return (
    <>
      <Head title="Cenas">
        <button className="btn primary" onClick={() => input.current?.click()} disabled={!!busy}>
          <IconUpload size={18} /> {busy || 'Adicionar vídeos da série'}
        </button>
        <input ref={input} type="file" accept="video/*" multiple hidden onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
      </Head>
      <div className="panel-body"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); add(e.dataTransfer.files); } }}>
        <BriefBox withApply id="brief2" />
        {scenes.length > 0 && <CharacterBox />}
        {scenes.length === 0 ? (
          <p className="hint">Adicione episódios ou trechos da série. O Edyx corta em cenas e coloca uma diferente em cada corte do edit.</p>
        ) : (
          <>
            <p className="hint"><b>{scenes.length} cenas</b> em {clips.length} vídeo(s) · {enabled} marcadas. Toque numa cena pra colocar {sel ? 'no corte selecionado' : 'no corte onde está a agulha'} (ou arraste até um corte). O ✓ tira a cena do edit.</p>
            {placed && <p className="hint" role="status" style={{ color: 'var(--accent)', fontWeight: 700 }}>{placed}</p>}
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <button className="btn small primary" onClick={redistribute}><IconMagic size={16} /> Redistribuir cenas</button>
              <button className="btn small" onClick={() => useStore.setState({ scenes: scenes.map((x) => ({ ...x, enabled: true })) })}>Marcar todas</button>
            </div>
            <div className="grid3">
              {scenes.map((sc, i) => (
                <div key={sc.id} className={`card scene-card${sc.enabled ? '' : ' off'}${inEdit.has(sc.id) ? ' active' : ''}`} draggable
                  onDragStart={(e) => e.dataTransfer.setData('edyx/scene', sc.id)}>
                  <button style={{ all: 'unset', cursor: 'pointer', display: 'block' }} onClick={() => place(sc.id)}
                    aria-label={`Cena ${i + 1}, ${(sc.end - sc.start).toFixed(1)} segundos${sel ? ', colocar no corte selecionado' : ''}`}>
                    <img src={sc.thumb} alt="" />
                  </button>
                  <span className={`badge${sc.enabled ? '' : ' off'}`}>{(sc.end - sc.start).toFixed(1)}s</span>
                  <button className="toggle" onClick={() => toggle(sc.id)}
                    aria-label={sc.enabled ? `Tirar a cena ${i + 1}` : `Usar a cena ${i + 1}`} title={sc.enabled ? 'Tirar' : 'Usar'}>
                    {sc.enabled ? <IconCheck size={14} /> : <IconClose size={14} />}
                  </button>
                </div>
              ))}
            </div>
            <details>
              <summary className="hint" style={{ cursor: 'pointer' }}>Vídeos enviados ({clips.length})</summary>
              {clips.map((c) => (
                <div key={c.id} className="file-row" style={{ marginTop: 6 }}>
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}</span>
                  <span className="hint">{Math.round(c.duration)}s</span>
                  <button className="btn small ghost" onClick={() => useStore.getState().removeClip(c.id)}>Tirar</button>
                </div>
              ))}
            </details>
          </>
        )}
      </div>
    </>
  );
}

/* ---------------- Overlays ---------------- */
function drawScene(c: CanvasRenderingContext2D, w: number, h: number) {
  const g = c.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, '#3a3f58'); g.addColorStop(0.6, '#8a6a7a'); g.addColorStop(1, '#2a2420');
  c.fillStyle = g; c.fillRect(0, 0, w, h);
  c.fillStyle = '#15131a';
  c.beginPath(); c.arc(w / 2, h * 0.62, w * 0.18, 0, 7); c.fill();
  c.fillRect(w * 0.28, h * 0.72, w * 0.44, h * 0.3);
}

export function OverlaysPanel() {
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<(typeof OVERLAY_CATEGORIES)[number]>('Todos');
  const sel = useStore((s) => s.selectedSlotId);
  const slots = useStore((s) => s.recipe.slots);
  const time = useStore((s) => s.time);
  const items = useStore((s) => s.recipe.overlays);
  const active = new Set(items.filter((o) => time >= o.start && time < o.end).map((o) => o.overlayId));
  const list = useMemo(() => {
    const n = q.trim().toLowerCase();
    return OVERLAYS.filter((o) => (cat === 'Todos' || o.category === cat) && (!n || `${o.name} ${o.tags}`.toLowerCase().includes(n)));
  }, [q, cat]);
  const refs = useRef(new Map<string, HTMLCanvasElement>());

  useEffect(() => {
    let raf = 0;
    const start = performance.now();
    const loop = () => {
      const t = (performance.now() - start) / 1000;
      refs.current.forEach((cv, id) => {
        const o = OVERLAYS.find((x) => x.id === id);
        const c = cv.getContext('2d');
        if (!o || !c) return;
        drawScene(c, cv.width, cv.height);
        o.draw(c, cv.width, cv.height, t, 1);
      });
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  function apply(id: string) {
    const st = useStore.getState();
    const dur = st.recipe.slots.length ? st.recipe.slots[st.recipe.slots.length - 1].end : 0;
    const slot = st.recipe.slots.find((x) => x.id === st.selectedSlotId);
    // no corte selecionado; sem seleção, 2 s a partir da agulha
    const start = slot ? slot.start : st.time;
    const end = slot ? slot.end : Math.min(dur, st.time + 2);
    if (end - start < 0.1) return;
    const item = { id: uid(), overlayId: id, start, end, opacity: 0.8 };
    st.commit((r) => ({ ...r, overlays: [...r.overlays, item] }));
    st.selectOverlay(item.id);
  }
  // passar o mouse mostra o overlay no preview, sem aplicar
  function hoverIn(id: string) {
    useStore.getState().setPreviewOverlay({ id });
  }
  function applyAll(id: string) {
    const st = useStore.getState();
    const dur = st.recipe.slots.length ? st.recipe.slots[st.recipe.slots.length - 1].end : 0;
    const item = { id: uid(), overlayId: id, start: 0, end: dur, opacity: 0.8 };
    st.commit((r) => ({ ...r, overlays: [...r.overlays, item] }));
    st.selectOverlay(item.id);
  }

  return (
    <>
      <Head title="Overlays">
        <label className="search">
          <IconSearch size={18} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar: luz, vhs, grão, glitch…" aria-label="Buscar overlays" />
        </label>
        <div className="chips" role="group" aria-label="Categorias">
          {OVERLAY_CATEGORIES.map((c) => (
            <button key={c} className="chip" aria-pressed={cat === c} onClick={() => setCat(c)}>{c}</button>
          ))}
        </div>
      </Head>
      <div className="panel-body">
        <p className="hint">Passe o mouse pra ver no preview. <b>Arraste</b> o overlay até a faixa de overlays da timeline, ou clique pra colocar {sel ? 'no corte selecionado' : 'na agulha'}. Na timeline você move e estica o bloco.</p>
        <div className="grid2">
          {list.map((o) => (
            <div key={o.id} className={`card${active.has(o.id) ? ' active' : ''}`} draggable onDragStart={(e) => e.dataTransfer.setData('edyx/overlay', o.id)}
              onMouseEnter={() => hoverIn(o.id)} onMouseLeave={() => useStore.getState().setPreviewOverlay(undefined)}>
              <button style={{ all: 'unset', cursor: 'pointer', display: 'block' }} onClick={() => apply(o.id)} aria-label={`Aplicar ${o.name}`}>
                <canvas width={90} height={160} ref={(el) => { if (el) refs.current.set(o.id, el); else refs.current.delete(o.id); }} />
                <div className="label">{o.name}</div>
              </button>
              <button className="btn small ghost" style={{ margin: '0 6px 6px' }} onClick={() => applyAll(o.id)}>Usar em todos</button>
            </div>
          ))}
        </div>
        {list.length === 0 && <p className="hint">Nenhum overlay com esse nome. Tente "luz", "retrô" ou "glitch".</p>}
      </div>
    </>
  );
}

/* ---------------- Efeitos ---------------- */
/**
 * Aplica no corte selecionado ou, sem seleção, no corte que está na agulha (e seleciona). Depois toca só esse
 * corte uma vez, pra pessoa ver o efeito na hora (com o vídeo parado, zoom, tremor e afins não aparecem).
 */
export function applyToCut(patch: Partial<import('../types').Slot>, show: 'cut' | 'end' = 'cut') {
  const st = useStore.getState();
  const id = st.selectedSlotId ?? st.recipe.slots[slotAt(st.recipe, st.time)]?.id;
  const slot = st.recipe.slots.find((x) => x.id === id);
  if (!slot) return;
  st.updateSlot(slot.id, patch);
  st.select(slot.id);
  window.dispatchEvent(new Event('edyx:close-sheet'));
  previewSpan(show === 'end' ? Math.max(slot.start, slot.end - 0.8) : slot.start, show === 'end' ? Math.min(slot.end + 0.8, slot.end + 0.8) : slot.end);
}

let stopPreview: (() => void) | null = null;
/** Toca de `from` até `to` e para (prévia de efeito/transição). Qualquer pausa da pessoa cancela. */
export function previewSpan(from: number, to: number) {
  stopPreview?.();
  const st = useStore.getState();
  st.setPlaying(false);
  seekTo(from + 0.001);
  setTimeout(() => {
    useStore.getState().setPlaying(true);
    const un = useStore.subscribe((s) => {
      if (!s.playing) { un(); stopPreview = null; return; }
      if (s.time >= to - 0.02) { un(); stopPreview = null; s.setPlaying(false); }
    });
    stopPreview = () => { un(); stopPreview = null; };
  }, 80);
}

/**
 * Toque num efeito: o primeiro vira o efeito do corte; os seguintes somam (pilha), cada um no corte inteiro,
 * e dá pra ajustar o trecho e a força de cada um. O corte toca pra pessoa ver.
 */
export function addEffect(effect: EffectId) {
  const st = useStore.getState();
  const id = st.selectedSlotId ?? st.recipe.slots[slotAt(st.recipe, st.time)]?.id;
  const slot = st.recipe.slots.find((x) => x.id === id);
  if (!slot) return;
  if (slot.effect === 'none') return applyToCut({ effect });
  if (slot.effect === effect || slot.fx?.some((f) => f.effect === effect)) return applyToCut({});
  applyToCut({ fx: [...(slot.fx ?? []), { id: uid(), effect, start: 0, end: +(slot.end - slot.start).toFixed(3), intensity: 1 }] });
}

/** Efeitos do corte, um embaixo do outro: força, trecho (começo e fim dentro do corte) e tirar. */
function FxStack({ slotId }: { slotId: string }) {
  const slot = useStore((s) => s.recipe.slots.find((x) => x.id === slotId));
  if (!slot) return null;
  const dur = slot.end - slot.start;
  const st = () => useStore.getState();
  const name = (e: EffectId) => EFFECTS.find((x) => x.id === e)?.name ?? e;
  const rows = [
    ...(slot.effect !== 'none' ? [{ key: 'main', effect: slot.effect, start: 0, end: dur, intensity: slot.intensity }] : []),
    ...(slot.fx ?? []).map((f) => ({ key: f.id, ...f })),
  ];
  if (!rows.length) return null;
  const setRow = (key: string, patch: { start?: number; end?: number; intensity?: number }) => {
    if (key === 'main') { if (patch.intensity !== undefined) st().updateSlot(slotId, { intensity: patch.intensity }); return; }
    st().updateSlot(slotId, { fx: (slot.fx ?? []).map((f) => (f.id === key ? { ...f, ...patch } : f)) });
  };
  const remove = (key: string) => {
    if (key === 'main') {
      // o primeiro da pilha vira o efeito do corte
      const [next, ...rest] = slot.fx ?? [];
      st().updateSlot(slotId, next ? { effect: next.effect, intensity: next.intensity, fx: rest } : { effect: 'none' });
    } else st().updateSlot(slotId, { fx: (slot.fx ?? []).filter((f) => f.id !== key) });
  };
  return (
    <div className="fx-stack">
      <span className="lbl">Efeitos neste corte ({rows.length})</span>
      {rows.map((r) => (
        <div key={r.key} className="fx-row">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <b>{name(r.effect)}</b>
            <button className="icon-btn" aria-label={`Tirar ${name(r.effect)}`} onClick={() => remove(r.key)}><IconTrash size={16} /></button>
          </div>
          <label className="hint" htmlFor={`fi-${r.key}`}>Força</label>
          <input id={`fi-${r.key}`} type="range" min={0.2} max={2} step={0.1} value={r.intensity} onChange={(e) => setRow(r.key, { intensity: +e.target.value })}
            onPointerUp={() => previewSpan(slot.start + r.start, slot.start + r.end)} />
          {r.key !== 'main' && (
            <div className="row" style={{ gap: 6 }}>
              <label className="hint" htmlFor={`fs-${r.key}`}>De {r.start.toFixed(2)}s</label>
              <input id={`fs-${r.key}`} type="range" min={0} max={dur} step={0.01} value={r.start} style={{ flex: 1 }}
                onChange={(e) => setRow(r.key, { start: Math.min(+e.target.value, r.end - 0.05) })} onPointerUp={() => previewSpan(slot.start + r.start, slot.start + r.end)} />
              <label className="hint" htmlFor={`fe-${r.key}`}>até {r.end.toFixed(2)}s</label>
              <input id={`fe-${r.key}`} type="range" min={0} max={dur} step={0.01} value={r.end} style={{ flex: 1 }}
                onChange={(e) => setRow(r.key, { end: Math.max(+e.target.value, r.start + 0.05) })} onPointerUp={() => previewSpan(slot.start + r.start, slot.start + r.end)} />
            </div>
          )}
        </div>
      ))}
      <p className="hint" style={{ margin: 0 }}>Toque em outro efeito pra somar a este corte.</p>
    </div>
  );
}

export function EffectsPanel() {
  const sel = useStore((s) => s.selectedSlotId);
  const slot = useStore((s) => s.recipe.slots.find((x) => x.id === s.selectedSlotId));
  return (
    <>
      <Head title="Efeitos" />
      <div className="panel-body">
        <p className="hint">Toque num efeito: ele entra {sel ? 'no corte selecionado' : 'no corte que está na agulha'} e o corte toca pra você ver. Também dá pra arrastar até um corte.</p>
        {slot && <FxStack slotId={slot.id} />}
        {[...new Set(EFFECTS.map((e) => e.group))].map((g) => (
          <div key={g} className="fx-group">
            <span className="lbl">{g}</span>
            <div className="grid2">
              {EFFECTS.filter((e) => e.group === g).map((e) => (
                <button key={e.id} className={`card effect-card${slot?.effect === e.id ? ' active' : ''}`} draggable
                  onDragStart={(ev) => ev.dataTransfer.setData('edyx/effect', e.id)} onClick={() => addEffect(e.id)}>
                  <span className={`fx-thumb fx-${e.id}`} aria-hidden="true" />
                  <strong style={{ fontSize: 13 }}>{e.name}</strong>
                  <span className="hint">{e.desc}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

/* ---------------- Transições ---------------- */
export function TransitionsPanel() {
  const sel = useStore((s) => s.selectedSlotId);
  const slot = useStore((s) => s.recipe.slots.find((x) => x.id === s.selectedSlotId));
  return (
    <>
      <Head title="Transições" />
      <div className="panel-body">
        <p className="hint">A transição acontece no fim do corte, na passagem pro próximo. Toque numa: ela entra {sel ? 'no corte selecionado' : 'no corte da agulha'} e a passagem toca pra você ver.</p>
        {[...new Set(TRANSITIONS.map((t) => t.group))].map((g) => (
          <div key={g} className="fx-group">
            <span className="lbl">{g}</span>
            <div className="grid2">
              {TRANSITIONS.filter((t) => t.group === g).map((t) => (
                <button key={t.id} className={`card effect-card${slot?.transitionOut === t.id ? ' active' : ''}`} draggable
                  onDragStart={(ev) => ev.dataTransfer.setData('edyx/transition', t.id)}
                  onClick={() => applyToCut({ transitionOut: t.id }, 'end')}>
                  <span className={`fx-thumb tr-${t.id}`} aria-hidden="true" />
                  <strong style={{ fontSize: 13 }}>{t.name}</strong>
                </button>
              ))}
            </div>
          </div>
        ))}
        <button className="btn small" onClick={() => {
          const id = useStore.getState().selectedSlotId;
          const tr = useStore.getState().recipe.slots.find((x) => x.id === id)?.transitionOut;
          if (tr) useStore.getState().commit((r) => ({ ...r, slots: r.slots.map((x, i) => (i < r.slots.length - 1 ? { ...x, transitionOut: tr } : x)) }));
        }} disabled={!sel}>Usar essa transição em todos os cortes</button>
      </div>
    </>
  );
}

/* ---------------- Filtros ---------------- */
const GRADE_CSS: Record<string, string> = {
  none: 'none', teal_orange: 'contrast(1.12) saturate(1.25) sepia(0.12) hue-rotate(-8deg)', bw: 'grayscale(1) contrast(1.25)',
  vintage: 'sepia(0.45) contrast(0.95) saturate(0.85) brightness(1.03)', high_contrast: 'contrast(1.45) saturate(1.35)',
};
export function FiltersPanel() {
  const grade = useStore((s) => s.recipe.colorGrade);
  const thumb = useStore((s) => s.scenes.find((x) => x.enabled)?.thumb);
  return (
    <>
      <Head title="Filtros" />
      <div className="panel-body">
        <p className="hint">O filtro vale pro edit inteiro.</p>
        <div className="grid3">
          {GRADES.map((g) => (
            <button key={g.id} className={`card${grade === g.id ? ' active' : ''}`}
              onClick={() => useStore.getState().commit((r) => ({ ...r, colorGrade: g.id }))}>
              {thumb ? <img src={thumb} alt="" style={{ filter: GRADE_CSS[g.id] }} /> : <span className="filter-sample" style={{ filter: GRADE_CSS[g.id] }} />}
              <span className="label">{g.name}</span>
            </button>
          ))}
        </div>
      </div>
    </>
  );
}

/* ---------------- Texto ---------------- */
const ANIMS: { id: TextAnim; name: string }[] = [{ id: 'none', name: 'Parado' }, { id: 'pop', name: 'Pop' }, { id: 'fade', name: 'Suave' }, { id: 'rise', name: 'Subir' }, { id: 'type', name: 'Digitando' }];
const COLORS = ['#ffffff', '#000000', '#ffe14d', '#ff3b5c', '#4dd2ff', '#a3ff12', '#b388ff', '#ff9f1a'];

/** Novo texto na agulha, até o fim do corte (ou 2 s). */
export function addText(content = 'Seu texto') {
  const st = useStore.getState();
  const r = st.recipe;
  const dur = r.slots.length ? r.slots[r.slots.length - 1].end : 0;
  const slot = r.slots[slotAt(r, st.time)];
  const start = Math.min(st.time, Math.max(0, dur - 0.3));
  const end = Math.min(dur, Math.max(start + 0.5, slot && slot.end - start > 0.4 ? slot.end : start + 2));
  const item: TextItem = { id: uid(), start, end, content, anim: 'pop', style: { ...DEFAULT_TEXT_STYLE } };
  st.commit((x) => ({ ...x, texts: [...(x.texts ?? []), item] }));
  st.selectText(item.id);
  return item;
}

export function duplicateText(id: string) {
  const st = useStore.getState();
  const it = st.recipe.texts?.find((x) => x.id === id);
  if (!it) return;
  const dur = st.recipe.slots.length ? st.recipe.slots[st.recipe.slots.length - 1].end : 0;
  const len = it.end - it.start;
  const copy = { ...it, id: uid(), start: Math.min(it.end, dur - 0.2), end: Math.min(dur, it.end + len), review: undefined };
  if (copy.end - copy.start < 0.1) return;
  st.commit((x) => ({ ...x, texts: [...(x.texts ?? []), copy] }));
  st.selectText(copy.id);
}

export function deleteText(id: string) {
  const st = useStore.getState();
  st.commit((x) => ({ ...x, texts: (x.texts ?? []).filter((t) => t.id !== id) }));
  st.selectText(undefined);
}

/** Editor de um texto: conteúdo, fonte, tamanho, cor, contorno, sombra, caixa, posição, giro, opacidade e animação. */
/** Estilos prontos: um toque troca o visual do texto inteiro (sem mexer no lugar nem no conteúdo). */
const TEXT_PRESETS: { id: string; name: string; style: Partial<TextStyle> }[] = [
  { id: 'legenda', name: 'Legenda', style: { font: 'Sora', weight: 700, color: '#ffffff', stroke: { color: '#000000', width: 0.12 }, shadow: undefined, bg: undefined, upper: false } },
  { id: 'amarela', name: 'Letra amarela', style: { font: 'Sora', weight: 800, color: '#ffe600', stroke: { color: '#000000', width: 0.1 }, shadow: undefined, bg: undefined, upper: false } },
  { id: 'titulo', name: 'Título', style: { font: 'Anton', weight: 400, color: '#ffffff', stroke: undefined, shadow: { color: 'rgba(0,0,0,0.8)', blur: 0.3 }, bg: undefined, upper: true } },
  { id: 'neon', name: 'Neon', style: { font: 'Montserrat', weight: 800, color: '#ffffff', stroke: undefined, shadow: { color: '#ff2bd6', blur: 0.6 }, bg: undefined, upper: false } },
  { id: 'caixa', name: 'Caixa', style: { font: 'Sora', weight: 700, color: '#ffffff', stroke: undefined, shadow: undefined, bg: 'rgba(0,0,0,0.6)', upper: false } },
  { id: 'maquina', name: 'Máquina', style: { font: 'Courier Prime', weight: 700, color: '#ffffff', stroke: { color: '#000000', width: 0.08 }, shadow: undefined, bg: undefined, upper: false } },
  { id: 'cursiva', name: 'Cursiva', style: { font: 'Pacifico', weight: 400, color: '#ffffff', stroke: undefined, shadow: { color: 'rgba(0,0,0,0.7)', blur: 0.25 }, bg: undefined, upper: false } },
];

export function TextEditor({ id }: { id: string }) {
  const item = useStore((s) => s.recipe.texts?.find((x) => x.id === id));
  // etapa de letra de música: edita a frase inteira (vale pra todas as etapas)
  const stages = useStore((s) => lyricGroup(s.recipe.texts ?? [], id).length);
  const phrase = useStore((s) => (stages > 1 ? lyricPhrase(s.recipe.texts ?? [], id) : item?.content ?? ''));
  const [draft, setDraft] = useState(phrase);
  useEffect(() => setDraft(phrase), [id, phrase]);
  useEffect(() => { if (item) void document.fonts?.load(`${item.style.weight} 40px "${item.style.font}"`).then(() => seekTo(useStore.getState().time)); }, [item?.style.font, item?.style.weight]);
  if (!item) return null;
  const st = item.style;
  const set = (style: Partial<TextStyle>) => useStore.getState().updateText(id, { style: style as TextStyle });
  const save = () => { if (draft.trim() && draft !== phrase) useStore.getState().updateText(id, { content: draft, review: undefined }); };
  return (
    <div className="text-editor">
      {item.review && <div className="callout warn"><b>Conferir:</b> {item.review} <button className="btn small" onClick={() => useStore.getState().updateText(id, { review: undefined })}>Está certo</button></div>}
      <p className="hint" style={{ margin: 0 }}>No vídeo: arraste o texto pra mover, a bolinha do canto muda o tamanho, toque duas vezes pra escrever.</p>
      <div className="field">
        <label htmlFor={`tx-${id}`}>{stages > 1 ? `Frase da letra (aparece em ${stages} etapas, palavra por palavra)` : 'Texto'}</label>
        <textarea id={`tx-${id}`} rows={2} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={save} />
      </div>
      <div className="field">
        <span className="lbl">Estilo</span>
        <div className="preset-row">
          {TEXT_PRESETS.map((p) => (
            <button key={p.id} className="preset" onClick={() => set(p.style)}
              style={{ fontFamily: `"${p.style.font}", Sora, sans-serif`, fontWeight: p.style.weight, color: p.style.color, background: p.style.bg ?? undefined,
                WebkitTextStroke: p.style.stroke ? `1px ${p.style.stroke.color}` : undefined, textShadow: p.style.shadow ? `0 0 6px ${p.style.shadow.color}` : undefined,
                textTransform: p.style.upper ? 'uppercase' : undefined }}>{p.name}</button>
          ))}
        </div>
      </div>
      <div className="field">
        <span className="lbl">Lugar</span>
        <div className="seg">
          {([['Em cima', 0.18], ['Meio', 0.5], ['Embaixo', 0.8]] as const).map(([n, y]) => (
            <button key={n} aria-pressed={Math.abs(st.y - y) < 0.06 && st.x === 0.5} onClick={() => set({ x: 0.5, y, align: 'center' })}>{n}</button>
          ))}
        </div>
      </div>
      <div className="field">
        <label htmlFor={`ts-${id}`}>Tamanho</label>
        <input id={`ts-${id}`} type="range" min={0.015} max={0.16} step={0.001} value={st.size} onChange={(e) => set({ size: +e.target.value })} />
      </div>
      <div className="field">
        <span className="lbl">Cor</span>
        <div className="swatches">
          {COLORS.map((c) => <button key={c} aria-label={`Cor ${c}`} aria-pressed={st.color.toLowerCase() === c} style={{ background: c }} onClick={() => set({ color: c })} />)}
          <input type="color" aria-label="Outra cor" value={/^#[0-9a-f]{6}$/i.test(st.color) ? st.color : '#ffffff'} onChange={(e) => set({ color: e.target.value })} />
        </div>
      </div>
      <div className="field">
        <span className="lbl">Animação</span>
        <div className="seg wrap">
          {ANIMS.map((a) => <button key={a.id} aria-pressed={item.anim === a.id} onClick={() => useStore.getState().updateText(id, { anim: a.id })}>{a.name}</button>)}
        </div>
      </div>
      <details className="more">
        <summary>Mais opções</summary>
        <div className="field">
          <span className="lbl">Fonte</span>
          <div className="font-grid">
            {FONTS.map((f) => (
              <button key={f.id} aria-pressed={st.font === f.id} style={{ fontFamily: `"${f.id}", Sora, sans-serif` }} onClick={() => set({ font: f.id })}>{f.name}</button>
            ))}
          </div>
          <div className="seg">
            <button aria-pressed={st.weight >= 700} onClick={() => set({ weight: st.weight >= 700 ? 400 : 800 })}><b>N</b> Negrito</button>
            <button aria-pressed={!!st.upper} onClick={() => set({ upper: !st.upper })}>AA Maiúsculas</button>
          </div>
        </div>
        <div className="field">
          <span className="lbl">Contorno</span>
          <div className="row">
            <input type="color" aria-label="Cor do contorno" value={st.stroke?.color ?? '#000000'} onChange={(e) => set({ stroke: { color: e.target.value, width: st.stroke?.width || 0.12 } })} />
            <input type="range" aria-label="Espessura do contorno" min={0} max={0.35} step={0.01} value={st.stroke?.width ?? 0} onChange={(e) => set({ stroke: { color: st.stroke?.color ?? '#000000', width: +e.target.value } })} />
          </div>
        </div>
        <div className="seg">
          <button aria-pressed={!!st.shadow} onClick={() => set({ shadow: st.shadow ? undefined : { color: 'rgba(0,0,0,0.75)', blur: 0.25 } })}>Sombra</button>
          <button aria-pressed={!!st.bg} onClick={() => set({ bg: st.bg ? undefined : 'rgba(0,0,0,0.6)' })}>Caixa</button>
        </div>
        <div className="field">
          <span className="lbl">Alinhamento</span>
          <div className="seg">
            {(['left', 'center', 'right'] as const).map((a) => <button key={a} aria-pressed={st.align === a} onClick={() => set({ align: a, x: a === 'left' ? 0.08 : a === 'right' ? 0.92 : 0.5 })}>{a === 'left' ? 'Esquerda' : a === 'right' ? 'Direita' : 'Centro'}</button>)}
          </div>
        </div>
        <div className="field">
          <label htmlFor={`tr-${id}`}>Giro: {Math.round(st.rotation)}°</label>
          <input id={`tr-${id}`} type="range" min={-45} max={45} step={1} value={st.rotation} onChange={(e) => set({ rotation: +e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor={`to-${id}`}>Opacidade: {Math.round(st.opacity * 100)}%</label>
          <input id={`to-${id}`} type="range" min={0.1} max={1} step={0.05} value={st.opacity} onChange={(e) => set({ opacity: +e.target.value })} />
        </div>
      </details>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <button className="btn small" onClick={() => duplicateText(id)}>Duplicar</button>
        <button className="btn small" onClick={() => deleteText(id)}><IconTrash size={16} /> Apagar</button>
      </div>
    </div>
  );
}

/** Letra da música: a pessoa cola a letra (uma frase por linha) e ela entra no edit, no ritmo dele. */
function LyricsBox() {
  const texts = useStore((s) => s.recipe.texts ?? []);
  const [open, setOpen] = useState(false);
  const [txt, setTxt] = useState('');
  const [msg, setMsg] = useState('');
  const refPhrases = lyricPhrases(texts).length;
  const go = () => {
    const st = useStore.getState();
    const res = placeLyrics(st.recipe, txt);
    if (!res.placed) { setMsg('Cole a letra: uma frase por linha.'); return; }
    st.commit((r) => ({ ...r, texts: res.texts }));
    st.selectText(undefined);
    setMsg(res.mode === 'ref'
      ? `${res.placed} frase(s) no lugar da letra da referência: mesmo tempo, mesmo jeito de aparecer palavra por palavra.`
      : `${res.placed} frase(s) espalhadas pelo edit, trocando junto com os cortes, palavra por palavra.`);
    seekTo(0.01);
  };
  const [hearing, setHearing] = useState('');
  /** Whisper no aparelho: ouve a música e corrige a letra lida (ou põe a letra ouvida no edit). */
  const hear = async () => {
    const st = useStore.getState();
    const url = st.audio.kind === 'reference' ? st.reference?.url : st.audio.kind === 'file' ? st.audio.url : undefined;
    if (!url) { setMsg('O edit está sem música (aba Áudio).'); return; }
    setMsg('');
    try {
      const words = await hearWords(url, (label, p) => setHearing(p != null ? `${label} ${Math.round(p * 100)}%` : label));
      setHearing('');
      if (!words.length) { setMsg('Não ouvi voz cantando nessa música.'); return; }
      // a letra ouvida também vai pra caixa (uma frase por linha) pra pessoa conferir/editar e colocar de novo
      setTxt(phrasesOf(words).map((p) => p.map((x) => x.w.replace(/[.,!?;:]+$/, '')).join(' ')).join('\n'));
      setOpen(true);
      const cur = useStore.getState();
      if (lyricPhrases(cur.recipe.texts ?? []).length) {
        const res = fixLyricsByEar(cur.recipe, words);
        if (res.fixed) cur.commit((r) => ({ ...r, texts: res.texts }));
        setMsg(res.fixed ? `${res.fixed} frase(s) da letra corrigidas pelo som (o tempo continua o da referência).` : 'A letra lida na tela já bate com o que é cantado.');
      } else {
        const items = lyricsFromWords(cur.recipe, words);
        if (!items.length) { setMsg('O canto fica fora do tempo do edit.'); return; }
        cur.commit((r) => ({ ...r, texts: [...(r.texts ?? []), ...items] }));
        setMsg(`Letra colocada no edit: ${items.length} palavra(s), cada uma no tempo em que é cantada.`);
      }
      seekTo(0.01);
    } catch (e: any) {
      setHearing('');
      setMsg(`Não consegui ouvir a música (${e?.message ?? 'erro'}).`);
    }
  };
  return (
    <div className="lyrics-box">
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <button className="btn primary" disabled={!!hearing} onClick={() => void hear()}
          title="A IA ouve a música no seu aparelho e escreve a letra no tempo exato de cada palavra">
          {hearing || (refPhrases ? '♪ Corrigir a letra ouvindo a música' : '♪ Ouvir a letra da música')}
        </button>
        <button className="btn" aria-expanded={open} onClick={() => setOpen(!open)}>Colar a letra</button>
      </div>
      {open && <>
        <p className="hint">{refPhrases
          ? `Cole a sua letra, uma frase por linha. Cada linha toma o lugar de uma das ${refPhrases} frases da referência (mesmo tempo e estilo).`
          : 'Cole a letra, uma frase por linha. Ela entra no edit palavra por palavra, trocando junto com os cortes.'}</p>
        <textarea className="lyrics-input" rows={5} value={txt} placeholder={'and he\'s got my name\nhis lucky charm'} onChange={(e) => setTxt(e.target.value)} />
        <button className="btn primary" disabled={!txt.trim()} onClick={go}>Colocar no edit</button>
      </>}
      {msg && <p className="hint" role="status">{msg}</p>}
    </div>
  );
}

export function TextPanel() {
  const texts = useStore((s) => s.recipe.texts ?? []);
  const drafts = useStore((s) => s.recipe.textDrafts ?? []);
  const sel = useStore((s) => s.selectedTextId);
  const review = texts.filter((t) => t.review).length;
  const copied = texts.filter((t) => t.fromReference).length;
  const [showDrafts, setShowDrafts] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const editing = !!sel && texts.some((t) => t.id === sel);
  return (
    <>
      <Head title="Texto">
        <button className="btn primary" onClick={() => { addText(); }}>+ Adicionar texto</button>
      </Head>
      <div className="panel-body">
        {/* texto escolhido: o editor dele primeiro (antes ficava no fim, depois da lista toda) */}
        {!editing && <LyricsBox />}
        {!editing && texts.length > 0 && (
          <div className="lyrics-box">
            <button className="btn" onClick={async () => {
              if (await textsToBlackProject()) useStore.getState().setNotice(['Projeto novo só com os textos, em tela preta e com a mesma música. Exporte pra usar como overlay (no outro editor, use o modo de mistura "Tela"/Screen: o preto some e fica só a letra).']);
            }}>⬛ Textos num projeto novo (tela preta)</button>
            <p className="hint">Copia os {texts.length} textos, com o mesmo tempo, pra um projeto só deles. Este edit fica como está.</p>
          </div>
        )}
        {editing && <TextEditor id={sel!} />}
        {editing && <button className="btn small ghost" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>{showAll ? '▾' : '▸'} Todos os textos ({texts.length})</button>}
        {(!editing || showAll) && <>
        {review > 0 && <p className="hint"><b>{review}</b> texto(s) lidos da referência pedem conferência (marcados com !).</p>}
        {texts.length === 0 && <p className="hint">Sem textos. O texto entra na agulha; na faixa de texto da timeline você move e estica o bloco.</p>}
        {copied > 0 && (
          <button className="btn small" onClick={() => { const st = useStore.getState(); st.commit((r) => ({ ...r, texts: (r.texts ?? []).filter((t) => !t.fromReference) })); st.selectText(undefined); }}>
            <IconTrash size={16} /> Apagar os {copied} textos copiados da referência
          </button>
        )}
        <ul className="text-list">
          {[...texts].sort((a, b) => a.start - b.start).map((t) => (
            <li key={t.id} className="text-li">
              <button className={`text-row${sel === t.id ? ' sel' : ''}`} onClick={() => { useStore.getState().selectText(t.id); seekTo(t.start + 0.01); }}>
                <span className="when">{t.start.toFixed(1)}s</span>
                <span className="what" style={{ fontFamily: `"${t.style.font}", Sora, sans-serif` }}>{t.review ? '! ' : ''}{t.content}</span>
              </button>
              <button className="icon-btn" aria-label={`Apagar o texto ${t.content}`} onClick={() => deleteText(t.id)}><IconTrash size={18} /></button>
            </li>
          ))}
        </ul>
        </>}
        {drafts.length > 0 && (
          <div className="drafts">
            <button className="btn small ghost" aria-expanded={showDrafts} onClick={() => setShowDrafts(!showDrafts)}>
              {showDrafts ? '▾' : '▸'} {drafts.length} leitura(s) que ficaram de fora
            </button>
            {showDrafts && (
              <>
                <p className="hint">O Edyx achou isso na referência, mas não parecia texto do edit (pode ser placa, tela ou fundo). Não entrou no vídeo.</p>
                <ul className="text-list">
                  {drafts.map((d) => (
                    <li key={d.id} className="text-li">
                      <span className="text-row"><span className="when">{d.start.toFixed(1)}s</span><span className="what">{d.content}</span></span>
                      <button className="btn small" onClick={() => { const st = useStore.getState(); st.commit((r) => ({ ...r, texts: [...(r.texts ?? []), { ...d, review: undefined }], textDrafts: (r.textDrafts ?? []).filter((x) => x.id !== d.id) })); }}>Usar</button>
                    </li>
                  ))}
                </ul>
                <button className="btn small" onClick={() => useStore.getState().commit((r) => ({ ...r, textDrafts: [] }))}>Descartar todas</button>
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}

/* ---------------- Áudio ---------------- */
// Ajustes de som como no CapCut: volume até 200%, fade in/out, velocidade (slowed), reverb e onde a música começa.
// Mexer no controle atualiza na hora; soltar grava um passo do desfazer.
const SPEEDS = [0.5, 0.75, 0.8, 0.9, 1, 1.25, 1.5, 2];
const setSound = (patch: Partial<SoundFx> & { volume?: number }) => live((r) => {
  const { volume, ...rest } = patch;
  return { ...r, ...(volume !== undefined ? { volume } : {}), sound: { ...r.sound, ...rest } };
});
const keepStep = liveEnd;
const fmtS = (v: number) => (v < 10 ? v.toFixed(1).replace('.', ',') : Math.round(v)) + ' s';

function SoundSlider({ id, label, value, min, max, step, show, onChange }: { id: string; label: string; value: number; min: number; max: number; step: number; show: string; onChange: (v: number) => void }) {
  return (
    <div className="field snd">
      <label htmlFor={id}><span>{label}</span><b>{show}</b></label>
      <input id={id} type="range" min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(+e.target.value)} onPointerUp={keepStep} onKeyUp={keepStep} />
    </div>
  );
}

export function AudioPanel() {
  const audio = useStore((s) => s.audio);
  const reference = useStore((s) => s.reference);
  const referenceUrl = useStore((s) => s.reference?.url);
  const bpm = useStore((s) => s.recipe.bpm);
  const volume = useStore((s) => s.recipe.volume ?? 1);
  const sound = useStore((s) => s.recipe.sound) ?? {};
  const editDur = useStore((s) => totalDuration(s.recipe));
  const input = useRef<HTMLInputElement>(null);
  const url = audio.kind === 'reference' ? referenceUrl : audio.kind === 'file' ? audio.url : undefined;
  const [srcDur, setSrcDur] = useState(0);
  useEffect(() => {
    setSrcDur(0);
    if (!url) return;
    const a = Object.assign(new Audio(), { preload: 'metadata' });
    a.onloadedmetadata = () => setSrcDur(isFinite(a.duration) ? a.duration : 0);
    a.src = url;
    return () => { a.onloadedmetadata = null; a.removeAttribute('src'); };
  }, [url]);
  const speed = sound.speed ?? 1, reverb = sound.reverb ?? 0;
  const maxStart = Math.max(0, srcDur - editDur * speed);
  const changed = volume !== 1 || !!sound.fadeIn || !!sound.fadeOut || speed !== 1 || !!reverb || !!sound.start;
  return (
    <>
      <Head title="Áudio" />
      <div className="panel-body">
        <div className="field">
          <span className="lbl">Trilha do edit</span>
          <div className="seg">
            <button aria-pressed={audio.kind === 'reference'} disabled={!reference} onClick={() => useStore.getState().setAudio({ kind: 'reference' })}>Da referência</button>
            <button aria-pressed={audio.kind === 'file'} onClick={() => input.current?.click()}>{audio.kind === 'file' ? audio.name : 'Outra música'}</button>
            <button aria-pressed={audio.kind === 'none'} onClick={() => useStore.getState().setAudio({ kind: 'none' })}>Sem som</button>
          </div>
          <input ref={input} type="file" accept="audio/*,video/*" hidden onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) { const url = URL.createObjectURL(f); keepFile(url, f); useStore.getState().setAudio({ kind: 'file', url, name: f.name }); }
            e.target.value = '';
          }} />
        </div>
        {audio.kind !== 'none' && (
          <>
            <div className="field">
              <span className="lbl">Pronto</span>
              <div className="chips" role="group" aria-label="Estilos de som prontos">
                <button className="chip" aria-pressed={speed === 0.8 && reverb >= 0.3} onClick={() => { setSound({ speed: 0.8, reverb: 0.4 }); keepStep(); }}>Slowed + reverb</button>
                <button className="chip" aria-pressed={speed === 0.8 && !reverb} onClick={() => { setSound({ speed: 0.8, reverb: 0 }); keepStep(); }}>Slowed</button>
                <button className="chip" aria-pressed={speed === 1.25} onClick={() => { setSound({ speed: 1.25, reverb: 0 }); keepStep(); }}>Sped up</button>
                <button className="chip" aria-pressed={(sound.fadeIn ?? 0) >= 1 && (sound.fadeOut ?? 0) >= 1} onClick={() => { setSound({ fadeIn: 1, fadeOut: 2 }); keepStep(); }}>Entrada e saída suaves</button>
              </div>
            </div>
            <SoundSlider id="vol" label="Volume" value={volume} min={0} max={2} step={0.05} show={Math.round(volume * 100) + '%'} onChange={(v) => setSound({ volume: v })} />
            <SoundSlider id="fin" label="Fade in" value={sound.fadeIn ?? 0} min={0} max={Math.min(10, editDur / 2)} step={0.1} show={fmtS(sound.fadeIn ?? 0)} onChange={(v) => setSound({ fadeIn: v })} />
            <SoundSlider id="fout" label="Fade out" value={sound.fadeOut ?? 0} min={0} max={Math.min(10, editDur / 2)} step={0.1} show={fmtS(sound.fadeOut ?? 0)} onChange={(v) => setSound({ fadeOut: v })} />
            <div className="field">
              <span className="lbl">Velocidade da música</span>
              <div className="chips" role="group" aria-label="Velocidade da música">
                {SPEEDS.map((v) => <button key={v} className="chip" aria-pressed={speed === v} onClick={() => { setSound({ speed: v }); keepStep(); }}>{String(v).replace('.', ',')}x</button>)}
              </div>
            </div>
            <SoundSlider id="spd" label="Ajuste fino" value={speed} min={0.5} max={2} step={0.01} show={speed.toFixed(2).replace('.', ',') + 'x'} onChange={(v) => setSound({ speed: v })} />
            <p className="hint">Mais lento fica mais grave, como os edits "slowed" do TikTok. Os cortes do vídeo não mudam de lugar.</p>
            <SoundSlider id="rev" label="Reverb" value={reverb} min={0} max={1} step={0.05} show={Math.round(reverb * 100) + '%'} onChange={(v) => setSound({ reverb: v })} />
            {maxStart > 0.2 && (
              <SoundSlider id="st" label="Começar a música em" value={Math.min(sound.start ?? 0, maxStart)} min={0} max={maxStart} step={0.05} show={fmtS(sound.start ?? 0)} onChange={(v) => setSound({ start: v })} />
            )}
            {changed && <button className="btn small" onClick={() => useStore.getState().commit((r) => ({ ...r, volume: 1, sound: undefined }))}>Voltar ao som original</button>}
            <p className="hint">A forma de onda, os fades e as batidas aparecem na faixa de áudio da timeline.</p>
          </>
        )}
        {bpm && <p className="hint">Ritmo detectado: <b>{bpm} BPM</b>. As batidas aparecem como marcas na régua da timeline.</p>}
        <div className="callout">Use só músicas que você tem direito de usar. Ao postar, prefira o som oficial da própria rede (TikTok, Reels) pra evitar bloqueio.</div>
      </div>
    </>
  );
}
