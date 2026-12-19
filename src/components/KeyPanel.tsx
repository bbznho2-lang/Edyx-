// Gaveta "Keyframes" do corte (como a animação por losangos do CapCut): movimentos prontos de um toque e, na agulha,
// zoom, posição, giro e opacidade. Mexer num controle com a agulha fora de um losango cria um losango ali.
import { useStore } from '../store';
import { seekTo } from '../render/engineRef';
import { KEY_PRESETS, applyPreset, clearKeys, endKeyEdit, keyIndexAt, keyValues, localOf, setKeyValue, toggleKey } from '../keyframes';

const n2 = (v: number) => v.toFixed(2).replace('.', ',');

function Row({ id, label, value, min, max, step, show, onChange }: { id: string; label: string; value: number; min: number; max: number; step: number; show: string; onChange: (v: number) => void }) {
  return (
    <div className="field snd">
      <label htmlFor={id}><span>{label}</span><b>{show}</b></label>
      <input id={id} type="range" min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(+e.target.value)} onPointerUp={endKeyEdit} onKeyUp={endKeyEdit} onBlur={endKeyEdit} />
    </div>
  );
}

export function KeyPanel() {
  const slotId = useStore((s) => s.selectedSlotId);
  const slot = useStore((s) => s.recipe.slots.find((x) => x.id === s.selectedSlotId));
  const index = useStore((s) => s.recipe.slots.findIndex((x) => x.id === s.selectedSlotId));
  const time = useStore((s) => s.time);
  if (!slot || !slotId) return <p className="hint">Toque num corte da timeline pra animar ele.</p>;
  const inside = time >= slot.start - 0.001 && time <= slot.end + 0.001;
  const local = localOf(slot, time);
  const here = keyIndexAt(slot, local) >= 0;
  const v = keyValues(slot.kf, local);
  const keys = slot.kf ?? [];
  const set = (patch: Parameters<typeof setKeyValue>[1]) => { if (!inside) seekTo(slot.start + 0.01); setKeyValue(slotId, patch); };
  return (
    <div className="panel-body keys">
      <p className="hint">Corte {index + 1} · agulha em <b>{n2(local)} s</b> do corte · {keys.length ? `${keys.length} losango(s)` : 'sem losangos'}</p>
      <div className="field">
        <span className="lbl">Movimentos prontos</span>
        <div className="chips" role="group" aria-label="Movimentos prontos">
          {KEY_PRESETS.map((p) => <button key={p.id} className="chip" onClick={() => { applyPreset(slotId, p.id); seekTo(slot.start + 0.01); useStore.getState().setPlaying(true); }}>{p.name}</button>)}
        </div>
      </div>
      <div className="key-bar">
        <button className={`btn${here ? ' primary' : ''}`} disabled={!inside} onClick={() => toggleKey(slotId)} aria-pressed={here}>
          <span className="diamond" aria-hidden="true">{here ? '◆' : '◇'}</span> {here ? 'Tirar losango daqui' : 'Pôr losango aqui'}
        </button>
        {keys.length > 0 && <button className="btn small" onClick={() => clearKeys(slotId)}>Tirar todos</button>}
      </div>
      {keys.length > 0 && (
        <div className="key-list" role="group" aria-label="Losangos do corte">
          {keys.map((k, i) => (
            <button key={i} className={`chip${Math.abs(k.t - local) < 0.04 ? ' on' : ''}`} onClick={() => seekTo(slot.start + k.t)}>◆ {n2(k.t)} s</button>
          ))}
        </div>
      )}
      <p className="hint">{inside ? 'Mexa abaixo: o valor vale pra esse ponto do corte. Ponha a agulha em outro ponto e mude de novo: o Edyx anda suave de um pro outro.' : 'A agulha está fora desse corte: mexer leva ela pro começo dele.'}</p>
      <Row id="k-zoom" label="Zoom" value={v.zoom} min={0.5} max={3} step={0.01} show={Math.round(v.zoom * 100) + '%'} onChange={(z) => set({ zoom: z })} />
      <Row id="k-x" label="Posição ↔" value={v.x} min={-1} max={1} step={0.01} show={Math.round(v.x * 100) + ''} onChange={(x) => set({ x })} />
      <Row id="k-y" label="Posição ↕" value={v.y} min={-1} max={1} step={0.01} show={Math.round(v.y * 100) + ''} onChange={(y) => set({ y })} />
      <Row id="k-rot" label="Girar" value={v.rot} min={-180} max={180} step={1} show={Math.round(v.rot) + '°'} onChange={(rot) => set({ rot })} />
      <Row id="k-op" label="Opacidade" value={v.opacity} min={0} max={1} step={0.01} show={Math.round(v.opacity * 100) + '%'} onChange={(opacity) => set({ opacity })} />
    </div>
  );
}
