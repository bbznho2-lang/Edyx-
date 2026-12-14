// Editor do celular, no jeito do CapCut mobile, mais simples: player em cima, timeline no meio,
// barra de ferramentas embaixo. Cada ferramenta abre uma gaveta (bottom sheet). Com um corte
// selecionado, a barra troca pras ferramentas do corte.
import { useEffect, useState, type ReactNode } from 'react';
import { useStore } from '../store';
import { Preview } from './Preview';
import { Timeline } from './Timeline';
import { Inspector, deleteSlot, duplicateSlot, moveSlot, splitAt, type Tab } from './Inspector';
import { ExportModal } from './ExportModal';
import { AiModal } from './Brief';
import { AudioPanel, EffectsPanel, FiltersPanel, OverlaysPanel, ScenesPanel, TextPanel, TransitionsPanel, addText, deleteText, duplicateText } from './Panels';
import { IconUndo, IconRedo, IconMagic, IconCopy, IconAudio, IconExport, IconFilter, IconFrame, IconFx, IconMedia, IconOverlay, IconSlow, IconSplit, IconText, IconTransition, IconTrash } from './Icons';
import { goHome, Notice } from './Editor';
import { runFix } from '../fix';

type SheetId = 'scenes' | 'audio' | 'text' | 'overlays' | 'effects' | 'transitions' | 'filters' | 'adjust' | 'speed' | 'overlay-adjust';

const SHEETS: Record<SheetId, { title: string; body: () => ReactNode }> = {
  scenes: { title: 'Clipes', body: () => <ScenesPanel /> },
  audio: { title: 'Áudio', body: () => <AudioPanel /> },
  text: { title: 'Texto', body: () => <TextPanel /> },
  overlays: { title: 'Overlays', body: () => <OverlaysPanel /> },
  effects: { title: 'Efeitos', body: () => <EffectsPanel /> },
  transitions: { title: 'Transições', body: () => <TransitionsPanel /> },
  filters: { title: 'Ajustes de cor', body: () => <FiltersPanel /> },
  adjust: { title: 'Ajustar corte', body: () => <Inspector initial={'video' as Tab} /> },
  speed: { title: 'Velocidade', body: () => <Inspector initial={'speed' as Tab} /> },
  'overlay-adjust': { title: 'Overlay', body: () => <Inspector /> },
};

type Tool = { id: string; name: string; Icon: (p: { size?: number }) => JSX.Element; run: () => void; danger?: boolean };

export function MobileEditor() {
  const projectName = useStore((s) => s.projectName);
  const selSlot = useStore((s) => s.selectedSlotId);
  const selOv = useStore((s) => s.selectedOverlayId);
  const selTx = useStore((s) => s.selectedTextId);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const [sheet, setSheet] = useState<SheetId>();
  // efeito/transição aplicado: fecha a gaveta pra pessoa ver o corte tocando
  useEffect(() => {
    const close = () => setSheet(undefined);
    window.addEventListener('edyx:close-sheet', close);
    return () => window.removeEventListener('edyx:close-sheet', close);
  }, []);
  const [exporting, setExporting] = useState(false);

  // gaveta fecha ao trocar de seleção pra não mostrar ajuste de outro item
  useEffect(() => { if (sheet === 'overlay-adjust' && !selOv) setSheet(undefined); }, [selOv, sheet]);

  const open = (id: SheetId) => () => { useStore.getState().setPlaying(false); setSheet(id); };
  // barra de baixo (ordem da especificação): Clipes, Texto, Efeitos, Transições, Áudio, Ajustes (+ Overlays)
  const main: Tool[] = [
    { id: 'scenes', name: 'Clipes', Icon: IconMedia, run: open('scenes') },
    { id: 'text', name: 'Texto', Icon: IconText, run: () => { if (!useStore.getState().recipe.texts?.length) addText(); setSheet('text'); } },
    { id: 'effects', name: 'Efeitos', Icon: IconFx, run: open('effects') },
    { id: 'transitions', name: 'Transições', Icon: IconTransition, run: open('transitions') },
    { id: 'audio', name: 'Áudio', Icon: IconAudio, run: open('audio') },
    { id: 'filters', name: 'Ajustes', Icon: IconFilter, run: open('filters') },
    { id: 'overlays', name: 'Overlays', Icon: IconOverlay, run: open('overlays') },
  ];
  const cut: Tool[] = [
    { id: 'fix', name: 'Corrigir com IA', Icon: IconMagic, run: () => { const id = useStore.getState().selectedSlotId; if (id) void runFix(id); } },
    { id: 'scene', name: 'Trocar cena', Icon: IconMedia, run: open('scenes') },
    { id: 'speed', name: 'Velocidade', Icon: IconSlow, run: open('speed') },
    { id: 'fx', name: 'Efeito', Icon: IconFx, run: open('effects') },
    { id: 'tr', name: 'Transição', Icon: IconTransition, run: open('transitions') },
    { id: 'text', name: 'Texto', Icon: IconText, run: open('text') },
    { id: 'adjust', name: 'Enquadrar', Icon: IconFrame, run: open('adjust') },
    { id: 'split', name: 'Dividir', Icon: IconSplit, run: () => { const st = useStore.getState(); if (st.selectedSlotId) splitAt(st.selectedSlotId, st.time); } },
    { id: 'left', name: 'Mover ←', Icon: IconMedia, run: () => { const id = useStore.getState().selectedSlotId; if (id) moveSlot(id, -1); } },
    { id: 'right', name: 'Mover →', Icon: IconMedia, run: () => { const id = useStore.getState().selectedSlotId; if (id) moveSlot(id, 1); } },
    { id: 'dup', name: 'Duplicar', Icon: IconCopy, run: () => { const id = useStore.getState().selectedSlotId; if (id) duplicateSlot(id); } },
    { id: 'del', name: 'Apagar', Icon: IconTrash, danger: true, run: () => { const id = useStore.getState().selectedSlotId; if (id) deleteSlot(id); } },
  ];
  const txt: Tool[] = [
    { id: 'tx-edit', name: 'Editar', Icon: IconText, run: open('text') },
    { id: 'tx-dup', name: 'Duplicar', Icon: IconCopy, run: () => { const id = useStore.getState().selectedTextId; if (id) duplicateText(id); } },
    { id: 'tx-del', name: 'Apagar', Icon: IconTrash, danger: true, run: () => { const id = useStore.getState().selectedTextId; if (id) deleteText(id); } },
  ];
  const ov: Tool[] = [
    { id: 'ov-adjust', name: 'Ajustar', Icon: IconOverlay, run: open('overlay-adjust') },
    { id: 'ov-del', name: 'Apagar', Icon: IconTrash, danger: true, run: () => {
      const st = useStore.getState(); const id = st.selectedOverlayId; if (!id) return;
      st.commit((r) => ({ ...r, overlays: r.overlays.filter((o) => o.id !== id) })); st.selectOverlay(undefined);
    } },
  ];
  const tools = selTx ? txt : selOv ? ov : selSlot ? cut : main;
  const mode = selTx ? 'Texto' : selOv ? 'Overlay' : selSlot ? `Corte ${useStore.getState().recipe.slots.findIndex((s) => s.id === selSlot) + 1}` : '';

  return (
    <div className={`m-editor${sheet ? ' with-sheet' : ''}`}>
      <header className="m-top">
        <button className="icon-btn" onClick={() => { const st = useStore.getState(); st.setPlaying(false); if (st.reference) st.setScreen('review'); else goHome(); }}
          aria-label={useStore.getState().reference ? 'Voltar ao resultado' : 'Voltar aos projetos'}>←</button>
        <span className="m-name">{projectName || 'Edit'}</span>
        <button className="icon-btn" onClick={() => useStore.getState().undo()} disabled={!canUndo} aria-label="Desfazer"><IconUndo size={20} /></button>
        <button className="icon-btn" onClick={() => useStore.getState().redo()} disabled={!canRedo} aria-label="Refazer"><IconRedo size={20} /></button>
        <button className="btn primary small" onClick={() => { useStore.getState().setPlaying(false); setExporting(true); }}><IconExport size={16} /> Exportar</button>
      </header>
      <Notice />
      <Preview />
      <Timeline />
      <nav className="m-tools" aria-label={mode ? `Ferramentas do ${mode.toLowerCase()}` : 'Ferramentas'}>
        {mode && (
          <button className="m-tool back" onClick={() => { const st = useStore.getState(); st.select(undefined); st.selectOverlay(undefined); st.selectText(undefined); }} aria-label="Fechar ferramentas do item">
            <span className="m-ico">‹</span><span>{mode}</span>
          </button>
        )}
        {tools.map(({ id, name, Icon, run, danger }) => (
          <button key={id} className={`m-tool${danger ? ' danger' : ''}`} onClick={run}><span className="m-ico"><Icon size={22} /></span><span>{name}</span></button>
        ))}
      </nav>
      {sheet && (
        <div className="sheet-back" onClick={() => setSheet(undefined)}>
          <div className="sheet half" role="dialog" aria-modal="true" aria-label={SHEETS[sheet].title} onClick={(e) => e.stopPropagation()}>
            <div className="sheet-bar">
              <div className="sheet-grip" />
              <span className="sheet-title">{SHEETS[sheet].title}</span>
              <button className="btn small primary" onClick={() => setSheet(undefined)}>Pronto</button>
            </div>
            <div className="sheet-body">{SHEETS[sheet].body()}</div>
          </div>
        </div>
      )}
      {exporting && <ExportModal onClose={() => setExporting(false)} />}
      <AiModal />
    </div>
  );
}

/** true no celular (tela estreita). */
export function useMobile() {
  const q = '(max-width: 900px), (pointer: coarse) and (max-width: 1100px)';
  const [m, setM] = useState(() => window.matchMedia?.(q).matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia?.(q);
    if (!mq) return;
    const on = () => setM(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return m;
}
