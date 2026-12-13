import { useStore, uid } from '../store';
import { sourceTime } from '../render/engine';
import { overlayById } from '../render/overlays';
import { seekTo } from '../render/engineRef';
import { EFFECTS, TRANSITIONS } from './Panels';
import { IconSlow, IconSplit, IconTrash } from './Icons';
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

export function Inspector() {
  const slots = useStore((s) => s.recipe.slots);
  const selId = useStore((s) => s.selectedSlotId);
  const clips = useStore((s) => s.clips);
  const time = useStore((s) => s.time);
  const i = slots.findIndex((s) => s.id === selId);
  const slot = slots[i];

  if (!slot) {
    return (
      <aside className="inspector" aria-label="Ajustes">
        <div className="panel-head"><h2>Ajustes</h2></div>
        <div className="panel-body">
          <p className="hint">Clique num corte da timeline pra lapidar: trocar o clipe, o trecho, a velocidade, o efeito, a transição e o overlay.</p>
          <div className="callout"><b>{slots.length} cortes</b> no edit. Atalhos: <b>espaço</b> toca e pausa, <b>Ctrl+Z</b> desfaz, <b>S</b> divide o corte na agulha, <b>Delete</b> apaga o corte selecionado. Arraste um corte sobre outro pra trocar os clipes.</div>
        </div>
      </aside>
    );
  }

  const set = (patch: Partial<Slot>) => useStore.getState().updateSlot(slot.id, patch);
  const clip = clips.find((c) => c.id === slot.clipId);
  const dur = slot.end - slot.start;
  const info = clip ? sourceTime(slot, clip, 0) : null;
  const avail = clip ? clip.duration - slot.clipOffset : 0;
  const rateShown = clip ? (slot.speed === 'auto' ? Math.min(1, avail / dur) : Math.min(slot.speed, avail / dur)) : 1;
  const ov = overlayById(slot.overlay?.id);

  return (
    <aside className="inspector" aria-label="Ajustes do corte">
      <div className="panel-head">
        <div className="slot-head">
          {clip ? <img src={clip.thumb} alt="" /> : <div style={{ width: 44, height: 78, borderRadius: 8, background: 'var(--surface-3)' }} />}
          <div>
            <h2>Corte {i + 1}</h2>
            <span className="hint">{dur.toFixed(2)} s · {slot.start.toFixed(2)}s → {slot.end.toFixed(2)}s</span>
          </div>
        </div>
      </div>
      <div className="panel-body">
        <div className="field">
          <label htmlFor="clipsel">Clipe</label>
          <select id="clipsel" value={slot.clipId ?? ''} onChange={(e) => set({ clipId: e.target.value || undefined, clipOffset: 0 })}>
            <option value="">Sem clipe</option>
            {clips.map((c, k) => <option key={c.id} value={c.id}>{k + 1}. {c.name}</option>)}
          </select>
        </div>
        {clip && (
          <div className="field">
            <label htmlFor="offset">Trecho do clipe: começa em {slot.clipOffset.toFixed(1)}s</label>
            <input id="offset" type="range" min={0} max={Math.max(0, clip.duration - 0.2)} step={0.05} value={slot.clipOffset}
              onChange={(e) => { set({ clipOffset: +e.target.value }); seekTo(slot.start + 0.01); }} />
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
              <span>O trecho tem {avail.toFixed(1)}s e o corte pede {dur.toFixed(1)}s. Câmera lenta de <b>{rateShown.toFixed(2)}x</b> aplicada pra completar sem repetir imagem.</span>
            </div>
          )}
          {clip && !info?.slowmo && slot.speed === 'auto' && <p className="hint">Auto: se o clipe for mais curto que o corte, o Edyx aplica câmera lenta sozinho.</p>}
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
          {ov ? (
            <>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <b>{ov.name}</b>
                <button className="btn small" onClick={() => set({ overlay: undefined })}>Tirar</button>
              </div>
              <label htmlFor="ovop">Força: {Math.round(slot.overlay!.opacity * 100)}%</label>
              <input id="ovop" type="range" min={0.1} max={1} step={0.05} value={slot.overlay!.opacity} onChange={(e) => set({ overlay: { ...slot.overlay!, opacity: +e.target.value } })} />
            </>
          ) : (
            <button className="btn" onClick={() => useStore.getState().setLeftTab('overlays')}>Escolher overlay</button>
          )}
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
