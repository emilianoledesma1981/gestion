/* Pedidos de clientes → Excel para importar en Tango (Ventas › Pedidos › Apertura › Excel › Importar).
   Se arma sobre la plantilla que exporta el propio Tango, así el archivo trae las columnas y claves exactas. */
(()=>{
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const xe=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[c]);
const norm=s=>String(s??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
const CH=180000;
const BON=[0,3,5,7,10,15,20,25],BONG=[0,10,15,20,50];
const bonTot=(b,g)=>Math.round((1-(1-(+b||0)/100)*(1-(+g||0)/100))*10000)/100;
const selB=(arr,v,attr)=>`<select ${attr} style="min-height:36px;padding:4px 6px">${arr.map(x=>`<option value="${x}"${+v===x?' selected':''}>${x?x+'%':'Sin desc.'}</option>`).join('')}</select>`;
let DB=null,TPL=null,CLI=[],ARTL=[],ART=[],PED=[],cur=null,unsub=null,iniciado=false,listo=false;

const lib=(src,g)=>window[g]?Promise.resolve(window[g]):new Promise((ok,ko)=>{const s=document.createElement('script');s.src=src;s.onload=()=>ok(window[g]);s.onerror=ko;document.head.appendChild(s)});
const XL=()=>lib('https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js','XLSX');
const ZIP=()=>lib('https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js','JSZip');
const b64=u=>{let s='';for(let i=0;i<u.length;i+=0x8000)s+=String.fromCharCode.apply(null,u.subarray(i,i+0x8000));return btoa(s)};
const unb64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const ex=s=>typeof s.exists==='function'?s.exists():s.exists;
const toast=t=>{const e=$('toast');if(!e)return;e.textContent=t;e.style.display='block';clearTimeout(toast.t);toast.t=setTimeout(()=>e.style.display='none',3500)};
const hoyISO=()=>{const d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')};

// ---- plantilla de Tango ----
async function leerListas(bytes){
  const X=await XL();const wb=X.read(bytes,{type:'array'});
  const col=n=>{const ws=wb.Sheets[n];if(!ws)return [];return X.utils.sheet_to_json(ws,{header:1,raw:false,defval:''}).slice(1).map(r=>String(r[0]).trim()).filter(Boolean)};
  if(!wb.Sheets['Pedidos']||!wb.Sheets['Renglones'])throw new Error('Ese archivo no es la plantilla de Pedidos de Tango.');
  const talon=col('Af3e52916f40c4879a5beb6eff7224b');
  return {cli:col('CLIENTE_VOUCHER_CODIGO_CLIENTE'),art:col('STA11_COD_STA11'),dep:col('STA22_COD_STA22'),talon};
}
async function cargarPlantilla(){
  try{const s=await DB.doc('sistema/plantilla_pedidos').get();if(!ex(s))return null;const m=s.data();let t='';
    for(let i=0;i<m.parts;i++){const c=await DB.doc(`sistema/plantilla_pedidos_${m.gen}_${i}`).get();if(!ex(c))return null;t+=c.data().d}
    const bytes=unb64(t);return {meta:m,bytes,listas:await leerListas(bytes)}}catch(e){return null}
}
async function guardarPlantilla(file){
  const bytes=new Uint8Array(await file.arrayBuffer());const listas=await leerListas(bytes);
  const t=b64(bytes),gen=Date.now().toString(36),parts=Math.ceil(t.length/CH);
  for(let i=0;i<parts;i++)await DB.doc(`sistema/plantilla_pedidos_${gen}_${i}`).set({d:t.slice(i*CH,(i+1)*CH)});
  let old=null;try{const s=await DB.doc('sistema/plantilla_pedidos').get();if(ex(s))old=s.data()}catch(e){}
  const meta={gen,parts,fuente:file.name,cargado:new Date().toLocaleString('es-AR',{dateStyle:'short',timeStyle:'short'}),clientes:listas.cli.length,articulos:listas.art.length};
  await DB.doc('sistema/plantilla_pedidos').set(meta);
  if(old&&old.gen!==gen)for(let i=0;i<old.parts;i++){try{await DB.doc(`sistema/plantilla_pedidos_${old.gen}_${i}`).delete()}catch(e){}}
  TPL={meta,bytes,listas};armarListas();
}
// ---- lista de clientes con nombre (opcional) ----
async function guardarClientes(file){
  const X=await XL();const wb=X.read(await file.arrayBuffer(),{type:'array'});let best=null;
  wb.SheetNames.forEach(n=>{const a=X.utils.sheet_to_json(wb.Sheets[n],{header:1,raw:false,defval:''});
    for(let r=0;r<Math.min(20,a.length);r++){const h=(a[r]||[]).map(norm);const ic=h.findIndex(x=>/^cod/.test(x)&&!/postal|provin|vend|cond|zona|lista|categ|transp/.test(x));
      const inn=h.findIndex(x=>/razon|nombre|denomin/.test(x));if(ic>=0&&inn>=0){best={a,r,ic,inn};break}}});
  if(!best)throw new Error('No encontré las columnas de código y razón social del cliente.');
  const items=best.a.slice(best.r+1).map(r=>[String(r[best.ic]).trim(),String(r[best.inn]).trim()]).filter(x=>x[0]);
  await DB.doc('sistema/clientes').set({fuente:file.name,cargado:new Date().toLocaleDateString('es-AR'),items});
  CLI=items;armarListas();return items.length;
}
// ---- lista de artículos con descripción (opcional, se guarda en partes) ----
async function guardarArticulos(file){
  const X=await XL();const wb=X.read(await file.arrayBuffer(),{type:'array'});let best=null;
  wb.SheetNames.forEach(n=>{if(best)return;const a=X.utils.sheet_to_json(wb.Sheets[n],{header:1,raw:false,defval:''});
    for(let r=0;r<Math.min(20,a.length);r++){const h=(a[r]||[]).map(norm);
      let ic=h.findIndex(x=>x==='codigo'||x==='codigo de articulo');if(ic<0)ic=h.findIndex(x=>/^cod/.test(x)&&!/barra|sinon|famil|tipo|base|agrup|unidad|deposito|iva|alicuota|proveedor/.test(x));
      const id=h.findIndex(x=>/^descrip/.test(x)&&!/adic/.test(x)),ia=h.findIndex(x=>/adic/.test(x));
      if(ic>=0&&id>=0){best={a,r,ic,id,ia};break}}});
  if(!best)throw new Error('No encontré las columnas de código y descripción del artículo.');
  const items=best.a.slice(best.r+1).map(r=>[String(r[best.ic]).trim(),String(r[best.id]).trim(),best.ia>=0?String(r[best.ia]).trim():'']).filter(x=>x[0]);
  const gen=Date.now().toString(36),N=2500,parts=Math.ceil(items.length/N);
  for(let i=0;i<parts;i++)await DB.doc(`sistema/articulos_${gen}_${i}`).set({items:items.slice(i*N,(i+1)*N)});
  let old=null;try{const s=await DB.doc('sistema/articulos').get();if(ex(s))old=s.data()}catch(e){}
  await DB.doc('sistema/articulos').set({gen,parts,n:items.length,fuente:file.name,cargado:new Date().toLocaleDateString('es-AR')});
  if(old&&old.gen!==gen)for(let i=0;i<old.parts;i++){try{await DB.doc(`sistema/articulos_${old.gen}_${i}`).delete()}catch(e){}}
  ARTL=items;armarListas();return items.length;
}
async function cargarArticulos(){try{const s=await DB.doc('sistema/articulos').get();if(!ex(s))return;const m=s.data();let it=[];
  for(let i=0;i<m.parts;i++){const c=await DB.doc(`sistema/articulos_${m.gen}_${i}`).get();if(ex(c))it=it.concat(c.data().items||[])}ARTL=it}catch(e){}}
async function cargarClientes(){try{const s=await DB.doc('sistema/clientes').get();if(ex(s))CLI=s.data().items||[]}catch(e){}}

// ---- listas para elegir ----
let OPC_CLI=[],OPC_ART=[],MAPA_DESC={};
function armarListas(){
  const nom=new Map(CLI.map(x=>[x[0],x[1]]));
  const cods=TPL?TPL.listas.cli:CLI.map(x=>x[0]);
  OPC_CLI=cods.map(c=>({c,t:nom.get(c)?`${c} · ${nom.get(c)}`:c}));
  MAPA_DESC={};try{(window.COMEX_DB?.()?.lineas||[]).forEach(l=>l.items.forEach(it=>{if(it.c&&!MAPA_DESC[it.c])MAPA_DESC[it.c]=[it.d,it.a].filter(Boolean).join(' · ')}))}catch(e){}
  ARTL.forEach(x=>{const t=[x[1],x[2]].filter(Boolean).join(' · ');if(t)MAPA_DESC[x[0]]=t});
  const arts=TPL?TPL.listas.art:(ARTL.length?ARTL.map(x=>x[0]):Object.keys(MAPA_DESC));
  const AD=new Map(ARTL.map(x=>[x[0],x]));
  OPC_ART=arts.map(c=>{const x=AD.get(c);let d='',a='';if(x){d=x[1];a=x[2]}else if(MAPA_DESC[c]){[d,a]=MAPA_DESC[c].split(' · ')}
    return {c,d:d||'',a:a||'',t:[c,d,a].filter(Boolean).join(' · '),k:norm(c+' '+(d||'')+' '+(a||''))}});
  const dl=(id,arr)=>{const e=$(id);if(e)e.innerHTML=arr.map(o=>`<option value="${esc(o.t)}">`).join('')};
  dl('pcCliL',OPC_CLI);
}
const elegido=(arr,v)=>{v=String(v||'').trim();if(!v)return null;const o=arr.find(o=>o.t===v)||arr.find(o=>o.c===v)||arr.find(o=>norm(o.c)===norm(v.split(' · ')[0]));return o||null};

// ---- dictado ----
const NUMS={un:1,uno:1,una:1,dos:2,tres:3,cuatro:4,cinco:5,seis:6,siete:7,ocho:8,nueve:9,diez:10,once:11,doce:12,trece:13,catorce:14,quince:15,dieciseis:16,diecisiete:17,dieciocho:18,diecinueve:19,veinte:20,veinticinco:25,treinta:30,cuarenta:40,cincuenta:50,sesenta:60,setenta:70,ochenta:80,noventa:90,cien:100,ciento:100,doscientos:200,trescientos:300,quinientos:500,mil:1000};
const STOP=new Set('de del con el la los las un una unidades unidad u uds por ciento descuento y mas pedido quiero lleva llevar necesita necesito agrega agregar poneme pone ponele para al a que en cajas caja'.split(' '));
const isN=t=>/^\d+([.,]\d+)?$/.test(t);
function tokens(t){return norm(t).replace(/por\s*ciento/g,' % ').replace(/%/g,' % ').replace(/[^a-z0-9%.,\s]/g,' ').split(/\s+/).filter(Boolean).map(x=>NUMS[x]!=null&&x!=='un'&&x!=='una'?String(NUMS[x]):x).map(x=>x.replace(/[.,]$/,''))}
function scoreArt(w){const sc=[];if(!w.length)return sc;
  for(const o of OPC_ART){let m=0;for(const x of w)if(o.k.includes(x))m++;if(m)sc.push([m,o])}
  const best=Math.max(0,...sc.map(x=>x[0]));const need=Math.max(1,Math.ceil(w.length*0.6));
  return sc.filter(x=>x[0]>=need&&x[0]>=best-1).sort((a,b)=>b[0]-a[0]||a[1].k.length-b[1].k.length).slice(0,6).map(x=>x[1])}
function interpretar(texto){
  let t=' '+norm(texto)+' ',cli=null;
  const mc=t.match(/\bcliente\s+(.+?)(?=,|\.|\bproductos?\b|\blleva\b|\bquiere\b|\bpedido\b|\b\d|\b(?:un|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\b|$)/);
  if(mc){const w=tokens(mc[1]).filter(x=>!STOP.has(x));t=t.replace(mc[0],' , ');
    if(w.length){const nom=new Map(CLI.map(x=>[x[0],norm(x[1])]));let best=null,bs=0;
      for(const o of OPC_CLI){const k=norm(o.t)+' '+(nom.get(o.c)||'');let m=0;for(const x of w)if(k.includes(x))m++;if(m>bs||(m===bs&&best&&o.t.length<best.t.length&&m)){bs=m;best=o}}
      if(best&&bs>=Math.ceil(w.length*0.6))cli=best}}
  let bg=0;const mg=t.match(/(\d+|[a-z]+)\s*(%|por ciento)\s*(?:de descuento\s*)?(?:sobre|al|en)\s*(?:el\s*)?total/);
  if(mg){const v=isN(mg[1])?+mg[1]:NUMS[mg[1]];if(BONG.includes(v))bg=v;t=t.replace(mg[0],' , ')}
  const trozos=t.split(/,|;|\.\s|\by\s+(?=(?:\d|un|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|veinte|treinta|cincuenta|cien)\b)|\bmas\b|\bademas\b/).map(x=>x.trim()).filter(Boolean);
  const lineas=[];
  for(const tr of trozos){let w=tokens(tr);if(!w.length)continue;let q=null,b=0;
    for(let i=0;i<w.length;i++){if(w[i]==='%'&&i>0&&isN(w[i-1])){b=+w[i-1];w.splice(i-1,2);i-=2}}
    let i=w.findIndex((x,j)=>x==='por'&&w[j+1]==='ciento');if(i>0&&isN(w[i-1])){b=+w[i-1];w.splice(i-1,3)}
    i=w.findIndex((x,j)=>isN(x)&&/^(unidades|unidad|u|uds|cajas|caja|pares|par)$/.test(w[j+1]||''));if(i>=0){q=+w[i];w.splice(i,2)}
    if(q==null&&(isN(w[0])||w[0]==='un'||w[0]==='una')){q=isN(w[0])?+w[0]:1;w.shift()}
    w=w.filter(x=>!STOP.has(x)).map(x=>x.length>4&&/s$/.test(x)?x.replace(/(es|s)$/,''):x);if(!w.length)continue;
    if(!BON.includes(b))b=BON.reduce((a,c)=>Math.abs(c-b)<Math.abs(a-b)?c:a,0);
    const c=scoreArt(w);lineas.push({txt:tr,q:q||1,b,cands:c,sel:0})}
  return {cli,bg,lineas}
}
let DIC=null,REC=null;
function micDisponible(){return !!(window.SpeechRecognition||window.webkitSpeechRecognition)}
function escuchar(){const S=window.SpeechRecognition||window.webkitSpeechRecognition;if(!S){toast('Tu navegador no permite dictar acá. Usá Chrome o Edge, o Windows + H.');return}
  if(REC){REC.stop();return}
  REC=new S();REC.lang='es-AR';REC.continuous=true;REC.interimResults=true;const base=$('pcDic').value?$('pcDic').value+' ':'';let fin='';
  REC.onresult=e=>{let tmp='';for(let i=e.resultIndex;i<e.results.length;i++){const r=e.results[i];if(r.isFinal)fin+=r[0].transcript+' ';else tmp+=r[0].transcript}$('pcDic').value=base+fin+tmp};
  REC.onerror=e=>{toast(e.error==='not-allowed'?'Hay que permitir el micrófono en el navegador.':'No se pudo escuchar: '+e.error)};
  REC.onend=()=>{REC=null;const b=$('pcMic');if(b){b.textContent='🎤 Dictar';b.classList.remove('btn-main')}if($('pcDic').value.trim())armarDictado()};
  REC.start();const b=$('pcMic');b.textContent='⏹ Terminar de dictar';b.classList.add('btn-main')}
function armarDictado(){const tx=$('pcDic').value.trim();if(!tx)return;DIC=interpretar(tx);if(DIC.cli&&!cur.cliTxt)cur.cliTxt=DIC.cli.t;if(DIC.bg)cur.bg=DIC.bg;
  const d=$('pcDicTxt');if(d)cur.dicTxt=tx;render()}
function htmlDictado(){if(!DIC)return '';
  return `<div class="dic"><p style="margin:0 0 8px"><b>Esto entendí</b>${DIC.cli?` · cliente: <b>${esc(DIC.cli.t)}</b>`:' · <span class="dn">no reconocí el cliente, elegilo arriba</span>'}${DIC.bg?` · ${DIC.bg}% sobre el total`:''}</p>
   ${DIC.lineas.length?`<div class="scroll"><table class="stack"><thead><tr><th>Dijiste</th><th>Producto</th><th class="num">Cantidad</th><th>Descuento</th></tr></thead><tbody>${DIC.lineas.map((l,i)=>`<tr><td class="mute">${esc(l.txt)}</td><td>${l.cands.length?`<select data-dsel="${i}" style="max-width:34em;width:100%">${l.cands.map((o,j)=>`<option value="${j}"${j===l.sel?' selected':''}>${esc(o.t)}</option>`).join('')}<option value="-1"${l.sel<0?' selected':''}>— no agregar —</option></select>`:'<span class="dn">No lo encontré: buscalo a mano abajo</span>'}</td><td class="num"><input class="qty" type="number" min="1" step="1" data-dq="${i}" value="${l.q}"></td><td>${selB(BON,l.b,`data-db="${i}"`)}</td></tr>`).join('')}</tbody></table></div>`:'<p class="dn">No encontré productos en lo que dijiste.</p>'}
   <div class="acts"><button type="button" class="btn-main" id="pcDicOk"${DIC.lineas.some(l=>l.cands.length&&l.sel>=0)?'':' disabled'}>Agregar estos productos al pedido</button><button type="button" id="pcDicX">Descartar</button></div></div>`}

// ---- Excel para Tango ----
const colL=n=>{let s='';n++;while(n){const m=(n-1)%26;s=String.fromCharCode(65+m)+s;n=Math.floor((n-1)/26)}return s};
function fila(r,cells){return `<row r="${r}">`+cells.map(([i,v,tipo,st])=>{if(v===''||v==null)return '';const ref=colL(i)+r;
  return tipo==='n'?`<c r="${ref}"${st?` s="${st}"`:''}><v>${v}</v></c>`:`<c r="${ref}"${st?` s="${st}"`:''} t="inlineStr"><is><t>${xe(v)}</t></is></c>`}).join('')+'</row>'}
function serial(iso){const [y,m,d]=iso.split('-').map(Number);return Math.round((Date.UTC(y,m-1,d)-Date.UTC(1899,11,30))/864e5)}
async function generar(peds){
  const J=await ZIP();const z=await J.loadAsync(TPL.bytes);
  const wbx=await z.file('xl/workbook.xml').async('string'),rel=await z.file('xl/_rels/workbook.xml.rels').async('string');
  const ruta=n=>{const m=wbx.match(new RegExp(`<sheet[^>]*name="${n}"[^>]*r:id="(rId\\d+)"`));if(!m)throw new Error('Falta la hoja '+n);
    const t=rel.match(new RegExp(`Id="${m[1]}"[^>]*Target="([^"]+)"`))||rel.match(new RegExp(`Target="([^"]+)"[^>]*Id="${m[1]}"`));return 'xl/'+t[1].replace(/^\/?xl\//,'')};
  const talon=TPL.listas.talon[0]||'';const pr=[],rr=[];let n=2,m=2;
  peds.forEach((p,i)=>{const id=String(i+1);
    pr.push(fila(n++,[[0,id,'s'],[1,talon,/^\d+$/.test(talon)?'n':'s'],[3,serial(p.fecha||hoyISO()),'n',15],[4,p.cliente,'s']]));
    p.renglones.forEach((x,j)=>{const b=bonTot(x.b,p.bg);rr.push(fila(m++,[[0,id,'s'],[1,j+1,'n'],[2,x.c,'s'],[4,x.q,'n'],[5,x.q,'n'],[6,x.q,'n'],[8,b>0?b:'','n']]))});
  });
  for(const [hoja,rows,last] of [['Pedidos',pr,n-1],['Renglones',rr,m-1]]){
    const f=ruta(hoja);let x=await z.file(f).async('string');
    x=x.replace('</sheetData>',rows.join('')+'</sheetData>').replace(/<dimension ref="[^"]*"\/>/,`<dimension ref="A1:N${last}"/>`);z.file(f,x);
  }
  return z.generateAsync({type:'uint8array',compression:'DEFLATE'});
}

// ---- pantalla ----
function render(){
  const box=$('v-pedido');if(!box)return;
  if(!iniciado){iniciado=true;box.innerHTML='<div class="cons"><p class="mute">Cargando…</p></div>';iniciar();return}
  if(!listo)return;
  if(!DB){box.innerHTML='<div class="cons"><h2>Pedidos</h2><p>No se pudo conectar con la base de la app. Recargá la página.</p></div>';return}
  const pend=PED.filter(p=>p.estado!=='pasado'),hist=PED.filter(p=>p.estado==='pasado').slice(0,20);
  box.innerHTML=`
  ${TPL?'':`<div class="msg"><b>Falta la plantilla de Tango.</b> En Tango: Ventas › Pedidos › Pedidos, elegí un perfil, después <b>Apertura › Excel › Exportar</b>, "Sin datos", "Utilizar lista desplegable", dejá los campos como vienen y exportá. Ese archivo cargalo acá con el botón de abajo (una sola vez; repetilo cuando haya clientes o artículos nuevos).</div>`}
  <div class="cons"><div class="grp" style="margin-top:0"><h2>Nuevo pedido</h2><span class="mute">Elegí el cliente y los productos. El precio lo pone Tango con la lista del cliente.</span></div>
   <div class="dicbox"><div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center"><button type="button" id="pcMic">🎤 Dictar</button><span class="mute" style="font-size:13px">Ej.: "cliente Kinen Sergio, diez andadores 965 bordó con 5 por ciento, cuatro guantes estériles 7 y medio, 10 por ciento sobre el total"</span></div>
    <textarea id="pcDic" rows="2" placeholder="Lo que dictes aparece acá (también podés escribirlo o pegarlo)">${esc(cur.dicTxt||'')}</textarea>
    <div class="acts" style="margin-top:6px"><button type="button" id="pcDicGo">Armar renglones</button></div>${htmlDictado()}</div>
   <div class="fin-grid">
    <label class="fin-f" style="grid-column:span 2"><span>Cliente (escribí código o nombre)</span><input id="pcCli" list="pcCliL" autocomplete="off" value="${esc(cur.cliTxt)}"></label>
    <label class="fin-f"><span>Fecha</span><input id="pcFecha" type="date" value="${esc(cur.fecha)}"></label>
   </div><datalist id="pcCliL"></datalist>
   <div class="fin-grid" style="align-items:end">
    <label class="fin-f" style="grid-column:span 2"><span>Producto (código o descripción)${ARTL.length?'':' — <b class="dn">cargá la lista de artículos para buscar por descripción</b>'}</span><div class="pc-wrap"><input id="pcArt" autocomplete="off" placeholder="Ej.: sonda 12, andador 965 bordo" aria-autocomplete="list" aria-controls="pcArtR"><div id="pcArtR" class="pc-res" role="listbox" hidden></div></div></label>
    <label class="fin-f"><span>Cantidad</span><input id="pcCant" type="number" min="1" step="1" inputmode="numeric" value="1"></label>
    <label class="fin-f"><span>Descuento del renglón</span>${selB(BON,0,'id="pcBon"')}</label>
    <button type="button" id="pcAdd" style="align-self:end">Agregar producto</button>
   </div>
   ${cur.renglones.length?`<div class="scroll" style="margin-top:10px"><table class="stack"><thead><tr><th>#</th><th>Código</th><th>Producto</th><th class="num">Cantidad</th><th>Descuento</th><th></th></tr></thead><tbody>${cur.renglones.map((x,i)=>`<tr><td>${i+1}</td><td>${esc(x.c)}</td><td>${esc(x.d||'')}</td><td class="num"><input class="qty" type="number" min="1" step="1" data-q="${i}" value="${x.q}" aria-label="Cantidad"></td><td>${selB(BON,x.b||0,`data-b="${i}" aria-label="Descuento del renglón"`)}</td><td><button type="button" class="linkb" data-qx="${i}">Quitar</button></td></tr>`).join('')}</tbody></table></div>`:'<p class="mute" style="margin:10px 0 0">Todavía no agregaste productos.</p>'}
   ${cur.renglones.length?`<div class="chips" style="margin-top:10px"><label class="fin-chk">Descuento sobre el total del pedido ${selB(BONG,cur.bg||0,'id="pcBonG"')}</label>${cur.bg?`<span class="mute" style="font-size:13px;align-self:center">Tango lo recibe sumado al descuento de cada renglón (ej.: 10% del renglón + ${cur.bg}% del total = ${bonTot(10,cur.bg)}%).</span>`:''}</div>`:''}
   <p id="pcMsg" role="status" style="font-weight:500"></p>
   <div class="acts"><button type="button" class="btn-main" id="pcSave">${cur.id?'Guardar cambios':'Guardar pedido'}</button>${cur.id||cur.renglones.length||cur.cliTxt?'<button type="button" id="pcNew">Empezar otro</button>':''}</div></div>
  <div class="cons"><div class="grp" style="margin-top:0"><h2>Pendientes de pasar a Tango</h2><span class="mute">${pend.length} pedido${pend.length===1?'':'s'}</span></div>
   ${pend.length?`<div class="scroll"><table class="stack"><thead><tr><th></th><th>Fecha</th><th>Cliente</th><th class="num">Productos</th><th class="num">Unidades</th><th>Cargó</th><th></th></tr></thead><tbody>${pend.map(p=>`<tr><td><input type="checkbox" data-sel="${esc(p.id)}" checked aria-label="Incluir"></td><td>${esc(p.fecha.split('-').reverse().join('/'))}</td><td>${esc(p.cliTxt||p.cliente)}</td><td class="num">${p.renglones.length}</td><td class="num">${p.renglones.reduce((a,x)=>a+x.q,0)}${p.bg?`<small>${p.bg}% s/total</small>`:''}</td><td>${esc(p.por||'')}</td><td style="white-space:nowrap"><button type="button" data-ed="${esc(p.id)}">Editar</button> <button type="button" class="linkb" data-del="${esc(p.id)}">Borrar</button></td></tr>`).join('')}</tbody></table></div>
   <div class="acts"><button type="button" class="btn-main" id="pcXls"${TPL?'':' disabled'}>Descargar Excel para Tango</button><button type="button" id="pcOk">Ya los importé en Tango</button></div>
   <p class="mute" style="font-size:13px;margin:8px 0 0">En Tango: Ventas › Pedidos › Pedidos › <b>Apertura › Excel › Importar</b> y elegí el archivo descargado. Después tocá "Ya los importé en Tango" para sacarlos de esta lista.</p>`:'<div class="empty">Todavía no hay pedidos guardados. Cuando guardes uno, aparece acá con el botón para descargar el Excel para Tango.</div><div class="acts"><button type="button" class="btn-main" disabled>Descargar Excel para Tango</button></div>'}</div>
  ${hist.length?`<details class="cons"><summary class="linkb">Últimos pasados a Tango</summary><div class="scroll" style="margin-top:8px"><table class="stack"><thead><tr><th>Fecha</th><th>Cliente</th><th class="num">Productos</th><th>Pasado</th></tr></thead><tbody>${hist.map(p=>`<tr><td>${esc(p.fecha.split('-').reverse().join('/'))}</td><td>${esc(p.cliTxt||p.cliente)}</td><td class="num">${p.renglones.length}</td><td>${esc(p.pasado||'')}</td></tr>`).join('')}</tbody></table></div></details>`:''}
  <div class="cons"><h2 style="font-size:18px">Datos de Tango</h2>
   <p style="margin:6px 0">Plantilla de pedidos: ${TPL?`<b>${esc(TPL.meta.fuente)}</b> <span class="mute">· ${esc(TPL.meta.cargado)} · ${TPL.listas.cli.length} clientes · ${TPL.listas.art.length} artículos</span>`:'<span class="dn">sin cargar</span>'}</p>
   <p style="margin:6px 0">Nombres de clientes: ${CLI.length?`<b>${CLI.length}</b> <span class="mute">cargados</span>`:'<span class="mute">sin cargar (se ven solo los códigos). En Tango: Ventas › Archivo › Clientes › Apertura › Excel › Exportar "Con datos", con Código y Razón social.</span>'}</p>
   <p style="margin:6px 0">Descripciones de artículos: ${ARTL.length?`<b>${ARTL.length}</b> <span class="mute">cargadas</span>`:'<span class="mute">sin cargar (de muchos productos se ve solo el código). En Tango: Stock › Archivo › Artículos › Apertura › Excel › Exportar "Con datos", "Habilitados", con Código, Descripción y Descripción adicional.</span>'}</p>
   <div class="acts"><button type="button" id="pcTplB">${TPL?'Actualizar':'Cargar'} plantilla de Tango</button><button type="button" id="pcCliB">${CLI.length?'Actualizar':'Cargar'} lista de clientes</button><button type="button" id="pcArtB"${ARTL.length?'':' class="btn-main"'}>${ARTL.length?'Actualizar':'Cargar'} lista de artículos</button></div>
   <input type="file" id="pcTplF" accept=".xlsx" hidden><input type="file" id="pcCliF" accept=".xlsx,.xls" hidden><input type="file" id="pcArtF" accept=".xlsx,.xls" hidden>
   <p class="mute" style="font-size:13px;margin:8px 0 0">Solo el perfil Gestión puede actualizar estos datos.</p></div>`;
  armarListas();
}
const nuevo=()=>({id:null,cliente:'',cliTxt:'',fecha:hoyISO(),bg:0,renglones:[],dicTxt:''});
const msg=t=>{const m=$('pcMsg');if(m)m.textContent=t||''};
async function iniciar(){
  cur=nuevo();
  try{DB=await window.claude?.use?.('db')}catch(e){DB=null}
  if(DB){TPL=await cargarPlantilla();await cargarClientes();await cargarArticulos();
    try{unsub=DB.collection('pedidos').onSnapshot(s=>{PED=s.docs.map(d=>Object.assign({id:d.id},JSON.parse(JSON.stringify(d.data())))).sort((a,b)=>String(b.creado).localeCompare(String(a.creado)));
      const a=document.activeElement;if(a&&/^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)&&a.closest&&a.closest('#v-pedido')&&a.value)return;render()},()=>{})}catch(e){}}
  listo=true;render();
}
let quien='';(async()=>{try{const u=await window.claude?.use?.('user');if(u&&u.name)quien=await u.name()}catch(e){}})();
let PICK=null,HITS=[],HI=0;
function buscar(q){const w=norm(q).split(/\s+/).filter(Boolean).map(x=>x.length>4&&/s$/.test(x)?x.replace(/(es|s)$/,''):x);if(!w.length)return [];const out=[];
  for(const o of OPC_ART){if(w.every(x=>o.k.includes(x))){out.push(o);if(out.length>=60)break}}return out}
function mostrar(){const r=$('pcArtR');if(!r)return;if(!HITS.length){r.hidden=true;return}
  r.innerHTML=`<table><thead><tr><th>Código</th><th>Descripción</th><th>Descripción adicional</th></tr></thead><tbody>${HITS.map((o,i)=>`<tr data-pick="${i}"${i===HI?' class="on"':''} role="option"><td><b>${esc(o.c)}</b></td><td>${esc(o.d)}</td><td>${esc(o.a)}</td></tr>`).join('')}</tbody></table>${HITS.length>=60?'<p class="mute" style="margin:6px 8px;font-size:13px">Hay más resultados: escribí otra palabra para achicar la lista.</p>':''}`;r.hidden=false;
  const on=r.querySelector('tr.on');if(on)on.scrollIntoView({block:'nearest'})}
function elegirArt(o){PICK=o;const i=$('pcArt');if(i)i.value=o.t;const r=$('pcArtR');if(r)r.hidden=true;const c=$('pcCant');if(c){c.focus();c.select()}}
document.addEventListener('input',ev=>{const t=ev.target;if(t.id==='pcArt'){PICK=null;HITS=buscar(t.value);HI=0;mostrar();return}});
document.addEventListener('mousedown',ev=>{const tr=ev.target.closest&&ev.target.closest('#pcArtR tr[data-pick]');if(tr){ev.preventDefault();elegirArt(HITS[+tr.dataset.pick])}else if(!ev.target.closest||!ev.target.closest('.pc-wrap')){const r=$('pcArtR');if(r)r.hidden=true}});
document.addEventListener('keydown',ev=>{if(ev.target.id!=='pcArt'||!HITS.length||$('pcArtR').hidden)return;
  if(ev.key==='ArrowDown'){ev.preventDefault();HI=Math.min(HITS.length-1,HI+1);mostrar()}else if(ev.key==='ArrowUp'){ev.preventDefault();HI=Math.max(0,HI-1);mostrar()}
  else if(ev.key==='Enter'){ev.preventDefault();ev.stopImmediatePropagation();elegirArt(HITS[HI])}else if(ev.key==='Escape'){$('pcArtR').hidden=true}},true);
document.addEventListener('input',ev=>{const t=ev.target;if(!t.closest||!t.closest('#v-pedido'))return;
  if(t.id==='pcCli'){cur.cliTxt=t.value}if(t.id==='pcFecha')cur.fecha=t.value;
  if(t.dataset.q!=null){cur.renglones[+t.dataset.q].q=Math.max(1,Math.round(+t.value||1))}
  if(t.id==='pcDic')cur.dicTxt=t.value;if(DIC&&t.dataset.dq!=null)DIC.lineas[+t.dataset.dq].q=Math.max(1,Math.round(+t.value||1))});
document.addEventListener('keydown',ev=>{if(ev.key==='Enter'&&(ev.target.id==='pcArt'||ev.target.id==='pcCant')){ev.preventDefault();$('pcAdd').click()}});
document.addEventListener('change',async ev=>{const t=ev.target;if(!t.closest||!t.closest('#v-pedido'))return;
  if(t.dataset.b!=null){cur.renglones[+t.dataset.b].b=+t.value;return}
  if(DIC&&t.dataset.dsel!=null){DIC.lineas[+t.dataset.dsel].sel=+t.value;return}if(DIC&&t.dataset.db!=null){DIC.lineas[+t.dataset.db].b=+t.value;return}
  if(t.id==='pcBonG'){cur.bg=+t.value;render();return}
  if(t.id==='pcTplF'){const f=t.files[0];t.value='';if(!f)return;toast('Leyendo la plantilla…');try{await guardarPlantilla(f);toast('Plantilla de Tango cargada');render()}catch(e){toast(e&&e.message&&!/not_writer|invalid_argument/.test(e.message)?e.message:'No se pudo guardar (solo el perfil Gestión puede actualizarla)')}}
  if(t.id==='pcArtF'){const f=t.files[0];t.value='';if(!f)return;toast('Leyendo los artículos…');try{const n=await guardarArticulos(f);toast(`Listo: ${n} artículos con descripción`);render()}catch(e){toast(e&&e.message&&!/not_writer|invalid_argument/.test(e.message)?e.message:'No se pudo guardar (solo el perfil Gestión puede actualizarla)')}}
  if(t.id==='pcCliF'){const f=t.files[0];t.value='';if(!f)return;try{const n=await guardarClientes(f);toast(`Listo: ${n} clientes cargados`);render()}catch(e){toast(e&&e.message&&!/not_writer|invalid_argument/.test(e.message)?e.message:'No se pudo guardar (solo el perfil Gestión puede actualizarla)')}}});
document.addEventListener('click',async ev=>{const t=ev.target;if(!t.closest||!t.closest('#v-pedido'))return;
  if(t.id==='pcTplB')$('pcTplF').click();if(t.id==='pcArtB')$('pcArtF').click();if(t.id==='pcCliB')$('pcCliF').click();
  if(t.id==='pcAdd'){const o=PICK||elegido(OPC_ART,$('pcArt').value);if(!o){msg('Elegí un producto de la lista (escribí parte del código o la descripción).');return}
    const q=Math.max(1,Math.round(+$('pcCant').value||1)),b=+$('pcBon').value||0;const ya=cur.renglones.find(x=>x.c===o.c&&(x.b||0)===b);if(ya)ya.q+=q;else cur.renglones.push({c:o.c,d:[o.d,o.a].filter(Boolean).join(' · ')||MAPA_DESC[o.c]||'',q,b});PICK=null;render();setTimeout(()=>$('pcArt')&&$('pcArt').focus(),30)}
  if(t.dataset.qx!=null){cur.renglones.splice(+t.dataset.qx,1);render()}
  if(t.id==='pcMic')escuchar();
  if(t.id==='pcDicGo')armarDictado();
  if(t.id==='pcDicX'){DIC=null;cur.dicTxt='';render()}
  if(t.id==='pcDicOk'&&DIC){DIC.lineas.forEach(l=>{if(!l.cands.length||l.sel<0)return;const o=l.cands[l.sel];const ya=cur.renglones.find(x=>x.c===o.c&&(x.b||0)===l.b);
      if(ya)ya.q+=l.q;else cur.renglones.push({c:o.c,d:[o.d,o.a].filter(Boolean).join(' · '),q:l.q,b:l.b})});DIC=null;cur.dicTxt='';render();toast('Productos agregados al pedido')}
  if(t.id==='pcNew'){cur=nuevo();DIC=null;render()}
  if(t.id==='pcSave'){const pa=PICK||($('pcArt')&&$('pcArt').value.trim()?elegido(OPC_ART,$('pcArt').value):null);
    if(pa){const q=Math.max(1,Math.round(+$('pcCant').value||1)),b=+$('pcBon').value||0;const ya=cur.renglones.find(x=>x.c===pa.c&&(x.b||0)===b);if(ya)ya.q+=q;else cur.renglones.push({c:pa.c,d:[pa.d,pa.a].filter(Boolean).join(' · ')||MAPA_DESC[pa.c]||'',q,b});PICK=null}
    const o=elegido(OPC_CLI,cur.cliTxt);if(!o){msg('Elegí un cliente de la lista.');return}if(!cur.renglones.length){msg('Agregá al menos un producto.');return}
    const id=cur.id||('p'+Date.now().toString(36)+Math.random().toString(36).slice(2,6));const prev=PED.find(p=>p.id===id);
    const doc={cliente:o.c,cliTxt:o.t,fecha:cur.fecha||hoyISO(),bg:+cur.bg||0,renglones:cur.renglones.map(x=>({c:x.c,d:x.d||'',q:x.q,b:+x.b||0})),estado:'pendiente',por:(prev&&prev.por)||quien||'',creado:(prev&&prev.creado)||new Date().toISOString()};
    t.disabled=true;try{await DB.doc('pedidos/'+id).set(doc);cur=nuevo();DIC=null;toast('Pedido guardado');render()}catch(e){t.disabled=false;msg('No se pudo guardar el pedido. Probá de nuevo.')}}
  if(t.dataset.ed){const p=PED.find(x=>x.id===t.dataset.ed);if(p){cur={id:p.id,cliente:p.cliente,cliTxt:p.cliTxt||p.cliente,fecha:p.fecha,bg:p.bg||0,renglones:p.renglones.map(x=>({...x}))};render();window.scrollTo({top:$('v-pedido').offsetTop-80,behavior:'smooth'})}}
  if(t.dataset.del){if(t.dataset.ok!=='1'){t.dataset.ok='1';t.textContent='¿Borrar? Tocá de nuevo';return}try{await DB.doc('pedidos/'+t.dataset.del).delete();toast('Pedido borrado')}catch(e){toast('No se pudo borrar')}}
  const sel=()=>[...document.querySelectorAll('#v-pedido [data-sel]')].filter(c=>c.checked).map(c=>PED.find(p=>p.id===c.dataset.sel)).filter(Boolean);
  if(t.id==='pcXls'){const ps=sel();if(!ps.length){toast('Marcá al menos un pedido');return}t.disabled=true;
    try{const data=await generar(ps);const dl=await window.claude?.use?.('downloads');const d=new Date();
      const fn=`Pedidos para Tango ${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')} ${String(d.getHours()).padStart(2,'0')}${String(d.getMinutes()).padStart(2,'0')}.xlsx`;
      if(!dl){toast('La descarga no está disponible en esta vista');return}
      await dl.save({filename:fn,data,mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});toast(`Excel listo con ${ps.length} pedido${ps.length===1?'':'s'}`)}
    catch(e){toast(e&&e.code==='declined'?'Descarga cancelada':'No se pudo armar el Excel: '+(e&&e.message||''))}finally{t.disabled=false}}
  if(t.id==='pcOk'){const ps=sel();if(!ps.length){toast('Marcá los pedidos que ya importaste');return}if(t.dataset.ok!=='1'){t.dataset.ok='1';t.textContent=`¿Marcar ${ps.length} como pasados? Tocá de nuevo`;return}
    const h=new Date().toLocaleString('es-AR',{dateStyle:'short',timeStyle:'short'});
    for(const p of ps){const {id,...d}=p;try{await DB.doc('pedidos/'+id).set(Object.assign(d,{estado:'pasado',pasado:h}))}catch(e){}}toast('Marcados como pasados a Tango')}
});
(()=>{const st=document.createElement('style');st.textContent=`.pc-wrap{position:relative}.pc-res{position:absolute;left:0;top:calc(100% + 4px);z-index:30;width:min(1100px,92vw);max-height:60vh;overflow:auto;background:var(--panel);border:1px solid var(--line);border-radius:10px;box-shadow:0 12px 30px #0003}
.dicbox{background:var(--bg);border:1px dashed var(--line);border-radius:10px;padding:12px;margin:0 0 14px}.dicbox textarea{width:100%;margin-top:8px;font:inherit;font-size:15px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:var(--panel);color:var(--ink)}.dic{margin-top:10px;background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:10px}
.pc-res table{width:100%;font-size:15px}.pc-res th{position:sticky;top:0;background:var(--bg);color:var(--ink)}.pc-res td{padding:9px 10px;cursor:pointer;vertical-align:top}.pc-res tr:hover td,.pc-res tr.on td{background:light-dark(#e6effa,#22385c)}
@media(max-width:600px){.pc-res{width:92vw}}`;document.head.appendChild(st)})();
window.PEDIDO={render};
})();
