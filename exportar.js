// Exportar a Excel (.xlsx) y PDF. Las librerías están en ./lib y se cargan recién al descargar.
//
// Formato de "tabla" que reciben las dos funciones:
//   titulo, subtitulo, archivo (sin extensión), horizontal (PDF apaisado)
//   resumen:  [[etiqueta, valorTexto], ...]                  (solo PDF, opcional)
//   columnas: [{ titulo, tipo: 'texto'|'pesos'|'usd'|'fecha'|'numero'|'estado'|'sino', ancho }]
//   resumenNum: [{ etiqueta, ars, usd }]                       (solo Excel, opcional)
//   marcas:   ['vencido'|'pronto'|'hecho'|null, ...] una por fila (solo Excel, opcional)
//   filas:    [[valor, ...], ...]   pesos/usd/numero = Number o null; fecha = 'YYYY-MM-DD' o null
//   totales:  [[valor, ...], ...]   mismas columnas (opcional)

const cargados = {};
function cargarScript(src) {
  cargados[src] ??= new Promise((ok, mal) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = ok;
    s.onerror = () => { delete cargados[src]; mal(new Error(`no se pudo cargar ${src}`)); };
    document.head.appendChild(s);
  });
  return cargados[src];
}

const pesos = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 2 });
const dolares = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
const numero = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 });
const fechaTexto = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '');
const ahoraTexto = () => {
  const d = new Date(), p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

// Texto para el PDF (el PDF muestra lo mismo que se ve en la app)
function celdaTexto(valor, tipo) {
  if (valor == null || valor === '') return '';
  if (tipo === 'pesos') return pesos.format(valor).replace(/ /g, ' ');
  if (tipo === 'usd') return dolares.format(valor).replace(/^US\$\s?/, 'US$ ').replace(/ /g, ' ');
  if (tipo === 'numero') return numero.format(valor);
  if (tipo === 'fecha') return fechaTexto(valor);
  return String(valor); // texto, estado, sino
}

// ------------------------------------------------------------------ Excel (con diseño)
const C = {
  azul: 'FF1F3A5F', azulClaro: 'FFE8EEF6', zebra: 'FFF6F8FB', borde: 'FFD9DEE5', bordeFuerte: 'FF1F3A5F',
  texto: 'FF1B2430', gris: 'FF6B7685', blanco: 'FFFFFFFF',
  verde: 'FF1E7A4C', verdeClaro: 'FFE3F4EA', rojo: 'FFB3261E', rojoClaro: 'FFFBE9E7', ambar: 'FF9A6200', ambarClaro: 'FFFFF3DC',
};
const FMT = {
  pesos: '"$" #,##0.00;[Red]-"$" #,##0.00', usd: '"US$" #,##0.00;[Red]-"US$" #,##0.00',
  numero: '#,##0', fecha: 'dd/mm/yyyy',
};
const fill = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const linea = (argb, style = 'thin') => ({ style, color: { argb } });
const fechaExcel = (iso) => { const [y, m, d] = iso.slice(0, 10).split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const COLORES_ESTADO = {
  Pagado: [C.verdeClaro, C.verde], Debitado: [C.verdeClaro, C.verde], Pendiente: [C.azulClaro, C.azul],
  'A revisar': [C.ambarClaro, C.ambar], Vencido: [C.rojoClaro, C.rojo], 'Sí': [C.verdeClaro, C.verde], No: [null, C.gris],
};

export async function descargarExcel(t) {
  await cargarScript(new URL('./lib/exceljs.min.js', import.meta.url).href);
  const wb = new window.ExcelJS.Workbook();
  wb.creator = 'Vencimientos GLC';
  wb.created = new Date();
  const n = t.columnas.length;
  const ws = wb.addWorksheet((t.hoja || 'Datos').slice(0, 31), {
    views: [{ showGridLines: false }],
    properties: { defaultRowHeight: 18 },
    pageSetup: { paperSize: 9, orientation: t.horizontal ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0,
      margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.6, header: 0.2, footer: 0.3 } },
    headerFooter: { oddFooter: `&L&8Vencimientos GLC&R&8Página &P de &N` },
  });
  ws.columns = t.columnas.map((c) => ({ width: c.ancho || (c.tipo === 'texto' ? 24 : 16) }));
  const base = { name: 'Calibri', size: 11, color: { argb: C.texto } };

  // Título y subtítulo
  ws.mergeCells(1, 1, 1, n);
  const tit = ws.getCell(1, 1);
  tit.value = t.titulo;
  tit.font = { ...base, size: 18, bold: true, color: { argb: C.blanco } };
  tit.fill = fill(C.azul);
  tit.alignment = { vertical: 'middle', indent: 1 };
  ws.getRow(1).height = 36;
  ws.mergeCells(2, 1, 2, n);
  const sub = ws.getCell(2, 1);
  sub.value = `${t.subtitulo || ''}${t.subtitulo ? '   ·   ' : ''}Generado el ${ahoraTexto()}`;
  sub.font = { ...base, size: 10, italic: true, color: { argb: C.gris } };
  sub.fill = fill(C.azulClaro);
  sub.alignment = { vertical: 'middle', indent: 1 };
  ws.getRow(2).height = 22;
  let r = 4;

  // Tarjetas de resumen (cada una ocupa 2 columnas; 3 filas: etiqueta, pesos, dólares)
  if (t.resumenNum?.length) {
    const porTarjeta = Math.max(1, Math.floor(n / t.resumenNum.length));
    const span = Math.min(2, porTarjeta);
    t.resumenNum.forEach((k, i) => {
      const c0 = 1 + i * porTarjeta, c1 = c0 + span - 1;
      const filas = [
        { v: k.etiqueta.toUpperCase(), font: { ...base, size: 9, bold: true, color: { argb: C.gris } }, h: 18 },
        { v: k.ars, fmt: FMT.pesos, font: { ...base, size: 14, bold: true, color: { argb: k.ars < 0 ? C.rojo : C.texto } }, h: 24 },
        { v: k.usd, fmt: FMT.usd, font: { ...base, size: 11, bold: true, color: { argb: k.usd < 0 ? C.rojo : C.gris } }, h: 18 },
      ];
      filas.forEach((f, j) => {
        const fila = r + j;
        if (c1 > c0) ws.mergeCells(fila, c0, fila, c1);
        const cel = ws.getCell(fila, c0);
        cel.value = f.v;
        cel.font = f.font;
        if (f.fmt) cel.numFmt = f.fmt;
        cel.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
        ws.getRow(fila).height = Math.max(ws.getRow(fila).height || 0, f.h);
        for (let c = c0; c <= c1; c++) {
          const x = ws.getCell(fila, c);
          x.fill = fill(C.zebra);
          x.border = {
            left: c === c0 ? linea(C.azul, 'thick') : undefined,
            right: c === c1 ? linea(C.borde) : undefined,
            top: j === 0 ? linea(C.borde) : undefined,
            bottom: j === 2 ? linea(C.borde) : undefined,
          };
        }
      });
    });
    r += 4;
  }

  // Encabezado de la tabla
  const filaTitulos = r;
  const enc = ws.getRow(filaTitulos);
  t.columnas.forEach((col, i) => {
    const cel = enc.getCell(i + 1);
    cel.value = col.titulo;
    cel.font = { ...base, bold: true, color: { argb: C.blanco } };
    cel.fill = fill(C.azul);
    cel.alignment = { vertical: 'middle', horizontal: ['pesos', 'usd', 'numero'].includes(col.tipo) ? 'right' : ['estado', 'sino', 'fecha'].includes(col.tipo) ? 'center' : 'left', indent: col.tipo === 'texto' ? 1 : 0, wrapText: true };
    cel.border = { bottom: linea(C.bordeFuerte, 'medium') };
  });
  enc.height = 26;

  // Filas
  const derecha = (tipo) => ['pesos', 'usd', 'numero'].includes(tipo);
  t.filas.forEach((f, k) => {
    const fila = ws.getRow(filaTitulos + 1 + k);
    const marca = t.marcas?.[k];
    f.forEach((v, i) => {
      const col = t.columnas[i], cel = fila.getCell(i + 1);
      if (v != null && v !== '') cel.value = col.tipo === 'fecha' && typeof v === 'string' ? fechaExcel(v) : v;
      if (FMT[col.tipo]) cel.numFmt = FMT[col.tipo];
      cel.font = { ...base, color: { argb: marca === 'hecho' ? C.gris : C.texto } };
      cel.alignment = { vertical: 'middle', horizontal: derecha(col.tipo) ? 'right' : ['estado', 'sino', 'fecha'].includes(col.tipo) ? 'center' : 'left', indent: col.tipo === 'texto' ? 1 : 0 };
      cel.border = { bottom: linea(C.borde) };
      if (k % 2 === 1) cel.fill = fill(C.zebra);
      if (col.tipo === 'estado' || col.tipo === 'sino') {
        const [fondo, letra] = COLORES_ESTADO[v] || [];
        if (fondo) cel.fill = fill(fondo);
        if (letra) cel.font = { ...base, bold: col.tipo === 'estado', color: { argb: letra } };
      }
      if (i === 0 && marca === 'vencido') cel.border = { ...cel.border, left: linea(C.rojo, 'thick') };
      if (i === 0 && marca === 'pronto') cel.border = { ...cel.border, left: linea(C.ambar, 'thick') };
    });
    fila.height = 20;
  });

  // Totales
  let rt = filaTitulos + 1 + t.filas.length;
  (t.totales || []).forEach((f, k) => {
    const fila = ws.getRow(rt + k);
    const ultimo = k === t.totales.length - 1;
    f.forEach((v, i) => {
      const col = t.columnas[i], cel = fila.getCell(i + 1);
      if (v != null && v !== '') cel.value = v;
      if (FMT[col.tipo] && typeof v === 'number') cel.numFmt = FMT[col.tipo];
      cel.font = { ...base, bold: true, size: ultimo ? 12 : 11, color: { argb: ultimo ? C.azul : C.texto } };
      cel.fill = fill(C.azulClaro);
      cel.alignment = { vertical: 'middle', horizontal: derecha(col.tipo) ? 'right' : 'left', indent: col.tipo === 'texto' ? 1 : 0 };
      cel.border = { top: k === 0 ? linea(C.bordeFuerte, 'medium') : undefined, bottom: ultimo ? linea(C.bordeFuerte, 'medium') : linea(C.borde) };
    });
    fila.height = ultimo ? 24 : 20;
  });

  // Filtros, encabezado fijo al bajar, repetir encabezado al imprimir
  ws.autoFilter = { from: { row: filaTitulos, column: 1 }, to: { row: filaTitulos + Math.max(1, t.filas.length), column: n } };
  ws.views = [{ state: 'frozen', ySplit: filaTitulos, showGridLines: false }];
  ws.pageSetup.printTitlesRow = `${filaTitulos}:${filaTitulos}`;

  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${t.archivo}.xlsx`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}

// ------------------------------------------------------------------ PDF
export async function descargarPDF(t) {
  await cargarScript(new URL('./lib/jspdf.umd.min.js', import.meta.url).href);
  await cargarScript(new URL('./lib/jspdf.plugin.autotable.min.js', import.meta.url).href);
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: t.horizontal ? 'landscape' : 'portrait', unit: 'mm', format: 'a4' });
  const ancho = doc.internal.pageSize.getWidth(), margen = 12;
  const azul = [31, 58, 95];

  doc.setFont('helvetica', 'bold'); doc.setFontSize(15); doc.setTextColor(...azul);
  doc.text(t.titulo, margen, 16);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(90);
  if (t.subtitulo) doc.text(t.subtitulo, margen, 22);
  let y = t.subtitulo ? 28 : 24;

  if (t.resumen?.length) {
    const cajas = t.resumen.length, gap = 4;
    const w = (ancho - 2 * margen - gap * (cajas - 1)) / cajas;
    t.resumen.forEach(([etiqueta, valor], i) => {
      const x = margen + i * (w + gap);
      doc.setDrawColor(210); doc.setFillColor(246, 248, 251);
      doc.roundedRect(x, y, w, 15, 2, 2, 'FD');
      doc.setFontSize(7.5); doc.setTextColor(110); doc.text(etiqueta.toUpperCase(), x + 3, y + 5);
      doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(30);
      doc.text(String(valor), x + 3, y + 11, { maxWidth: w - 6 });
      doc.setFont('helvetica', 'normal');
    });
    y += 20;
  }

  const derecha = (tipo) => ['pesos', 'usd', 'numero'].includes(tipo);
  const columnStyles = {};
  t.columnas.forEach((c, i) => { if (derecha(c.tipo)) columnStyles[i] = { halign: 'right' }; });
  doc.autoTable({
    startY: y,
    margin: { left: margen, right: margen, bottom: 14 },
    head: [t.columnas.map((c) => c.titulo)],
    body: t.filas.map((f) => f.map((v, i) => celdaTexto(v, t.columnas[i].tipo))),
    foot: t.totales?.length ? t.totales.map((f) => f.map((v, i) => celdaTexto(v, t.columnas[i].tipo))) : undefined,
    showFoot: 'lastPage',
    styles: { font: 'helvetica', fontSize: t.horizontal ? 8.5 : 9, cellPadding: 1.8, overflow: 'linebreak' },
    headStyles: { fillColor: azul, textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [232, 238, 246], textColor: 20, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 249, 251] },
    columnStyles,
    didParseCell: (d) => {
      if (d.section === 'head' && derecha(t.columnas[d.column.index]?.tipo)) d.cell.styles.halign = 'right';
      if (d.section === 'foot' && derecha(t.columnas[d.column.index]?.tipo)) d.cell.styles.halign = 'right';
    },
  });

  const paginas = doc.getNumberOfPages();
  for (let p = 1; p <= paginas; p++) {
    doc.setPage(p);
    doc.setFontSize(8); doc.setTextColor(130);
    const alto = doc.internal.pageSize.getHeight();
    doc.text(`Vencimientos GLC · generado el ${ahoraTexto()}`, margen, alto - 6);
    doc.text(`Página ${p} de ${paginas}`, ancho - margen, alto - 6, { align: 'right' });
  }
  doc.save(`${t.archivo}.pdf`);
}
