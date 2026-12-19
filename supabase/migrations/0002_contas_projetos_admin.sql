-- Edyx: projetos na conta (só o edit: cortes, textos, cenas escolhidas; os vídeos NUNCA sobem) e painel admin.

-- email no perfil (o painel admin lista as contas) e quem é admin
alter table public.profiles add column if not exists email text;
alter table public.profiles add column if not exists is_admin boolean not null default false;
alter table public.profiles add column if not exists last_seen timestamptz;

-- o dono do Edyx é admin (vale pra conta que já existe e pra que for criada depois)
create or replace function public.new_profile() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, is_admin)
  values (new.id, new.email, lower(new.email) = 'lukacaldass@gmail.com')
  on conflict (id) do update set email = excluded.email;
  return new;
end $$;
update public.profiles p set email = u.email, is_admin = (lower(u.email) = 'lukacaldass@gmail.com')
  from auth.users u where u.id = p.id;
insert into public.profiles (id, email, is_admin)
  select id, email, lower(email) = 'lukacaldass@gmail.com' from auth.users on conflict (id) do nothing;

-- quem está logado é admin? (security definer: lê o perfil sem esbarrar no RLS)
create or replace function public.is_admin() returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false);
$$;

-- ninguém se promove a admin nem muda o próprio plano pelo app: só o admin muda perfil de alguém
drop policy if exists "admin lê todos os perfis" on public.profiles;
create policy "admin lê todos os perfis" on public.profiles for select using (public.is_admin());
drop policy if exists "admin muda perfis" on public.profiles;
create policy "admin muda perfis" on public.profiles for update using (public.is_admin()) with check (public.is_admin());

-- cada pessoa marca quando entrou por último (só a data, nada mais)
create or replace function public.touch_profile() returns void language sql security definer set search_path = public as $$
  update public.profiles set last_seen = now() where id = auth.uid();
$$;

create table if not exists public.projects (
  id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade default auth.uid(),
  name text not null default 'Edit sem nome',
  thumb text,
  duration real not null default 0,
  cuts integer not null default 0,
  data jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists projects_user on public.projects (user_id, updated_at desc);
alter table public.projects enable row level security;
drop policy if exists "dono lê" on public.projects;
create policy "dono lê" on public.projects for select using (auth.uid() = user_id or public.is_admin());
drop policy if exists "dono cria" on public.projects;
create policy "dono cria" on public.projects for insert with check (auth.uid() = user_id);
drop policy if exists "dono muda" on public.projects;
create policy "dono muda" on public.projects for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "dono apaga" on public.projects;
create policy "dono apaga" on public.projects for delete using (auth.uid() = user_id or public.is_admin());

-- números do painel admin (só admin; contas, projetos, planos)
create or replace function public.admin_stats() returns json language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'só admin'; end if;
  return json_build_object(
    'users', (select count(*) from public.profiles),
    'paying', (select count(*) from public.profiles where plan <> 'free'),
    'projects', (select count(*) from public.projects),
    'active7', (select count(*) from public.profiles where last_seen > now() - interval '7 days'),
    'new7', (select count(*) from public.profiles where created_at > now() - interval '7 days')
  );
end $$;

-- lista do painel: cada conta com quantos projetos tem
create or replace function public.admin_users() returns table (
  id uuid, email text, plan text, credits integer, is_admin boolean, created_at timestamptz, last_seen timestamptz, projects bigint
) language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'só admin'; end if;
  return query
    select p.id, p.email, p.plan, p.credits, p.is_admin, p.created_at, p.last_seen,
      (select count(*) from public.projects j where j.user_id = p.id)
    from public.profiles p order by p.created_at desc;
end $$;
