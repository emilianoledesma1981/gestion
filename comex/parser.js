// Parser compartido: convierte el libro "Cuadro" (una solapa por línea) en datos para Cuadro Comex.
// Se usa igual en Node (para los datos iniciales) y en el navegador (al cargar un Excel nuevo).
(function (root) {
  function num(v) {
    if (typeof v === 'number' && isFinite(v)) return v;
    if (typeof v === 'string' && /^\s*-?\d+([.,]\d+)?\s*$/.test(v)) return parseFloat(v.replace(',', '.'));
    return null;
  }
  function txt(v) { return v == null ? '' : String(v).trim(); }
  function isYear(v) { const n = num(v); return n != null && n >= 2000 && n <= 2100 && Math.floor(n) === n; }

  function parseSheet(XLSX, ws, name) {
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null });
    // fila de encabezado: la que tiene "Cód. Artículo" en la columna A
    let h = rows.findIndex(r => r && /c[oó]d/i.test(txt(r[0])) && /art/i.test(txt(r[0])));
    if (h < 0) return null;
    const head = rows[h];
    const col = re => head.findIndex(v => re.test(txt(v)));
    const cStock = col(/^stock/i), cComp = col(/^(comp|cant)/i), cTot = col(/^total/i);
    if (cStock < 0 || cTot < 0) return null;
    // columnas de años: encabezado numérico de año después de TOTAL;
    // una columna sin encabezado entre años (ej. CIRUGIA) se suma al año anterior.
    const yearOf = {}; let cur = null, years = [];
    for (let c = cTot + 1; c < head.length; c++) {
      const v = head[c];
      if (isYear(v)) { cur = num(v); if (!years.includes(cur)) years.push(cur); yearOf[c] = cur; }
      else if (v == null || txt(v) === '') { if (cur != null) yearOf[c] = cur; }
      else break; // fin del bloque de años (fecha de control, BRIAN, etc.)
    }
    // las columnas sin encabezado al final del bloque solo cuentan si siguen a un año dentro del bloque
    // (las fórmulas de proyección traen valores calculados, por eso se toma solo hasta la última columna con año + sus anexas)
    const lastYearCol = Math.max(...Object.keys(yearOf).filter(c => isYear(head[c])).map(Number));
    // anexa: solo columnas en blanco inmediatamente después de un año que aparezcan ANTES del siguiente año
    const valid = {};
    Object.keys(yearOf).map(Number).forEach(c => {
      if (isYear(head[c])) valid[c] = yearOf[c];
      else if (c < lastYearCol) valid[c] = yearOf[c];
    });
    // pedidos en camino: columnas entre comprometido y TOTAL
    const pedCols = [];
    for (let c = Math.max(cStock, cComp) + 1; c < cTot; c++) pedCols.push(c);
    const pedNames = pedCols.map(c => txt(head[c]) || txt(rows[h + 1] && rows[h + 1][c]) || ('Pedido ' + (c - pedCols[0] + 1)));
    const items = [];
    for (let i = h + 1; i < rows.length; i++) {
      const r = rows[i] || [];
      const code = txt(r[0]), desc = txt(r[1]), adic = txt(r[2]);
      if (!code && !desc) continue; // filas de totales o notas
      const sales = {};
      years.forEach(y => sales[y] = null);
      Object.keys(valid).forEach(c => {
        const n = num(r[c]); if (n != null) sales[valid[c]] = (sales[valid[c]] || 0) + n;
      });
      const ped = pedCols.map(c => num(r[c]) || 0);
      items.push({
        f: i + 1, c: code, d: desc, a: adic,
        s: num(r[cStock]) || 0, k: cComp >= 0 ? (num(r[cComp]) || 0) : 0,
        p: ped.reduce((a, b) => a + b, 0),
        pp: ped.some(Boolean) ? ped : undefined, // en camino por pedido (mismo orden que ped)
        v: years.map(y => sales[y])
      });
    }
    return { linea: name, years, ped: pedNames.filter((n, j) => items.some(it => true)), items };
  }

  function parseWorkbook(XLSX, wb) {
    const lines = [];
    wb.SheetNames.forEach(n => { const s = parseSheet(XLSX, wb.Sheets[n], n); if (s && s.items.length) lines.push(s); });
    return lines;
  }
  root.CuadroParser = { parseWorkbook };
  if (typeof module !== 'undefined') module.exports = root.CuadroParser;
})(typeof window !== 'undefined' ? window : globalThis);
