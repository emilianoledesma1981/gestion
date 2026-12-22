# RNLedesma Gestión — gestion.rnledesma.com.ar

Apps internas de R.N. Ledesma, fuera de Claude.

- `site/` — lo que se publica.
  - `index.html` — portal: login con mail y contraseña (Supabase) y botones a las apps según permisos.
  - `config.js` — URL y anon key de Supabase (pública por diseño).
  - `rnl-claude.js` — puente: ofrece `window.claude.use('db'|'user'|'downloads')` sobre Supabase,
    así las apps funcionan sin cambios de lógica. La base `data.json` de cada app se lee desde
    Supabase (`docs`, path `sistema/base`), no desde un archivo público.
  - `mobility/`, `comex/` — las apps.
- `supabase/schema.sql` — tablas `permisos` y `docs`, reglas de acceso (RLS) y tiempo real.
- `datos/` — copias de las bases para cargar en Supabase (no se suben al repositorio).

## Roles (tabla `permisos`, por app)
- `dueno`: todo, incluidas las partes solo del dueño (config de Mobility, Control financiero y clave de entrada del Comex, `sistema/`).
- `equipo`: usa la app y carga datos.
- `lectura`: solo mira.

## Usuarios y permisos
- Se administran desde el Cuadro Comex, solapa **Ajustes** (solo perfil Gestión): crear usuario con nombre, mail y contraseña, elegir perfil por app y qué solapas del Comex ve.
- Requiere correr una vez `supabase/usuarios-v3.sql` en Supabase > SQL Editor.

## Fuera de Claude no funcionan
- Comex: preguntas libres de "Consultar estadísticas" (IA) y "Crear borrador en Gmail". Las consultas rápidas y la descarga de Excel sí.

## Pendiente
1. Cuenta GitHub (Emi) y repositorio; publicación con GitHub Pages + dominio `gestion.rnledesma.com.ar` (CNAME en Wix).
2. Proyecto Supabase: correr `schema.sql`, pegar URL y anon key en `config.js`.
3. Crear usuarios (Supabase > Authentication) y cargar `permisos`.
4. Migrar datos: exportar las colecciones de cada artifact y cargarlas en `docs`; subir `datos/*-base.json` como `sistema/base`.
5. Probar con cada usuario y recién ahí cambiar los botones de la página oculta de Wix.
