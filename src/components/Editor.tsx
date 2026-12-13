import { useEffect, useState } from 'react';
import { useStore, type LeftTab } from '../store';
import { Logo } from './Logo';
import { AiButton, ThemeToggle } from './StartScreen';
import { AiModal } from './Brief';
import { Preview } from './Preview';
import { Timeline } from './Timeline';
import { Inspector, splitAt, deleteSlot } from './Inspector';
import { ExportModal } from './ExportModal';
import { AudioPanel, EffectsPanel, ScenesPanel, OverlaysPanel, TextPanel } from './Panels';
import { ASPECTS, type Aspect } from '../types';
import { IconAudio, IconExport, IconFx, IconMedia, IconOverlay, IconText } from './Icons';
import { slotAt } from '../render/engine';

const TABS: { id: LeftTab; name: string; Icon: (p: { size?: number }) => JSX.Element }[] = [
  { id: 'scenes', name: 'Cenas', Icon: IconMedia },
  { id: 'overlays', name: 'Overlays', Icon: IconOverlay },
  { id: 'effects', name: 'Efeitos', Icon: IconFx },
  { id: 'text', name: 'Texto', Icon: IconText },
  { id: 'audio', name: 'Áudio', Icon: IconAudio },
];

function Notice() {
  const notice = useStore((s) => s.notice);
  if (!notice.length) return null;
  return (
    <div className="notice" role="status">
      <div>{notice.map((n, i) => <div key={i}>{n}</div>)}</div>
      <button className="icon-btn" aria-label="Fechar aviso" onClick={() => useStore.getState().setNotice([])}>×</button>
    </div>
  );
}

export function Editor() {
  const tab = useStore((s) => s.leftTab);
  const reference = useStore((s) => s.reference);
  const aspect = useStore((s) => s.recipe.aspect);
  const [exporting, setExporting] = useState(false);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('input, select, textarea')) return;
      const st = useStore.getState();
      // espaço com um botão focado clicaria nele também: tira o foco antes
      if (e.code === 'Space') { e.preventDefault(); if (el.closest('button')) (el as HTMLElement).blur(); st.setPlaying(!st.playing); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && st.selectedOverlayId) { e.preventDefault(); const id = st.selectedOverlayId; st.commit((r) => ({ ...r, overlays: r.overlays.filter((o) => o.id !== id) })); st.selectOverlay(undefined); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && st.selectedSlotId) { e.preventDefault(); deleteSlot(st.selectedSlotId); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? st.redo() : st.undo(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); st.redo(); }
      else if (e.key.toLowerCase() === 's' && !e.ctrlKey && !e.metaKey) { const s = st.recipe.slots[slotAt(st.recipe, st.time)]; if (s) splitAt(s.id, st.time); }
      else if (e.key === 'Escape') st.select(undefined);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const Panel = { scenes: ScenesPanel, overlays: OverlaysPanel, effects: EffectsPanel, text: TextPanel, audio: AudioPanel }[tab];

  return (
    <div className="editor">
      <header className="topbar">
        <button className="btn ghost small" style={{ padding: 0 }} onClick={() => setLeaving(true)} aria-label="Edyx, voltar ao início">
          <Logo size={24} />
        </button>
        <span className="proj">{reference ? `Referência: ${reference.name}` : 'Edit em branco'}</span>
        <span className="spacer" />
        <label className="row" style={{ gap: 6 }}>
          <span className="hint">Formato</span>
          <select value={aspect} aria-label="Formato do quadro"
            onChange={(e) => useStore.getState().commit((r) => ({ ...r, aspect: e.target.value as Aspect }))}>
            {ASPECTS.map((a) => <option key={a.id} value={a.id}>{a.id} · {a.name}</option>)}
          </select>
        </label>
        <AiButton />
        <ThemeToggle />
        <button className="btn primary" onClick={() => setExporting(true)}><IconExport size={18} /> Exportar</button>
      </header>
      <div className="workspace">
        <nav className="rail" aria-label="Ferramentas">
          {TABS.map(({ id, name, Icon }) => (
            <button key={id} aria-pressed={tab === id} onClick={() => useStore.getState().setLeftTab(id)}><Icon size={22} />{name}</button>
          ))}
        </nav>
        <section className="panel" aria-label={TABS.find((t) => t.id === tab)?.name}><Panel /></section>
        <Preview />
          <div className="mobile-tabs" role="tablist">
        {TABS.map(({ id, name }) => <button key={id} className="chip" aria-pressed={tab === id} onClick={() => useStore.getState().setLeftTab(id)}>{name}</button>)}
        </div>
        <Inspector />
      </div>
      <Timeline />
      {exporting && <ExportModal onClose={() => setExporting(false)} />}
      <AiModal />
      <Notice />
      {leaving && (
        <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="leave-title">
          <div className="modal">
            <h2 id="leave-title">Começar um novo edit?</h2>
            <p className="hint">O edit atual será descartado. Seus arquivos continuam no seu aparelho.</p>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn ghost" onClick={() => setLeaving(false)}>Continuar editando</button>
              <button className="btn primary" onClick={() => { const st = useStore.getState(); st.setPlaying(false); st.reset(); st.setScreen('start'); }}>Novo edit</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
