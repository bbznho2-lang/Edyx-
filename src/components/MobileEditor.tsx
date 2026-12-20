// Editor do Edyx (um só, celular e computador), no jeito do CapCut: player grande no meio, timeline embaixo
// com as faixas, e uma barra de ferramentas que muda conforme o que está selecionado (nada, corte, texto,
// overlay). Cada ferramenta abre uma gaveta: no celular sobe de baixo; no computador abre ao lado do player.
// O botão ✦ IA fica sempre no topo: pedido em português sobre o item selecionado (ou o edit inteiro).
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useStore } from '../store';
import { Preview } from './Preview';
import { Timeline } from './Timeline';
import { Inspector, deleteSlot, duplicateSlot, moveSlot, splitAt, type Tab } from './Inspector';
import { ExportModal } from './ExportModal';
import { AiModal } from './Brief';
import { AudioPanel, EffectsPanel, FiltersPanel, OverlaysPanel, ScenesPanel, TextPanel, TransitionsPanel, addText, deleteText, duplicateText } from './Panels';
import { IconMagic, IconCopy, IconAudio, IconExport, IconFilter, IconFrame, IconFx, IconMedia, IconOverlay, IconSlow, IconSplit, IconText, IconTransition, IconTrash, IconKey, IconLayer, IconRatio, IconCompare } from './Icons';
import { KeyPanel } from './KeyPanel';
import { LayerPanel } from './LayerPanel';
import { addLayerFile, deleteLayer, duplicateLayer } from '../layers';
import { ASPECTS, type Aspect } from '../types';
import { goHome, Notice } from './Editor';
import { ThemeToggle } from './StartScreen';
import { onBack } from '../back';
import { runFix } from '../fix';
import { slotAt } from '../render/engine';
import { seekTo } from '../render/engineRef';
import { currentTarget, runCommand, suggestions, targetLabel } from '../command';
import { hasAI, viaClaude } from '../ai';
import { chatTurn, type ChatMsg } from '../editChat';
import { ClipViewer } from './ClipViewer';
import { MenuButton } from './Menu';
import { useAccount } from '../account';
import { centerFaces } from '../centerFaces';

/** Centraliza o rosto em todos os cortes, mostrando o andamento no aviso do editor. */
async function centerAll() {
  const st = useStore.getState();
  st.setPlaying(false);
  st.setNotice(['Centralizando o rosto em cada corte…']);
  try {
    const n = await centerFaces((d, t) => useStore.getState().setNotice([`Centralizando o rosto em cada corte… ${d} de ${t}`]));
    useStore.getState().setNotice([n ? `Rosto no meio do quadro em ${n} corte(s). Não gostou? Desfazer volta tudo.` : 'Não achei rosto nos cortes pra centralizar.']);
  } catch {
    useStore.getState().setNotice(['Não deu pra centralizar agora (o vídeo não abriu). Tente de novo.']);
  }
}

type SheetId = 'more' | 'ai' | 'scenes' | 'audio' | 'text' | 'overlays' | 'effects' | 'transitions' | 'filters' | 'adjust' | 'speed' | 'overlay-adjust' | 'clip' | 'keys' | 'layer' | 'format';

const SHEETS: Record<SheetId, { title: string; body: () => ReactNode }> = {
  more: { title: 'Mais ferramentas', body: () => <MoreTools /> },
  ai: { title: 'IA', body: () => <AiPanel /> },
  scenes: { title: 'Clipes e cenas', body: () => <ScenesPanel /> },
  audio: { title: 'Áudio', body: () => <AudioPanel /> },
  text: { title: 'Texto', body: () => <TextPanel /> },
  overlays: { title: 'Luz, grão e overlays', body: () => <OverlaysPanel /> },
  effects: { title: 'Efeitos', body: () => <EffectsPanel /> },
  transitions: { title: 'Transições', body: () => <TransitionsPanel /> },
  filters: { title: 'Cor', body: () => <FiltersPanel /> },
  adjust: { title: 'Corte: cena, duração e enquadramento', body: () => <Inspector initial={'video' as Tab} /> },
  speed: { title: 'Velocidade e slowed', body: () => <Inspector initial={'speed' as Tab} /> },
  'overlay-adjust': { title: 'Overlay', body: () => <Inspector /> },
  clip: { title: 'Cena do clipe', body: () => <ClipViewer /> },
  keys: { title: 'Animar (keyframes ◆)', body: () => <KeyPanel /> },
  layer: { title: 'Sobreposição', body: () => <LayerPanel /> },
  format: { title: 'Formato do vídeo', body: () => <FormatPanel /> },
};

type Tool = { id: string; name: string; Icon: (p: { size?: number }) => JSX.Element; run: () => void; danger?: boolean };

const IconAI = ({ size = 22 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l1.9 5.6L19.5 9.5l-5.6 1.9L12 17l-1.9-5.6L4.5 9.5l5.6-1.9zM19 14l.9 2.6 2.6.9-2.6.9L19 21l-.9-2.6-2.6-.9 2.6-.9z" /></svg>
);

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

/** Atalhos do teclado (computador). */
function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('input, select, textarea, [contenteditable]')) return;
      const st = useStore.getState();
      if (e.code === 'Space') { e.preventDefault(); if (el.closest('button')) el.blur(); st.setPlaying(!st.playing); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && st.selectedLayerId) { e.preventDefault(); deleteLayer(st.selectedLayerId); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && st.selectedTextId) { e.preventDefault(); deleteText(st.selectedTextId); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && st.selectedOverlayId) { e.preventDefault(); const id = st.selectedOverlayId; st.commit((r) => ({ ...r, overlays: r.overlays.filter((o) => o.id !== id) })); st.selectOverlay(undefined); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && st.selectedSlotId) { e.preventDefault(); deleteSlot(st.selectedSlotId); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? st.redo() : st.undo(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); st.redo(); }
      else if (e.key.toLowerCase() === 's' && !e.ctrlKey && !e.metaKey) { const s = st.recipe.slots[slotAt(st.recipe, st.time)]; if (s) splitAt(s.id, st.time); }
      else if (e.key === 'Escape') { st.select(undefined); st.selectOverlay(undefined); st.selectText(undefined); st.selectLayer(undefined); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

export function MobileEditor() {
  const projectName = useStore((s) => s.projectName);
  const acc = useAccount();
  const selSlot = useStore((s) => s.selectedSlotId);
  const selOv = useStore((s) => s.selectedOverlayId);
  const selTx = useStore((s) => s.selectedTextId);
  const selLy = useStore((s) => s.selectedLayerId);
  const reference = useStore((s) => s.reference);
  const compare = useStore((s) => s.compare);
  const mobile = useMobile();
  const [sheet, setSheet] = useState<SheetId>();
  const layerInput = useRef<HTMLInputElement>(null);
  useShortcuts();
  // efeito/transição aplicado: fecha a gaveta pra pessoa ver o corte tocando (no computador a gaveta fica)
  useEffect(() => {
    const close = () => { if (mobile) setSheet(undefined); };
    window.addEventListener('edyx:close-sheet', close);
    return () => window.removeEventListener('edyx:close-sheet', close);
  }, [mobile]);
  // tocar num item da timeline (efeito, câmera, transição) abre a gaveta dele
  useEffect(() => {
    const openIt = (e: Event) => { const id = (e as CustomEvent<SheetId>).detail; if (id) { useStore.getState().setPlaying(false); setSheet(id); } };
    window.addEventListener('edyx:open-sheet', openIt);
    return () => window.removeEventListener('edyx:open-sheet', openIt);
  }, []);
  // voltar do celular/navegador com gaveta aberta: fecha a gaveta (e não sai do editor)
  const sheetRef = useRef(sheet);
  sheetRef.current = sheet;
  useEffect(() => onBack(() => { if (!sheetRef.current) return false; setSheet(undefined); return true; }), []);
  const [exporting, setExporting] = useState(false);

  // gaveta de ajuste fecha ao trocar de seleção pra não mostrar ajuste de outro item
  useEffect(() => { if (sheet === 'overlay-adjust' && !selOv) setSheet(undefined); }, [selOv, sheet]);
  useEffect(() => { if ((sheet === 'adjust' || sheet === 'speed' || sheet === 'clip' || sheet === 'keys') && !selSlot) setSheet(undefined); }, [selSlot, sheet]);
  useEffect(() => { if (sheet === 'layer' && !selLy) setSheet(undefined); }, [selLy, sheet]);

  const open = (id: SheetId) => () => { useStore.getState().setPlaying(false); setSheet(id); };
  const slotId = () => useStore.getState().selectedSlotId;
  const textId = () => useStore.getState().selectedTextId;
  const layerId = () => useStore.getState().selectedLayerId;
  const ai: Tool = { id: 'ai', name: 'IA', Icon: IconAI, run: open('ai') };
  /** escolhe o corte da agulha (o "Editar" do CapCut) */
  const editHere = () => { const st = useStore.getState(); const s = st.recipe.slots[slotAt(st.recipe, st.time)]; if (s) { st.setPlaying(false); st.select(s.id); } };

  // nada selecionado: o que dá pra pôr no edit (ordem do CapCut)
  const main: Tool[] = [
    ai,
    { id: 'edit', name: 'Editar', Icon: IconSplit, run: editHere },
    { id: 'audio', name: 'Áudio', Icon: IconAudio, run: open('audio') },
    { id: 'text', name: 'Texto', Icon: IconText, run: () => { if (!useStore.getState().recipe.texts?.length) addText(); setSheet('text'); } },
    { id: 'layer-add', name: 'Sobreposição', Icon: IconLayer, run: () => layerInput.current?.click() },
    { id: 'effects', name: 'Efeitos', Icon: IconFx, run: open('effects') },
    { id: 'transitions', name: 'Transições', Icon: IconTransition, run: open('transitions') },
    { id: 'overlays', name: 'Luz e grão', Icon: IconOverlay, run: open('overlays') },
    { id: 'filters', name: 'Cor', Icon: IconFilter, run: open('filters') },
    { id: 'format', name: 'Formato', Icon: IconRatio, run: open('format') },
    { id: 'center', name: 'Centralizar', Icon: IconFrame, run: () => void centerAll() },
    { id: 'scenes', name: 'Clipes', Icon: IconMedia, run: open('scenes') },
    ...(reference ? [{ id: 'review', name: 'Resultado', Icon: IconCompare, run: () => { useStore.getState().setPlaying(false); useStore.getState().setScreen('review'); } }] : []),
  ];
  // corte selecionado
  const cut: Tool[] = [
    ai,
    { id: 'split', name: 'Dividir', Icon: IconSplit, run: () => { const st = useStore.getState(); if (st.selectedSlotId) splitAt(st.selectedSlotId, st.time); } },
    { id: 'speed', name: 'Velocidade', Icon: IconSlow, run: open('speed') },
    { id: 'keys', name: 'Animar ◆', Icon: IconKey, run: open('keys') },
    { id: 'fix', name: 'Trocar cena', Icon: IconMagic, run: () => { const id = slotId(); if (id) void runFix(id); } },
    { id: 'scene', name: 'Escolher cena', Icon: IconMedia, run: open('scenes') },
    { id: 'open', name: 'Abrir clipe', Icon: IconMedia, run: open('clip') },
    { id: 'fx', name: 'Efeito', Icon: IconFx, run: open('effects') },
    { id: 'tr', name: 'Transição', Icon: IconTransition, run: open('transitions') },
    { id: 'adjust', name: 'Ajustar', Icon: IconFrame, run: open('adjust') },
    { id: 'dup', name: 'Duplicar', Icon: IconCopy, run: () => { const id = slotId(); if (id) duplicateSlot(id); } },
    { id: 'left', name: 'Mover ←', Icon: IconMedia, run: () => { const id = slotId(); if (id) moveSlot(id, -1); } },
    { id: 'right', name: 'Mover →', Icon: IconMedia, run: () => { const id = slotId(); if (id) moveSlot(id, 1); } },
    { id: 'del', name: 'Apagar', Icon: IconTrash, danger: true, run: () => { const id = slotId(); if (id) deleteSlot(id); } },
  ];
  // texto selecionado
  const txt: Tool[] = [
    ai,
    { id: 'tx-edit', name: 'Editar', Icon: IconText, run: open('text') },
    { id: 'tx-write', name: 'Escrever', Icon: IconText, run: () => { useStore.getState().setPlaying(false); window.dispatchEvent(new CustomEvent('edyx:edit-text')); } },
    { id: 'tx-dup', name: 'Duplicar', Icon: IconCopy, run: () => { const id = textId(); if (id) duplicateText(id); } },
    { id: 'tx-del', name: 'Apagar', Icon: IconTrash, danger: true, run: () => { const id = textId(); if (id) deleteText(id); } },
  ];
  const ov: Tool[] = [
    ai,
    { id: 'ov-adjust', name: 'Ajustar', Icon: IconOverlay, run: open('overlay-adjust') },
    { id: 'ov-swap', name: 'Trocar', Icon: IconOverlay, run: open('overlays') },
    { id: 'ov-del', name: 'Apagar', Icon: IconTrash, danger: true, run: () => {
      const st = useStore.getState(); const id = st.selectedOverlayId; if (!id) return;
      st.commit((r) => ({ ...r, overlays: r.overlays.filter((o) => o.id !== id) })); st.selectOverlay(undefined);
    } },
  ];
  const ly: Tool[] = [
    { id: 'ly-adjust', name: 'Ajustar', Icon: IconLayer, run: open('layer') },
    { id: 'ly-anim', name: 'Animar ◆', Icon: IconKey, run: open('layer') },
    { id: 'ly-dup', name: 'Duplicar', Icon: IconCopy, run: () => { const id = layerId(); if (id) duplicateLayer(id); } },
    { id: 'ly-del', name: 'Apagar', Icon: IconTrash, danger: true, run: () => { const id = layerId(); if (id) deleteLayer(id); } },
  ];
  // barra curta (cabe na tela do celular sem rolar): os mais usados na barra, o resto na gaveta "Mais" em grade.
  // A IA fica só no topo (estava nos dois lugares).
  const FIRST: Record<string, string[]> = {
    main: ['edit', 'audio', 'text', 'effects', 'transitions'],
    cut: ['split', 'speed', 'fx', 'del'],
  };
  const all = (selLy ? ly : selTx ? txt : selOv ? ov : selSlot ? cut : main).filter((t) => t.id !== 'ai');
  const group = selLy || selTx || selOv ? '' : selSlot ? 'cut' : 'main';
  const first = group ? all.filter((t) => FIRST[group].includes(t.id)).sort((a, b) => FIRST[group].indexOf(a.id) - FIRST[group].indexOf(b.id)) : all;
  const rest = group ? all.filter((t) => !FIRST[group].includes(t.id)) : [];
  moreTools.list = rest;
  moreTools.run = (t) => { setSheet(undefined); t.run(); };
  const tools: Tool[] = rest.length ? [...first, { id: 'more', name: 'Mais', Icon: IconMore, run: open('more') }] : first;
  const mode = selLy ? 'Sobreposição' : selTx ? 'Texto' : selOv ? 'Overlay' : selSlot ? `Corte ${useStore.getState().recipe.slots.findIndex((s) => s.id === selSlot) + 1}` : '';
  const side = !mobile && !!sheet;

  return (
    <div className={`m-editor${sheet ? ' with-sheet' : ''}${mobile ? '' : ' wide'}${side ? ' with-side' : ''}`}>
      <header className="m-top">
        {!mobile && <MenuButton />}
        <button className="icon-btn" onClick={() => { useStore.getState().setPlaying(false); void goHome(); }}
          aria-label="Voltar aos projetos" title="Voltar aos projetos">←</button>
        <span className="m-name">{projectName || 'Edit'}{!mobile && <span className="hint"> · {acc ? 'salvo na conta' : 'salvo no aparelho'}</span>}</span>
        {reference && !mobile && (
          <button className={`btn small cmp-top${compare !== 'off' ? ' on' : ''}`} aria-pressed={compare !== 'off'}
            onClick={() => useStore.setState({ compare: compare === 'off' ? 'side' : 'off' })} title="Ver o seu edit junto com a referência">
            <IconCompare size={16} />{!mobile && ' Comparar'}
          </button>
        )}
        {!mobile && <ThemeToggle />}
        <button className={`btn small ai-btn${sheet === 'ai' ? ' on' : ''}`} onClick={() => (sheet === 'ai' ? setSheet(undefined) : open('ai')())} aria-label="IA: pedir uma mudança">
          <IconAI size={16} /> IA
        </button>
        <button className="btn primary small" onClick={() => { useStore.getState().setPlaying(false); setExporting(true); }} aria-label="Exportar"><IconExport size={16} />{!mobile && ' Exportar'}</button>
      </header>
      <div className="m-main">
        <div className="m-work">
          <div className="m-stage">
            <Notice />
            <Preview />
          </div>
          <Timeline />
          <nav className="m-tools" aria-label={mode ? `Ferramentas: ${mode.toLowerCase()}` : 'Ferramentas'}>
            {mode && (
              <button className="m-tool back" onClick={() => { const st = useStore.getState(); st.select(undefined); st.selectOverlay(undefined); st.selectText(undefined); st.selectLayer(undefined); }} aria-label="Voltar às ferramentas do edit">
                <span className="m-ico">‹</span><span>{mode}</span>
              </button>
            )}
            {tools.map(({ id, name, Icon, run, danger }) => (
              <button key={id} className={`m-tool${danger ? ' danger' : ''}${id === 'ai' ? ' ai' : ''}${sheet && SHEET_OF[id] === sheet ? ' on' : ''}`} onClick={run}>
                <span className="m-ico"><Icon size={22} /></span><span>{name}</span>
              </button>
            ))}
          </nav>
        </div>
        {sheet && (
          <div className="sheet-back" onClick={() => setSheet(undefined)}>
            <div className={`sheet half${sheet === 'ai' ? ' ai-sheet' : ''}`} role="dialog" aria-modal={mobile} aria-label={SHEETS[sheet].title} onClick={(e) => e.stopPropagation()}>
              <div className="sheet-bar">
                <div className="sheet-grip" />
                <span className="sheet-title">{SHEETS[sheet].title}</span>
                <button className="btn small primary" onClick={() => setSheet(undefined)}>Pronto</button>
              </div>
              <div className="sheet-body">{SHEETS[sheet].body()}</div>
            </div>
          </div>
        )}
      </div>
      <input ref={layerInput} type="file" accept="video/*,image/*" hidden onChange={async (e) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (!f) return;
        try { await addLayerFile(f); setSheet('layer'); }
        catch (x: any) { useStore.getState().setNotice([x?.message ?? 'Não consegui abrir esse arquivo.']); }
      }} />
      {exporting && <ExportModal onClose={() => setExporting(false)} />}
      <AiModal />
    </div>
  );
}

const IconMore = ({ size = 22 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="3" y="3" width="7.5" height="7.5" rx="2" /><rect x="13.5" y="3" width="7.5" height="7.5" rx="2" /><rect x="3" y="13.5" width="7.5" height="7.5" rx="2" /><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2" /></svg>
);

/** O que não coube na barra (preenchido a cada render do editor). */
const moreTools: { list: Tool[]; run: (t: Tool) => void } = { list: [], run: () => {} };

/** Gaveta "Mais": as outras ferramentas numa grade de botões grandes. */
function MoreTools() {
  return (
    <div className="more-grid">
      {moreTools.list.map((t) => (
        <button key={t.id} className={`more-tool${t.danger ? ' danger' : ''}`} onClick={() => moreTools.run(t)}>
          <span className="m-ico"><t.Icon size={24} /></span><span>{t.name}</span>
        </button>
      ))}
    </div>
  );
}

/** Formato do quadro (proporção), como o "Formato" do CapCut. */
function FormatPanel() {
  const aspect = useStore((s) => s.recipe.aspect);
  return (
    <div className="panel-body">
      <div className="format-grid" role="group" aria-label="Formato do vídeo">
        {ASPECTS.map((a) => (
          <button key={a.id} className="format-opt" aria-pressed={aspect === a.id} onClick={() => useStore.getState().commit((r) => ({ ...r, aspect: a.id as Aspect }))}>
            <b>{a.id === 'ref' ? 'Igual' : a.id}</b><span>{a.name}</span>
          </button>
        ))}
      </div>
      <p className="hint">"Igual" usa a mesma proporção do edit de referência.</p>
    </div>
  );
}

const SHEET_OF: Record<string, SheetId> = {
  more: 'more',
  ai: 'ai', scenes: 'scenes', scene: 'scenes', text: 'text', 'tx-edit': 'text', effects: 'effects', fx: 'effects', transitions: 'transitions', tr: 'transitions',
  overlays: 'overlays', 'ov-swap': 'overlays', audio: 'audio', filters: 'filters', adjust: 'adjust', speed: 'speed', open: 'clip', 'ov-adjust': 'overlay-adjust',
  keys: 'keys', 'ly-adjust': 'layer', format: 'format',
};

/** A conversa do chat continua ao fechar e abrir a gaveta (some ao trocar de projeto). */
const chatMemory: { project?: string; history: ChatMsg[]; log: { q: string; a: string }[] } = { history: [], log: [] };

/** Gaveta da IA: pedido em português sobre o que está selecionado. */
function AiPanel() {
  const pid = useStore.getState().projectId;
  if (chatMemory.project !== pid) { chatMemory.project = pid; chatMemory.history = []; chatMemory.log = []; }
  useStore((s) => [s.selectedSlotId, s.selectedTextId, s.selectedOverlayId]);
  useStore((s) => (s as any).aiReady);
  const target = currentTarget();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [log, setLogState] = useState<{ q: string; a: string }[]>(() => chatMemory.log);
  const setLog = (f: (l: { q: string; a: string }[]) => { q: string; a: string }[]) => setLogState((l) => (chatMemory.log = f(l)));
  const input = useRef<HTMLTextAreaElement>(null);
  // com a IA ligada: chat de edição (vê a referência e o edit, lembra a conversa); sem ela: pedidos simples no aparelho
  const chat = hasAI();
  const history = chatMemory;
  const go = async (q: string, check = false) => {
    if ((!q.trim() && !check) || busy) return;
    setBusy(true);
    try {
      const a = chat ? await chatTurn(history.history, q, check) : await runCommand(q, currentTarget());
      if (chat) history.history = [...history.history, { role: 'user' as const, text: check ? '(conferir com a referência)' : q }, { role: 'ai' as const, text: a }].slice(-12);
      q = check ? 'Conferir com a referência' : q;
      setLog((l) => [...l.slice(-4), { q, a }]);
      setText('');
    } catch (e: any) {
      setLog((l) => [...l.slice(-4), { q, a: `Não deu: ${e?.message ?? e}` }]);
    } finally { setBusy(false); }
  };
  const compare = useStore((s) => s.compare);
  const hasRef = useStore((s) => !!s.reference);
  // cortes que pedem atenção (cena sem par bom na referência) e textos pra conferir: o caminho pra ir lapidando
  const todo = useStore((s) => s.recipe.slots.map((x, i) => ({ id: x.id, n: i + 1, start: x.start, why: x.mismatch })).filter((x) => x.why));
  const [fixing, setFixing] = useState('');
  const fixAll = async () => {
    for (const x of todo) { setFixing(`Corte ${x.n}…`); try { await runFix(x.id); } catch { /* segue pro próximo */ } }
    setFixing('');
  };
  return (
    <div className="ai-panel">
      {hasRef && (
        <div className="ai-compare">
          <button className={`btn small${compare !== 'off' ? ' primary' : ''}`} onClick={() => useStore.setState({ compare: compare === 'off' ? 'side' : 'off' })}>
            {compare !== 'off' ? 'Comparando com a referência' : '⇆ Ver junto com a referência'}
          </button>
          <span className="hint">Toque no play: os dois tocam juntos. Achou diferença? Peça aqui embaixo.</span>
        </div>
      )}
      {todo.length > 0 && (
        <div className="ai-todo">
          <span className="lbl">Pra lapidar ({todo.length})</span>
          <div className="chips">
            {todo.map((x) => <button key={x.id} className="chip warn" title={x.why} onClick={() => { const st = useStore.getState(); st.select(x.id); seekTo(x.start + 0.01); }}>Corte {x.n} !</button>)}
          </div>
          <button className="btn small" disabled={!!fixing} onClick={() => void fixAll()}>{fixing ? `Trocando cena: ${fixing}` : 'Trocar essas cenas com IA'}</button>
        </div>
      )}
      <div className="ai-target"><span className="dot on" /> {targetLabel(target)}{target.kind === 'all' && <span className="hint"> · toque num corte ou texto pra mudar só ele</span>}</div>
      <div className="ai-chips">
        {suggestions(target).map((s) => <button key={s} className="chip" disabled={busy} onClick={() => void go(s)}>{s}</button>)}
      </div>
      {log.length > 0 && (
        <div className="ai-log" aria-live="polite">
          {log.map((x, i) => <div key={i} className="ai-turn"><div className="ai-q">{x.q}</div><div className="ai-a">{x.a}</div></div>)}
        </div>
      )}
      <form className="ai-ask" onSubmit={(e) => { e.preventDefault(); void go(text); }}>
        <textarea ref={input} rows={2} value={text} placeholder={chat ? 'Fale como fala com um editor: "o corte 3 tá errado, a letra entra com pop igual à referência"' : 'Ex.: troque essa cena por outra do mesmo personagem'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void go(text); } }} />
        <button className="btn primary" disabled={busy || !text.trim()}>{busy ? (chat ? 'Olhando…' : 'Fazendo…') : 'Fazer'}</button>
      </form>
      {chat && <button className="btn small" disabled={busy} onClick={() => void go('', true)}>Conferir com a referência</button>}
      <p className="hint">Tudo pode ser desfeito no ↶. {chat ? (viaClaude() ? 'IA ligada pela sua conta do Claude: ela vê a referência e o seu edit e ajusta até ficar igual. Usa o limite do seu plano.' : 'IA completa ligada: ela vê a referência e o seu edit e ajusta até ficar igual. Cada rodada custa centavos.') : <>Pedidos simples funcionam sem a IA completa. <button className="linklike" onClick={() => useStore.getState().setAiOpen(true)}>Ligar IA completa</button></>}</p>
    </div>
  );
}
