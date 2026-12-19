// Gaveta da sobreposição selecionada: tamanho, lugar, giro, opacidade, mistura, animação pronta e trecho do vídeo.
import { useStore } from '../store';
import { KEY_PRESETS } from '../keyframes';
import { commitLayer, endLayerEdit, layerPreset, setLayer } from '../layers';
import type { LayerBlend } from '../types';

const BLENDS: { id: LayerBlend; name: string }[] = [
  { id: 'normal', name: 'Normal' }, { id: 'screen', name: 'Tela' }, { id: 'lighten', name: 'Clarear' }, { id: 'overlay', name: 'Sobrepor' },
  { id: 'soft-light', name: 'Luz suave' }, { id: 'multiply', name: 'Multiplicar' }, { id: 'darken', name: 'Escurecer' },
];

function Row({ id, label, value, min, max, step, show, onChange }: { id: string; label: string; value: number; min: number; max: number; step: number; show: string; onChange: (v: number) => void }) {
  return (
    <div className="field snd">
      <label htmlFor={id}><span>{label}</span><b>{show}</b></label>
      <input id={id} type="range" min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(+e.target.value)} onPointerUp={endLayerEdit} onKeyUp={endLayerEdit} onBlur={endLayerEdit} />
    </div>
  );
}

export function LayerPanel() {
  const L = useStore((s) => s.recipe.layers?.find((x) => x.id === s.selectedLayerId));
  if (!L) return <p className="hint">Toque numa sobreposição (na timeline ou no vídeo) pra ajustar.</p>;
  const set = (patch: Parameters<typeof setLayer>[1]) => setLayer(L.id, patch);
  return (
    <div className="panel-body">
      <p className="hint">{L.kind === 'image' ? 'Foto' : 'Vídeo'} · {L.name}. Arraste no vídeo pra mudar de lugar; a bolinha do canto muda o tamanho.</p>
      <Row id="l-scale" label="Tamanho" value={L.scale} min={0.1} max={3} step={0.01} show={Math.round(L.scale * 100) + '%'} onChange={(scale) => set({ scale })} />
      <Row id="l-x" label="Posição ↔" value={L.x} min={-1.5} max={1.5} step={0.01} show={Math.round(L.x * 100) + ''} onChange={(x) => set({ x })} />
      <Row id="l-y" label="Posição ↕" value={L.y} min={-1.5} max={1.5} step={0.01} show={Math.round(L.y * 100) + ''} onChange={(y) => set({ y })} />
      <Row id="l-rot" label="Girar" value={L.rot} min={-180} max={180} step={1} show={Math.round(L.rot) + '°'} onChange={(rot) => set({ rot })} />
      <Row id="l-op" label="Opacidade" value={L.opacity} min={0} max={1} step={0.01} show={Math.round(L.opacity * 100) + '%'} onChange={(opacity) => set({ opacity })} />
      <div className="field">
        <span className="lbl">Mistura</span>
        <div className="chips" role="group" aria-label="Mistura com o vídeo de baixo">
          {BLENDS.map((b) => <button key={b.id} className="chip" aria-pressed={(L.blend ?? 'normal') === b.id} onClick={() => commitLayer(L.id, { blend: b.id })}>{b.name}</button>)}
        </div>
        <p className="hint">"Tela" some com o preto: bom pra luz, poeira, letra branca em fundo preto.</p>
      </div>
      <div className="field">
        <span className="lbl">Animação (losangos)</span>
        <div className="chips" role="group" aria-label="Animação pronta">
          {KEY_PRESETS.map((p) => <button key={p.id} className="chip" onClick={() => layerPreset(L.id, p.id)}>{p.name}</button>)}
          {L.kf?.length ? <button className="chip" onClick={() => commitLayer(L.id, { kf: undefined })}>Sem animação</button> : null}
        </div>
      </div>
      {L.kind === 'video' && L.dur && L.dur > L.end - L.start + 0.1 && (
        <Row id="l-off" label="Começar o vídeo em" value={L.offset} min={0} max={Math.max(0, L.dur - (L.end - L.start))} step={0.05}
          show={L.offset.toFixed(1).replace('.', ',') + ' s'} onChange={(offset) => set({ offset })} />
      )}
      <p className="hint">Na timeline, arraste o bloco pra mudar quando aparece e puxe as pontas pra mudar a duração.</p>
    </div>
  );
}
