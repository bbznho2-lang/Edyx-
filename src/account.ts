// Conta do Edyx (Supabase Auth): entrar com email e senha e ter os projetos guardados na conta, pra não perder
// (o navegador pode apagar o que guarda) e abrir em outro aparelho. Na conta fica SÓ o edit (cortes, efeitos, textos,
// cenas escolhidas, miniaturas); os vídeos ficam no aparelho e, em outro aparelho, a pessoa adiciona de novo
// (o Edyx reconhece pelo arquivo). Sem VITE_SUPABASE_URL/VITE_SUPABASE_ANON_KEY: tudo segue só no aparelho.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { useSyncExternalStore } from 'react';

const URL_ = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
export const ADMIN_EMAIL = 'lukacaldass@gmail.com';

let sb: SupabaseClient | null = null;
export const accountsOn = () => !!(URL_ && KEY);
/** Cliente do Supabase (null sem contas). */
export const supabase = () => client();
function client(): SupabaseClient | null {
  if (!accountsOn()) return null;
  sb ??= createClient(URL_!, KEY!, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  return sb;
}

export type Account = { id: string; email: string; isAdmin: boolean; plan: string } | null;
let account: Account = null;
let ready = !accountsOn();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const snap = () => account;
/** Conta logada (null = ninguém). */
export function useAccount(): Account { return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, snap); }
export const currentAccount = () => account;
export const accountReady = () => ready;

async function loadProfile(id: string, email: string) {
  const c = client()!;
  const { data } = await c.from('profiles').select('plan,is_admin').eq('id', id).maybeSingle();
  account = { id, email, isAdmin: !!data?.is_admin, plan: data?.plan ?? 'free' };
  ready = true;
  emit();
  void c.rpc('touch_profile');
  onLogin.forEach((f) => f());
}

const onLogin = new Set<() => void>();
/** Chamado quando a pessoa entra (a lista de projetos puxa os da conta). */
export const whenLoggedIn = (f: () => void) => { onLogin.add(f); return () => { onLogin.delete(f); }; };

export function startAccount() {
  const c = client();
  if (!c) return;
  // o token da sessão vai pra IA do servidor (ask() em ai.ts manda no Authorization)
  const keep = (t?: string) => { try { if (t) localStorage.setItem('edyx-session-token', t); else localStorage.removeItem('edyx-session-token'); } catch { /* sem armazenamento */ } };
  void c.auth.getSession().then(({ data }) => {
    keep(data.session?.access_token);
    const u = data.session?.user;
    if (u) void loadProfile(u.id, u.email ?? ''); else { ready = true; emit(); }
  });
  c.auth.onAuthStateChange((_e, session) => {
    keep(session?.access_token);
    const u = session?.user;
    if (u && u.id !== account?.id) void loadProfile(u.id, u.email ?? '');
    if (!u && account) { account = null; emit(); }
  });
}

const pt = (msg: string) => {
  if (/invalid login/i.test(msg)) return 'Email ou senha errados.';
  if (/already registered|already exists/i.test(msg)) return 'Esse email já tem conta. Entre com a senha.';
  if (/password should be at least|weak/i.test(msg)) return 'A senha precisa ter pelo menos 6 caracteres.';
  if (/email not confirmed/i.test(msg)) return 'Confirme o email: abra o link que mandamos pra você.';
  if (/rate limit/i.test(msg)) return 'Muitas tentativas. Espere um pouco e tente de novo.';
  const wait = msg.match(/after (\d+) seconds?/i);
  if (wait) return `Por segurança, espere ${wait[1]} s antes de tentar de novo.`;
  if (/invalid.*email|email.*invalid/i.test(msg)) return 'Esse email não parece certo. Confira e tente de novo.';
  if (/not authorized/i.test(msg)) return 'Não deu pra mandar o email de confirmação pra esse endereço.';
  return msg;
};

export async function signIn(email: string, password: string) {
  const { error } = await client()!.auth.signInWithPassword({ email: email.trim(), password });
  if (error) throw new Error(pt(error.message));
}
/** Cria a conta. Devolve true se já entrou (sem confirmação de email no projeto do Supabase). */
export async function signUp(email: string, password: string): Promise<boolean> {
  const { data, error } = await client()!.auth.signUp({ email: email.trim(), password, options: { emailRedirectTo: location.origin + location.pathname } });
  if (error) throw new Error(pt(error.message));
  return !!data.session;
}
export async function resetPassword(email: string) {
  const { error } = await client()!.auth.resetPasswordForEmail(email.trim(), { redirectTo: location.origin + location.pathname });
  if (error) throw new Error(pt(error.message));
}
export async function signOut() { await client()?.auth.signOut(); account = null; emit(); }

/* ---------- projetos na conta ---------- */
export type CloudMeta = { id: string; name: string; thumb: string; duration: number; cuts: number; updatedAt: number; createdAt: number };

/** Tira o que é pesado e dá pra refazer no aparelho (quadros guardados das cenas) antes de mandar. */
function lighten(data: any) {
  return { ...data, scenes: (data.scenes ?? []).map(({ frames: _f, aiFrame: _a, ...s }: any) => s) };
}

export async function cloudSave(rec: { id: string; name: string; thumb: string; duration: number; cuts: number; createdAt: number; updatedAt: number; data: unknown }) {
  const c = client();
  if (!c || !account) return;
  const { error } = await c.from('projects').upsert({
    id: rec.id, user_id: account.id, name: rec.name, thumb: rec.thumb, duration: rec.duration, cuts: rec.cuts,
    data: lighten(rec.data), created_at: new Date(rec.createdAt).toISOString(), updated_at: new Date(rec.updatedAt).toISOString(),
  });
  if (error) throw new Error(error.message);
}

export async function cloudList(): Promise<CloudMeta[]> {
  const c = client();
  if (!c || !account) return [];
  const { data, error } = await c.from('projects').select('id,name,thumb,duration,cuts,created_at,updated_at').eq('user_id', account.id).order('updated_at', { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []).map((r: any) => ({ id: r.id, name: r.name, thumb: r.thumb ?? '', duration: r.duration, cuts: r.cuts, createdAt: Date.parse(r.created_at), updatedAt: Date.parse(r.updated_at) }));
}

export async function cloudGet(id: string): Promise<any | null> {
  const c = client();
  if (!c || !account) return null;
  const { data, error } = await c.from('projects').select('*').eq('id', id).maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

export async function cloudDelete(id: string) {
  const c = client();
  if (!c || !account) return;
  await c.from('projects').delete().eq('id', id);
}

/* ---------- painel admin ---------- */
export type AdminUser = { id: string; email: string; plan: string; credits: number; is_admin: boolean; created_at: string; last_seen: string | null; projects: number };
export async function adminStats(): Promise<{ users: number; paying: number; projects: number; active7: number; new7: number }> {
  const { data, error } = await client()!.rpc('admin_stats');
  if (error) throw new Error(error.message);
  return data as any;
}
export async function adminUsers(): Promise<AdminUser[]> {
  const { data, error } = await client()!.rpc('admin_users');
  if (error) throw new Error(error.message);
  return (data ?? []) as AdminUser[];
}
export async function adminSetUser(id: string, patch: Partial<Pick<AdminUser, 'plan' | 'credits' | 'is_admin'>>) {
  const { error } = await client()!.from('profiles').update(patch).eq('id', id);
  if (error) throw new Error(error.message);
}
