import { useEffect, useState } from 'react';
import { useStore } from '../store';
import { flushSave } from '../projects';
import { MobileEditor } from './MobileEditor';

export function Notice() {
  const notice = useStore((s) => s.notice);
  const [open, setOpen] = useState(false);
  // some sozinho depois de um tempo (a não ser que ainda esteja lendo algo: "…")
  useEffect(() => {
    setOpen(false);
    if (!notice.length || notice.some((n) => n.endsWith('…') || /\d+ de \d+ cortes$/.test(n))) return;
    const id = setTimeout(() => useStore.getState().setNotice([]), 9000);
    return () => clearTimeout(id);
  }, [notice]);
  if (!notice.length) return null;
  // uma linha só, pra não cobrir o vídeo; o resto abre se a pessoa quiser
  const main = notice.find((n) => n.endsWith('…')) ?? notice[notice.length - 1];
  return (
    <div className={`notice${open ? ' open' : ''}`} role="status">
      <div className="notice-body">{open ? notice.map((n, i) => <div key={i}>{n}</div>) : <div className="notice-one">{main}</div>}</div>
      {notice.length > 1 && <button className="btn small ghost" onClick={() => setOpen(!open)}>{open ? 'menos' : 'ver tudo'}</button>}
      <button className="icon-btn" aria-label="Fechar aviso" onClick={() => useStore.getState().setNotice([])}>×</button>
    </div>
  );
}

/** Volta pra tela de projetos: salva antes. */
export async function goHome() {
  const st = useStore.getState();
  st.setPlaying(false);
  await flushSave();
  useStore.getState().reset();
  useStore.getState().setScreen('home');
}

export function Editor() {
  // um editor só: no celular as gavetas sobem de baixo, no computador abrem ao lado do player
  return <MobileEditor />;
}
