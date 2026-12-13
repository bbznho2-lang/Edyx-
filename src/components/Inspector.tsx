import { useStore, uid } from '../store';
import { sourceTime } from '../render/engine';
import { overlayById } from '../render/overlays';
import { seekTo } from '../render/engineRef';
import { EFFECTS, TRANSITIONS } from './Panels';
import { IconFrame, IconSlow, IconSplit, IconTrash } from './Icons';

const fmtT = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
import type { Slot } from '../types';

const SPEEDS: (Slot['speed'])[] = ['auto', 0.5, 0.75, 1, 1.5, 2];

export function splitAt(id: string, t: number) {
  const st = useStore.getState();
  st.commit((r) => {
    const i = r.slots.findIndex((s) => s.id === id);
    const s = r.slots[i];
    if (!s || t <= s.start + 0.1 || t >= s.end - 0.1) return r;
    const a = { ...s, end: t, transitionOut: 'cut' as const };
    const b = { ...s, id: uid(), start: t, clipOffset: s.clipOffset + (t - s.start), text: undefined };
    return { ...r, slots: [...r.slots.slice(0, i), a, b, ...r.slots.slice(i + 1)] };
  });
}

export function deleteSlot(id: string) {
  const st = useStore.getState();
  if (st.recipe.slots.length < 2) return;
  st.commit((r) => {
    const rem = r.slots.filter((s) => s.id !== id);
    let t = 0;
    return { ...r, slots: rem.map((s) => { const d = s.end - s.start; const n = { ...s, start: t, end: t + d }; t += d; return n; }) };
  });
  st.select(undefined);
}

function OverlayInspector({ id }: { id: string }) {
  const item = useStore((s) => s.recipe.overlays.find((o) => o.id === id));
  if (!item) return null;
  const def = overlayById(item.overlayId);
  const set = (p: Partial<typeof item>) => useStore.getState().commit((r) => ({ ...r, overlays: r.overlays.map((o) => (o.id === id ? { ...o, ...p } : o)) }));
  return (
    <aside className="inspector" aria-label="Ajustes do overlay">
      <div className="panel-head"><h2>Overlay · {def?.name}</h2>
        <span className="hint">{fmtT(item.start)} → {fmtT(item.end)} ({(item.end - item.start).toFixed(1)} s)</span></div>
      <div className="panel-body">
        <div className="field">
          <label htmlFor="ovop">Força: {Math.round(item.opacity * 100)}%</label>
          <input id="ovop" type="range" min={0.1} max={1} step={0.05} value={item.opacity} onChange={(e) => set({ opacity: +e.target.value })} />
        </div>
        <p className="hint">Na timeline: arraste o bloco pra mover e puxe as bordas pra mudar quanto tempo ele fica. Ele gruda nos cortes e nas batidas.</p>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <button className="btn small" onClick={() => {
            const st = useStore.getState();
            const dup = { ...item, id: uid(), start: item.end, end: Math.min(item.end + (item.end - item.start), st.recipe.slots[st.recipe.slots.length - 1]?.end ?? item.end) };
            if (dup.end - dup.start > 0.1) st.commit((r) => ({ ...r, overlays: [...r.overlays, dup] }));
          }}>Duplicar</button>
          <button className="btn small" onClick={() => { useStore.getState().commit((r) => ({ ...r, overlays: r.overlays.filter((o) => o.id !== id) })); useStore.getState().selectOverlay(undefined); }}><IconTrash size={16} /> Apagar</button>
        </div>
      </div>
    </aside>
  );
}

export function Inspector() {
  const slots = useStore((s) => s.recipe.slots);
  const selId = useStore((s) => s.selectedSlotId);
  const clips = useStore((s) => s.clips);
  const scenes = useStore((s) => s.scenes);
  const time = useStore((s) => s.time);
  const selOv = useStore((s) => s.selectedOverlayId);
  const i = slots.findIndex((s) => s.id === selId);
  const slot = slots[i];

  if (selOv) return <OverlayInspector id={selOv} />;
  if (!slot) {
    return (
      <aside className="inspector" aria-label="Ajustes">
        <div className="panel-head"><h2>Ajustes</h2></div>
        <div className="panel-body">
          <p className="hint">Clique num corte da timeline pra lapidar: trocar a cena, o enquadramento, a velocidade, o efeito, a transição e o overlay.</p>
          <div className="callout"><b>{slots.length} cortes</b> no edit. Atalhos: <b>espaço</b> toca e pausa, <b>Ctrl+Z</b> desfaz, <b>S</b> divide o corte na agulha, <b>Delete</b> apaga o corte selecionado. Arraste um corte sobre outro pra trocar as cenas.</div>
        </div>
      </aside>
    );
  }

  const set = (patch: Partial<Slot>) => useStore.getState().updateSlot(slot.id, patch);
  const clip = clips.find((c) => c.id === slot.clipId);
  const scene = scenes.find((x) => x.id === slot.sceneId);
  const dur = slot.end - slot.start;
  const info = clip ? sourceTime(slot, clip, 0) : null;
  const avail = info?.avail ?? 0;
  const rateShown = info?.rateValue ?? 1;
  const lo = scene ? scene.start : 0;
  const hi = scene ? Math.max(scene.start, scene.end - 0.3) : clip ? Math.max(0, clip.duration - 0.2) : 0;
  const fr = slot.frame ?? { x: 0, y: 0, zoom: 1 };
  const setFrame = (p: Partial<typeof fr>) => set({ frame: { ...fr, ...p } });

  return (
    <aside className="inspector" aria-label="Ajustes do corte">
      <div className="panel-head">
        <div className="slot-head">
          {clip ? <img src={scene?.thumb ?? clip.thumb} alt="" /> : <div style={{ width: 44, height: 78, borderRadius: 8, background: 'var(--surface-3)' }} />}
          <div>
            <h2>Corte {i + 1}</h2>
            <span className="hint">{dur.toFixed(2)} s · {slot.start.toFixed(2)}s → {slot.end.toFixed(2)}s</span>
          </div>
        </div>
      </div>
      <div className="panel-body">
        <div className="field">
          <span className="lbl">Cena</span>
          {clip ? (
            <p className="hint" style={{ color: 'var(--text)' }}>
              {clip.name}{scene ? ` · ${fmtT(scene.start)} a ${fmtT(scene.end)} (${(scene.end - scene.start).toFixed(1)}s)` : ''}
            </p>
          ) : <p className="hint">Sem cena. Escolha uma na aba Cenas.</p>}
          <button className="btn small" onClick={() => useStore.getState().setLeftTab('scenes')}>Trocar cena</button>
          {clip && hi > lo && (
            <>
              <label htmlFor="offset">Ponto de início: {fmtT(slot.clipOffset)}</label>
              <input id="offset" type="range" min={lo} max={hi} step={0.05} value={Math.min(hi, Math.max(lo, slot.clipOffset))}
                onChange={(e) => { set({ clipOffset: +e.target.value }); seekTo(slot.start + 0.01); }} />
            </>
          )}
        </div>

        {clip && (
          <div className="field">
            <span className="lbl row" style={{ justifyContent: 'space-between' }}>
              <span className="row" style={{ gap: 6 }}><IconFrame size={16} /> Enquadramento</span>
              <button className="btn small ghost" onClick={() => set({ frame: undefined })}>Centralizar</button>
            </span>
            <p className="hint">Arraste no preview pra mover a cena dentro do quadro.</p>
            <label htmlFor="fz">Zoom: {Math.round(fr.zoom * 100)}%</label>
            <input id="fz" type="range" min={1} max={3} step={0.01} value={fr.zoom} onChange={(e) => setFrame({ zoom: +e.target.value })} />
            <label htmlFor="fx2">Horizontal</label>
            <input id="fx2" type="range" min={-1} max={1} step={0.01} value={fr.x} onChange={(e) => setFrame({ x: +e.target.value })} />
            <label htmlFor="fy">Vertical</label>
            <input id="fy" type="range" min={-1} max={1} step={0.01} value={fr.y} onChange={(e) => setFrame({ y: +e.target.value })} />
          </div>
        )}

        <div className="field">
          <span className="lbl">Velocidade</span>
          <div className="seg tight">
            {SPEEDS.map((sp) => (
              <button key={String(sp)} aria-pressed={slot.speed === sp} onClick={() => set({ speed: sp })}>{sp === 'auto' ? 'Auto' : `${sp}x`}</button>
            ))}
          </div>
          {clip && info?.slowmo && (
            <div className="callout row" style={{ alignItems: 'flex-start' }}>
              <IconSlow size={18} />
              <span>A cena tem {avail.toFixed(1)}s a partir desse ponto e o corte pede {dur.toFixed(1)}s. Câmera lenta de <b>{rateShown.toFixed(2)}x</b> aplicada pra completar sem repetir imagem.</span>
            </div>
          )}
          {clip && !info?.slowmo && slot.speed === 'auto' && <p className="hint">Auto: se a cena for mais curta que o corte, o Edyx aplica câmera lenta sozinho.</p>}
        </div>

        <div className="field">
          <label htmlFor="fx">Efeito</label>
          <select id="fx" value={slot.effect} onChange={(e) => set({ effect: e.target.value as Slot['effect'] })}>
            {EFFECTS.map((e) => <option key={e.id} value={e.id}>{e.name} · {e.desc}</option>)}
          </select>
          {slot.effect !== 'none' && (
            <>
              <label htmlFor="int">Intensidade: {Math.round(slot.intensity * 100)}%</label>
              <input id="int" type="range" min={0} max={2} step={0.05} value={slot.intensity} onChange={(e) => set({ intensity: +e.target.value })} />
            </>
          )}
        </div>

        <div className="field">
          <label htmlFor="tr">Transição pro próximo</label>
          <select id="tr" value={slot.transitionOut} onChange={(e) => set({ transitionOut: e.target.value as Slot['transitionOut'] })}>
            {TRANSITIONS.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </div>

        <div className="field">
          <span className="lbl">Overlay</span>
          <p className="hint">Overlays ficam na própria faixa da timeline: arraste da biblioteca e estique o bloco pelo tempo que quiser.</p>
          <button className="btn" onClick={() => useStore.getState().setLeftTab('overlays')}>Abrir overlays</button>
        </div>

        <div className="field">
          <span className="lbl">Corte</span>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <button className="btn small" disabled={time <= slot.start + 0.1 || time >= slot.end - 0.1} onClick={() => splitAt(slot.id, time)}><IconSplit size={16} /> Dividir na agulha</button>
            <button className="btn small" disabled={i === slots.length - 1} onClick={() => useStore.getState().commit((r) => {
              const a = r.slots[i], b = r.slots[i + 1];
              return { ...r, slots: [...r.slots.slice(0, i), { ...a, end: b.end, transitionOut: b.transitionOut }, ...r.slots.slice(i + 2)] };
            })}>Juntar com o próximo</button>
            <button className="btn small" disabled={slots.length < 2} onClick={() => deleteSlot(slot.id)}><IconTrash size={16} /> Apagar</button>
          </div>
        </div>
      </div>
    </aside>
  );
}
