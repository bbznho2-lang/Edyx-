import { useEffect, useState } from 'react';
import { useStore } from '../store';
import { deleteProject, duplicateProject, listProjects, openProject, renameProject, storageOk, storageRisk, usage, type ProjectMeta } from '../projects';
import { Logo } from './Logo';
import { MenuButton, openLogin } from './Menu';
import { accountsOn, useAccount, whenLoggedIn } from '../account';
import { AiButton, ThemeToggle } from './StartScreen';
import { AiModal } from './Brief';

const fmtDur = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
function ago(ts: number) {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return 'agora';
  if (m < 60) return `há ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `há ${h} h`;
  const d = Math.round(h / 24);
  if (d < 30) return `há ${d} dia${d > 1 ? 's' : ''}`;
  return new Date(ts).toLocaleDateString('pt-BR');
}

/** Tela inicial: novo projeto e os projetos salvos no aparelho (como a tela inicial do CapCut). */
export function Projects() {
  const [list, setList] = useState<ProjectMeta[] | null>(null);
  const [ok, setOk] = useState(true);
  const [used, setUsed] = useState('');
  const [menu, setMenu] = useState<ProjectMeta>();
  const [renaming, setRenaming] = useState<ProjectMeta>();
  const [name, setName] = useState('');
  const [deleting, setDeleting] = useState<ProjectMeta>();
  const [opening, setOpening] = useState('');
  const [error, setError] = useState('');
  const [risk, setRisk] = useState(false);

  async function load() {
    if (!(await storageOk())) { setOk(false); setList([]); return; }
    try { setList(await listProjects()); } catch { setList([]); }
    setUsed(await usage());
    setRisk(await storageRisk());
  }
  useEffect(() => { void load(); }, []);
  // entrou na conta: a lista passa a trazer os projetos guardados nela
  const acc = useAccount();
  useEffect(() => whenLoggedIn(() => void load()), []);
  useEffect(() => { if (!acc) void load(); }, [acc]);

  async function open(p: ProjectMeta) {
    setOpening(p.id);
    setError('');
    try { await openProject(p.id); } catch (e: any) { setError(e?.message ?? 'Não consegui abrir o projeto.'); setOpening(''); }
  }

  return (
    <div className="start">
      <div className="start-top">
        <div className="row" style={{ gap: 6 }}><MenuButton /><Logo size={26} /></div>
        <div className="row"><AiButton /><ThemeToggle /></div>
      </div>
      <AiModal />
      <main className="home">
        <button className="new-project" onClick={() => { useStore.getState().reset(); useStore.getState().setScreen('start'); }}>
          <span className="plus" aria-hidden="true">+</span>
          <span><b>Novo projeto</b><span className="hint">Mande um edit e os vídeos do seu personagem</span></span>
        </button>

        <div className="home-head">
          <h2>Projetos</h2>
          {used && <span className="hint">{used}</span>}
        </div>
        {accountsOn() && !acc && (
          <div className="callout" role="note">
            <b>Guarde os seus edits na conta</b>
            <span className="hint">Entrando, os projetos ficam salvos e abrem em qualquer aparelho, mesmo se o navegador apagar.</span>
            <button className="btn primary small" onClick={openLogin}>Entrar ou criar conta</button>
          </div>
        )}
        {risk && !acc && (
          <p className="callout warn" role="note">
            Este navegador guarda os projetos só por enquanto (janela anônima ou navegador dentro de outro app): ao fechar,
            eles podem sumir. Pra guardar de vez, abra o Edyx no Chrome, no Edge ou no Safari, numa janela normal.
          </p>
        )}
        {!ok && <p className="hint">Este navegador não deixa salvar projetos aqui. Você pode editar normalmente, mas o edit some ao fechar a página.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        {list === null ? <p className="hint">Carregando…</p> : list.length === 0 ? (
          ok && <p className="hint">Nenhum projeto ainda. Tudo o que você editar fica salvo aqui sozinho, no seu aparelho.</p>
        ) : (
          <ul className="proj-grid">
            {list.map((p) => (
              <li key={p.id} className="proj-card">
                <button className="proj-open" onClick={() => open(p)} disabled={!!opening} aria-label={`Abrir ${p.name}`}>
                  <span className="proj-thumb">
                    {p.thumb ? <img src={p.thumb} alt="" /> : null}
                    <span className="badge">{fmtDur(p.duration)}</span>
                    {opening === p.id && <span className="proj-loading">Abrindo…</span>}
                  </span>
                  <span className="proj-name">{p.name}</span>
                  <span className="hint">{ago(p.updatedAt)} · {p.cuts} cortes{p.cloud === 'only' ? ' · só na conta' : p.cloud ? ' · na conta' : ''}</span>
                </button>
                <button className="icon-btn proj-more" aria-label={`Opções de ${p.name}`} onClick={() => setMenu(p)}>⋯</button>
              </li>
            ))}
          </ul>
        )}
      </main>

      {menu && (
        <div className="sheet-back" onClick={() => setMenu(undefined)}>
          <div className="sheet" role="dialog" aria-modal="true" aria-label={`Opções de ${menu.name}`} onClick={(e) => e.stopPropagation()}>
            <div className="sheet-grip" />
            <h2>{menu.name}</h2>
            <button className="sheet-item" onClick={() => { setName(menu.name); setRenaming(menu); setMenu(undefined); }}>Renomear</button>
            <button className="sheet-item" onClick={async () => { const m = menu; setMenu(undefined); await duplicateProject(m.id); await load(); }}>Duplicar</button>
            <button className="sheet-item danger" onClick={() => { setDeleting(menu); setMenu(undefined); }}>Apagar</button>
            <button className="sheet-item" onClick={() => setMenu(undefined)}>Cancelar</button>
          </div>
        </div>
      )}

      {renaming && (
        <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="ren-title">
          <form className="modal" onSubmit={async (e) => { e.preventDefault(); await renameProject(renaming.id, name.trim() || renaming.name); setRenaming(undefined); await load(); }}>
            <h2 id="ren-title">Renomear projeto</h2>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={60} aria-label="Nome do projeto" />
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn ghost" onClick={() => setRenaming(undefined)}>Cancelar</button>
              <button type="submit" className="btn primary">Salvar</button>
            </div>
          </form>
        </div>
      )}

      {deleting && (
        <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="del-title">
          <div className="modal">
            <h2 id="del-title">Apagar “{deleting.name}”?</h2>
            <p className="hint">O projeto e os vídeos que o Edyx guardou dele somem deste aparelho. Os seus arquivos originais continuam onde estavam.</p>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn ghost" onClick={() => setDeleting(undefined)}>Cancelar</button>
              <button className="btn primary" onClick={async () => { await deleteProject(deleting.id); setDeleting(undefined); await load(); }}>Apagar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
