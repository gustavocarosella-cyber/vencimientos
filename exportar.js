// Exportar a Excel (.xlsx) y PDF. Las librerías están en ./lib y se cargan recién al descargar.
//
// Formato de "tabla" que reciben las dos funciones:
//   titulo, subtitulo, archivo (sin extensión), horizontal (PDF apaisado)
//   resumen:  [[etiqueta, valorTexto], ...]                  (solo PDF, opcional)
//   columnas: [{ titulo, tipo: 'texto'|'pesos'|'usd'|'fecha'|'numero', ancho }]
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
  return String(valor);
}

// ------------------------------------------------------------------ Excel
const FORMATOS = { pesos: '"$" #,##0.00', usd: '"US$" #,##0.00', numero: '#,##0.##', fecha: 'dd/mm/yyyy' };
const serialExcel = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 864e5;
};

export async function descargarExcel(t) {
  await cargarScript(new URL('./lib/xlsx.mini.min.js', import.meta.url).href);
  const XLSX = window.XLSX;
  const n = t.columnas.length;
  const filasAoa = [
    [t.titulo],
    [t.subtitulo || ''],
    [`Generado el ${ahoraTexto()}`],
    [],
    t.columnas.map((c) => c.titulo),
    ...t.filas,
    ...(t.totales?.length ? [[], ...t.totales] : []),
  ];
  const ws = XLSX.utils.aoa_to_sheet(filasAoa);
  const primeraFila = 5; // índice (0) de la primera fila de datos
  for (let r = primeraFila; r < filasAoa.length; r++) {
    t.columnas.forEach((col, c) => {
      const ref = XLSX.utils.encode_cell({ r, c });
      const cel = ws[ref];
      if (!cel || cel.v == null || cel.v === '') return;
      if (col.tipo === 'fecha' && typeof cel.v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(cel.v)) {
        cel.t = 'n'; cel.v = serialExcel(cel.v.slice(0, 10)); cel.z = FORMATOS.fecha;
      } else if (FORMATOS[col.tipo] && typeof cel.v === 'number') {
        cel.z = FORMATOS[col.tipo];
      }
    });
  }
  ws['!cols'] = t.columnas.map((c) => ({ wch: c.ancho || (c.tipo === 'texto' ? 22 : 16) }));
  ws['!merges'] = [0, 1, 2].map((r) => ({ s: { r, c: 0 }, e: { r, c: Math.max(0, n - 1) } }));
  ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 4, c: 0 }, e: { r: 4 + t.filas.length, c: n - 1 } }) };
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, (t.hoja || 'Datos').slice(0, 31));
  XLSX.writeFile(wb, `${t.archivo}.xlsx`);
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
