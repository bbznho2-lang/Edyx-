// Tela de resultado: abre logo depois que o Edyx monta o edit. Mostra o edit pronto ao lado da referência
// (no mesmo tempo), o que foi copiado, o que pede conferência e a linha do tempo lida da referência.
// O editor é só pra ajuste fino: abre pelo botão "Ajustar".
import { useEffect, useState } from 'react';
import { totalDuration, useStore } from '../store';
import { Preview } from './Preview';
import { ExportModal } from './ExportModal';
import { seekTo } from '../render/engineRef';
import { TRANSITIONS, EFFECTS } from '../render/fx';
import { IconExport } from './Icons';
import { castRule, distribute } from '../analysis/match';
import { overlayById } from '../render/overlays';
import { runFix } from '../fix';

const ts = (t: number) => {
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0')}`;
};

export function Result() {
  const recipe = useStore((s) => s.recipe);
  const projectName = useStore((s) => s.projectName);
  const reference = useStore((s) => s.reference);
  const notice = useStore((s) => s.notice);
  const [exporting, setExporting] = useState(false);
  const [showTimeline, setShowTimeline] = useState(false);

  // abre comparando lado a lado
  useEffect(() => { if (reference && useStore.getState().compare === 'off') useStore.setState({ compare: 'side' }); }, [reference]);

  const slots = recipe.slots;
  const texts = recipe.texts ?? [];
  const trans = slots.filter((s, i) => i < slots.length - 1 && s.transitionOut !== 'cut').length;
  const slow = slots.filter((s) => s.speed !== 'auto' && (s.speed as number) < 0.95).length;
  const fx = slots.filter((s) => s.effect !== 'none').length;
  const mismatch = slots.map((s, i) => ({ s, i })).filter((x) => x.s.mismatch);
  const trChecks = slots.map((s, i) => ({ s, i })).filter((x) => x.s.trReview?.frames.length);
  const review = texts.filter((t) => t.review);
  const drafts = recipe.textDrafts?.length ?? 0;
  const empty = slots.filter((s) => !s.clipId).length;
  const aligned = slots.filter((s) => s.aligned).length;
  const ovNames = [...new Set((recipe.overlays ?? []).map((o) => overlayById(o.overlayId)?.name ?? o.overlayId))];
  const clipName = (id?: string) => useStore.getState().clips.find((c) => c.id === id)?.name ?? 'vídeo';
  const notFound = aligned ? slots.map((s, i) => ({ s, i })).filter((x) => !x.s.aligned && x.s.clipId) : [];

  const tName = (id: string) => TRANSITIONS.find((t) => t.id === id)?.name ?? id;
  const eName = (id: string) => EFFECTS.find((e) => e.id === id)?.name ?? id;
  // linha do tempo da referência: tudo no mesmo relógio
  const events = [
    ...slots.map((s, i) => ({ t: s.start, what: `Corte ${i + 1} começa (${(s.end - s.start).toFixed(3)} s)`
      + (s.aligned ? ` · achado em ${clipName(s.clipId)} ${ts(s.aligned.at)}` : '')
      + (s.speed !== 'auto' && (s.speed as number) !== 1 ? ` · ${String(s.speed).replace('.', ',')}x` : '')
      + (s.aligned?.curve ? ` · curva ${s.aligned.curve}` : '')
      + (s.aligned && Math.abs(s.aligned.zoom - 1) > 0.04 ? ` · zoom ${s.aligned.zoom.toFixed(2).replace('.', ',')}x` : '')
      + (s.aligned?.flip ? ' · espelhado' : '')
      + (s.look?.exact ? ' · cor da referência' : '')
      + (s.effect !== 'none' ? ` · ${eName(s.effect)}` : '') })),
    ...slots.filter((s, i) => i < slots.length - 1 && s.transitionOut !== 'cut').map((s) => ({ t: s.end, what: `Transição: ${tName(s.transitionOut)}` })),
    ...(recipe.overlays ?? []).map((o) => ({ t: o.start, what: `Overlay ${overlayById(o.overlayId)?.name ?? o.overlayId} até ${ts(o.end)} (${Math.round(o.opacity * 100)}%)` })),
    ...texts.map((t) => ({ t: t.start, what: `Texto “${t.content.replace(/\n/g, ' ')}” até ${ts(t.end)}` })),
  ].sort((a, b) => a.t - b.t);

  function adjust(slotId?: string) {
    const st = useStore.getState();
    st.setPlaying(false);
    if (slotId) { st.select(slotId); const s = st.recipe.slots.find((x) => x.id === slotId); if (s) seekTo(s.start + 0.01); }
    useStore.setState({ compare: 'off' });
    st.setScreen('editor');
  }

  return (
    <div className="result">
      <header className="m-top result-top">
        <button className="icon-btn" onClick={() => useStore.getState().setScreen('editor')} aria-label="Voltar ao editor" title="Voltar ao editor">←</button>
        <span className="m-name">{projectName || 'Edit'}</span>
        <button className="btn small" onClick={() => adjust()}>Ajustar</button>
        <button className="btn primary small" onClick={() => { useStore.getState().setPlaying(false); setExporting(true); }}><IconExport size={16} /> Exportar</button>
      </header>
      <div className="result-main">
        <Preview />
        <aside className="result-side" aria-label="Resumo do edit">
          <h2>Edit montado a partir da referência</h2>
          <ul className="facts">
            {aligned > 0 && <li><b>{aligned}</b> de {slots.length} cortes achados quadro a quadro nos seus vídeos (momento, velocidade, zoom, espelho e cor medidos)</li>}
            {slots.some((x) => x.keys?.length) && <li><b>{slots.filter((x) => x.keys?.length).length}</b> cortes com keyframes em todo quadro (movimento de câmera, giro, flashes, desfoque, RGB split)</li>}
            <li><b>{slots.length}</b> cortes no tempo da referência{recipe.fps ? ` (${+recipe.fps.toFixed(2)} qps)` : ''}</li>
            <li><b>{trans}</b> transições copiadas</li>
            <li><b>{slow}</b> trechos em slowed (liso)</li>
            <li><b>{fx}</b> cortes com efeito</li>
            {ovNames.length > 0 && <li><b>{recipe.overlays.length}</b> overlay(s) medido(s) por cima da imagem: {ovNames.join(', ')}</li>}
            <li><b>{texts.length}</b> textos com tempo e estilo</li>
            <li><b>{totalDuration(recipe).toFixed(2)} s</b> com a música da referência</li>
          </ul>
          <People />
          <label className="switch">
            <input type="checkbox" checked={recipe.matchColor === true} onChange={(e) => useStore.getState().commit((r) => ({ ...r, matchColor: e.target.checked }))} />
            <span>Puxar a cor de cada corte pra cor da referência (suave)</span>
          </label>

          {(mismatch.length > 0 || trChecks.length > 0 || review.length > 0 || empty > 0 || drafts > 0 || notFound.length > 0) && (
            <div className="checks">
              <h3>Pra conferir</h3>
              {empty > 0 && <p className="hint">{empty} corte(s) sem cena: adicione mais vídeos.</p>}
              {notFound.map(({ s, i }) => (
                <div key={'nf' + s.id} className="check-line">
                  <button className="check-row" onClick={() => adjust(s.id)}>
                    <span className="tag warn">!</span> Corte {i + 1}: não achei esse plano nos seus vídeos, usei a cena mais parecida
                  </button>
                  <button className="btn small" onClick={() => { seekTo(s.start + 0.01); void runFix(s.id); }} aria-label={`Corrigir o corte ${i + 1} com IA`}>Corrigir com IA</button>
                </div>
              ))}
              {mismatch.filter(({ s }) => !notFound.some((n) => n.s.id === s.id)).map(({ s, i }) => (
                <div key={s.id} className="check-line">
                  <button className="check-row" onClick={() => adjust(s.id)}>
                    <span className="tag warn">!</span> Corte {i + 1}: {s.mismatch}
                  </button>
                  <button className="btn small" onClick={() => { seekTo(s.start + 0.01); void runFix(s.id); }} aria-label={`Corrigir o corte ${i + 1} com IA`}>Corrigir com IA</button>
                </div>
              ))}
              {trChecks.map(({ s, i }) => (
                <div key={'tr' + s.id} className="check-line tr-check">
                  <button className="check-row" onClick={() => adjust(s.id)}>
                    <span className="tag warn">!</span> Passagem do corte {i + 1} pro {i + 2}: nenhuma transição da biblioteca bateu{s.trReview!.guess ? ` (a mais perto: ${s.trReview!.guess})` : ''}. Ficou corte seco.
                  </button>
                  <div className="tr-frames" aria-label="Quadros da referência na passagem">{s.trReview!.frames.map((f, k) => <img key={k} src={f} alt="" />)}</div>
                </div>
              ))}
              {review.map((t) => (
                <button key={t.id} className="check-row" onClick={() => { const st = useStore.getState(); st.selectText(t.id); seekTo(t.start + 0.01); adjust(); st.setLeftTab('text'); }}>
                  <span className="tag warn">!</span> Texto “{t.content.replace(/\n/g, ' ')}”: {t.review}
                </button>
              ))}
              {drafts > 0 && <p className="hint">{drafts} leitura(s) não pareciam texto do edit e ficaram de fora (aba Texto, no editor).</p>}
            </div>
          )}

          <button className="btn small ghost" aria-expanded={showTimeline} onClick={() => setShowTimeline(!showTimeline)}>
            {showTimeline ? '▾' : '▸'} Linha do tempo lida da referência ({events.length})
          </button>
          {showTimeline && (
            <ol className="ref-timeline">
              {events.map((e, k) => (
                <li key={k}><button onClick={() => seekTo(e.t + 0.001)}><code>{ts(e.t)}</code> {e.what}</button></li>
              ))}
            </ol>
          )}
          {notice.length > 0 && <div className="callout">{notice.map((n, k) => <p key={k} style={{ margin: 0 }}>{n}</p>)}</div>}
        </aside>
      </div>
      <nav className="result-actions">
        <button className="btn" onClick={() => adjust()}>Ajustar no editor</button>
        <button className="btn primary" onClick={() => { useStore.getState().setPlaying(false); setExporting(true); }}>Exportar</button>
      </nav>
      {exporting && <ExportModal onClose={() => setExporting(false)} />}
    </div>
  );
}

/** Quem aparece no edit: as pessoas achadas pelo rosto. Tocar liga/desliga; as cenas são escolhidas de novo. */
function People() {
  const recipe = useStore((s) => s.recipe);
  const people = (recipe.people ?? []).filter((p) => p.inScenes > 0);
  if (!people.length) return null;
  const rule = castRule(recipe);
  const on = (id: number) => !!rule?.allowed.has(id);
  function toggle(id: number) {
    const st = useStore.getState();
    const cur = [...(castRule(st.recipe)?.allowed ?? [])];
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    if (!next.length) return; // alguém precisa aparecer
    st.commit((r) => {
      const withCast = { ...r, cast: next };
      return { ...withCast, slots: distribute(r.slots, st.scenes, 'manual', withCast) };
    });
  }
  return (
    <div className="people">
      <h3>Quem aparece no edit</h3>
      <p className="hint">Achados pelo rosto. Só entram cenas com quem está marcado; toque pra trocar.</p>
      <div className="people-row">
        {people.slice(0, 12).map((p) => (
          <button key={p.id} className={`person${on(p.id) ? ' on' : ''}`} aria-pressed={on(p.id)} onClick={() => toggle(p.id)}
            title={`${p.inRef ? `na referência em ${p.inRef} corte(s)` : 'não está na referência'} · em ${p.inScenes} cena(s)`}>
            <img src={p.crop} alt="" />
            <span>{p.inRef ? `ref ${p.inRef}` : 'só nos vídeos'} · {p.inScenes} cenas</span>
          </button>
        ))}
      </div>
    </div>
  );
}
