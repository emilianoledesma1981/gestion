/* Control financiero — solapa con PIN. Los datos se guardan cifrados (AES-GCM, clave derivada del PIN). */
(()=>{
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const norm=s=>String(s??'').normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
const pad=n=>String(n).padStart(2,'0');
const money=n=>(n<0?'− ':'')+'$ '+Math.abs(Math.round(n)).toLocaleString('es-AR');
const MES=['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];
const mesTxt=m=>m?MES[+m.slice(5,7)-1]+' '+m.slice(2,4):'';
const LS='cuadroComex.fin';
const te=new TextEncoder(),td=new TextDecoder();

let DB=null,dbReady=null,KEY=null,META=null,DATA={},IMP=null,BIMP=null,BAL={stock:{},precios:{}},fails=0,blockUntil=0,idleT=null,busy=false;
const F={desde:'',hasta:'',emp:'',q:'',agr:'c',met:'a',rub:'',ver:'',anio:null,balY:null};
const yFile=n=>{const m=String(n||'').match(/(?:^|\D)(20\d\d)(?!\d)/);return m?m[1]:''};
function years(){const S=new Set();(META?.emps||[]).forEach(e=>{const d=DATA[e.id];if(d)d.movs.forEach(m=>{if(m.y)S.add(m.y)})});return [...S].sort()}
const anioSel=()=>F.anio==null?(years().slice(-1)[0]||''):F.anio;
function fixYears(d){if(!d)return d;const fy=yFile(d.fuente);d.movs.forEach(m=>{if(!m.y)m.y=m.f?m.f.slice(0,4):(fy||'Sin año')});if(!d.archivos){d.archivos={};const ys=[...new Set(d.movs.map(m=>m.y))];ys.forEach(y=>d.archivos[y]={fuente:d.fuente,cargado:d.cargado})}return d}
const RUB={'1':'Activo (caja, bancos, valores)','2':'Pasivo (deudas a pagar)','3':'Patrimonio','4':'Ingresos','5':'Gastos'};
const rubro=k=>RUB[String(k||'').trim()[0]]||'Otras';
const gv=m=>F.agr==='r'?rubro(m.k):(m[F.agr]||'');

/* ---------- cifrado ---------- */
const b64=u=>{let s='';for(let i=0;i<u.length;i+=0x8000)s+=String.fromCharCode.apply(null,u.subarray(i,i+0x8000));return btoa(s)};
const unb64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
async function derive(pin,salt){const base=await crypto.subtle.importKey('raw',te.encode(pin),'PBKDF2',false,['deriveKey']);
  return crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:250000,hash:'SHA-256'},base,{name:'AES-GCM',length:256},false,['encrypt','decrypt'])}
async function gz(u,comp){if(typeof CompressionStream==='undefined')return null;
  const s=new Blob([u]).stream().pipeThrough(comp?new CompressionStream('gzip'):new DecompressionStream('gzip'));return new Uint8Array(await new Response(s).arrayBuffer())}
async function seal(obj,key=KEY){let u=te.encode(JSON.stringify(obj)),z=0;const c=await gz(u,true);if(c){u=c;z=1}
  const iv=crypto.getRandomValues(new Uint8Array(12));const ct=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},key,u));return {iv:b64(iv),ct:b64(ct),z}}
async function unseal(p,key=KEY){const pt=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(p.iv)},key,unb64(p.ct)));
  return JSON.parse(td.decode(p.z?await gz(pt,false):pt))}

/* ---------- almacenamiento (base de la app o, si no está, este navegador) ---------- */
const tmo=(p,ms=15000)=>Promise.race([p,new Promise((_,ko)=>setTimeout(()=>ko(new Error('timeout')),ms))]);
const store={
  async get(path){if(DB){const s=await tmo(DB.doc(path).get());const ex=typeof s.exists==='function'?s.exists():s.exists;return ex?JSON.parse(JSON.stringify(s.data())):null}
    try{return JSON.parse(localStorage.getItem(LS+'/'+path)||'null')}catch(e){return null}},
  async set(path,v){if(DB)return tmo(DB.doc(path).set(v));localStorage.setItem(LS+'/'+path,JSON.stringify(v))},
  async del(path){try{if(DB)return await tmo(DB.doc(path).delete());localStorage.removeItem(LS+'/'+path)}catch(e){}}
};
function getDB(){return dbReady||(dbReady=(async()=>{try{DB=await window.claude?.use?.('db')}catch(e){DB=null}return DB})())}
const saveMeta=()=>store.set('finanzas/meta',META);
const CH=200000;
async function saveEmp(id){
  const e=META.emps.find(x=>x.id===id),d=DATA[id];const p=await seal(d);const gen=Date.now().toString(36);
  const parts=Math.max(1,Math.ceil(p.ct.length/CH));
  for(let i=0;i<parts;i++)await store.set(`finanzas/c_${id}_${gen}_${i}`,{d:p.ct.slice(i*CH,(i+1)*CH)});
  const old={gen:e.gen,parts:e.parts||0};Object.assign(e,{gen,parts,iv:p.iv,z:p.z,n:d.movs.length});await saveMeta();
  for(let i=0;i<old.parts;i++)await store.del(`finanzas/c_${id}_${old.gen}_${i}`);
}
async function loadEmp(e){let ct='';for(let i=0;i<e.parts;i++){const c=await store.get(`finanzas/c_${e.id}_${e.gen}_${i}`);if(!c)throw new Error('falta');ct+=c.d}
  return unseal({iv:e.iv,ct,z:e.z})}
async function dropEmpData(e){for(let i=0;i<(e.parts||0);i++)await store.del(`finanzas/c_${e.id}_${e.gen}_${i}`);e.parts=0;e.n=0;delete e.gen;delete e.iv}

/* ---------- bloqueo ---------- */
function lock(msg){KEY=null;DATA={};IMP=null;BIMP=null;BAL={stock:{},precios:{}};F.ver='';F.bal=false;const fc=$('finCons');if(fc){fc.innerHTML='';delete fc.dataset.ok}clearTimeout(idleT);render();if(msg)setTimeout(()=>{const m=$('finPinMsg');if(m)m.textContent=msg},0)}
function poke(){if(!KEY)return;clearTimeout(idleT);idleT=setTimeout(()=>lock('Se bloqueó solo por 10 minutos sin uso.'),600000)}
['pointerdown','keydown','scroll'].forEach(ev=>document.addEventListener(ev,poke,{passive:true}));

async function unlock(pin,pin2){
  const m=$('finPinMsg');
  if(Date.now()<blockUntil){m.textContent='Demasiados intentos. Esperá unos segundos.';return}
  if(!/^\d{4,8}$/.test(pin)){m.textContent='El PIN tiene que ser de 4 a 8 números.';return}
  busy=true;m.textContent='Verificando…';
  try{
    if(!META){ // primera vez: crear PIN
      if(pin!==pin2){m.textContent='Los dos PIN no coinciden.';busy=false;return}
      const salt=crypto.getRandomValues(new Uint8Array(16));KEY=await derive(pin,salt);
      META={v:1,salt:b64(salt),ver:await seal({ok:'RNL'}),emps:[1,2,3].map(i=>({id:'e'+i,nombre:'Empresa '+i,parts:0}))};
      await saveMeta();
    }else{
      const k=await derive(pin,unb64(META.salt));
      try{await unseal(META.ver,k)}catch(e){fails++;if(fails>=5){blockUntil=Date.now()+30000;fails=0}m.textContent='PIN incorrecto.';busy=false;$('finPin').value='';$('finPin').focus();return}
      KEY=k;fails=0;m.textContent='Abriendo los datos…';
      for(const e of META.emps){if(e.parts){try{DATA[e.id]=fixYears(await loadEmp(e))}catch(err){DATA[e.id]=null}}}
      await cargarBlobs();
    }
    poke();
  }catch(err){m.textContent='No se pudo abrir: '+(err&&err.message==='timeout'?'la base no respondió, probá de nuevo.':'revisá la conexión.')}
  busy=false;render();
}

/* ---------- lectura de Excel ---------- */
function loadXLSX(){return window.XLSX?Promise.resolve(window.XLSX):(loadXLSX.p||(loadXLSX.p=new Promise((ok,ko)=>{const s=document.createElement('script');s.src='https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';s.onload=()=>ok(window.XLSX);s.onerror=ko;document.head.appendChild(s)})))}
function num(v){
  if(typeof v==='number')return isFinite(v)?v:0;let s=String(v??'').trim().replace(/[−–]/g,'-');if(!s)return 0;let neg=false;
  if(/^\(.*\)$/.test(s)){neg=true;s=s.slice(1,-1)}s=s.replace(/[^\d,.\-]/g,'');if(s.startsWith('-'))neg=!neg;s=s.replace(/-/g,'');
  const lc=s.lastIndexOf(','),ld=s.lastIndexOf('.');
  if(lc>ld)s=s.replace(/\./g,'').replace(',','.');else if(lc>=0)s=s.replace(/,/g,'');
  else if(ld>=0){const p=s.split('.');if(p.length>2||p[p.length-1].length===3)s=s.replace(/\./g,'')}
  const n=parseFloat(s);return isFinite(n)?(neg?-n:n):0;
}
const isNum=v=>typeof v==='number'||/^\(?\s*-?\s*\$?\s*-?[\d.,]+\s*\)?$/.test(String(v??'').trim())&&/\d/.test(String(v));
function fecha(v){
  if(v==null||v==='')return '';
  if(typeof v==='number'&&v>20000&&v<80000){const d=new Date(Math.round((v-25569)*864e5));return d.toISOString().slice(0,10)}
  if(v instanceof Date&&!isNaN(v))return v.getFullYear()+'-'+pad(v.getMonth()+1)+'-'+pad(v.getDate());
  const s=String(v).trim();let m=s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/);
  if(m){let y=+m[3];if(y<100)y+=2000;return y+'-'+pad(m[2])+'-'+pad(m[1])}
  m=s.match(/^(\d{4})-(\d{2})-(\d{2})/);return m?m[0]:'';
}
const KW={fecha:/\bfecha\b|^fec\b|^date$/,codigo:/^cod\b|^codigo|^nro\.? (de )?cuenta/,cuenta:/cuenta|rubro|categoria|imputacion|clasificacion/,detalle:/detalle|concepto|descripcion|observ|leyenda|referencia|movimiento|proveedor|cliente/,
  ent:/^debe\b|egreso|salida|debito|pago/,sal:/^haber\b|ingreso|entrada|credito|cobranza|cobro/,imp:/importe|monto|valor|^total$/};
const SKIP=/saldo (anterior|inicial)|^total|transporte|^subtotal/;
function headerRow(aoa){let best=-1,bs=1;for(let r=0;r<Math.min(30,aoa.length);r++){const row=aoa[r]||[];let s=0;
  row.forEach(c=>{const t=norm(c);if(t&&t.length<40&&Object.values(KW).some(k=>k.test(t)))s++});if(s>bs){bs=s;best=r}}return best}
function colsOf(aoa,h){const row=aoa[h]||[];const n=Math.max(row.length,...aoa.slice(h+1,h+20).map(r=>(r||[]).length));
  return Array.from({length:n},(_,i)=>{const t=String(row[i]??'').trim();return t||'Columna '+(i+1)})}
function guess(sh){const used=new Set(),g={};const rows=sh.aoa.slice(sh.h+1,sh.h+60);
  const numeric=i=>{let a=0,b=0;rows.forEach(r=>{const v=r&&r[i];if(v!==''&&v!=null){b++;if(isNum(v))a++}});return b&&a/b>0.6};
  ['fecha','codigo','ent','sal','imp','cuenta','detalle'].forEach(f=>{const i=sh.cols.findIndex((c,i)=>!used.has(i)&&KW[f].test(norm(c))&&(!['ent','sal','imp'].includes(f)||numeric(i)));if(i>=0){used.add(i);g[f]=sh.cols[i]}});
  if(g.ent||g.sal)delete g.imp;return g}
async function leerExcel(file,empId){
  const X=await loadXLSX();const wb=X.read(await file.arrayBuffer(),{type:'array'});
  const sheets=wb.SheetNames.map(n=>{const aoa=X.utils.sheet_to_json(wb.Sheets[n],{header:1,raw:true,defval:''});const h=headerRow(aoa);return {name:n,aoa,h,cols:h<0?[]:colsOf(aoa,h)}}).filter(s=>s.h>=0);
  if(!sheets.length)throw new Error('No encontré encabezados (Fecha, Cuenta, Importe, Debe/Haber…) en ninguna hoja.');
  const g=guess(sheets[0]);
  IMP={empId,anio:yFile(file.name)||String(new Date().getFullYear()),fname:file.name,sheets,map:g,hoja:!g.cuenta&&sheets.length>1,inv:false,incl:Object.fromEntries(sheets.map(s=>{const gg=guess(s);return [s.name,!!(gg.ent||gg.sal||gg.imp)]}))};
  if(!Object.values(IMP.incl).some(Boolean))IMP.incl[sheets[0].name]=true;
}
function buildMovs(){
  const out=[],notas=[];let skip=0;const M=IMP.map;
  IMP.sheets.forEach(sh=>{if(!IMP.incl[sh.name])return;
    const ix=f=>M[f]?sh.cols.findIndex(c=>norm(c)===norm(M[f])):-1;
    const iF=ix('fecha'),iK=ix('codigo'),iC=ix('cuenta'),iD=ix('detalle'),iE=ix('ent'),iS=ix('sal'),iI=ix('imp');
    if(iE<0&&iS<0&&iI<0){notas.push(`“${sh.name}” no tiene las columnas de importe elegidas`);return}
    for(let r=sh.h+1;r<sh.aoa.length;r++){const row=sh.aoa[r]||[];
      let e=iE>=0?num(row[iE]):0,s=iS>=0?num(row[iS]):0;if(iI>=0){const v=num(row[iI]);if(v>=0)s+=v;else e-=v}
      if(e<0){s-=e;e=0}if(s<0){e-=s;s=0}if(IMP.inv)[e,s]=[s,e];
      if(!e&&!s)continue;
      const c=iC>=0?String(row[iC]??'').trim():'',d=iD>=0?String(row[iD]??'').trim():'',k=iK>=0?String(row[iK]??'').trim():'';
      if(SKIP.test(norm(c))||SKIP.test(norm(d))||(!c&&!d&&!k)||(!c&&!d&&iF>=0&&!fecha(row[iF]))){skip++;continue}
      const ff=iF>=0?fecha(row[iF]):'';out.push({f:ff,y:ff?ff.slice(0,4):IMP.anio,k,c:IMP.hoja?sh.name:(c||k||'Sin cuenta'),d,h:sh.name,e:Math.round(e*100)/100,s:Math.round(s*100)/100});
    }});
  return {movs:out,skip,notas};
}

/* ---------- análisis ---------- */
function filtrados(todos){
  const out=[],q=norm(F.q),A=todos?'':anioSel();
  (META?.emps||[]).forEach(e=>{if(F.emp&&F.emp!==e.id)return;const d=DATA[e.id];if(!d)return;
    d.movs.forEach(m=>{if(A&&m.y!==A)return;const mm=m.f.slice(0,7);
      if((F.desde||F.hasta)&&!mm)return;if(F.desde&&mm<F.desde)return;if(F.hasta&&mm>F.hasta)return;
      if(F.rub&&rubro(m.k)!==F.rub)return;if(q&&!norm(m.k+' '+m.c+' '+m.d+' '+m.h).includes(q))return;out.push({e:e.id,m})})});
  return out;
}
const val=(x,met)=>met==='s'?x.s:met==='e'?x.e:met==='t'?x.e+x.s:x.e-x.s;
const MET={a:'Debe, Haber y Saldo',y:'Comparar años (Saldo)',n:'Solo Saldo (Debe − Haber)',e:'Debe',s:'Haber',t:'Total movido (Debe + Haber)'};
const AGR={c:'Cuenta',r:'Rubro',d:'Detalle / concepto',h:'Hoja del Excel'};
function agrupar(rows){const G=new Map();
  rows.forEach(({e,m})=>{const raw=gv(m)||'(sin dato)',k=norm(raw)||'(sin dato)';let g=G.get(k);if(!g){g={k,label:raw,cod:F.agr==='c'?m.k:'',per:{},py:{},e:0,s:0,n:0};G.set(k,g)}
    const q=g.py[m.y]||(g.py[m.y]={e:0,s:0});q.e+=m.e;q.s+=m.s;
    const p=g.per[e]||(g.per[e]={e:0,s:0});p.e+=m.e;p.s+=m.s;g.e+=m.e;g.s+=m.s;g.n++});
  const ly=years().slice(-1)[0];return [...G.values()].sort((a,b)=>F.met==='y'?Math.abs(val(b.py[ly]||{e:0,s:0},'n'))-Math.abs(val(a.py[ly]||{e:0,s:0},'n')):Math.abs(val(b,F.met))-Math.abs(val(a,F.met)))}

/* ---------- situación de balance ---------- */
async function saveBlob(name,obj){
  const p=await seal(obj);const gen=Date.now().toString(36);const parts=Math.max(1,Math.ceil(p.ct.length/CH));
  for(let i=0;i<parts;i++)await store.set(`finanzas/b_${name}_${gen}_${i}`,{d:p.ct.slice(i*CH,(i+1)*CH)});
  META.bal=META.bal||{};const old=META.bal[name];META.bal[name]={gen,parts,iv:p.iv,z:p.z};await saveMeta();
  if(old&&old.gen!==gen)for(let i=0;i<old.parts;i++)await store.del(`finanzas/b_${name}_${old.gen}_${i}`);
}
async function loadBlob(name){const d=META.bal&&META.bal[name];if(!d||!d.parts)return null;let ct='';
  for(let i=0;i<d.parts;i++){const c=await store.get(`finanzas/b_${name}_${d.gen}_${i}`);if(!c)throw new Error('falta');ct+=c.d}
  return unseal({iv:d.iv,ct,z:d.z})}
const BKW={codigo:/^cod|codigo|articulo|sku/,desc:/descrip|detalle|nombre|producto/,cant:/stock|saldo|cantidad|existencia|unidades|cant\b/,precio:/precio|importe|lista|costo|valor/};
const ncod=v=>{let s=String(v??'').trim().toUpperCase().replace(/\s+/g,'');if(/^0+\d+$/.test(s))s=s.replace(/^0+/,'');return s};
function cuentasEmp(id){const d=DATA[id];if(!d)return [];const M=new Map();d.movs.forEach(m=>{const k=norm(m.c);if(!M.has(k))M.set(k,{k,c:m.c,cod:m.k||''})});return [...M.values()].sort((a,b)=>a.c.localeCompare(b.c))}
function cuentaFondo(id){const sel=META.bal&&META.bal.cta&&META.bal.cta[id];const cs=cuentasEmp(id);
  if(sel!=null&&cs.some(x=>x.k===sel))return sel;const f=cs.find(x=>/fondo.*inversion.*ruben/.test(x.k))||cs.find(x=>/fondo/.test(x.k)&&/ruben/.test(x.k));return f?f.k:''}
const BKEYS=()=>Object.keys((META&&META.bal)||{}).filter(k=>/^(stock|precios)(_\d{4})?$/.test(k));
const stockYears=()=>[...new Set([...Object.keys(BAL.stock),...Object.keys(BAL.precios)])];
const balYears=()=>[...new Set([...years(),...stockYears()])].filter(Boolean).sort();
const balY=()=>{const ys=balYears();return F.balY&&ys.includes(F.balY)?F.balY:(ys.slice(-1)[0]||'')};
function saldoCuenta(id,k,Y){let d=0,h=0;(DATA[id]?.movs||[]).forEach(m=>{if(norm(m.c)===k&&(!Y||m.y===Y)){d+=m.e;h+=m.s}});return {d,h,s:d-h}}
function fondosAnio(Y){let s=0,n=0;META.emps.forEach(e=>{if(!DATA[e.id]||!DATA[e.id].movs.some(m=>m.y===Y))return;const k=cuentaFondo(e.id);if(k){s+=saldoCuenta(e.id,k,Y).s;n++}});return {s,n}}
async function cargarBlobs(){BAL={stock:{},precios:{}};
  for(const k of BKEYS()){const [t,y]=k.split('_');try{const o=await loadBlob(k);if(!o)continue;
    if(y)BAL[t][y]=o;else{const yy=yFile(o.fuente)||years().slice(-1)[0]||String(new Date().getFullYear());if(!BAL[t][yy])BAL[t][yy]=o;
      try{await saveBlob(t+'_'+yy,o);await dropBlob(k)}catch(e){}}}catch(e){}}}
async function dropBlob(k){const d=META.bal&&META.bal[k];if(!d)return;for(let i=0;i<d.parts;i++)await store.del(`finanzas/b_${k}_${d.gen}_${i}`);delete META.bal[k];await saveMeta()}
const n0=v=>{const n=parseFloat(v);return isFinite(n)?n:0};
const ivaCfg=()=>({con:!!(META&&META.bal&&META.bal.iva&&META.bal.iva.con),pct:META&&META.bal&&META.bal.iva&&META.bal.iva.pct!=null?META.bal.iva.pct:21});
function valorizar(Y){
  const st=BAL.stock[Y];if(!st)return null;const pr=BAL.precios[Y];const pm=new Map();(pr?.items||[]).forEach(x=>pm.set(ncod(x.c),x.p));
  const iv=ivaCfg(),div=iv.con?1+iv.pct/100:1;
  let tot=0,uni=0,hits=0;const sin=[],val=[];let neg=0;
  st.items.forEach(x=>{if(!(x.q>0)){if(x.q<0)neg++;return}const kc=ncod(x.c);if(pm.has(kc))hits++;const p=(pm.has(kc)?pm.get(kc):x.p)/div;if(p>0){const v=x.q*p;tot+=v;uni+=x.q;val.push({...x,p,v})}else sin.push(x)});
  val.sort((a,b)=>b.v-a.v);return {tot,uni,val,sin,neg,hits};
}
async function leerTabla(file,tipo){
  const X=await loadXLSX();const wb=X.read(await file.arrayBuffer(),{type:'array'});let best=null;
  wb.SheetNames.forEach(n=>{const aoa=X.utils.sheet_to_json(wb.Sheets[n],{header:1,raw:true,defval:''});
    for(let r=0;r<Math.min(30,aoa.length);r++){let sc=0;(aoa[r]||[]).forEach(c=>{const t=norm(c);if(t&&t.length<40&&Object.values(BKW).some(k=>k.test(t)))sc++});
      if(sc>=2&&(!best||sc>best.sc)){best={sc,name:n,aoa,h:r}}}});
  if(!best)throw new Error('No encontré títulos de columna (Código, Descripción, Stock/Cantidad, Precio) en ese Excel.');
  const cols=colsOf(best.aoa,best.h);const rows=best.aoa.slice(best.h+1,best.h+60);const used=new Set(),map={};
  const numeric=i=>{let a=0,b=0;rows.forEach(r=>{const v=r&&r[i];if(v!==''&&v!=null){b++;if(isNum(v))a++}});return b&&a/b>0.6};
  const want=tipo==='stock'?['codigo','cant','precio','desc']:['codigo','precio','desc'];
  want.forEach(f=>{const i=cols.findIndex((c,i)=>!used.has(i)&&BKW[f].test(norm(c))&&(!['cant','precio'].includes(f)||numeric(i)));if(i>=0){used.add(i);map[f]=cols[i]}});
  if(tipo==='stock'&&map.precio&&!numeric(cols.indexOf(map.precio)))delete map.precio;
  BIMP={tipo,anio:yFile(file.name)||balY()||String(new Date().getFullYear()),fname:file.name,aoa:best.aoa,h:best.h,cols,map};
}
function buildTabla(){
  const B=BIMP,ix=f=>B.map[f]?B.cols.indexOf(B.map[f]):-1,iC=ix('codigo'),iD=ix('desc'),iQ=ix('cant'),iP=ix('precio');const out=[];
  if(iC<0)return out;
  for(let r=B.h+1;r<B.aoa.length;r++){const row=B.aoa[r]||[];const c=ncod(row[iC]);if(!c||SKIP.test(norm(row[iC]))||SKIP.test(norm(row[iD])))continue;
    const o={c,d:iD>=0?String(row[iD]??'').trim():''};
    if(B.tipo==='stock'){if(iQ<0)return [];o.q=num(row[iQ]);if(iP>=0)o.p=num(row[iP]);}else{if(iP<0)return [];o.p=num(row[iP]);if(!(o.p>0))continue}
    out.push(o)}
  return out;
}
async function guardarBlobAnio(tipo,anio,items,fname){const obj={fuente:fname,cargado:new Date().toLocaleDateString('es-AR'),items};await saveBlob(tipo+'_'+anio,obj);BAL[tipo][anio]=obj}
function rBimp(){
  const B=BIMP;if(!B)return '';const sel=(f,l)=>`<label class="fin-f"><span>${l}</span><select data-bm="${f}"><option value="">— no usar —</option>${B.cols.map(c=>`<option${c===B.map[f]?' selected':''}>${esc(c)}</option>`).join('')}</select></label>`;
  const it=buildTabla();
  return `<div class="cons fin-imp" style="margin-top:14px"><h2 style="font-size:18px">Revisá ${B.tipo==='stock'?'el stock':'la lista de precios'} · ${esc(B.fname)}</h2>
   <label class="fin-f" style="max-width:14em;margin-bottom:6px"><span>Año al que corresponde</span><input id="bimpAnio" type="number" min="2000" max="2100" step="1" value="${esc(B.anio)}"></label>
   ${BAL[B.tipo][B.anio]?`<p class="msg">Ya hay ${B.tipo==='stock'?'un stock':'una lista'} cargado para ${esc(B.anio)}: al guardar se reemplaza.</p>`:''}
   <div class="fin-grid">${sel('codigo','Código de artículo')}${sel('desc','Descripción')}${B.tipo==='stock'?sel('cant','Cantidad en stock')+sel('precio','Precio (si viene en el mismo archivo)'):sel('precio','Precio')}</div>
   <p><b>${it.length.toLocaleString('es-AR')}</b> <span class="mute">artículos leídos</span></p>
   ${it.length?`<div class="scroll"><table class="stack"><thead><tr><th>Código</th><th>Descripción</th>${B.tipo==='stock'?'<th class="num">Cantidad</th>':''}<th class="num">Precio</th></tr></thead><tbody>${it.slice(0,6).map(x=>`<tr><td>${esc(x.c)}</td><td>${esc(x.d)}</td>${B.tipo==='stock'?`<td class="num">${esc(x.q.toLocaleString('es-AR'))}</td>`:''}<td class="num">${x.p?money(x.p):'<span class="mute">–</span>'}</td></tr>`).join('')}</tbody></table></div>`:'<div class="empty">Elegí la columna de código y la de '+(B.tipo==='stock'?'cantidad':'precio')+'.</div>'}
   <div class="acts"><button type="button" class="btn-main" id="bimpOk"${it.length?'':' disabled'}>Guardar</button><button type="button" id="bimpX">Cancelar</button></div></div>`;
}
function rBal(){
  const box=$('finBal');if(!box)return;$('finBalB').classList.toggle('btn-main',!!F.bal);if(!F.bal){box.innerHTML='';return}
  const Y=balY(),ys=balYears();const emps=META.emps.filter(e=>DATA[e.id]);
  const fil=emps.map(e=>{const k=cuentaFondo(e.id);const tiene=DATA[e.id].movs.some(m=>m.y===Y);return {e,k,tiene,cs:cuentasEmp(e.id),...(k&&tiene?saldoCuenta(e.id,k,Y):{d:0,h:0,s:0})}});
  const sF=fil.reduce((a,x)=>a+x.s,0);const V=valorizar(Y);const sV=V?V.tot:0;const pos=sF+sV;
  const fecha=o=>o?`${esc(o.fuente)}<small>cargado ${esc(o.cargado)}</small>`:'<span class="mute">sin cargar</span>';
  const comp=ys.map(y=>{const f=fondosAnio(y),v=valorizar(y);return {y,f:f.s,nf:f.n,v:v?v.tot:null,t:f.s+(v?v.tot:0)}});
  const dif=(a,b)=>b==null?'':`<span class="${a>=b?'up':'dn'}">${a>=b?'+':'−'} ${money(Math.abs(a-b)).replace('− ','')}</span>`;
  box.innerHTML=`<div class="cons fin-bal"><div class="grp" style="margin-top:0"><h2>Situación de balance</h2><span class="mute">Fondos de inversión de Rubén de todas las empresas + stock valorizado</span></div>
   ${ys.length>1?`<h3 class="fin-h3" style="margin-top:8px">Evolución por año</h3><div class="scroll"><table><thead><tr><th>Año</th><th class="num">Fondos de inversión</th><th class="num">Stock valorizado</th><th class="num">Situación</th><th class="num">Diferencia vs año anterior</th></tr></thead><tbody>${comp.map((c,i)=>`<tr class="fin-row${c.y===Y?' on':''}" data-baly="${esc(c.y)}"><td><button type="button" class="fin-lnk" data-baly="${esc(c.y)}">${esc(c.y)}</button>${c.nf?`<small>${c.nf} empresa${c.nf>1?'s':''}</small>`:''}</td><td class="num ${c.f<0?'dn':''}">${c.nf?money(c.f):'<span class="mute">sin tesorería</span>'}</td><td class="num">${c.v!=null?money(c.v):'<span class="mute">sin stock</span>'}</td><td class="num"><b class="${c.t<0?'dn':'up'}">${money(c.t)}</b></td><td class="num">${i?dif(c.t,comp[i-1].t):''}</td></tr>`).join('')}</tbody></table></div>
   <p class="mute" style="font-size:13px;margin:6px 0 0">Tocá un año para ver su detalle abajo. Un año sin stock o sin tesorería de alguna empresa queda incompleto.</p>`:''}
   <h3 class="fin-h3">Detalle del año</h3>
   ${ys.length?`<label class="fin-f" style="max-width:14em"><span>Año</span><select id="finBalY">${ys.map(y=>`<option${y===Y?' selected':''}>${esc(y)}</option>`).join('')}</select></label>`:''}
   <div class="fin-res ${pos<0?'neg':'pos'}"><div><span>Saldo fondos de inversión ${esc(Y)}</span><b>${money(sF)}</b></div><div class="op">+</div><div><span>Stock valorizado ${esc(Y)}</span><b>${V?money(sV):'–'}</b></div><div class="op">=</div><div class="tot"><span>Situación ${esc(Y)}</span><b>${money(pos)}</b><em>${pos<0?'Balance NEGATIVO':'Balance POSITIVO'}</em></div></div>
   ${sF<0&&V?`<p class="mute" style="margin:10px 0 0">El stock valorizado cubre el <b>${Math.min(999,sV/Math.abs(sF)*100).toFixed(1)}%</b> del saldo negativo de los fondos${pos<0?`; faltan ${money(-pos)} para equilibrar`:`; sobran ${money(pos)}`}.</p>`:''}
   ${!V?`<p class="msg" style="margin-top:12px">Falta el stock de ${esc(Y)}. Cargalo abajo para sumar la mercadería al balance de ese año.</p>`:''}
   <h3 class="fin-h3">1 · Fondo de inversión de Rubén por empresa · ${esc(Y)}</h3>
   <p class="mute" style="font-size:13px;margin:0 0 8px">Saldo = Debe − Haber, igual que en Tango. Si la cuenta elegida no es la correcta, cambiala en la lista.</p>
   ${emps.length?`<div class="scroll"><table class="stack"><thead><tr><th>Empresa</th><th>Cuenta</th><th class="num">Debe</th><th class="num">Haber</th><th class="num">Saldo</th></tr></thead><tbody>${fil.map(x=>`<tr><td><b>${esc(x.e.nombre)}</b>${x.tiene?'':`<small class="dn">sin tesorería ${esc(Y)}</small>`}</td><td><select class="psel" style="max-width:20em" data-cta="${esc(x.e.id)}"><option value="">— elegir cuenta —</option>${x.cs.map(c=>`<option value="${esc(c.k)}"${c.k===x.k?' selected':''}>${esc((c.cod?c.cod+' · ':'')+c.c)}</option>`).join('')}</select></td><td class="num">${money(x.d)}</td><td class="num">${money(x.h)}</td><td class="num ${x.s<0?'dn':''}"><b>${money(x.s)}</b></td></tr>`).join('')}</tbody><tfoot><tr><th>Total</th><th></th><th class="num">${money(fil.reduce((a,x)=>a+x.d,0))}</th><th class="num">${money(fil.reduce((a,x)=>a+x.h,0))}</th><th class="num">${money(sF)}</th></tr></tfoot></table></div>`:'<div class="empty">Primero cargá el Excel de tesorería de las empresas.</div>'}
   <h3 class="fin-h3">2 · Stock valorizado por año</h3>
   <div class="scroll"><table class="stack"><thead><tr><th>Año</th><th>Stock</th><th>Lista de precios (opcional)</th></tr></thead><tbody>
    ${[...new Set([...ys,Y])].filter(Boolean).map(y=>`<tr><td><b>${esc(y)}</b></td><td>${fecha(BAL.stock[y])} <button type="button" data-bup="stock" data-y="${esc(y)}">${BAL.stock[y]?'Reemplazar':'Cargar'}</button>${BAL.stock[y]?` <button type="button" class="linkb" data-bdel="stock_${esc(y)}">Quitar</button>`:''}</td><td>${fecha(BAL.precios[y])} <button type="button" data-bup="precios" data-y="${esc(y)}">${BAL.precios[y]?'Reemplazar':'Cargar'}</button>${BAL.precios[y]?` <button type="button" class="linkb" data-bdel="precios_${esc(y)}">Quitar</button>`:''}</td></tr>`).join('')}</tbody></table></div>
   <div class="acts"><button type="button" class="btn-main" id="finBMulti">Cargar varios stocks a la vez</button></div>
   <p class="mute" style="font-size:13px;margin:6px 0 0">"Cargar varios" toma el año del nombre de cada archivo (por ejemplo "Stock valorizado al 31-12-2025") y necesita que el archivo traiga código, cantidad y precio.</p>
   <div id="finBMultiOut" role="status" style="font-size:14px"></div>
   <div class="chips" style="margin-top:10px"><label class="fin-chk"><input type="checkbox" id="finIvaC"${ivaCfg().con?' checked':''}> Los precios cargados incluyen IVA (se lo descuento)</label>${ivaCfg().con?`<label class="fin-chk">IVA % <input id="finIvaP" type="number" min="0" step="0.5" value="${ivaCfg().pct}" style="width:5em;min-height:32px;padding:2px 6px"></label>`:''}<span class="mute" style="font-size:13px;align-self:center">El stock se valoriza sin IVA.</span></div>
   <input type="file" id="finBFile" accept=".xlsx,.xls,.xlsm,.csv" hidden><input type="file" id="finBFiles" accept=".xlsx,.xls,.xlsm,.csv" multiple hidden>
   ${V&&BAL.precios[Y]&&!V.hits?`<p class="msg" style="margin-top:12px"><b>La lista de precios de ${esc(Y)} no tiene códigos que coincidan con el stock</b>, así que no se usa. Usá un archivo de stock que traiga el precio de cada artículo y quitá la lista.</p>`:''}
   <div id="finBimp">${rBimp()}</div>
   ${V?`<p style="margin:14px 0 6px"><b>${esc(Y)}: ${money(sV)}</b> <span class="mute">en ${V.val.length.toLocaleString('es-AR')} artículos (${Math.round(V.uni).toLocaleString('es-AR')} unidades)</span>${V.sin.length?` · <span class="dn">${V.sin.length.toLocaleString('es-AR')} artículos con stock y sin precio</span> <span class="mute">(no suman)</span>`:''}${V.neg?` · <span class="mute">${V.neg} con stock negativo (no suman)</span>`:''}</p>
   <details><summary class="linkb" style="font-size:14px">Ver los 20 artículos que más valen${V.sin.length?' y los que no tienen precio':''}</summary>
   <div class="scroll" style="margin-top:8px"><table class="stack"><thead><tr><th>Código</th><th>Descripción</th><th class="num">Cantidad</th><th class="num">Precio</th><th class="num">Valor</th></tr></thead><tbody>${V.val.slice(0,20).map(x=>`<tr><td>${esc(x.c)}</td><td>${esc(x.d)}</td><td class="num">${esc(x.q.toLocaleString('es-AR'))}</td><td class="num">${money(x.p)}</td><td class="num"><b>${money(x.v)}</b></td></tr>`).join('')}</tbody></table></div>
   ${V.sin.length?`<p class="mute" style="font-size:14px;margin:12px 0 6px">Sin precio (${V.sin.length}${V.sin.length>50?', se muestran 50':''}):</p><div class="scroll"><table class="stack"><thead><tr><th>Código</th><th>Descripción</th><th class="num">Cantidad</th></tr></thead><tbody>${V.sin.slice(0,50).map(x=>`<tr><td>${esc(x.c)}</td><td>${esc(x.d)}</td><td class="num">${esc(x.q.toLocaleString('es-AR'))}</td></tr>`).join('')}</tbody></table></div>`:''}</details>`:''}
  </div>`;
}
async function cargarStocks(files){
  const ok=[],mal=[];const out=$('finBMultiOut');
  for(const f of files){out.textContent=`Procesando ${ok.length+mal.length+1} de ${files.length}: ${f.name}…`;
    const y=yFile(f.name);if(!y){mal.push(`${f.name}: el nombre no tiene el año (cargalo con "Cargar" en su fila)`);continue}
    try{await leerTabla(f,'stock');const it=buildTabla();const conP=it.some(x=>x.p>0);BIMP=null;
      if(!it.length){mal.push(`${f.name}: no encontré las columnas de código y cantidad`);continue}
      if(!conP){mal.push(`${f.name}: no trae precios (cargalo con "Cargar" y sumale una lista de precios)`);continue}
      await guardarBlobAnio('stock',y,it,f.name);ok.push(`${y} (${it.length.toLocaleString('es-AR')} artículos)`)}
    catch(er){BIMP=null;mal.push(`${f.name}: ${er&&er.message&&er.message!=='timeout'?er.message:'no se pudo guardar'}`)}}
  rBal();const o=$('finBMultiOut');if(o)o.innerHTML=(ok.length?`<p class="up" style="margin:8px 0 4px"><b>Stocks cargados:</b> ${ok.map(esc).join(' · ')}</p>`:'')+(mal.length?`<p class="dn" style="margin:4px 0"><b>Sin cargar (${mal.length}):</b><br>${mal.map(esc).join('<br>')}</p>`:'');
}
function balEvents(){
  const box=$('finBal');
  box.addEventListener('change',async ev=>{const t=ev.target;
    if(t.id==='finBalY'){F.balY=t.value;rBal();return}
    if(t.id==='bimpAnio'&&BIMP){const v=String(t.value).trim();if(/^20\d\d$/.test(v)){BIMP.anio=v;$('finBimp').innerHTML=rBimp()}return}
    if(t.id==='finIvaC'||t.id==='finIvaP'){META.bal=META.bal||{};const c=ivaCfg();META.bal.iva={con:t.id==='finIvaC'?t.checked:c.con,pct:t.id==='finIvaP'?Math.max(0,n0(t.value)):c.pct};try{await saveMeta()}catch(e){}rBal()}
    if(t.dataset.cta!=null){META.bal=META.bal||{};META.bal.cta=META.bal.cta||{};META.bal.cta[t.dataset.cta]=t.value;try{await saveMeta()}catch(e){toastF('No se pudo guardar la cuenta elegida')}rBal()}
    if(t.dataset.bm!=null&&BIMP){if(t.value)BIMP.map[t.dataset.bm]=t.value;else delete BIMP.map[t.dataset.bm];$('finBimp').innerHTML=rBimp()}
    if(t.id==='finBFile'){const f=t.files[0];t.value='';if(!f)return;try{await leerTabla(f,t.dataset.tipo);if(t.dataset.y&&!yFile(f.name))BIMP.anio=t.dataset.y;$('finBimp').innerHTML=rBimp();$('finBimp').scrollIntoView({behavior:'smooth',block:'start'})}catch(er){toastF(er&&er.message||'No pude leer ese archivo')}}
    if(t.id==='finBFiles'){const fs=[...t.files];t.value='';if(fs.length)await cargarStocks(fs)}});
  box.addEventListener('click',async ev=>{const t=ev.target;
    const by=t.closest&&t.closest('[data-baly]');if(by){F.balY=by.dataset.baly;rBal();return}
    if(t.id==='finBMulti'){$('finBFiles').click();return}
    if(t.dataset.bup){const fi=$('finBFile');fi.dataset.tipo=t.dataset.bup;fi.dataset.y=t.dataset.y||'';fi.click()}
    if(t.dataset.bdel){if(t.dataset.ok!=='1'){t.dataset.ok='1';t.textContent='¿Seguro? Tocá de nuevo';return}
      const k=t.dataset.bdel,[tp,y]=k.split('_');try{await dropBlob(k)}catch(e){}delete BAL[tp][y];rBal()}
    if(t.id==='bimpX'){BIMP=null;$('finBimp').innerHTML=''}
    if(t.id==='bimpOk'&&BIMP){const it=buildTabla();if(!it.length)return;t.disabled=true;t.textContent='Guardando cifrado…';
      const n=BIMP.tipo,y=BIMP.anio;
      try{await guardarBlobAnio(n,y,it,BIMP.fname);BIMP=null;F.balY=y;rBal();toastF(`Listo: ${it.length.toLocaleString('es-AR')} artículos guardados para ${y}`)}
      catch(er){t.disabled=false;t.textContent='Guardar';toastF('No se pudo guardar. Probá de nuevo.')}}});
}

/* ---------- consultas a Claude ---------- */
let consCtl=null;
function rCons(){
  const box=$('finCons');if(!box)return;const hay=META.emps.some(e=>DATA[e.id]);
  if(!hay){box.innerHTML='';delete box.dataset.ok;return}
  if(box.dataset.ok)return;box.dataset.ok=1;
  box.innerHTML=`<div class="cons"><h2 style="font-size:20px">Hacé una consulta</h2>
   <p class="mute" style="margin:6px 0 12px;font-size:14px">Preguntá en tus palabras sobre la tesorería. Respeta los filtros de año, empresa, rubro y período que tengas elegidos abajo (elegí "Todos los años" para comparar años).</p>
   <form id="fcF" style="display:flex;gap:10px;flex-wrap:wrap"><input id="fcQ" type="search" style="flex:1 1 260px" placeholder="Ej.: ¿cuál es el gasto total de las tres empresas en fletes y comisiones?" aria-label="Consulta"><button class="btn-main" id="fcB">Preguntar</button><button type="button" id="fcStop" hidden>Detener</button></form>
   <div class="chips" style="margin-top:10px">${[
     ['Los 10 gastos más altos entre todas las empresas','10 gastos más altos'],
     ['Compará el total de gastos de cada empresa y decime cuál gasta más y en qué','Gastos por empresa'],
     ['¿Qué cuentas tienen saldo negativo y qué puede significar?','Saldos negativos'],
     ['¿Dónde podría recortar gastos? Mostrá las cuentas de gastos que más pesan','Dónde recortar']
   ].map(([q,l])=>`<button type="button" data-q="${esc(q)}">${esc(l)}</button>`).join('')}</div>
   <div id="fcOut" role="status" style="margin-top:14px"></div></div>`;
  $('fcF').onsubmit=ev=>{ev.preventDefault();preguntar($('fcQ').value.trim())};
  box.querySelector('.chips').onclick=ev=>{const q=ev.target.dataset&&ev.target.dataset.q;if(q){$('fcQ').value=q;preguntar(q)}};
  $('fcStop').onclick=()=>consCtl&&consCtl.abort();
}
async function preguntar(q){
  const out=$('fcOut');if(!q||consCtl)return;
  const sample=await window.claude?.use?.('sample');
  if(!sample){out.innerHTML='<p class="mute">Las consultas funcionan abriendo la app en Claude.</p>';return}
  const nom=id=>META.emps.find(e=>e.id===id)?.nombre||'';
  const M=new Map();filtrados().forEach(({e,m})=>{const k=e+'|'+m.y+'|'+(m.k||'')+'|'+m.c+'|'+(m.f?m.f.slice(0,7):'');const o=M.get(k)||{emp:nom(e),y:m.y,k:m.k||'',c:m.c,mes:m.f?m.f.slice(0,7):'',d:0,h:0};o.d+=m.e;o.h+=m.s;M.set(k,o)});
  if(!M.size){out.innerHTML='<p class="mute">No hay datos con los filtros elegidos.</p>';return}
  const cl=v=>String(v).replace(/[;\n]/g,',');
  const lines=['empresa;anio;codigo;cuenta;rubro;mes;debe_salidas;haber_entradas;saldo'];
  M.forEach(o=>lines.push([cl(o.emp),o.y,cl(o.k),cl(o.c),rubro(o.k),o.mes,Math.round(o.d),Math.round(o.h),Math.round(o.d-o.h)].join(';')));
  const filt=[F.emp?'empresa: '+nom(F.emp):'todas las empresas',F.rub?'rubro: '+F.rub:'todos los rubros',anioSel()?'año '+anioSel():'todos los años cargados ('+years().join(', ')+')',(F.desde||F.hasta)?`meses ${F.desde||'inicio'} a ${F.hasta||'fin'}`:''].join(', ');
  const prompt=`Sos analista financiero de RNLedesma, importador y distribuidor de productos médicos en Argentina. Respondé la consulta usando SOLO los datos de tesorería de abajo, exportados de Tango Gestión. Importes en pesos argentinos. Debe = salidas de dinero, Haber = entradas, Saldo = Debe − Haber. En las cuentas de gastos (código que empieza con 5) el saldo es el gasto neto. Rubros por primer dígito del código: 1 Activo (caja, bancos, valores), 2 Pasivo (deudas a pagar), 5 Gastos. Una misma cuenta puede aparecer en varias empresas: sumalas cuando pregunten por el total. Filtros aplicados: ${filt}. La columna anio es el año de cada dato; para comparar años, compará los saldos por cuenta entre años. Si la columna mes está vacía, el dato es el acumulado de ese año. No inventes datos; si no se puede responder con esto, decilo.

Respondé SOLO con un JSON así:
{"respuesta":"2 a 4 oraciones en español rioplatense, claras, con el hallazgo principal y los montos clave","columnas":["Cuenta","..."],"filas":[["...", 123]]}
Las filas son la tabla que responde (máximo 20). "filas":[] si no hace falta tabla. Montos como números enteros, sin separadores.

CONSULTA: ${q}

DATOS (separados por ;):
${lines.join('\n')}`;
  consCtl=new AbortController();$('fcB').disabled=true;$('fcStop').hidden=false;out.innerHTML='<p class="mute">Analizando…</p>';
  try{
    const r=await sample.json(prompt,{signal:consCtl.signal});
    const cols=Array.isArray(r&&r.columnas)?r.columnas:[],fil=Array.isArray(r&&r.filas)?r.filas:[];
    const cell=v=>typeof v==='number'?`<td class="num">${esc(Math.abs(v)>=1000?money(v):v.toLocaleString('es-AR'))}</td>`:`<td>${esc(v)}</td>`;
    out.innerHTML=`<p style="max-width:80ch">${esc(r&&r.respuesta||'')}</p>`+(cols.length&&fil.length?`<div class="scroll"><table><thead><tr>${cols.map(c=>`<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${fil.map(f=>`<tr>${(Array.isArray(f)?f:[]).map(cell).join('')}</tr>`).join('')}</tbody></table></div>`:'')+
      '<p class="mute" style="font-size:13px;margin-top:8px">Respuesta generada por Claude con tus datos. Verificá los montos importantes en el cuadro antes de decidir.</p>';
  }catch(err){const c=err&&err.code;
    out.innerHTML='<p class="mute">'+esc(c==='cancelled'?'Consulta detenida.':c==='not_granted'||c==='sampling_disabled'?'Para hacer consultas hay que permitir que la app consulte a Claude.':c==='rate_limited'?'Se alcanzó el límite de consultas por ahora. Probá en un rato.':c==='prompt_too_large'?'Hay demasiados datos: elegí una empresa, un rubro o un período más corto y volvé a preguntar.':c==='invalid_json'||c==='empty_completion'?'No pude armar la respuesta. Probá reformular la consulta.':'No se pudo completar la consulta. Probá de nuevo.')+'</p>'}
  $('fcB').disabled=false;$('fcStop').hidden=true;consCtl=null;
}

async function mergeSave(id,movs,fname){
  const prev=DATA[id],hoy=new Date().toLocaleDateString('es-AR'),ys=new Set(movs.map(m=>m.y));
  DATA[id]={fuente:fname,cargado:hoy,movs:(prev?prev.movs.filter(m=>!ys.has(m.y)):[]).concat(movs),archivos:Object.assign({},prev&&prev.archivos)};
  ys.forEach(y=>DATA[id].archivos[y]={fuente:fname,cargado:hoy});
  try{await saveEmp(id)}catch(er){DATA[id]=prev;throw er}
}
const compact=t=>norm(t).replace(/[^a-z0-9]/g,'');
function empDeArchivo(fname){
  const base=String(fname).replace(/\.[a-z]+$/i,''),fc=compact(base),toks=norm(base).split(/[^a-z0-9]+/).filter(t=>t.length>=3&&!/^\d+$/.test(t));
  const es=META.emps.map(e=>({e,c:compact(e.nombre)})).filter(x=>x.c.length>=3).sort((a,b)=>b.c.length-a.c.length);
  const full=es.find(x=>fc.includes(x.c));if(full)return full.e;
  const pre=es.filter(x=>toks.some(t=>x.c.startsWith(t)));return pre.length===1?pre[0].e:null;
}
async function cargarVarios(files){
  const ok=[],mal=[];const out=$('finMulti');
  for(const f of files){out.textContent=`Procesando ${ok.length+mal.length+1} de ${files.length}: ${f.name}…`;
    const e=empDeArchivo(f.name);if(!e){mal.push(`${f.name}: no reconocí a qué empresa corresponde (cargalo con "Cargar un año")`);continue}
    if(!yFile(f.name)){mal.push(`${f.name}: el nombre no tiene el año (cargalo con "Cargar un año")`);continue}
    try{await leerExcel(f,e.id);const b=buildMovs();IMP=null;
      if(!b.movs.length){mal.push(`${f.name}: no encontré las columnas de Debe y Haber`);continue}
      await mergeSave(e.id,b.movs,f.name);ok.push(`${e.nombre} ${yFile(f.name)} (${b.movs.length} cuentas)`)}
    catch(er){IMP=null;mal.push(`${f.name}: ${er&&er.message&&er.message!=='timeout'?er.message:'no se pudo guardar'}`)}}
  out.innerHTML=(ok.length?`<p class="up" style="margin:8px 0 4px"><b>Cargados (${ok.length}):</b> ${ok.map(esc).join(' · ')}</p>`:'')+(mal.length?`<p class="dn" style="margin:4px 0"><b>Sin cargar (${mal.length}):</b><br>${mal.map(esc).join('<br>')}</p>`:'');
  rMap();rEmps();rCons();renderAna();rBal();
}

/* ---------- pantalla ---------- */
function shell(){
  const v=$('v-finanzas');if(v.dataset.ok)return;v.dataset.ok=1;
  v.innerHTML=`<div id="finLock"></div><div id="finIn" hidden>
   <div class="fin-head"><div><h2>Control financiero</h2><p class="mute" id="finSync" style="margin:4px 0 0;font-size:13px"></p></div>
    <span class="acts" style="margin:0"><button type="button" id="finBalB">📊 Situación de balance</button><button type="button" id="finCPin">Cambiar PIN</button><button type="button" id="finLockB" class="btn-main">Bloquear</button></span></div>
   <div id="finPinChg"></div>
   <div id="finBal"></div>
   <div class="cons"><h2 style="font-size:20px">Empresas y archivos</h2>
    <p class="mute" style="margin:6px 0 12px;font-size:14px">Cargá el Excel de tesorería de cada empresa. Si volvés a cargar uno, reemplaza el anterior de esa empresa.</p>
    <div id="finEmps"></div><div class="acts"><button type="button" class="btn-main" id="finMultiB">Cargar varios archivos a la vez</button><button type="button" id="finAdd">Agregar empresa</button></div>
    <p class="mute" style="font-size:13px;margin:8px 0 0">"Cargar varios" reconoce la empresa y el año por el nombre de cada archivo (por ejemplo "…2025_RNL.xlsx"). Si un año ya estaba cargado, se reemplaza.</p>
    <div id="finMulti" role="status" style="font-size:14px"></div>
    <input type="file" id="finFile" accept=".xlsx,.xls,.xlsm,.csv" hidden><input type="file" id="finFiles" accept=".xlsx,.xls,.xlsm,.csv" multiple hidden></div>
   <div id="finMap"></div>
   <div id="finCons"></div>
   <div id="finAna"></div></div>`;
  $('finLockB').onclick=()=>lock('Bloqueado.');
  $('finBalB').onclick=()=>{F.bal=!F.bal;rBal();if(F.bal)$('finBal').scrollIntoView({behavior:'smooth',block:'start'})};
  balEvents();
  $('finCPin').onclick=()=>{$('finPinChg').innerHTML=`<div class="cons"><h2 style="font-size:20px">Cambiar PIN</h2><form id="finCF" class="fin-pinrow">
    <input id="finN1" type="password" inputmode="numeric" autocomplete="off" maxlength="8" placeholder="PIN nuevo" aria-label="PIN nuevo">
    <input id="finN2" type="password" inputmode="numeric" autocomplete="off" maxlength="8" placeholder="Repetilo" aria-label="Repetir PIN nuevo">
    <button class="btn-main">Guardar PIN</button><button type="button" id="finCX">Cancelar</button></form><p id="finCM" role="status"></p></div>`;
    $('finCX').onclick=()=>$('finPinChg').innerHTML='';
    $('finCF').onsubmit=async ev=>{ev.preventDefault();const a=$('finN1').value,b=$('finN2').value,m=$('finCM');
      if(!/^\d{4,8}$/.test(a)){m.textContent='El PIN tiene que ser de 4 a 8 números.';return}if(a!==b){m.textContent='No coinciden.';return}
      m.textContent='Volviendo a cifrar los datos…';try{const salt=crypto.getRandomValues(new Uint8Array(16));KEY=await derive(a,salt);
        META.salt=b64(salt);META.ver=await seal({ok:'RNL'});for(const e of META.emps)if(DATA[e.id])await saveEmp(e.id);for(const t of ['stock','precios'])for(const y of Object.keys(BAL[t]))await saveBlob(t+'_'+y,BAL[t][y]);await saveMeta();
        $('finPinChg').innerHTML='';toastF('PIN cambiado')}catch(e){m.textContent='No se pudo cambiar el PIN. Probá de nuevo.'}};};
  $('finMultiB').onclick=()=>$('finFiles').click();
  $('finFiles').onchange=async ev=>{const fs=[...ev.target.files];ev.target.value='';if(!fs.length)return;$('finMultiB').disabled=true;try{await cargarVarios(fs)}finally{$('finMultiB').disabled=false}};
  $('finAdd').onclick=async()=>{META.emps.push({id:'e'+Date.now().toString(36),nombre:'Empresa '+(META.emps.length+1),parts:0});await saveMeta().catch(()=>{});rEmps()};
  $('finEmps').addEventListener('change',async ev=>{const t=ev.target;if(!t.dataset.ren)return;const e=META.emps.find(x=>x.id===t.dataset.ren);const n=t.value.trim();if(!n){t.value=e.nombre;return}
    e.nombre=n;try{await saveMeta()}catch(er){toastF('No se pudo guardar el nombre')}renderAna()});
  $('finEmps').addEventListener('click',async ev=>{const t=ev.target;
    if(t.dataset.up){$('finFile').dataset.emp=t.dataset.up;$('finFile').click()}
    if(t.dataset.dely){if(t.dataset.ok!=='1'){t.dataset.ok='1';t.textContent='¿Quitar? Tocá de nuevo';return}
      const [id,y]=t.dataset.dely.split('|'),d=DATA[id];if(!d)return;const prev={movs:d.movs,archivos:d.archivos};
      d.movs=d.movs.filter(m=>m.y!==y);d.archivos=Object.assign({},d.archivos);delete d.archivos[y];
      try{if(d.movs.length)await saveEmp(id);else{const e=META.emps.find(x=>x.id===id);await dropEmpData(e);delete DATA[id];await saveMeta()}toastF('Año '+y+' quitado')}
      catch(er){d.movs=prev.movs;d.archivos=prev.archivos;toastF('No se pudo quitar. Probá de nuevo.')}rEmps();rCons();renderAna();rBal()}
    if(t.dataset.del){if(t.dataset.ok!=='1'){t.dataset.ok='1';t.textContent='¿Seguro? Tocá de nuevo';return}
      const e=META.emps.find(x=>x.id===t.dataset.del);await dropEmpData(e);delete DATA[e.id];META.emps=META.emps.filter(x=>x!==e);
      try{await saveMeta()}catch(er){}if(F.emp===e.id)F.emp='';rEmps();rCons();renderAna()}});
  $('finFile').onchange=async ev=>{const f=ev.target.files[0];ev.target.value='';if(!f)return;
    try{await leerExcel(f,$('finFile').dataset.emp);rMap();$('finMap').scrollIntoView({behavior:'smooth',block:'start'})}catch(er){toastF(er&&er.message||'No pude leer ese archivo')}};
  $('finMap').addEventListener('change',ev=>{const t=ev.target;if(!IMP)return;
    if(t.dataset.m!=null){if(t.value)IMP.map[t.dataset.m]=t.value;else delete IMP.map[t.dataset.m]}
    if(t.id==='finAnio'){const v=String(t.value).trim();if(/^20\d\d$/.test(v))IMP.anio=v}if(t.dataset.sh!=null)IMP.incl[t.dataset.sh]=t.checked;if(t.id==='finHoja')IMP.hoja=t.checked;if(t.id==='finInv')IMP.inv=t.checked;rMap()});
  $('finMap').addEventListener('click',async ev=>{const t=ev.target;if(!IMP)return;
    if(t.id==='finMX'){IMP=null;rMap()}
    if(t.id==='finMOk'){const b=buildMovs();if(!b.movs.length)return;t.disabled=true;t.textContent='Guardando cifrado…';
      const id=IMP.empId,prev=DATA[id],ys=new Set(b.movs.map(m=>m.y));
      try{await mergeSave(id,b.movs,IMP.fname);IMP=null;rMap();rEmps();rCons();renderAna();rBal();toastF(`Listo: ${b.movs.length.toLocaleString('es-AR')} filas guardadas (${[...ys].join(', ')})`)}
      catch(er){t.disabled=false;t.textContent='Guardar';toastF('No se pudo guardar. Revisá la conexión y probá de nuevo.')}}});
  $('finAna').addEventListener('input',ev=>{const t=ev.target;if(!t.dataset.f)return;F[t.dataset.f]=t.value;if(t.dataset.f!=='q'||1){clearTimeout(F._t);F._t=setTimeout(renderAna,t.dataset.f==='q'?200:0)}});
  $('finAna').addEventListener('click',ev=>{const t=ev.target.closest('[data-ver]');if(t){if(t.dataset.agr&&F.agr!==t.dataset.agr){F.agr=t.dataset.agr;F.ver=''}F.ver=F.ver===t.dataset.ver?'':t.dataset.ver;renderAna();if(F.ver)$('finDet')?.scrollIntoView({behavior:'smooth',block:'start'})}
    if(ev.target.id==='finXls')exportar();if(ev.target.id==='finClr'){Object.assign(F,{desde:'',hasta:'',emp:'',rub:'',ver:'',anio:null});renderAna()}});
}
function toastF(t){const e=$('toast');if(!e)return;e.textContent=t;e.style.display='block';clearTimeout(toastF.t);toastF.t=setTimeout(()=>e.style.display='none',3200)}

function rLock(){
  const nuevo=!META;
  $('finLock').innerHTML=`<div class="fin-lock"><div class="fin-ic" aria-hidden="true">🔒</div><h2>Control financiero</h2>
   <p class="mute">${nuevo?'Primera vez: elegí un PIN numérico de 4 a 8 dígitos. Con ese PIN se cifran los datos: si lo olvidás, hay que volver a cargar los Excel.':'Ingresá tu PIN para ver la tesorería de las empresas.'}</p>
   <form id="finPinF" class="fin-pinrow"><input id="finPin" type="password" inputmode="numeric" autocomplete="off" maxlength="8" placeholder="PIN" aria-label="PIN">
   ${nuevo?'<input id="finPin2" type="password" inputmode="numeric" autocomplete="off" maxlength="8" placeholder="Repetilo" aria-label="Repetir PIN">':''}
   <button class="btn-main">${nuevo?'Crear PIN':'Entrar'}</button></form><p id="finPinMsg" role="status" style="font-weight:500;min-height:1.5em"></p>
   ${nuevo?'':'<button type="button" class="linkb" id="finForgot">Olvidé el PIN</button>'}</div>`;
  $('finPinF').onsubmit=ev=>{ev.preventDefault();if(!busy)unlock($('finPin').value,$('finPin2')?.value)};
  const fg=$('finForgot');if(fg)fg.onclick=async()=>{
    if(fg.dataset.ok!=='1'){fg.dataset.ok='1';fg.textContent='Esto borra los datos de tesorería guardados acá (tus Excel originales no se tocan). Tocá de nuevo para borrar y crear un PIN nuevo.';return}
    for(const e of META.emps)await dropEmpData(e);for(const n of BKEYS()){const d=META.bal&&META.bal[n];if(d)for(let i=0;i<d.parts;i++)await store.del(`finanzas/b_${n}_${d.gen}_${i}`)}await store.del('finanzas/meta');META=null;rLock()};
  setTimeout(()=>$('finPin')?.focus(),50);
}
function rEmps(){
  $('finEmps').innerHTML=`<div class="scroll"><table class="stack"><thead><tr><th>Empresa</th><th class="num">Filas</th><th>Años cargados</th><th></th></tr></thead><tbody>`+
  META.emps.map(e=>{const d=DATA[e.id];const fs=d?d.movs.map(m=>m.f).filter(Boolean).sort():[];
    return `<tr><td><input data-ren="${esc(e.id)}" value="${esc(e.nombre)}" aria-label="Nombre de la empresa" style="min-width:150px;width:100%"></td>
     <td class="num">${d?d.movs.length.toLocaleString('es-AR'):e.parts&&d===null?'<span class="dn">no se pudo abrir</span>':'–'}</td>
     <td>${d&&d.archivos?Object.keys(d.archivos).sort().map(y=>`<span class="fin-yr" title="${esc(d.archivos[y].fuente)} · cargado ${esc(d.archivos[y].cargado)}"><b>${esc(y)}</b> <button type="button" class="linkb" data-dely="${esc(e.id)}|${esc(y)}" aria-label="Quitar ${esc(y)}">✕</button></span>`).join(' '):'<span class="mute">sin cargar</span>'}</td>
     <td style="white-space:nowrap"><button type="button" data-up="${esc(e.id)}">Cargar un año</button> <button type="button" class="linkb" data-del="${esc(e.id)}">Eliminar</button></td></tr>`}).join('')+'</tbody></table></div>';
}
function rMap(){
  const box=$('finMap');if(!IMP){box.innerHTML='';return}
  const e=META.emps.find(x=>x.id===IMP.empId);const sh0=IMP.sheets.find(s=>IMP.incl[s.name])||IMP.sheets[0];
  const allCols=[...new Set(IMP.sheets.filter(s=>IMP.incl[s.name]).flatMap(s=>s.cols))];
  const sel=(f,lab)=>`<label class="fin-f"><span>${lab}</span><select data-m="${f}"><option value="">— no usar —</option>${allCols.map(c=>`<option${norm(c)===norm(IMP.map[f]||'\u0000')?' selected':''}>${esc(c)}</option>`).join('')}</select></label>`;
  const b=buildMovs();const E=b.movs.reduce((a,m)=>a+m.e,0),S=b.movs.reduce((a,m)=>a+m.s,0);
  box.innerHTML=`<div class="cons fin-imp"><h2 style="font-size:20px">Revisá cómo leo el Excel · ${esc(e.nombre)}</h2>
   <p class="mute" style="margin:6px 0 12px;font-size:14px">${esc(IMP.fname)}. Elegí qué columna es cada dato. Podés usar dos columnas (Debe y Haber, o Ingresos y Egresos) o una sola de importe con signo (negativo = salida, va al Debe). La columna Saldo no hace falta: la calculo yo.</p>
   ${IMP.sheets.length>1?`<p style="margin:0 0 6px;font-weight:500">Hojas a incluir</p><div class="chips">${IMP.sheets.map(s=>`<label class="fin-chk"><input type="checkbox" data-sh="${esc(s.name)}"${IMP.incl[s.name]?' checked':''}> ${esc(s.name)}</label>`).join('')}</div>`:''}
   <label class="fin-f" style="max-width:14em;margin-bottom:6px"><span>Año de este archivo</span><input id="finAnio" type="number" min="2000" max="2100" step="1" value="${esc(IMP.anio)}"></label>
   ${DATA[IMP.empId]&&DATA[IMP.empId].archivos&&DATA[IMP.empId].archivos[IMP.anio]?`<p class="msg">Esta empresa ya tiene cargado el año ${esc(IMP.anio)}: al guardar se reemplaza ese año. Los otros años quedan como están.</p>`:''}
   <div class="fin-grid">${sel('codigo','Código de cuenta')}${sel('cuenta','Cuenta (descripción)')}${sel('fecha','Fecha (si hay)')}${sel('detalle','Detalle / concepto')}${sel('ent','Debe (salidas)')}${sel('sal','Haber (entradas)')}${sel('imp','Importe con signo')}</div>
   <div class="chips">${IMP.sheets.length>1?`<label class="fin-chk"><input type="checkbox" id="finHoja"${IMP.hoja?' checked':''}> Usar el nombre de cada hoja como cuenta</label>`:''}
    <label class="fin-chk"><input type="checkbox" id="finInv"${IMP.inv?' checked':''}> Invertir Debe y Haber</label></div>
   <div class="pbar" style="margin-top:14px"><span><b>${b.movs.length.toLocaleString('es-AR')}</b> <span class="mute">movimientos ·</span> <span class="mute">Debe</span> ${money(E)} <span class="mute">· Haber</span> ${money(S)}${b.skip?` <span class="mute">· ${b.skip} filas de totales salteadas</span>`:''}</span></div>
   ${b.notas.length?`<p class="msg">${b.notas.map(esc).join('<br>')}</p>`:''}
   ${b.movs.length?`<p class="mute" style="font-size:13px;margin:0 0 6px">Primeras filas, para controlar:</p><div class="scroll"><table class="stack"><thead><tr><th>Fecha</th><th>Cuenta</th><th>Detalle</th><th class="num">Debe</th><th class="num">Haber</th></tr></thead><tbody>${b.movs.slice(0,8).map(m=>`<tr><td>${esc(m.f.split('-').reverse().join('/'))}</td><td>${esc(m.c)}${m.k?'<small>'+esc(m.k)+' · '+esc(rubro(m.k))+'</small>':''}</td><td>${esc(m.d)}</td><td class="num">${m.e?money(m.e):''}</td><td class="num">${m.s?money(m.s):''}</td></tr>`).join('')}</tbody></table></div>`:'<div class="empty">Con esta elección no salen datos. Elegí la columna Debe, la columna Haber o una de importe.</div>'}
   <div class="acts"><button type="button" class="btn-main" id="finMOk"${b.movs.length?'':' disabled'}>Guardar</button><button type="button" id="finMX">Cancelar</button></div></div>`;
}
function renderAna(){
  const box=$('finAna');if(!box)return;const emps=META.emps.filter(e=>DATA[e.id]);
  if(!emps.length){box.innerHTML='<div class="empty">Cargá el Excel de al menos una empresa para ver el cuadro unificado.</div>';return}
  const keep=document.activeElement&&document.activeElement.dataset&&document.activeElement.dataset.f;
  const rows=filtrados();const E=rows.reduce((a,x)=>a+x.m.e,0),S=rows.reduce((a,x)=>a+x.m.s,0);
  const RA=F.met==='y'?filtrados(true):rows;const G=agrupar(RA);const cols=F.emp?emps.filter(e=>e.id===F.emp):emps;const tot=G.reduce((a,g)=>a+val(g,F.met),0);
  const meses=[...new Set(emps.flatMap(e=>DATA[e.id].movs.map(m=>m.f.slice(0,7)).filter(Boolean)))].sort();
  const mOpt=sel=>'<option value="">—</option>'+meses.map(m=>`<option value="${m}"${m===sel?' selected':''}>${mesTxt(m)}</option>`).join('');
  // evolución mensual
  const MM=new Map();rows.forEach(({m})=>{const k=m.f.slice(0,7);if(!k)return;const o=MM.get(k)||{e:0,s:0};o.e+=m.e;o.s+=m.s;MM.set(k,o)});
  const mk=[...MM.keys()].sort().slice(-18),mx=Math.max(1,...mk.map(k=>Math.max(MM.get(k).e,MM.get(k).s)));
  const LIM=300;
  const GS=(()=>{const M=new Map();rows.forEach(({m})=>{if(rubro(m.k)!=='Gastos')return;const k=norm(m.c);const o=M.get(k)||{label:m.c,v:0};o.v+=m.e-m.s;M.set(k,o)});
    const all=[...M.values()].sort((a,b)=>b.v-a.v);return {tot:all.reduce((a,g)=>a+g.v,0),top:all.slice(0,15),max:Math.max(1,...all.map(g=>g.v))}})();
  box.innerHTML=`<div class="cons fin-filt">
    <label class="fin-f"><span>Año</span><select data-f="anio"><option value="">Todos los años</option>${years().map(y=>`<option${y===anioSel()?' selected':''}>${esc(y)}</option>`).join('')}</select></label>
    <label class="fin-f"><span>Empresa</span><select data-f="emp"><option value="">Todas</option>${emps.map(e=>`<option value="${esc(e.id)}"${e.id===F.emp?' selected':''}>${esc(e.nombre)}</option>`).join('')}</select></label>
    <label class="fin-f"><span>Desde</span><select data-f="desde">${mOpt(F.desde)}</select></label>
    <label class="fin-f"><span>Hasta</span><select data-f="hasta">${mOpt(F.hasta)}</select></label>
    <label class="fin-f"><span>Rubro</span><select data-f="rub"><option value="">Todos</option>${[...Object.values(RUB),'Otras'].map(r=>`<option${r===F.rub?' selected':''}>${esc(r)}</option>`).join('')}</select></label>
    <label class="fin-f"><span>Agrupar por</span><select data-f="agr">${Object.entries(AGR).map(([k,v])=>`<option value="${k}"${k===F.agr?' selected':''}>${v}</option>`).join('')}</select></label>
    <label class="fin-f"><span>Mostrar</span><select data-f="met">${Object.entries(MET).map(([k,v])=>`<option value="${k}"${k===F.met?' selected':''}>${v}</option>`).join('')}</select></label>
    <span class="acts" style="margin:0;align-self:end"><button type="button" id="finClr">Limpiar</button><button type="button" id="finXls">Descargar Excel</button></span></div>
   <div class="fin-kpis"><div><span class="mute">Total Debe</span><b>${money(E)}</b></div><div><span class="mute">Total Haber</span><b>${money(S)}</b></div><div><span class="mute">Gastos (rubro 5)</span><b class="dn">${money(GS.tot)}</b></div><div><span class="mute">Cuentas</span><b>${new Set(rows.map(x=>norm(x.m.c))).size.toLocaleString('es-AR')}</b></div></div>
   ${GS.top.length?`<div class="chart"><div class="grp" style="margin-top:0"><h2>Dónde se va la plata</h2><span class="mute">gastos por cuenta (saldo Debe − Haber) · tocá una para ver el detalle</span></div>${GS.top.map(g=>`<div class="fin-gas" data-ver="${esc(norm(g.label))}" data-agr="c"><span>${esc(g.label)}</span><span><i style="width:${Math.max(0,g.v/GS.max*100).toFixed(1)}%"></i></span><span class="num">${money(g.v)}</span><span class="num mute">${GS.tot?(g.v/GS.tot*100).toFixed(1)+'%':''}</span></div>`).join('')}</div>`:''}
   ${mk.length?`<div class="chart"><div class="grp" style="margin-top:0"><h2>Mes a mes</h2><span class="mute"><i class="sw sw-e"></i> Debe · <i class="sw sw-s"></i> Haber</span></div>${mk.map(k=>{const o=MM.get(k);return `<div class="fin-mes"><span>${mesTxt(k)}</span><span><i class="be" style="width:${(o.e/mx*100).toFixed(1)}%"></i><i class="bs" style="width:${(o.s/mx*100).toFixed(1)}%"></i></span><span class="num up">${money(o.e)}</span><span class="num dn">${money(o.s)}</span></div>`}).join('')}</div>`:''}
   ${tablaCuadro(G,cols,RA,tot,LIM)}
   <div id="finDet"></div>`;
  if(keep){const el=box.querySelector(`[data-f="${keep}"]`);if(el){el.focus();if(el.type==='search')el.setSelectionRange(el.value.length,el.value.length)}}
  rDet(RA,cols);
}
function tablaCuadro(G,cols,rows,tot,LIM){
  const sub=`<div class="grp"><h2>Cuadro unificado · ${esc(MET[F.met])}</h2><span class="mute">por ${esc(AGR[F.agr].toLowerCase())} · ${G.length.toLocaleString('es-AR')} filas${G.length>LIM?' (se muestran las '+LIM+' más grandes)':''} · Saldo = Debe − Haber · tocá una fila para ver el detalle</span></div>`;
  const pct=F.rub!=='';const lab=g=>`<td style="min-width:200px"><button type="button" class="fin-lnk" data-ver="${esc(g.k)}">${esc(g.label)}</button>${g.cod?'<small>'+esc(g.cod)+' · '+esc(rubro(g.cod))+'</small>':''}</td>`;
  const dash='<span class="mute">–</span>';
  if(F.met==='y'){
    const ys=years(),sv=o=>o?o.e-o.s:0,ly=ys[ys.length-1],py=ys[ys.length-2];
    const pc=(a,b)=>!b?'':`<span class="${a>b?'dn':'up'}">${a>=b?'+':''}${((a-b)/Math.abs(b)*100).toFixed(0)}%</span>`;
    return sub.replace('tocá una fila','Var. = último año contra el anterior (en gastos, rojo es que subió) · tocá una fila')+`<div class="scroll"><table><thead><tr><th>${esc(AGR[F.agr])}</th>${ys.map(y=>`<th class="num">${esc(y)}</th>`).join('')}${py?`<th class="num">Var. ${esc(ly)}/${esc(py)}</th>`:''}</tr></thead><tbody>`+
    G.slice(0,LIM).map(g=>`<tr class="fin-row${F.ver===g.k?' on':''}" data-ver="${esc(g.k)}">${lab(g)}${ys.map(y=>`<td class="num">${g.py[y]?money(sv(g.py[y])):dash}</td>`).join('')}${py?`<td class="num">${pc(sv(g.py[ly]),sv(g.py[py]))}</td>`:''}</tr>`).join('')+
    `</tbody><tfoot><tr><th>Total</th>${ys.map(y=>`<th class="num">${money(G.reduce((a,g)=>a+sv(g.py[y]),0))}</th>`).join('')}${py?`<th class="num">${pc(G.reduce((a,g)=>a+sv(g.py[ly]),0),G.reduce((a,g)=>a+sv(g.py[py]),0))}</th>`:''}</tr></tfoot></table></div>`;
  }
  if(F.met==='a'){
    const multi=cols.length>1;const sE=G.reduce((a,g)=>a+g.e,0),sS=G.reduce((a,g)=>a+g.s,0);
    return sub+`<div class="scroll"><table><thead><tr><th>${esc(AGR[F.agr])}</th>${multi?cols.map(e=>`<th class="num">Saldo ${esc(e.nombre)}</th>`).join(''):''}<th class="num">Debe (salidas)</th><th class="num">Haber (entradas)</th><th class="num">Saldo total</th>${pct?'<th class="num">% del saldo</th>':''}<th class="num">Filas</th></tr></thead><tbody>`+
    G.slice(0,LIM).map(g=>{const t=g.e-g.s;return `<tr class="fin-row${F.ver===g.k?' on':''}" data-ver="${esc(g.k)}">${lab(g)}${multi?cols.map(e=>{const p=g.per[e.id];return `<td class="num">${p?money(p.e-p.s):dash}</td>`}).join(''):''}<td class="num">${g.e?money(g.e):dash}</td><td class="num">${g.s?money(g.s):dash}</td><td class="num"><b>${money(t)}</b></td>${pct?`<td class="num">${tot?(t/tot*100).toFixed(1)+'%':''}</td>`:''}<td class="num">${g.n.toLocaleString('es-AR')}</td></tr>`}).join('')+
    `</tbody><tfoot><tr><th>Total</th>${multi?cols.map(e=>`<th class="num">${money(G.reduce((a,g)=>a+(g.per[e.id]?g.per[e.id].e-g.per[e.id].s:0),0))}</th>`).join(''):''}<th class="num">${money(sE)}</th><th class="num">${money(sS)}</th><th class="num">${money(sE-sS)}</th>${pct?'<th class="num">100%</th>':''}<th class="num">${rows.length.toLocaleString('es-AR')}</th></tr></tfoot></table></div>`;
  }
  return sub+`<div class="scroll"><table><thead><tr><th>${esc(AGR[F.agr])}</th>${cols.map(e=>`<th class="num">${esc(e.nombre)}</th>`).join('')}${cols.length>1?'<th class="num">Total</th>':''}<th class="num">% del total</th><th class="num">Filas</th></tr></thead><tbody>`+
  G.slice(0,LIM).map(g=>{const t=val(g,F.met);return `<tr class="fin-row${F.ver===g.k?' on':''}" data-ver="${esc(g.k)}">${lab(g)}${cols.map(e=>{const p=g.per[e.id];return `<td class="num">${p&&val(p,F.met)?money(val(p,F.met)):dash}</td>`}).join('')}${cols.length>1?`<td class="num"><b>${money(t)}</b></td>`:''}<td class="num">${tot?(t/tot*100).toFixed(1)+'%':''}</td><td class="num">${g.n.toLocaleString('es-AR')}</td></tr>`}).join('')+
  `</tbody><tfoot><tr><th>Total</th>${cols.map(e=>`<th class="num">${money(G.reduce((a,g)=>a+(g.per[e.id]?val(g.per[e.id],F.met):0),0))}</th>`).join('')}${cols.length>1?`<th class="num">${money(tot)}</th>`:''}<th class="num">100%</th><th class="num">${rows.length.toLocaleString('es-AR')}</th></tr></tfoot></table></div>`;
}
function rDet(rows,cols){
  const box=$('finDet');if(!F.ver){box.innerHTML='';return}
  const rs=rows.filter(({m})=>(norm(gv(m))||'(sin dato)')===F.ver);if(!rs.length){box.innerHTML='';return}
  const label=gv(rs[0].m)||'(sin dato)';const nom=id=>META.emps.find(e=>e.id===id)?.nombre||'';
  const MM=new Map();rs.forEach(({e,m})=>{const k=m.f.slice(0,7)||('año '+m.y);const o=MM.get(k)||{};o[e]=o[e]||{e:0,s:0};o[e].e+=m.e;o[e].s+=m.s;MM.set(k,o)});
  const ks=[...MM.keys()].sort();const list=rs.slice().sort((a,b)=>b.m.f.localeCompare(a.m.f));
  box.innerHTML=`<div class="cons" style="margin-top:18px"><div class="grp" style="margin-top:0"><h2>Detalle · ${esc(label)}</h2><button type="button" class="linkb" data-ver="${esc(F.ver)}">Cerrar</button></div>
   <p class="mute" style="font-size:14px;margin:0 0 8px">${esc(F.met==='a'?'Saldo':MET[F.met])}${ks.every(k=>k.startsWith('año'))?' por año y empresa':' por mes'}</p>
   <div class="scroll"><table><thead><tr><th>Mes</th>${cols.map(e=>`<th class="num">${esc(e.nombre)}</th>`).join('')}${cols.length>1?'<th class="num">Total</th>':''}</tr></thead><tbody>${ks.map(k=>{const o=MM.get(k);const t=cols.reduce((a,e)=>a+(o[e.id]?val(o[e.id],F.met):0),0);
     return `<tr><td>${k.startsWith('año')?esc(k.slice(4)):mesTxt(k)}</td>${cols.map(e=>`<td class="num">${o[e.id]?money(val(o[e.id],F.met)):'<span class="mute">–</span>'}</td>`).join('')}${cols.length>1?`<td class="num"><b>${money(t)}</b></td>`:''}</tr>`}).join('')}</tbody></table></div>
   <p class="mute" style="font-size:14px;margin:16px 0 8px">Movimientos (${list.length.toLocaleString('es-AR')}${list.length>300?', se muestran los 300 más recientes':''})</p>
   <div class="scroll"><table class="stack"><thead><tr><th>Fecha</th><th>Empresa</th><th>Cuenta</th><th>Detalle</th><th class="num">Debe</th><th class="num">Haber</th></tr></thead><tbody>${list.slice(0,300).map(({e,m})=>`<tr><td>${esc(m.f.split('-').reverse().join('/'))}</td><td>${esc(nom(e))}</td><td>${esc(m.c)}</td><td>${esc(m.d)}</td><td class="num">${m.e?money(m.e):''}</td><td class="num">${m.s?money(m.s):''}</td></tr>`).join('')}</tbody></table></div></div>`;
}
async function exportar(){
  try{const X=await loadXLSX();const dl=await window.claude?.use?.('downloads');if(!dl){toastF('La descarga no está disponible en esta vista');return}
    const emps=META.emps.filter(e=>DATA[e.id]&&(!F.emp||F.emp===e.id));const rows=filtrados();const G=agrupar(rows);
    const h=[AGR[F.agr]];emps.forEach(e=>h.push(e.nombre+' Debe',e.nombre+' Haber',e.nombre+' Saldo'));h.push('Total Debe','Total Haber','Saldo','Filas');
    const a1=[['RNLedesma — Control financiero'],['Generado: '+new Date().toLocaleDateString('es-AR')+(F.desde||F.hasta?` · Período: ${mesTxt(F.desde)||'inicio'} a ${mesTxt(F.hasta)||'hoy'}`:'')],[],h];
    G.forEach(g=>{const r=[g.label];emps.forEach(e=>{const p=g.per[e.id]||{e:0,s:0};r.push(Math.round(p.e),Math.round(p.s),Math.round(p.e-p.s))});r.push(Math.round(g.e),Math.round(g.s),Math.round(g.e-g.s),g.n);a1.push(r)});
    const a2=[['Empresa','Año','Fecha','Código','Cuenta','Rubro','Detalle','Hoja','Debe','Haber']];const nom=id=>META.emps.find(e=>e.id===id)?.nombre||'';
    rows.forEach(({e,m})=>a2.push([nom(e),m.y,m.f.split('-').reverse().join('/'),m.k||'',m.c,rubro(m.k),m.d,m.h,m.e||'',m.s||'']));
    const wb=X.utils.book_new();const w1=X.utils.aoa_to_sheet(a1);w1['!cols']=[{wch:36},...h.slice(1).map(()=>({wch:16}))];X.utils.book_append_sheet(wb,w1,'Cuadro');
    const w2=X.utils.aoa_to_sheet(a2);w2['!cols']=[{wch:18},{wch:7},{wch:11},{wch:9},{wch:36},{wch:26},{wch:30},{wch:16},{wch:16},{wch:16}];X.utils.book_append_sheet(wb,w2,'Movimientos');
    const d=new Date();await dl.save({filename:`Control financiero ${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}.xlsx`,data:X.write(wb,{type:'array',bookType:'xlsx'})});toastF('Excel descargado');
  }catch(e){toastF(e&&e.code==='declined'?'Descarga cancelada':'No se pudo descargar el Excel')}
}

async function render(){
  shell();
  if(KEY){$('finLock').hidden=true;$('finIn').hidden=false;$('finSync').textContent=DB?'Datos cifrados con tu PIN y guardados en la app (se ven desde cualquier dispositivo con el PIN).':'Datos cifrados con tu PIN, guardados solo en este navegador.';rEmps();rMap();rCons();renderAna();rBal();return}
  $('finIn').hidden=true;$('finLock').hidden=false;
  if(!render.loaded){$('finLock').innerHTML='<div class="fin-lock"><p class="mute">Cargando…</p></div>';
    await getDB();try{META=await store.get('finanzas/meta')}catch(e){$('finLock').innerHTML='<div class="fin-lock"><p>No se pudo conectar con la base de la app. Recargá la página para reintentar.</p></div>';return}
    render.loaded=true}
  rLock();
}
window.FIN={render};
})();
