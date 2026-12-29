/* Ajustes: usuarios y permisos por solapa. Funciona en la web (gestion.rnledesma.com.ar);
   en Claude solo explica dónde se administra. */
(()=>{
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const TABS=[['pedido','Pedidos de venta'],['alertas','Reposición'],['resumen','Resumen anual'],['minimos','Stock mínimo'],['precios','Precios y márgenes'],['finanzas','Control financiero']];
const ROL={dueno:'Gestión (todo)',admin:'Administración',ventas:'Ventas'};
const slug=t=>String(t||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'');
let A=null,ME=null,LIST=[],ed=null,pw=null,ready=null,listo=false;
let PERM={own:true,sol:null}; // en Claude: dueño, todas las solapas

// ---- permisos del que está mirando ----
async function cargarPermisos(){
  let u=null;try{u=await window.claude?.use?.('user')}catch(e){}
  if(u&&u.solapas){try{PERM={own:!!(await u.isOwner()),sol:await u.solapas()}}catch(e){}}
  listo=true;
}
const ok=v=>v==='ajustes'?PERM.own:(v==='lista'||PERM.own||!PERM.sol||PERM.sol.includes(v)); // la lista de precios la ven todos
function aplicarTabs(){document.querySelectorAll('.tabs a[data-v]').forEach(a=>a.hidden=!ok(a.dataset.v))}
function primera(){const t=TABS.find(([v])=>ok(v));return t?t[0]:'alertas'}

// ---- pantalla ----
const box=()=>$('v-ajustes');
function msg(t,cl){const m=$('ajMsg');if(m){m.textContent=t||'';m.className=cl||''}}
async function render(){
  if(!A){try{A=await window.claude?.use?.('admin')}catch(e){A=null}}
  if(!A){box().innerHTML=`<div class="cons"><h2>Ajustes · Usuarios</h2><p style="max-width:70ch">Los usuarios y sus permisos se manejan desde la web <b>gestion.rnledesma.com.ar</b>, que es donde entra tu equipo. Entrá ahí con tu usuario, abrí el Cuadro Comex y en esta misma solapa vas a poder crear usuarios, ponerles contraseña y elegir qué solapas ve cada uno.</p></div>`;return}
  if(!ME){try{ME=await A.yo()}catch(e){}}
  box().innerHTML=`<div class="cons"><div class="grp" style="margin-top:0"><h2>Ajustes · Usuarios y permisos</h2><span class="mute">Solo lo ves vos (perfil Gestión)</span></div>
   <div class="acts" style="margin:0 0 12px"><button type="button" class="btn-main" id="ajNuevo">+ Nuevo usuario</button><button type="button" id="ajRef">Actualizar lista</button></div>
   <div id="ajForm"></div><p id="ajMsg" role="status"></p><div id="ajList"><p class="mute">Cargando usuarios…</p></div></div>`;
  await cargar();
}
async function cargar(){
  try{LIST=(await A.usuarios())||[];dibujar()}
  catch(e){if(e&&e.code==='falta_sql')faltaSql();else $('ajList').innerHTML=`<p class="dn">No se pudieron leer los usuarios: ${esc(e&&e.message||'')}</p>`}
}
function faltaSql(){
  $('ajList').innerHTML=`<div class="msg"><b>Falta un paso único en Supabase</b> para poder crear usuarios desde acá.
   <ol style="margin:8px 0 0;padding-left:20px"><li>Entrá a supabase.com, abrí tu proyecto y andá a <b>SQL Editor</b>.</li><li>Tocá el botón de abajo para copiar el código, pegalo y tocá <b>Run</b>.</li><li>Volvé acá y tocá "Actualizar lista".</li></ol>
   <div class="acts"><button type="button" id="ajCopySql">Copiar código SQL</button></div></div>`;
}
const permDe=(u,app)=>(u.permisos||[]).find(p=>p.app===app);
const fecha=t=>t?new Date(t).toLocaleString('es-AR',{dateStyle:'short',timeStyle:'short'}):'nunca';
function dibujar(){
  if(!LIST.length){$('ajList').innerHTML='<div class="empty">Todavía no hay usuarios.</div>';return}
  $('ajList').innerHTML=`<div class="scroll"><table class="stack"><thead><tr><th>Usuario</th><th>Cuadro Comex</th><th>Gestión Mobility</th><th>Último ingreso</th><th></th></tr></thead><tbody>`+
  LIST.map(u=>{const c=permDe(u,'comex'),m=permDe(u,'mobility');
    const sc=c?(c.rol==='dueno'||!c.solapas?'todas las solapas':c.solapas.map(v=>(TABS.find(t=>t[0]===v)||[v,v])[1]).join(', ')):'';
    return `<tr><td><b>${esc(u.nombre)}</b>${u.user_id===ME?' <span class="tag t-ok">vos</span>':''}<small>${esc(u.mail)}</small></td>
     <td>${c?`<b>${esc(ROL[c.rol]||c.rol)}</b><small>${esc(sc)}</small>`:'<span class="mute">sin acceso</span>'}</td>
     <td>${m?`<b>${esc(ROL[m.rol]||m.rol)}</b>`:'<span class="mute">sin acceso</span>'}</td>
     <td>${esc(fecha(u.ultimo_ingreso))}</td>
     <td style="white-space:nowrap"><button type="button" data-ed="${esc(u.user_id)}">Editar</button> <button type="button" data-pw="${esc(u.user_id)}">Contraseña</button>${u.user_id===ME?'':` <button type="button" class="linkb" data-del="${esc(u.user_id)}">Eliminar</button>`}</td></tr>`}).join('')+'</tbody></table></div>';
}
function abrir(u){
  const c=u?permDe(u,'comex'):{rol:'ventas',solapas:['alertas','resumen','minimos']},m=u?permDe(u,'mobility'):null;
  ed={id:u?u.user_id:null,nombre:u?u.nombre:'',mail:u?u.mail:'',mailTocado:!!u,pass:'',
      comex:{on:!!c,rol:c?c.rol:'ventas',sol:c&&c.solapas?new Set(c.solapas):null},mobility:{on:!!m,rol:m?m.rol:'ventas'}};
  if(ed.comex.on&&!ed.comex.sol)ed.comex.sol=new Set(TABS.map(t=>t[0]));
  if(!ed.comex.sol)ed.comex.sol=new Set(['alertas','resumen','minimos']);
  pw=null;form();
}
function form(){
  const f=$('ajForm');if(!ed&&!pw){f.innerHTML='';return}
  if(pw){const u=LIST.find(x=>x.user_id===pw);f.innerHTML=`<div class="cons" style="background:var(--bg)"><h2 style="font-size:18px">Nueva contraseña · ${esc(u&&u.nombre)}</h2>
    <div class="fin-grid"><label class="fin-f"><span>Contraseña nueva (mínimo 8)</span><input id="ajP1" type="password" autocomplete="new-password"></label><label class="fin-f"><span>Repetila</span><input id="ajP2" type="password" autocomplete="new-password"></label></div>
    <div class="acts"><button type="button" class="btn-main" id="ajPOk">Guardar contraseña</button><button type="button" id="ajX">Cancelar</button></div></div>`;return}
  const c=ed.comex,dueno=c.rol==='dueno';
  f.innerHTML=`<div class="cons" style="background:var(--bg)"><h2 style="font-size:18px">${ed.id?'Editar usuario':'Nuevo usuario'}</h2>
   <div class="fin-grid">
    <label class="fin-f"><span>Nombre</span><input id="ajNom" value="${esc(ed.nombre)}" autocomplete="off"></label>
    <label class="fin-f"><span>Mail para entrar</span><input id="ajMail" type="email" value="${esc(ed.mail)}" autocomplete="off"${ed.id?' disabled':''}></label>
    ${ed.id?'':`<label class="fin-f"><span>Contraseña (mínimo 8)</span><input id="ajPass" type="password" autocomplete="new-password" value="${esc(ed.pass)}"></label>`}
   </div>
   <h3 class="fin-h3" style="margin-top:6px">Cuadro Comex</h3>
   <div class="chips"><label class="fin-chk"><input type="checkbox" id="ajCOn"${c.on?' checked':''}> Puede entrar</label>
    ${c.on?`<label class="fin-chk">Perfil <select id="ajCRol" style="min-height:32px;padding:2px 6px">${Object.entries(ROL).map(([k,v])=>`<option value="${k}"${k===c.rol?' selected':''}>${v}</option>`).join('')}</select></label>`:''}</div>
   ${c.on?`<p class="mute" style="font-size:13px;margin:10px 0 6px">${dueno?'Perfil Gestión: ve todas las solapas, incluido Control financiero y Ajustes.':'Solapas que puede ver:'}</p>
    ${dueno?'':`<div class="chips">${TABS.map(([v,t])=>{const fin=v==='finanzas';return `<label class="fin-chk"${fin?' title="Solo el perfil Gestión puede ver Control financiero"':''}><input type="checkbox" data-sol="${v}"${!fin&&c.sol.has(v)?' checked':''}${fin?' disabled':''}> ${t}${fin?' <span class="mute">(solo Gestión)</span>':''}</label>`}).join('')}</div>`}`:''}
   <h3 class="fin-h3">Gestión División Mobility</h3>
   <div class="chips"><label class="fin-chk"><input type="checkbox" id="ajMOn"${ed.mobility.on?' checked':''}> Puede entrar</label>
    ${ed.mobility.on?`<label class="fin-chk">Perfil <select id="ajMRol" style="min-height:32px;padding:2px 6px">${Object.entries(ROL).map(([k,v])=>`<option value="${k}"${k===ed.mobility.rol?' selected':''}>${v}</option>`).join('')}</select></label>`:''}</div>
   <div class="acts"><button type="button" class="btn-main" id="ajOk">${ed.id?'Guardar cambios':'Crear usuario'}</button><button type="button" id="ajX">Cancelar</button></div></div>`;
}
function perms(){const out=[];
  if(ed.comex.on)out.push({app:'comex',rol:ed.comex.rol,solapas:ed.comex.rol==='dueno'?null:[...ed.comex.sol].filter(v=>v!=='finanzas')});
  if(ed.mobility.on)out.push({app:'mobility',rol:ed.mobility.rol,solapas:null});
  return out}
document.addEventListener('input',ev=>{const t=ev.target;if(!ed||!t.closest||!t.closest('#ajForm'))return;
  if(t.id==='ajNom'){ed.nombre=t.value;if(!ed.mailTocado&&!ed.id){ed.mail=t.value.trim()?`divisionmobility+${slug(t.value)}@rnledesma.com.ar`:'';const m=$('ajMail');if(m)m.value=ed.mail}}
  if(t.id==='ajMail'){ed.mail=t.value;ed.mailTocado=true}
  if(t.id==='ajPass')ed.pass=t.value});
document.addEventListener('change',ev=>{const t=ev.target;if(!ed||!t.closest||!t.closest('#ajForm'))return;
  if(t.id==='ajCOn'){ed.comex.on=t.checked;form()}if(t.id==='ajCRol'){ed.comex.rol=t.value;form()}
  if(t.id==='ajMOn'){ed.mobility.on=t.checked;form()}if(t.id==='ajMRol'){ed.mobility.rol=t.value}
  if(t.dataset.sol){t.checked?ed.comex.sol.add(t.dataset.sol):ed.comex.sol.delete(t.dataset.sol)}});
document.addEventListener('click',async ev=>{const t=ev.target;if(!t.closest||!t.closest('#v-ajustes'))return;
  if(t.id==='ajNuevo'){abrir(null);msg('');setTimeout(()=>$('ajNom')&&$('ajNom').focus(),30)}
  if(t.id==='ajRef'){msg('');cargar()}
  if(t.id==='ajX'){ed=null;pw=null;form()}
  if(t.dataset.ed){abrir(LIST.find(u=>u.user_id===t.dataset.ed));msg('');$('ajForm').scrollIntoView({behavior:'smooth',block:'start'})}
  if(t.dataset.pw){ed=null;pw=t.dataset.pw;form();msg('');setTimeout(()=>$('ajP1')&&$('ajP1').focus(),30)}
  if(t.id==='ajCopySql'){try{const r=await fetch('../supabase/usuarios-v3.sql');await navigator.clipboard.writeText(await r.text());t.textContent='Copiado ✔'}catch(e){t.textContent='No se pudo copiar'}}
  if(t.dataset.del){if(t.dataset.ok!=='1'){t.dataset.ok='1';t.textContent='¿Eliminar? Tocá de nuevo';return}
    try{await A.borrar(t.dataset.del);msg('Usuario eliminado.','up');cargar()}catch(e){msg('No se pudo eliminar: '+(e&&e.message||''),'dn')}}
  if(t.id==='ajPOk'){const a=$('ajP1').value,b=$('ajP2').value;if(a.length<8){msg('La contraseña tiene que tener al menos 8 caracteres.','dn');return}if(a!==b){msg('Las dos contraseñas no coinciden.','dn');return}
    t.disabled=true;try{await A.clave(pw,a);pw=null;form();msg('Contraseña cambiada. Pasásela a la persona por un medio seguro.','up')}catch(e){t.disabled=false;msg('No se pudo cambiar: '+(e&&e.message||''),'dn')}}
  if(t.id==='ajOk'&&ed){
    if(!ed.nombre.trim()){msg('Poné el nombre.','dn');return}
    if(!ed.id){if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(ed.mail.trim())){msg('Revisá el mail.','dn');return}if(ed.pass.length<8){msg('La contraseña tiene que tener al menos 8 caracteres.','dn');return}}
    if(!ed.comex.on&&!ed.mobility.on){msg('Elegí al menos una app a la que pueda entrar.','dn');return}
    if(ed.comex.on&&ed.comex.rol!=='dueno'&&![...ed.comex.sol].some(v=>v!=='finanzas')){msg('Elegí al menos una solapa del Cuadro Comex.','dn');return}
    t.disabled=true;msg('Guardando…');
    try{if(ed.id)await A.guardar(ed.id,ed.nombre.trim(),perms());else await A.crear(ed.mail.trim(),ed.pass,ed.nombre.trim(),perms());
      const nuevo=!ed.id,m=ed.mail.trim();ed=null;form();msg(nuevo?`Usuario creado. Entra en gestion.rnledesma.com.ar con ${m} y la contraseña que pusiste.`:'Cambios guardados. Se aplican la próxima vez que esa persona entre.','up');cargar()}
    catch(e){t.disabled=false;msg(e&&e.code==='falta_sql'?'Falta el paso único en Supabase (mirá abajo).':'No se pudo guardar: '+(e&&e.message||''),'dn');if(e&&e.code==='falta_sql')faltaSql()}}
});
window.AJ={ok,primera,aplicarTabs,render,listo:()=>listo,init:()=>ready||(ready=cargarPermisos().then(aplicarTabs))};
})();
