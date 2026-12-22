-- RNLedesma Gestión — usuarios y permisos administrados desde la solapa Ajustes del Cuadro Comex.
-- Pegar entero en Supabase > SQL Editor > Run (una sola vez). Se puede volver a correr sin problema.

create extension if not exists pgcrypto with schema extensions;

alter table public.permisos add column if not exists mail text;
alter table public.permisos add column if not exists solapas text[]; -- null = todas las solapas del rol

-- ¿El que llama es dueño (Gestión) de alguna app?
create or replace function public.rnl_es_dueno() returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from public.permisos where user_id = auth.uid() and rol = 'dueno')
$$;

-- El dueño ve todos los permisos (los demás, solo los suyos, como antes)
drop policy if exists permisos_ver_dueno on public.permisos;
create policy permisos_ver_dueno on public.permisos for select using (public.rnl_es_dueno());

-- Lista de usuarios con sus accesos
create or replace function public.rnl_usuarios()
returns table(user_id uuid, mail text, nombre text, permisos jsonb, ultimo_ingreso timestamptz)
language plpgsql stable security definer set search_path = public, auth as $$
begin
  if not public.rnl_es_dueno() then raise exception 'Solo el dueño puede ver los usuarios'; end if;
  return query
    select u.id, u.email::text,
           coalesce(max(p.nombre), u.raw_user_meta_data->>'nombre', u.email::text),
           coalesce(jsonb_agg(jsonb_build_object('app', p.app, 'rol', p.rol, 'solapas', p.solapas)) filter (where p.app is not null), '[]'::jsonb),
           u.last_sign_in_at
    from auth.users u left join public.permisos p on p.user_id = u.id
    group by u.id order by 3;
end $$;

-- Guarda nombre y accesos de un usuario. p_permisos: [{"app":"comex","rol":"ventas","solapas":["alertas","resumen"]}, ...]
create or replace function public.rnl_guardar_permisos(p_user uuid, p_nombre text, p_permisos jsonb)
returns void language plpgsql security definer set search_path = public, auth as $$
declare r jsonb; m text;
begin
  if not public.rnl_es_dueno() then raise exception 'Solo el dueño puede cambiar permisos'; end if;
  if p_user = auth.uid() and not exists (select 1 from jsonb_array_elements(p_permisos) x where x->>'rol' = 'dueno') then
    raise exception 'No podés sacarte a vos mismo el perfil Gestión';
  end if;
  select email into m from auth.users where id = p_user;
  if m is null then raise exception 'El usuario no existe'; end if;
  delete from public.permisos where user_id = p_user;
  for r in select * from jsonb_array_elements(coalesce(p_permisos, '[]'::jsonb)) loop
    insert into public.permisos(user_id, app, rol, nombre, mail, solapas)
    values (p_user, r->>'app', coalesce(r->>'rol', 'ventas'), nullif(trim(p_nombre), ''), m,
            case when jsonb_typeof(r->'solapas') = 'array' then array(select jsonb_array_elements_text(r->'solapas')) else null end);
  end loop;
  update auth.users set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || jsonb_build_object('nombre', p_nombre) where id = p_user;
end $$;

-- Crea un usuario con mail y contraseña (queda confirmado, sin mail de verificación)
create or replace function public.rnl_crear_usuario(p_mail text, p_pass text, p_nombre text, p_permisos jsonb)
returns uuid language plpgsql security definer set search_path = public, auth, extensions as $$
declare uid uuid := gen_random_uuid(); m text := lower(trim(p_mail));
begin
  if not public.rnl_es_dueno() then raise exception 'Solo el dueño puede crear usuarios'; end if;
  if m !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'El mail no es válido'; end if;
  if length(coalesce(p_pass, '')) < 8 then raise exception 'La contraseña tiene que tener al menos 8 caracteres'; end if;
  if exists (select 1 from auth.users where email = m) then raise exception 'Ya existe un usuario con ese mail'; end if;
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                          raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                          confirmation_token, email_change, email_change_token_new, recovery_token)
  values ('00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated', m,
          extensions.crypt(p_pass, extensions.gen_salt('bf')), now(),
          '{"provider":"email","providers":["email"]}'::jsonb, jsonb_build_object('nombre', p_nombre), now(), now(),
          '', '', '', '');
  insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), uid, uid::text, jsonb_build_object('sub', uid::text, 'email', m, 'email_verified', true),
          'email', now(), now(), now());
  perform public.rnl_guardar_permisos(uid, p_nombre, p_permisos);
  return uid;
end $$;

-- Cambia la contraseña de un usuario
create or replace function public.rnl_cambiar_clave(p_user uuid, p_pass text)
returns void language plpgsql security definer set search_path = public, auth, extensions as $$
begin
  if not public.rnl_es_dueno() then raise exception 'Solo el dueño puede cambiar contraseñas'; end if;
  if length(coalesce(p_pass, '')) < 8 then raise exception 'La contraseña tiene que tener al menos 8 caracteres'; end if;
  update auth.users set encrypted_password = extensions.crypt(p_pass, extensions.gen_salt('bf')), updated_at = now() where id = p_user;
end $$;

-- Borra un usuario (no el propio)
create or replace function public.rnl_borrar_usuario(p_user uuid)
returns void language plpgsql security definer set search_path = public, auth as $$
begin
  if not public.rnl_es_dueno() then raise exception 'Solo el dueño puede borrar usuarios'; end if;
  if p_user = auth.uid() then raise exception 'No podés borrar tu propio usuario'; end if;
  delete from auth.users where id = p_user;
end $$;

revoke all on function public.rnl_usuarios(), public.rnl_guardar_permisos(uuid, text, jsonb), public.rnl_crear_usuario(text, text, text, jsonb),
  public.rnl_cambiar_clave(uuid, text), public.rnl_borrar_usuario(uuid) from public, anon;
grant execute on function public.rnl_es_dueno(), public.rnl_usuarios(), public.rnl_guardar_permisos(uuid, text, jsonb),
  public.rnl_crear_usuario(text, text, text, jsonb), public.rnl_cambiar_clave(uuid, text), public.rnl_borrar_usuario(uuid) to authenticated;
