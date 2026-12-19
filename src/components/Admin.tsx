// Painel admin (só pra conta admin; o banco confere de novo em cada pedido: `is_admin()` nas regras do Supabase).
// Números do Edyx e a lista de contas, com plano, créditos e quantos projetos cada uma tem.
import { useEffect, useState } from 'react';
import { useStore } from '../store';
import { adminSetUser, adminStats, adminUsers, useAccount, type AdminUser } from '../account';
import { Logo } from './Logo';
import { MenuButton } from './Menu';

const PLANS: { id: string; name: string }[] = [{ id: 'free', name: 'Grátis' }, { id: 'monthly', name: 'Mensal' }, { id: 'quarterly', name: 'Trimestral' }, { id: 'yearly', name: 'Anual' }];
const when = (s?: string | null) => (s ? new Date(s).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: '2-digit' }) : '—');

export function Admin() {
  const acc = useAccount();
  const [stats, setStats] = useState<Awaited<ReturnType<typeof adminStats>>>();
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [q, setQ] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');

  async function load() {
    setErr('');
    try { const [s, u] = await Promise.all([adminStats(), adminUsers()]); setStats(s); setUsers(u); }
    catch (e: any) { setErr(e?.message ?? 'Não consegui carregar.'); }
  }
  useEffect(() => { if (acc?.isAdmin) void load(); }, [acc?.id]);

  async function change(u: AdminUser, patch: Parameters<typeof adminSetUser>[1]) {
    setBusy(u.id);
    try { await adminSetUser(u.id, patch); setUsers((l) => l.map((x) => (x.id === u.id ? { ...x, ...patch } : x))); }
    catch (e: any) { setErr(e?.message ?? 'Não deu pra mudar.'); }
    setBusy('');
  }

  const list = users.filter((u) => !q || u.email?.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="start admin">
      <div className="start-top">
        <div className="row"><MenuButton /><Logo size={24} /></div>
        <button className="btn small" onClick={() => useStore.getState().setScreen('home')}>← Projetos</button>
      </div>
      <main className="home">
        <h2>Painel admin</h2>
        {!acc?.isAdmin ? <p className="hint">Só a conta admin abre esta tela.</p> : (
          <>
            {err && <p className="error" role="alert">{err}</p>}
            <div className="admin-stats">
              {[['Contas', stats?.users], ['Pagantes', stats?.paying], ['Projetos', stats?.projects], ['Ativas (7 dias)', stats?.active7], ['Novas (7 dias)', stats?.new7]].map(([k, v]) => (
                <div key={k as string} className="admin-stat"><b>{v ?? '…'}</b><span className="hint">{k}</span></div>
              ))}
            </div>
            <div className="row" style={{ gap: 8 }}>
              <input className="admin-search" type="search" placeholder="Procurar email" aria-label="Procurar email" value={q} onChange={(e) => setQ(e.target.value)} />
              <button className="btn small" onClick={() => void load()}>Atualizar</button>
            </div>
            <div className="admin-table" role="table" aria-label="Contas">
              <div className="admin-row head" role="row">
                <span role="columnheader">Email</span><span role="columnheader">Plano</span><span role="columnheader">Créditos</span>
                <span role="columnheader">Projetos</span><span role="columnheader">Entrou</span><span role="columnheader">Criada</span>
              </div>
              {list.map((u) => (
                <div key={u.id} className="admin-row" role="row" aria-busy={busy === u.id}>
                  <span role="cell" className="email">{u.email}{u.is_admin && <em> · admin</em>}</span>
                  <span role="cell">
                    <select aria-label={`Plano de ${u.email}`} value={u.plan} onChange={(e) => void change(u, { plan: e.target.value })}>
                      {PLANS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </span>
                  <span role="cell">
                    <input aria-label={`Créditos de ${u.email}`} type="number" min={0} defaultValue={u.credits}
                      onBlur={(e) => { const v = Math.max(0, Math.round(+e.target.value || 0)); if (v !== u.credits) void change(u, { credits: v }); }} />
                  </span>
                  <span role="cell">{u.projects}</span>
                  <span role="cell">{when(u.last_seen)}</span>
                  <span role="cell">{when(u.created_at)}</span>
                </div>
              ))}
              {!list.length && <p className="hint">Nenhuma conta{q ? ' com esse email' : ''}.</p>}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
