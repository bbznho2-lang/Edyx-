-- Edyx: plano/créditos de cada pessoa e cache das respostas da IA.
-- Vídeos NUNCA ficam no servidor: só isso aqui.

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  plan text not null default 'free' check (plan in ('free', 'monthly', 'quarterly', 'yearly')),
  credits integer not null default 0,
  stripe_customer text,
  renews_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
-- cada pessoa só lê o próprio plano; quem muda plano/créditos é o servidor (webhook do Stripe, edge function)
create policy "lê o próprio perfil" on public.profiles for select using (auth.uid() = id);

-- perfil criado sozinho no cadastro
create or replace function public.new_profile() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id) values (new.id) on conflict do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.new_profile();

-- cache da IA (só o servidor acessa: RLS ligado e nenhuma política pro cliente)
create table if not exists public.ai_cache (
  hash text primary key,
  response text not null,
  created_at timestamptz not null default now()
);
alter table public.ai_cache enable row level security;
