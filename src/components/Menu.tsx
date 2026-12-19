// Menu hambúrguer (☰): projetos, novo projeto, conta (entrar/sair), tema, reconectar vídeos e painel admin.
// Fica no topo da tela de projetos e do editor. A janela de entrar também abre pelo evento `edyx:login`.
import { useEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import { accountsOn, resetPassword, signIn, signOut, signUp, useAccount } from '../account';
import { relinkVideos } from '../projects';
import { goHome } from './Editor';

export const openLogin = () => window.dispatchEvent(new Event('edyx:login'));

export function MenuButton() {
  const [open, setOpen] = useState(false);
  const [login, setLogin] = useState(false);
  const acc = useAccount();
  const screen = useStore((s) => s.screen);
  const theme = useStore((s) => s.theme);
  const missing = useStore((s) => s.missingVideos?.length ?? 0);
  const pick = useRef<HTMLInputElement>(null);
  useEffect(() => { const f = () => setLogin(true); window.addEventListener('edyx:login', f); return () => window.removeEventListener('edyx:login', f); }, []);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [open]);

  const go = (fn: () => void | Promise<void>) => () => { setOpen(false); void fn(); };
  const toProjects = async () => { if (screen === 'editor' || screen === 'review') await goHome(); else useStore.getState().setScreen('home'); };
  const newProject = async () => { await toProjects(); useStore.getState().reset(); useStore.getState().setScreen('start'); };

  return (
    <>
      <button className="icon-btn burger" aria-label="Menu" aria-expanded={open} onClick={() => setOpen(true)}>
        <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
      </button>
      {open && (
        <div className="drawer-back" onClick={() => setOpen(false)}>
          <nav className="drawer" aria-label="Menu" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-head">
              <b>edyx</b>
              <button className="icon-btn" aria-label="Fechar menu" onClick={() => setOpen(false)}>✕</button>
            </div>
            <div className="drawer-account">
              {acc ? (
                <><span className="hint">Conta</span><b>{acc.email}</b><span className="hint">Projetos guardados na conta{acc.isAdmin ? ' · admin' : ''}</span></>
              ) : (
                <><b>Sem conta</b><span className="hint">Os projetos ficam só neste aparelho e podem sumir se o navegador apagar.</span></>
              )}
            </div>
            <button className="drawer-item" onClick={go(toProjects)}>📁 Projetos</button>
            <button className="drawer-item" onClick={go(newProject)}>＋ Novo projeto</button>
            {missing > 0 && <button className="drawer-item" onClick={() => { setOpen(false); pick.current?.click(); }}>🔗 Reconectar vídeos ({missing})</button>}
            <button className="drawer-item" onClick={() => useStore.getState().toggleTheme()}>{theme === 'dark' ? '☀ Tema claro' : '☾ Tema escuro'}</button>
            {acc?.isAdmin && <button className="drawer-item" onClick={go(async () => { if (screen === 'editor') await goHome(); useStore.getState().setScreen('admin'); })}>🛡 Painel admin</button>}
            <div className="drawer-sep" />
            {acc
              ? <button className="drawer-item" onClick={go(signOut)}>Sair da conta</button>
              : <button className="drawer-item primary" onClick={() => { setOpen(false); setLogin(true); }}>Entrar ou criar conta</button>}
          </nav>
        </div>
      )}
      <input ref={pick} type="file" accept="video/*,audio/*" multiple hidden onChange={async (e) => {
        const files = [...(e.target.files ?? [])];
        e.target.value = '';
        if (!files.length) return;
        useStore.getState().setNotice(['Conferindo os vídeos…']);
        const n = await relinkVideos(files);
        useStore.getState().setNotice([n ? `${n} vídeo(s) reconectado(s).` : 'Esses arquivos não são os vídeos deste projeto (o Edyx compara o conteúdo).']);
      }} />
      {login && <LoginModal onClose={() => setLogin(false)} />}
    </>
  );
}

function LoginModal({ onClose }: { onClose: () => void }) {
  const [mode, setMode] = useState<'in' | 'up' | 'reset'>('in');
  const [email, setEmail] = useState('');
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const acc = useAccount();
  useEffect(() => { if (acc) onClose(); }, [acc]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(''); setMsg('');
    try {
      if (mode === 'in') await signIn(email, pass);
      else if (mode === 'up') { if (!(await signUp(email, pass))) setMsg('Conta criada. Abra o link que mandamos pro seu email pra confirmar e depois entre.'); }
      else { await resetPassword(email); setMsg('Se o email tiver conta, chega um link pra criar senha nova.'); }
    } catch (x: any) { setErr(x?.message ?? 'Não deu certo. Tente de novo.'); }
    setBusy(false);
  }

  return (
    <div className="modal-back" onClick={onClose}>
      <form className="modal login" role="dialog" aria-modal="true" aria-labelledby="login-t" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2 id="login-t">{mode === 'in' ? 'Entrar' : mode === 'up' ? 'Criar conta' : 'Esqueci a senha'}</h2>
        {!accountsOn() ? (
          <p className="hint">As contas ainda não foram ligadas neste Edyx (falta o endereço do Supabase no arquivo <code>.env.local</code>). Os projetos continuam salvos neste aparelho.</p>
        ) : (
          <>
            <p className="hint">Com conta, os seus edits ficam guardados e abrem em qualquer aparelho. Os vídeos não sobem: ficam no aparelho.</p>
            <label className="field"><span className="lbl">Email</span>
              <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
            {mode !== 'reset' && (
              <label className="field"><span className="lbl">Senha</span>
                <input type="password" autoComplete={mode === 'up' ? 'new-password' : 'current-password'} minLength={6} required value={pass} onChange={(e) => setPass(e.target.value)} /></label>
            )}
            {err && <p className="error" role="alert">{err}</p>}
            {msg && <p className="hint" role="status">{msg}</p>}
            <button className="btn primary" disabled={busy}>{busy ? 'Aguarde…' : mode === 'in' ? 'Entrar' : mode === 'up' ? 'Criar conta' : 'Mandar link'}</button>
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              {mode !== 'in' && <button type="button" className="btn small ghost" onClick={() => setMode('in')}>Já tenho conta</button>}
              {mode !== 'up' && <button type="button" className="btn small ghost" onClick={() => setMode('up')}>Criar conta</button>}
              {mode === 'in' && <button type="button" className="btn small ghost" onClick={() => setMode('reset')}>Esqueci a senha</button>}
            </div>
          </>
        )}
        <button type="button" className="btn small" onClick={onClose}>Fechar</button>
      </form>
    </div>
  );
}
