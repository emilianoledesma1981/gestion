/* Genera el presupuesto PDF con el diseño de División Mobility (plantilla BASE DE COTIZACION).
   Uso: window.presupuestoPDF(datos) -> jsPDF doc.
   datos = {num, fecha, validez, formaPago, plazo, confeccionado, modelo, moneda:'ARS'|'USD',
            cliente:{nombre,empresa,dir,loc,prov,cuit,tel,email},
            lineas:[{cant,cod,desc,precio,dto}], iva:{'21':monto,'10.5':monto}, total} */
(function(){
  const GRIS=[127,128,127], AZUL=[155,194,230], F1=[231,230,230], F2=[216,217,216], ROJO=[220,30,30];
  const nf=(v,dec)=>Number(v||0).toLocaleString('es-AR',{minimumFractionDigits:dec,maximumFractionDigits:dec});
  window.presupuestoPDF=function(d){
    const {jsPDF}=window.jspdf;
    const doc=new jsPDF({unit:'mm',format:'a4'});
    const X0=22,X1=188,W=X1-X0;
    const money=v=>d.moneda==='USD'?'USD '+nf(v,2):'$ '+nf(v,0);
    const cur=d.moneda==='USD'?'U$D':'$';
    const marco=first=>{doc.setFillColor(...GRIS);doc.rect(X0-5,14,W+10,274,'F');doc.setFillColor(255,255,255);doc.rect(X0,first?20.6:18,W,first?264.4:267,'F')};
    const txt=(s,x,y,o={})=>{doc.setFont('helvetica',o.b?'bold':'normal');doc.setFontSize(o.s||8);doc.setTextColor(...(o.c||[0,0,0]));doc.text(String(s??''),x,y,{align:o.a||'left',maxWidth:o.w})};
    /* ---------- página 1: encabezado ---------- */
    marco(true);
    // barra de título
    txt('PRESUPUESTO N°',X0+70,19.2,{b:true,s:12,c:[255,255,255],a:'center'});
    doc.setDrawColor(0);doc.setFillColor(...GRIS);doc.rect(X0+110,14.6,48,5.6,'FD');
    txt(d.num||'',X0+134,19,{b:true,s:12,c:[255,255,255],a:'center'});
    // logo
    let y=21.5;doc.setDrawColor(0);doc.setLineWidth(0.25);doc.rect(X0,y,72,26);
    if(window.LOGO_DM){try{doc.addImage(window.LOGO_DM,'PNG',X0+5,y+5.5,62,18.7)}catch(e){}}
    // datos del cliente
    const c=d.cliente||{},cx=X0+72,cw=W-72,rh=3.7;
    const filas=[['Nombre:',c.nombre],['Empresa:',c.empresa],['Dirección:',c.dir],['Localidad:',c.loc,'Provincia:',c.prov],['CUIT:',c.cuit,'Teléfono:',c.tel],['Email:',c.email],['Confeccionado por:',d.confeccionado]];
    filas.forEach((f,i)=>{const yy=y+i*rh;doc.setFillColor(...(i%2?F2:F1));doc.rect(cx,yy,cw,rh,'F');
      txt(f[0],cx+1,yy+2.8,{s:7});txt(f[1]||'',cx+(f[0].length>12?24:15),yy+2.8,{s:7,w:f[2]?40:cw-26});
      if(f[2]){txt(f[2],cx+55,yy+2.8,{s:7});txt(f[3]||'',cx+68,yy+2.8,{s:7,w:cw-69})}});
    // empresa y condiciones
    y=50;
    const emp=['EMILIANO RUBEN LEDESMA - CUIT: 20-28911132-9','Moctezuma 1043- Capital Federal,Bs.As.  (B1407IQN)','Tel: (011) 5371-0292','divisionmobility@rnledesma.com.ar'];
    emp.forEach((s,i)=>txt(s,X0+36,y+2+i*3.6,{s:i===3?6:6.5,a:'center'}));
    const cond=[['Fecha del Presupuesto:',d.fecha],['Validez del Presupuesto:',d.validez],['Forma de Pago:',d.formaPago]];
    cond.forEach((r,i)=>{txt(r[0],X0+112,y+2+i*3.8,{b:true,s:7,a:'right'});txt(r[1]||'',X0+140,y+2+i*3.8,{s:i===2?5.5:7,a:'center',w:46})});
    // banda azul con el modelo
    y=64;doc.setFillColor(...AZUL);doc.rect(X0,y,W,6,'F');txt((d.modelo||'').toUpperCase(),X0+W/2,y+4.5,{b:true,s:12,a:'center'});
    /* ---------- tabla ---------- */
    const cols=[{t:'CANT.',w:9,a:'center'},{t:'CODIGO',w:18,a:'center'},{t:'DESCRIPCION',w:62,a:'left'},{t:'PRECIO  UNITARIO',w:22,a:'right'},{t:'%  DTO.',w:15,a:'center'},{t:'PRECIO     C/DTO.',w:W-126,a:'right'}];
    const head=yy=>{doc.setDrawColor(0);doc.setLineWidth(0.25);let x=X0;doc.rect(X0,yy,W,7);cols.forEach(cl=>{doc.line(x,yy,x,yy+7);txt(cl.t,x+cl.w/2,yy+4.6,{b:true,s:cl.t.length>12?5.8:6.8,a:'center'});x+=cl.w});return yy+7};
    y=head(72);
    const lineas=(d.lineas||[]).slice();while(lineas.length<8)lineas.push(null);
    lineas.forEach(l=>{
      doc.setFont('helvetica','normal');doc.setFontSize(7);
      const dl=l?doc.splitTextToSize(String(l.desc||''),cols[2].w-2):[''];const h=Math.max(5.6,dl.length*3+2.6);
      if(y+h>262){doc.addPage();marco(false);y=head(20)}
      let x=X0;doc.rect(X0,y,W,h);
      const vals=l?[String(l.cant),l.cod||'',null,money(l.precio),l.dto?nf(l.dto,0)+'%':'',money((l.precio||0)*(1-(l.dto||0)/100))]:['','','','','',''];
      cols.forEach((cl,i)=>{doc.line(x,y,x,y+h);
        if(i===2){dl.forEach((s,j)=>txt(s,x+1,y+3.8+j*3,{s:7}))}
        else{const tx=cl.a==='right'?x+cl.w-1.5:cl.a==='center'?x+cl.w/2:x+1;txt(vals[i],tx,y+3.8,{s:7,a:cl.a})}x+=cl.w});
      y+=h});
    // pie de tabla
    txt('MODELO:',X0+12,y+3.5,{b:true,s:7,a:'center'});txt(d.modelo||'',X0+60,y+3.5,{s:7,a:'center'});
    doc.rect(X0+126,y,W-126,4.5);txt(cur,X0+133,y+3.4,{b:true,s:7,a:'center'});
    y+=7;
    const nota='*Todos los productos deben ser entregados bajo la supervision de un responsable establecido por la empresa RNLedesma, el cual puede tener un gasto adicional en caso de ser fuera del establecimiento de la misma.';
    doc.setFontSize(6.6);const nl=doc.splitTextToSize(nota,W-2);
    if(y+60>285){doc.addPage();marco(false);y=24}
    nl.forEach((s,i)=>txt(s,X0+1,y+i*3,{s:6.6,c:ROJO}));y+=nl.length*3+3;
    /* ---------- condiciones y totales ---------- */
    txt('Plazo de Entrega:',X0+15,y,{b:true,s:7,a:'center'});
    doc.setFontSize(7);const pl=doc.splitTextToSize(d.plazo||'',60);pl.forEach((s,i)=>txt(s,X0+31,y+i*3.2,{s:7}));
    const ivas=Object.entries(d.iva||{}).filter(([,v])=>v);if(!ivas.length)ivas.push(['21',0]);
    ivas.forEach(([r,v],i)=>{const yy=y-3.2+i*4.6;doc.rect(X0+96,yy,W-96,4.2);txt('IVA',X0+106,yy+3,{b:true,s:7,a:'center'});txt(String(r).replace('.',',')+'%',X0+125,yy+3,{b:true,s:7,a:'center'});txt(money(v),X0+148,yy+3,{s:7,a:'center'})});
    y+=Math.max(pl.length*3.2,ivas.length*4.6)+2;
    txt('Compra de producto:',X0+13,y,{b:true,s:7,a:'center'});
    txt('Para realizar la compra de un producto, se debe enviar el presupuesto firmado por',X0+88,y,{s:7,a:'center'});
    txt('el responsable junto con el comprobante de pago.',X0+88,y+3.2,{s:7,a:'center'});
    y+=9;
    doc.setFontSize(7);const n2=doc.splitTextToSize('*El plazo de entrega es estimado; podrá ser sujeto a cambio debido a modificaciones en fletes internacionales y cambios en las regulaciones de importación para equipamiento médico.',W-12);
    n2.forEach((s,i)=>txt(s,X0+W/2,y+i*3.3,{b:true,s:7,a:'center'}));y+=n2.length*3.3+3;
    doc.setDrawColor(0);doc.rect(X0+50,y,W-50,5.5);txt('TOTAL PRESUPUESTO',X0+82,y+4,{b:true,s:9,a:'center'});txt(cur,X0+128,y+4,{b:true,s:9,a:'center'});txt(money(d.total),X0+152,y+4,{b:true,s:9,a:'center'});
    y+=5.5;doc.setFillColor(...AZUL);doc.rect(X0,y,W,6.5,'F');txt('www.rnledesma.com.ar',X0+W/2,y+4.8,{s:12,a:'center'});
    return doc;
  };
})();
