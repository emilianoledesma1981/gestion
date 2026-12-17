-- Cambio de roles: Gestión (dueno), Administración (admin), Ventas (ventas)
alter table public.permisos drop constraint if exists permisos_rol_check;
update public.permisos set rol = 'ventas' where rol not in ('dueno','admin','ventas');
alter table public.permisos alter column rol set default 'ventas';
alter table public.permisos add constraint permisos_rol_check check (rol in ('dueno','admin','ventas'));

create or replace function public.solo_dueno(a text, p text) returns boolean
language sql immutable as $$
  select p like 'sistema/%'
      or (a = 'comex' and (p like 'finanzas/%' or p like 'acceso/%'))
      or (a = 'mobility' and (p like 'config/%' or p like 'compras/%' or p like 'proveedores/%' or p like 'ventasCarga/%'))
$$;

drop policy if exists docs_crear on public.docs;
create policy docs_crear on public.docs for insert with check (
  public.mi_rol(app) = 'dueno' or (public.mi_rol(app) in ('admin','ventas') and not public.solo_dueno(app, path)));
drop policy if exists docs_cambiar on public.docs;
create policy docs_cambiar on public.docs for update using (
  public.mi_rol(app) = 'dueno' or (public.mi_rol(app) in ('admin','ventas') and not public.solo_dueno(app, path)));
drop policy if exists docs_borrar on public.docs;
create policy docs_borrar on public.docs for delete using (
  public.mi_rol(app) = 'dueno' or (public.mi_rol(app) in ('admin','ventas') and not public.solo_dueno(app, path)));
