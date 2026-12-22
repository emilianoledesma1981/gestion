/* RNLedesma Gestión — puente entre las apps y Supabase.
   Las apps fueron hechas para Claude y llaman a window.claude.use('db' | 'user' | 'downloads').
   Este archivo ofrece esas mismas funciones, pero guardando en Supabase, para que las apps
   funcionen en gestion.rnledesma.com.ar sin cambios en su lógica.
   Uso: <script src="../config.js"></script><script src="../rnl-claude.js" data-app="mobility"></script> */
(function () {
  const APP = document.currentScript.dataset.app;
  const CFG = window.RNL_CONFIG || {};
  const PORTAL = CFG.portal || '/';
  let sbP = null, ctxP = null;

  function loadSb() {
    if (sbP) return sbP;
    sbP = new Promise((res, rej) => {
      if (window.supabase) return res(window.supabase.createClient(CFG.url, CFG.anonKey));
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js';
      s.onload = () => res(window.supabase.createClient(CFG.url, CFG.anonKey));
      s.onerror = () => rej(new Error('No se pudo cargar Supabase'));
      document.head.appendChild(s);
    });
    return sbP;
  }

  // Sesión + permiso para esta app. Sin sesión o sin permiso: vuelve al portal.
  function ctx() {
    if (ctxP) return ctxP;
    ctxP = (async () => {
      const sb = await loadSb();
      const { data: { session } } = await sb.auth.getSession();
      if (!session) { location.href = PORTAL + '?volver=' + encodeURIComponent(location.pathname); return new Promise(() => {}); }
      let { data: p, error: pe } = await sb.from('permisos').select('rol,solapas').eq('user_id', session.user.id).eq('app', APP).maybeSingle();
      if (pe) ({ data: p } = await sb.from('permisos').select('rol').eq('user_id', session.user.id).eq('app', APP).maybeSingle()); // antes de correr usuarios-v3.sql
      if (!p) { location.href = PORTAL + '?sinpermiso=' + APP; return new Promise(() => {}); }
      return { sb, user: session.user, rol: p.rol, solapas: Array.isArray(p.solapas) ? p.solapas : null };
    })();
    return ctxP;
  }

  const freeze = o => Object.freeze(o);
  const META = freeze({ fromCache: false, hasPendingWrites: false });
  const snapDoc = (id, row) => freeze({ id, exists: !!row, data: () => (row ? freeze(JSON.parse(JSON.stringify(row.data))) : undefined), metadata: META });
  const err = (code, message) => Object.assign(new Error(message), { code });
  const split = p => { const s = p.split('/'); return { id: s[s.length - 1], col: s.slice(0, -1).join('/') }; };

  // Cambios en vivo: un canal por app; cada suscripción vuelve a leer cuando cambia algo suyo.
  const listeners = new Set();
  let chan = null;
  async function live() {
    if (chan) return;
    const { sb } = await ctx();
    chan = sb.channel('docs-' + APP)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'docs', filter: 'app=eq.' + APP }, ev => {
        const r = ev.new && ev.new.path ? ev.new : ev.old || {};
        listeners.forEach(l => l.match(r) && l.refresh());
      })
      .subscribe();
    // Respaldo por si el canal en vivo se corta: relectura cada 30 s.
    setInterval(() => listeners.forEach(l => l.refresh()), 30000);
  }
  const touched = (path, col) => listeners.forEach(l => l.match({ path, col }) && l.refresh());

  function docRef(path) {
    const { id, col } = split(path);
    const get = async () => {
      const { sb } = await ctx();
      const { data, error } = await sb.from('docs').select('data').eq('app', APP).eq('path', path).maybeSingle();
      if (error) throw err('unavailable', error.message);
      return snapDoc(id, data);
    };
    const write = async body => {
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw err('invalid_argument', 'El documento tiene que ser un objeto');
      const { sb } = await ctx();
      const { error } = await sb.from('docs').upsert({ app: APP, path, col, id, data: body, updated_at: new Date().toISOString() });
      if (error) throw err('invalid_argument', 'not_writer: ' + error.message);
      touched(path, col);
    };
    return {
      id, path, get,
      set: write,
      async update(part) {
        const s = await get();
        if (!s.exists) throw err('invalid_argument', 'El documento no existe');
        const merge = (a, b) => { const o = Object.assign({}, a); for (const k in b) o[k] = b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a[k] && typeof a[k] === 'object' && !Array.isArray(a[k]) ? merge(a[k], b[k]) : b[k]; return o; };
        return write(merge(s.data(), part));
      },
      async delete() {
        const { sb } = await ctx();
        const { error } = await sb.from('docs').delete().eq('app', APP).eq('path', path);
        if (error) throw err('invalid_argument', 'not_writer: ' + error.message);
        touched(path, col);
      },
      onSnapshot(next, onErr) {
        let dead = false;
        const l = { match: r => r.path === path, refresh: () => get().then(s => { if (!dead) next(s); }, e => { if (!dead && onErr) onErr(e); }) };
        listeners.add(l); live(); l.refresh();
        return () => { dead = true; listeners.delete(l); };
      },
      collection: sub => colRef(path + '/' + sub),
    };
  }

  function colRef(col, q = { where: [], order: null, limit: null }) {
    const get = async () => {
      const { sb } = await ctx();
      let rows = [], from = 0;
      for (;;) { // de a 1000 filas
        const { data, error } = await sb.from('docs').select('id,data').eq('app', APP).eq('col', col).order('id').range(from, from + 999);
        if (error) throw err('unavailable', error.message);
        rows = rows.concat(data); if (data.length < 1000) break; from += 1000;
      }
      const ops = { '==': (a, b) => a === b, '!=': (a, b) => a !== b, '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b, in: (a, b) => b.includes(a), 'not-in': (a, b) => !b.includes(a), 'array-contains': (a, b) => Array.isArray(a) && a.includes(b) };
      rows = rows.filter(r => q.where.every(([f, op, v]) => ops[op](r.data[f], v)));
      if (q.order) { const [f, d] = q.order; rows.sort((a, b) => { const x = a.data[f], y = b.data[f]; if (x === undefined) return 1; if (y === undefined) return -1; return (x < y ? -1 : x > y ? 1 : 0) * (d === 'desc' ? -1 : 1); }); }
      if (q.limit) rows = rows.slice(0, q.limit);
      const docs = rows.map(r => snapDoc(r.id, r));
      return freeze({ docs, size: docs.length, empty: !docs.length, docChanges: () => docs.map((d, i) => ({ type: 'added', doc: d, oldIndex: -1, newIndex: i })), metadata: META });
    };
    const nq = extra => colRef(col, Object.assign({}, q, extra));
    return {
      path: col, get,
      where: (f, op, v) => nq({ where: q.where.concat([[f, op, v]]) }),
      orderBy: (f, d) => nq({ order: [f, d || 'asc'] }),
      limit: n => nq({ limit: n }),
      doc: id => docRef(col + '/' + (id || crypto.randomUUID())),
      async add(data) { const r = docRef(col + '/' + crypto.randomUUID()); await r.set(data); return r; },
      onSnapshot(next, onErr) {
        let dead = false, t = null;
        const l = { match: r => r.col === col, refresh: () => { clearTimeout(t); t = setTimeout(() => get().then(s => { if (!dead) next(s); }, e => { if (!dead && onErr) onErr(e); }), 150); } };
        listeners.add(l); live(); l.refresh();
        return () => { dead = true; listeners.delete(l); };
      },
    };
  }

  const DB = freeze({ doc: docRef, collection: c => colRef(c) });

  const USER = freeze({
    async id() { return (await ctx()).user.id; },
    async isOwner() { return (await ctx()).rol === 'dueno'; },
    async canEdit() { return (await ctx()).rol === 'dueno'; },
    async can(what) { const c = await ctx(); return what === 'data.write' ? true : null; },
    async rol() { return (await ctx()).rol; },
    async solapas() { return (await ctx()).solapas; }, // null = todas
    async name() { const u = (await ctx()).user; return (u.user_metadata && u.user_metadata.nombre) || u.email; },
  });

  const DOWNLOADS = freeze({
    async save({ filename, data, mimeType }) {
      const blob = data instanceof Blob ? data : new Blob([data], { type: mimeType || 'application/octet-stream' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    },
  });

  // La base de productos/ventas (antes data.json) vive en Supabase, protegida con login.
  const _fetch = window.fetch.bind(window);
  window.fetch = async function (input, init) {
    const u = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (u.origin === location.origin && u.pathname.endsWith('/data.json')) {
      const { sb } = await ctx();
      const { data, error } = await sb.from('docs').select('data').eq('app', APP).eq('path', 'sistema/base').maybeSingle();
      if (error || !data) return new Response('{}', { status: 404 });
      return new Response(JSON.stringify(data.data), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return _fetch(input, init);
  };

  // Usuarios y permisos (solapa Ajustes). Solo existe en la web; en Claude use('admin') da null.
  const rpc = async (fn, args) => {
    const { sb } = await ctx();
    const { data, error } = await sb.rpc(fn, args || {});
    if (error) throw err(/does not exist|Could not find the function/i.test(error.message) ? 'falta_sql' : 'rechazado', error.message);
    return data;
  };
  const ADMIN = freeze({
    usuarios: () => rpc('rnl_usuarios'),
    crear: (mail, pass, nombre, permisos) => rpc('rnl_crear_usuario', { p_mail: mail, p_pass: pass, p_nombre: nombre, p_permisos: permisos }),
    guardar: (user, nombre, permisos) => rpc('rnl_guardar_permisos', { p_user: user, p_nombre: nombre, p_permisos: permisos }),
    clave: (user, pass) => rpc('rnl_cambiar_clave', { p_user: user, p_pass: pass }),
    borrar: user => rpc('rnl_borrar_usuario', { p_user: user }),
    async yo() { return (await ctx()).user.id; },
  });

  const NS = { db: DB, user: USER, downloads: DOWNLOADS, admin: ADMIN };
  window.claude = freeze({
    async use(name) {
      if (!NS[name]) return null; // 'sample' (IA) y 'mcp' (Gmail) no existen fuera de Claude
      try { await ctx(); } catch (e) { return null; }
      return NS[name];
    },
  });

  // Barra mínima para salir / volver al portal.
  addEventListener('DOMContentLoaded', () => {
    const b = document.createElement('div');
    b.style.cssText = 'position:fixed;right:10px;bottom:10px;z-index:9999;display:flex;gap:6px;font:13px system-ui,sans-serif';
    b.innerHTML = '<a href="' + PORTAL + '" style="background:#14213d;color:#fff;padding:7px 12px;border-radius:99px;text-decoration:none">Inicio</a><button type="button" style="background:#fff;color:#14213d;border:1px solid #ccd;padding:6px 12px;border-radius:99px;cursor:pointer">Salir</button>';
    b.querySelector('button').onclick = async () => { const sb = await loadSb(); await sb.auth.signOut(); location.href = PORTAL; };
    document.body.appendChild(b);
  });
})();
