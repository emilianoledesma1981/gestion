-- RNLedesma Gestión — base de datos (pegar entera en Supabase > SQL Editor > Run)

-- Quién entra a qué app. rol: 'dueno' (Gestión: todo), 'admin' (Administración), 'ventas' (Ventas)
create table if not exists public.permisos (
  user_id uuid not null references auth.users(id) on delete cascade,
  app text not null check (app in ('mobility','comex')),
  rol text not null default 'ventas' check (rol in ('dueno','admin','ventas')),
  nombre text,
  primary key (user_id, app)
);

-- Todos los datos de las apps, como documentos (igual que en Claude)
create table if not exists public.docs (
  app text not null,
  path text not null,
  col text not null,
  id text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (app, path)
);
create index if not exists docs_col on public.docs (app, col);

create or replace function public.mi_rol(a text) returns text
language sql stable security definer set search_path = public as $$
  select rol from public.permisos where user_id = auth.uid() and app = a
$$;

-- Partes que solo puede tocar el dueño
create or replace function public.solo_dueno(a text, p text) returns boolean
language sql immutable as $$
  select p like 'sistema/%'
      or (a = 'comex' and (p like 'finanzas/%' or p like 'acceso/%'))
      or (a = 'mobility' and (p like 'config/%' or p like 'compras/%' or p like 'proveedores/%' or p like 'ventasCarga/%'))
$$;
-- Partes que solo puede LEER el dueño
create or replace function public.lectura_dueno(a text, p text) returns boolean
language sql immutable as $$
  select a = 'comex' and p like 'finanzas/%'
$$;

alter table public.permisos enable row level security;
alter table public.docs enable row level security;

drop policy if exists permisos_ver on public.permisos;
create policy permisos_ver on public.permisos for select using (user_id = auth.uid());

drop policy if exists docs_leer on public.docs;
create policy docs_leer on public.docs for select using (
  public.mi_rol(app) is not null and (not public.lectura_dueno(app, path) or public.mi_rol(app) = 'dueno'));

drop policy if exists docs_crear on public.docs;
create policy docs_crear on public.docs for insert with check (
  public.mi_rol(app) = 'dueno' or (public.mi_rol(app) in ('admin','ventas') and not public.solo_dueno(app, path)));

drop policy if exists docs_cambiar on public.docs;
create policy docs_cambiar on public.docs for update using (
  public.mi_rol(app) = 'dueno' or (public.mi_rol(app) in ('admin','ventas') and not public.solo_dueno(app, path)));

drop policy if exists docs_borrar on public.docs;
create policy docs_borrar on public.docs for delete using (
  public.mi_rol(app) = 'dueno' or (public.mi_rol(app) in ('admin','ventas') and not public.solo_dueno(app, path)));

-- Cambios en vivo entre pantallas
do $$ begin
  alter publication supabase_realtime add table public.docs;
exception when duplicate_object then null; end $$;

-- Acceso de la API (el proyecto no da acceso automático a tablas nuevas)
grant usage on schema public to authenticated;
grant select on public.permisos to authenticated;
grant select, insert, update, delete on public.docs to authenticated;
grant execute on function public.mi_rol(text), public.solo_dueno(text,text), public.lectura_dueno(text,text) to authenticated;
