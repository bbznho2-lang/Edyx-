import { useStore, uid } from '../store';
import { sourceTime } from '../render/engine';
import { overlayById } from '../render/overlays';
import { seekTo } from '../render/engineRef';
import { EFFECTS, TRANSITIONS, TextEditor } from './Panels';
import { IconFrame, IconMagic, IconSlow, IconTrash } from './Icons';
import { runFix } from '../fix';
import { useEffect, useState } from 'react';
import { CURVES, curvePath, type CurveId } from '../render/speed';

const fmtT = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
import type { Slot } from '../types';
import { readRefCamera } from '../analysis/refCamera';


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

/** Duplica o corte logo depois dele (o resto do edit anda pra frente). */
export function duplicateSlot(id: string) {
  const st = useStore.getState();
  const i = st.recipe.slots.findIndex((s) => s.id === id);
  if (i < 0) return;
  const s = st.recipe.slots[i];
  const d = s.end - s.start;
  const copy = { ...s, id: uid(), start: s.end, end: s.end + d };
  st.commit((r) => ({ ...r, slots: [...r.slots.slice(0, i + 1), copy, ...r.slots.slice(i + 1).map((x) => ({ ...x, start: x.start + d, end: x.end + d }))] }));
  st.select(copy.id);
}

/** Troca a imagem do corte com a do vizinho (o tempo do corte continua o da referência). */
export function moveSlot(id: string, dir: -1 | 1) {
  const st = useStore.getState();
  const i = st.recipe.slots.findIndex((s) => s.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= st.recipe.slots.length) return;
  const pick = (x: Slot) => ({ clipId: x.clipId, clipOffset: x.clipOffset, clipEnd: x.clipEnd, sceneId: x.sceneId, frame: x.frame, effect: x.effect, intensity: x.intensity, speed: x.speed, curve: x.curve, smooth: x.smooth });
  st.commit((r) => {
    const a = r.slots[i], b = r.slots[j];
    return { ...r, slots: r.slots.map((x, k) => (k === i ? { ...x, ...pick(b) } : k === j ? { ...x, ...pick(a) } : x)) };
  });
  st.select(st.recipe.slots[j].id);
  seekTo(st.recipe.slots[j].start + 0.01);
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

export type Tab = 'video' | 'speed' | 'anim';

/** Velocidade estilo CapCut: Normal (um valor) ou Curva (a velocidade muda ao longo do corte). */
function SpeedTab({ slot, set }: { slot: Slot; set: (p: Partial<Slot>) => void }) {
  const clips = useStore((s) => s.clips);
  const clip = clips.find((c) => c.id === slot.clipId);
  const mode: 'normal' | 'curve' = slot.curve && slot.curve !== 'none' ? 'curve' : 'normal';
  const dur = slot.end - slot.start;
  const info = clip ? sourceTime(slot, clip, 0) : null;
  const auto = slot.speed === 'auto';
  const val = auto ? info?.rateValue ?? 1 : (slot.speed as number);
  // slider em escala log: 0,1x … 4x
  const toPos = (v: number) => Math.log2(v);
  const fromPos = (x: number) => Math.round(2 ** x * 100) / 100;
  return (
    <>
      <div className="seg">
        <button aria-pressed={mode === 'normal'} onClick={() => set({ curve: 'none' })}>Normal</button>
        <button aria-pressed={mode === 'curve'} onClick={() => set({ curve: slot.curve && slot.curve !== 'none' ? slot.curve : 'suave' })}>Curva</button>
      </div>

      {mode === 'normal' ? (
        <div className="field">
          <label htmlFor="spd">Velocidade: <b>{val.toFixed(2)}x</b>{auto ? ' (automática)' : ''}</label>
          <input id="spd" type="range" min={-3.32} max={2} step={0.01} value={toPos(val)}
            onChange={(e) => set({ speed: fromPos(+e.target.value) })} />
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="hint">0,1x</span><span className="hint">1x</span><span className="hint">4x</span>
          </div>
          <div className="seg">
            {[0.25, 0.5, 0.75, 1, 1.5, 2].map((v) => <button key={v} aria-pressed={!auto && slot.speed === v} onClick={() => set({ speed: v })}>{v}x</button>)}
          </div>
          <label className="switch"><input type="checkbox" checked={auto} onChange={(e) => set({ speed: e.target.checked ? 'auto' : val })} />
            <span>Automática: fica lenta só se a cena for mais curta que o corte</span></label>
        </div>
      ) : (
        <div className="field">
          <span className="lbl">Curvas</span>
          <div className="curves">
            {CURVES.filter((c) => c.id !== 'none').map((c) => (
              <button key={c.id} className={`curve${slot.curve === c.id ? ' active' : ''}`} onClick={() => set({ curve: c.id as CurveId })} title={c.desc}>
                <svg viewBox="0 0 80 36" aria-hidden="true"><path d={curvePath(c.id, 80, 36)} /></svg>
                <span>{c.name}</span>
              </button>
            ))}
          </div>
          <p className="hint">{CURVES.find((c) => c.id === slot.curve)?.desc}. A velocidade muda aos poucos, sem tranco.</p>
          <label htmlFor="spd2">Velocidade média: <b>{val.toFixed(2)}x</b></label>
          <input id="spd2" type="range" min={-3.32} max={1} step={0.01} value={toPos(val)} onChange={(e) => set({ speed: fromPos(+e.target.value) })} />
        </div>
      )}

      <label className="switch big">
        <input type="checkbox" checked={slot.smooth !== false} onChange={(e) => set({ smooth: e.target.checked })} />
        <span><b>Câmera lenta lisa</b><br /><span className="hint">Cria os quadros do meio movendo a imagem (fluxo óptico), como o slow-mo do CapCut. Ligada em todo trecho lento.</span></span>
      </label>

      {clip && info && info.slowmo && (
        <div className="callout row" style={{ alignItems: 'flex-start' }}>
          <IconSlow size={18} />
          <span>Corte de {dur.toFixed(1)}s usando {(info.rateValue * dur).toFixed(1)}s da cena{info.avail < dur && auto ? ' (a cena é curta, então fica lenta pra completar)' : ''}.</span>
        </div>
      )}
      <button className="btn small" onClick={() => {
        const { curve, speed, smooth } = slot;
        useStore.getState().commit((r) => ({ ...r, slots: r.slots.map((x) => ({ ...x, curve, speed, smooth })) }));
      }}>Usar essa velocidade em todos os cortes</button>
    </>
  );
}

export function Inspector({ initial = 'video' }: { initial?: Tab } = {}) {
  const slots = useStore((s) => s.recipe.slots);
  const selId = useStore((s) => s.selectedSlotId);
  const clips = useStore((s) => s.clips);
  const scenes = useStore((s) => s.scenes);
  const selOv = useStore((s) => s.selectedOverlayId);
  const selTx = useStore((s) => s.selectedTextId);
  const [tab, setTab] = useState<Tab>(initial);
  useEffect(() => setTab(initial), [initial]);
  const i = slots.findIndex((s) => s.id === selId);
  const slot = slots[i];

  if (selOv) return <OverlayInspector id={selOv} />;
  if (selTx) return (
    <aside className="inspector" aria-label="Ajustes do texto">
      <div className="panel-head"><h2>Texto</h2></div>
      <div className="panel-body"><TextEditor id={selTx} /></div>
    </aside>
  );
  if (!slot) {
    return (
      <aside className="inspector" aria-label="Ajustes">
        <div className="panel-head"><h2>Ajustes</h2></div>
        <div className="panel-body">
          <p className="hint">Clique num corte da timeline pra ajustar a cena, o enquadramento, a velocidade, o efeito e a transição. Clique num bloco de overlay pra ajustar o overlay.</p>
          <div className="callout"><b>{slots.length} cortes</b>. Atalhos: <b>espaço</b> toca e pausa, <b>Ctrl+Z</b> desfaz, <b>S</b> divide na agulha, <b>Delete</b> apaga o que estiver selecionado.</div>
        </div>
      </aside>
    );
  }

  const set = (patch: Partial<Slot>) => useStore.getState().updateSlot(slot.id, patch);
  const clip = clips.find((c) => c.id === slot.clipId);
  const scene = scenes.find((x) => x.id === slot.sceneId);
  const dur = slot.end - slot.start;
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
        {slot.mismatch && <div className="callout warn">Sem cena parecida com a referência aqui: {slot.mismatch}. Troque na aba Cenas, ou marque mais cenas do personagem.</div>}
        <div className="tabs" role="tablist">
          {([['video', 'Vídeo'], ['speed', 'Velocidade'], ['anim', 'Animação']] as [Tab, string][]).map(([id, name]) => (
            <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{name}</button>
          ))}
        </div>
      </div>
      <div className="panel-body">
        {tab === 'video' && (
          <>
            <div className="field">
              <span className="lbl">Cena</span>
              {clip ? (
                <p className="hint" style={{ color: 'var(--text)' }}>
                  {clip.name}{scene ? ` · ${fmtT(scene.start)} a ${fmtT(scene.end)} (${(scene.end - scene.start).toFixed(1)}s)` : ''}
                </p>
              ) : <p className="hint">Sem cena. Escolha uma na aba Cenas.</p>}
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <button className="btn small primary" onClick={() => void runFix(slot.id)}><IconMagic size={16} /> Corrigir com IA</button>
                <button className="btn small" onClick={() => useStore.getState().setLeftTab('scenes')}>Trocar cena</button>
              </div>
              {clip && hi > lo && (
                <>
                  <label htmlFor="offset">Ponto de início: {fmtT(slot.clipOffset)}</label>
                  <input id="offset" type="range" min={lo} max={hi} step={0.05} value={Math.min(hi, Math.max(lo, slot.clipOffset))}
                    onChange={(e) => { set({ clipOffset: +e.target.value }); seekTo(slot.start + 0.01); }} />
                </>
              )}
            </div>
            {slot.keys && slot.keys.length > 1 && <MeasuredKeys slot={slot} set={set} />}
            {!slot.flat && slot.end - slot.start >= 0.2 && !(slot.keys && slot.keys.length > 1 && slot.keysOn !== false) && (
              <CamSwitch slot={slot} set={set} />
            )}
            {clip && (
              <div className="field">
                <span className="lbl row" style={{ justifyContent: 'space-between' }}>
                  <span className="row" style={{ gap: 6 }}><IconFrame size={16} /> Enquadramento</span>
                  <button className="btn small ghost" onClick={() => set({ frame: undefined })}>Centralizar</button>
                </span>
                <p className="hint">Arraste no player pra mover a cena dentro do quadro.</p>
                <label htmlFor="fz">Zoom: {Math.round(fr.zoom * 100)}%</label>
                <input id="fz" type="range" min={1} max={3} step={0.01} value={fr.zoom} onChange={(e) => setFrame({ zoom: +e.target.value })} />
                <label htmlFor="fx2">Horizontal</label>
                <input id="fx2" type="range" min={-1} max={1} step={0.01} value={fr.x} onChange={(e) => setFrame({ x: +e.target.value })} />
                <label htmlFor="fy">Vertical</label>
                <input id="fy" type="range" min={-1} max={1} step={0.01} value={fr.y} onChange={(e) => setFrame({ y: +e.target.value })} />
                <label htmlFor="frot">Girar: {Math.round(fr.rot ?? 0)}°</label>
                <div className="row">
                  <input id="frot" type="range" min={-180} max={180} step={1} value={fr.rot ?? 0} onChange={(e) => setFrame({ rot: +e.target.value })} />
                  <button className="btn small" onClick={() => setFrame({ rot: (((fr.rot ?? 0) + 90 + 180) % 360) - 180 })}>+90°</button>
                </div>
              </div>
            )}
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <button className="btn small" onClick={() => moveSlot(slot.id, -1)} disabled={i === 0}>← Mover</button>
              <button className="btn small" onClick={() => moveSlot(slot.id, 1)} disabled={i === slots.length - 1}>Mover →</button>
              <button className="btn small" onClick={() => duplicateSlot(slot.id)}>Duplicar</button>
              <button className="btn small" onClick={() => deleteSlot(slot.id)}><IconTrash size={16} /> Apagar</button>
            </div>
          </>
        )}

        {tab === 'speed' && <SpeedTab slot={slot} set={set} />}

        {tab === 'anim' && (
          <>
            <div className="field">
              <span className="lbl">Efeito</span>
              <div className="grid2 tight">
                {EFFECTS.map((e) => (
                  <button key={e.id} className={`chip-card${slot.effect === e.id ? ' active' : ''}`} onClick={() => set({ effect: e.id })}>{e.name}</button>
                ))}
              </div>
              {slot.effect !== 'none' && (
                <>
                  <label htmlFor="int">Intensidade: {Math.round(slot.intensity * 100)}%</label>
                  <input id="int" type="range" min={0} max={2} step={0.05} value={slot.intensity} onChange={(e) => set({ intensity: +e.target.value })} />
                </>
              )}
            </div>
            <div className="field">
              <span className="lbl">Transição pro próximo corte</span>
              <div className="grid2 tight">
                {TRANSITIONS.map((t) => (
                  <button key={t.id} className={`chip-card${slot.transitionOut === t.id ? ' active' : ''}`} onClick={() => set({ transitionOut: t.id })}>{t.name}</button>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}

/**
 * Keyframes medidos quadro a quadro na referência: resumo do que foi achado, gráfico do zoom, giro e luz ao longo
 * do corte, e um botão pra usar ou não (desligado volta pro enquadramento simples).
 */
/** Movimento de câmera da referência: lido só quando a pessoa liga (lia em toda análise, ~2,5 min, pra uma opção
 * que vem desligada). Projeto antigo já tem o caminho guardado em slot.cam. */
function CamSwitch({ slot, set }: { slot: Slot; set: (p: Partial<Slot>) => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const toggle = async (on: boolean) => {
    setMsg('');
    if (!on || (slot.cam && slot.cam.length > 1)) { set({ camOn: on }); return; }
    const st = useStore.getState();
    const ref = st.reference?.url;
    if (!ref) { setMsg('A referência não está neste aparelho.'); return; }
    setBusy(true);
    try {
      const [c] = await readRefCamera(ref, [slot], st.recipe.fps ?? 30);
      if (c && c.length > 1) set({ cam: c, camOn: true });
      else setMsg('A câmera da referência fica parada neste corte.');
    } catch (e) { setMsg('Não consegui ler o movimento da referência.'); console.warn('[edyx] câmera', e); }
    finally { setBusy(false); }
  };
  return (
    <div className="field">
      <label className="switch">
        <input type="checkbox" checked={slot.camOn === true} disabled={busy} onChange={(e) => void toggle(e.target.checked)} />
        <span>{busy ? 'Lendo o movimento da referência…' : 'Imitar o movimento de câmera da referência (desligado: a cena fica como foi filmada)'}</span>
      </label>
      {msg && <span className="hint">{msg}</span>}
    </div>
  );
}

function MeasuredKeys({ slot, set }: { slot: import('../types').Slot; set: (p: Partial<import('../types').Slot>) => void }) {
  const keys = slot.keys!;
  const on = slot.keysOn !== false;
  const dur = slot.end - slot.start;
  const zoom = keys.map((k) => 1 / k.hf), z0 = Math.min(...zoom), z1 = Math.max(...zoom);
  const rots = keys.map((k) => k.rot), r0 = Math.min(...rots), r1 = Math.max(...rots);
  const xs = keys.map((k) => k.cx), moved = Math.max(...xs) - Math.min(...xs) > 0.03 || Math.max(...keys.map((k) => k.cy)) - Math.min(...keys.map((k) => k.cy)) > 0.03;
  const flashes = keys.filter((k) => k.off > 0.5).length;
  const blur = keys.filter((k) => k.blur).length, mb = keys.filter((k) => k.mb).length, rgb = keys.filter((k) => k.rgb).length;
  const items = [
    z1 / z0 > 1.04 && `zoom ${z0.toFixed(2).replace('.', ',')}x → ${z1.toFixed(2).replace('.', ',')}x`,
    moved && 'câmera andando',
    r1 - r0 > 0.8 && `giro de ${r0.toFixed(1).replace('.', ',')}° a ${r1.toFixed(1).replace('.', ',')}°`,
    flashes > 0 && `${flashes} quadro(s) de flash`,
    blur > 0 && `desfoque em ${blur} quadro(s)`,
    mb > 0 && `motion blur em ${mb} quadro(s)`,
    rgb > 0 && `RGB split em ${rgb} quadro(s)`,
  ].filter(Boolean) as string[];
  // gráfico: zoom (cheio), giro (tracejado) e luz (pontos de flash)
  const W = 240, H = 56;
  const px = (t: number) => (t / dur) * W;
  const norm = (v: number, a: number, b: number) => (b - a < 1e-6 ? H / 2 : H - 6 - ((v - a) / (b - a)) * (H - 12));
  const path = (vals: number[], a: number, b: number) => keys.map((k, i) => `${i ? 'L' : 'M'}${px(k.t).toFixed(1)},${norm(vals[i], a, b).toFixed(1)}`).join(' ');
  return (
    <div className="field measured">
      <span className="lbl">Movimento medido na referência</span>
      <p className="hint" style={{ margin: 0 }}>{keys.length} keyframes, um por quadro{items.length ? `: ${items.join(', ')}` : ' (plano parado)'}.</p>
      <svg className="kf-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Zoom, giro e flashes ao longo do corte">
        <path d={path(zoom, z0, z1)} className="kf-zoom" />
        {r1 - r0 > 0.3 && <path d={path(rots, r0, r1)} className="kf-rot" />}
        {keys.filter((k) => k.off > 0.5).map((k, i) => <circle key={i} cx={px(k.t)} cy={8} r={3} className="kf-flash" />)}
      </svg>
      <div className="kf-legend"><span className="z">zoom</span>{r1 - r0 > 0.3 && <span className="r">giro</span>}{flashes > 0 && <span className="f">flash</span>}</div>
      <label className="switch">
        <input type="checkbox" checked={on} onChange={(e) => set({ keysOn: e.target.checked })} />
        <span>Usar o movimento, a luz e o desfoque medidos {on ? '' : '(desligado: vale o enquadramento abaixo)'}</span>
      </label>
    </div>
  );
}
