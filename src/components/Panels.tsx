import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore, uid } from '../store';
import { assignScenes, detectScenes, placeScene, readClip } from '../analysis/analyze';
import { OVERLAYS, OVERLAY_CATEGORIES } from '../render/overlays';
import type { ColorGrade, EffectId, TextAnim, TransitionId } from '../types';
import { BriefBox } from './Brief';
import { IconCheck, IconClose, IconMagic, IconSearch, IconUpload } from './Icons';

export const EFFECTS: { id: EffectId; name: string; desc: string }[] = [
  { id: 'none', name: 'Nenhum', desc: 'Clipe limpo' },
  { id: 'zoom_in', name: 'Zoom in', desc: 'Aproxima no ritmo' },
  { id: 'zoom_out', name: 'Zoom out', desc: 'Afasta suave' },
  { id: 'shake', name: 'Tremor', desc: 'Câmera tremendo' },
  { id: 'speed_ramp', name: 'Velocidade', desc: 'Lento, rápido, lento' },
  { id: 'glitch', name: 'Glitch', desc: 'Fatias deslocadas' },
  { id: 'rgb_split', name: 'RGB', desc: 'Cores separadas' },
  { id: 'blur_in', name: 'Desfoque', desc: 'Entra desfocado' },
  { id: 'beat_pulse', name: 'Batida', desc: 'Zoom em cada batida' },
  { id: 'spin_in', name: 'Giro', desc: 'Entra girando' },
  { id: 'mirror', name: 'Espelho', desc: 'Imagem invertida' },
];
export const TRANSITIONS: { id: TransitionId; name: string }[] = [
  { id: 'cut', name: 'Corte seco' },
  { id: 'flash_white', name: 'Flash branco' },
  { id: 'flash_black', name: 'Flash preto' },
  { id: 'blur', name: 'Desfoque' },
  { id: 'glitch', name: 'Glitch' },
];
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
    st.commit((r) => ({ ...r, slots: assignScenes(r.slots, st.scenes, true) }));
  }

  function redistribute() {
    const st = useStore.getState();
    st.commit((r) => ({ ...r, slots: assignScenes(r.slots.map((x) => ({ ...x, sceneId: undefined })), st.scenes) }));
  }

  function place(sceneId: string) {
    const st = useStore.getState();
    const id = st.selectedSlotId;
    const scene = st.scenes.find((x) => x.id === sceneId);
    if (!id || !scene) return;
    st.commit((r) => ({ ...r, slots: r.slots.map((x) => (x.id === id ? placeScene(x, scene) : x)) }));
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
        {scenes.length === 0 ? (
          <p className="hint">Adicione episódios ou trechos da série. O Edyx corta em cenas e coloca uma diferente em cada corte do edit.</p>
        ) : (
          <>
            <p className="hint"><b>{scenes.length} cenas</b> em {clips.length} vídeo(s) · {enabled} marcadas. Desmarque as que não combinam com o seu pedido e clique em Redistribuir. {sel ? 'Clique numa cena pra colocar no corte selecionado.' : 'Ou arraste uma cena até um corte.'}</p>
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
                  <button className="toggle" onClick={() => useStore.getState().toggleScene(sc.id)}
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
export function EffectsPanel() {
  const sel = useStore((s) => s.selectedSlotId);
  const slot = useStore((s) => s.recipe.slots.find((x) => x.id === s.selectedSlotId));
  const grade = useStore((s) => s.recipe.colorGrade);
  const set = (patch: any) => sel && useStore.getState().updateSlot(sel, patch);
  return (
    <>
      <Head title="Efeitos e cor" />
      <div className="panel-body">
        <div className="field">
          <span className="lbl">Cor do edit inteiro</span>
          <div className="seg">
            {GRADES.map((g) => (
              <button key={g.id} aria-pressed={grade === g.id} onClick={() => useStore.getState().commit((r) => ({ ...r, colorGrade: g.id }))}>{g.name}</button>
            ))}
          </div>
        </div>
        <p className="hint">{sel ? 'Efeito do corte selecionado:' : 'Selecione um corte na timeline, ou arraste um efeito até ele.'}</p>
        <div className="grid2">
          {EFFECTS.map((e) => (
            <button key={e.id} className={`card effect-card${slot?.effect === e.id ? ' active' : ''}`} draggable
              onDragStart={(ev) => ev.dataTransfer.setData('edyx/effect', e.id)} onClick={() => set({ effect: e.id })}>
              <strong style={{ fontSize: 13 }}>{e.name}</strong>
              <span className="hint">{e.desc}</span>
            </button>
          ))}
        </div>
        <div className="field">
          <span className="lbl">Transição pro próximo corte</span>
          <div className="seg">
            {TRANSITIONS.map((t) => (
              <button key={t.id} aria-pressed={slot?.transitionOut === t.id} disabled={!slot} onClick={() => set({ transitionOut: t.id })}>{t.name}</button>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}

/* ---------------- Texto ---------------- */
export function TextPanel() {
  const sel = useStore((s) => s.selectedSlotId);
  const slot = useStore((s) => s.recipe.slots.find((x) => x.id === s.selectedSlotId));
  const [draft, setDraft] = useState('');
  useEffect(() => setDraft(slot?.text?.content ?? ''), [sel]);
  const anims: { id: TextAnim; name: string }[] = [{ id: 'pop', name: 'Pop' }, { id: 'fade', name: 'Suave' }, { id: 'type', name: 'Digitando' }];
  const save = (content: string, anim?: TextAnim) => sel && useStore.getState().updateSlot(sel, { text: content ? { content, anim: anim ?? slot?.text?.anim ?? 'pop' } : undefined });
  return (
    <>
      <Head title="Texto" />
      <div className="panel-body">
        {!sel ? <p className="hint">Selecione um corte na timeline pra escrever um texto nele.</p> : (
          <>
            <div className="field">
              <label htmlFor="txt">Texto do corte</label>
              <input id="txt" type="text" value={draft} maxLength={40} placeholder="Ex.: POV: verão 2026"
                onChange={(e) => setDraft(e.target.value)} onBlur={() => save(draft)} onKeyDown={(e) => e.key === 'Enter' && save(draft)} />
            </div>
            <div className="field">
              <span className="lbl">Animação</span>
              <div className="seg">
                {anims.map((a) => <button key={a.id} aria-pressed={(slot?.text?.anim ?? 'pop') === a.id} onClick={() => save(draft, a.id)}>{a.name}</button>)}
              </div>
            </div>
            {slot?.text && <button className="btn small" onClick={() => { setDraft(''); save(''); }}>Remover texto</button>}
          </>
        )}
      </div>
    </>
  );
}

/* ---------------- Áudio ---------------- */
export function AudioPanel() {
  const audio = useStore((s) => s.audio);
  const reference = useStore((s) => s.reference);
  const bpm = useStore((s) => s.recipe.bpm);
  const input = useRef<HTMLInputElement>(null);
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
            if (f) useStore.getState().setAudio({ kind: 'file', url: URL.createObjectURL(f), name: f.name });
            e.target.value = '';
          }} />
        </div>
        {bpm && <p className="hint">Ritmo detectado: <b>{bpm} BPM</b>. As batidas aparecem como marcas na régua da timeline.</p>}
        <div className="callout">Use só músicas que você tem direito de usar. Ao postar, prefira o som oficial da própria rede (TikTok, Reels) pra evitar bloqueio.</div>
      </div>
    </>
  );
}
