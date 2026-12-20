-- Edyx: tarefas de IA no servidor (análise da referência) e o espaço privado da referência.
-- Só o vídeo da REFERÊNCIA (edit curto, até 50 MB) sobe, e é apagado quando a análise termina.
-- Os vídeos da série continuam só no aparelho.

create table if not exists public.jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind text not null default 'analyze_reference' check (kind in ('analyze_reference')),
  status text not null default 'queued' check (status in ('queued', 'running', 'waiting', 'done', 'failed', 'canceled')),
  step text,                                  -- etapa em português, pra mostrar no app
  progress real not null default 0,           -- 0..1
  input jsonb not null default '{}'::jsonb,   -- caminho no bucket, medidas do aparelho (cortes, fps, duração), biblioteca
  providers jsonb not null default '{}'::jsonb, -- estado de cada IA: {"gemini": {"state": "...", "id": "...", "error": "..."}}
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists jobs_user on public.jobs (user_id, created_at desc);
alter table public.jobs enable row level security;
drop policy if exists "lê as próprias tarefas" on public.jobs;
create policy "lê as próprias tarefas" on public.jobs for select using (auth.uid() = user_id);
-- criar, andar e cancelar: só pela função edyx-jobs (service role)

create table if not exists public.analyses (
  job_id uuid primary key references public.jobs (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  map jsonb not null,                         -- mapa da edição validado (EditMap)
  raw jsonb not null default '{}'::jsonb,     -- resposta crua de cada IA (pra conferir)
  models text[] not null default '{}',
  created_at timestamptz not null default now()
);
alter table public.analyses enable row level security;
drop policy if exists "lê as próprias análises" on public.analyses;
create policy "lê as próprias análises" on public.analyses for select using (auth.uid() = user_id);

create or replace function public.touch_job() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists jobs_touch on public.jobs;
create trigger jobs_touch before update on public.jobs for each row execute function public.touch_job();

-- espaço da referência: privado, 50 MB, só vídeo; cada pessoa só mexe na própria pasta (<id da conta>/...)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('refs', 'refs', false, 52428800, array['video/mp4', 'video/quicktime', 'video/webm'])
on conflict (id) do update set public = false, file_size_limit = 52428800, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "refs: envia na própria pasta" on storage.objects;
create policy "refs: envia na própria pasta" on storage.objects for insert to authenticated
  with check (bucket_id = 'refs' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "refs: lê a própria pasta" on storage.objects;
create policy "refs: lê a própria pasta" on storage.objects for select to authenticated
  using (bucket_id = 'refs' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "refs: apaga a própria pasta" on storage.objects;
create policy "refs: apaga a própria pasta" on storage.objects for delete to authenticated
  using (bucket_id = 'refs' and (storage.foldername(name))[1] = auth.uid()::text);
