// Vencimientos — PWA v1
const VERSION = '53'; // subir junto con ?v= de index.html y CACHE de sw.js
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);

// ---------------------------------------------------------------- utilidades
const $ = (s, el = document) => el.querySelector(s);
const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio',
  'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const pesos = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 2 });
const dolares = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
const numero = new Intl.NumberFormat('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

const hoy = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); };
const primerDia = (d) => new Date(d.getFullYear(), d.getMonth(), 1);
const sumarMeses = (d, n) => new Date(d.getFullYear(), d.getMonth() + n, 1);
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const deISO = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const diasEntre = (a, b) => Math.round((b - a) / 86400000);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Acepta "485.320,50", "485320,5", "485320.50", "$ 485.320"
export function parseMonto(txt) {
  let s = String(txt ?? '').replace(/[^\d.,-]/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if ((s.match(/\./g) || []).length > 1) s = s.replace(/\./g, '');
  else if (/\.\d{3}$/.test(s)) s = s.replace('.', '');
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}
const montoTexto = (n) => (n == null ? '' : numero.format(n));
const fmtUSD = (n) => dolares.format(n).replace(/^US\$\s?/, 'US$ ');
const tieneUSD = (n) => n != null && Number(n) !== 0;
const fmtCLP = (n) => `CLP ${new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 }).format(n)}`;
// Cotizaciones (dolarapi.com): ver la sección "cotizaciones"; quedan guardadas en el navegador
const clpPorUsd = () => estado.cotiz?.clp?.venta || null;
// Un saldo en CLP cuenta como dólares, convertido con la cotización del día (si no hay cotización, no suma)
const usdDeCLP = (n) => (clpPorUsd() ? Number(n) / clpPorUsd() : 0);
// Suma de saldos en una moneda: 'ARS' (pesos) o 'USD' (dólares + pesos chilenos convertidos)
const sumaSaldos = (arr, m) => redondear(arr.reduce((a, x) => {
  const mon = x.moneda ?? 'ARS';
  if (m === 'ARS') return a + (mon === 'ARS' ? Number(x.saldo) : 0);
  return a + (mon === 'USD' ? Number(x.saldo) : mon === 'CLP' ? usdDeCLP(x.saldo) : 0);
}, 0));

// Monto de una fila: pesos arriba y, si hay, dólares abajo
function montoHTML(ars, usd) {
  if (ars == null && usd == null) return { clase: 'sin', html: 'sin monto' };
  let html = ars != null ? pesos.format(ars) : '';
  if (tieneUSD(usd)) html += ars != null ? `<small>+ ${fmtUSD(usd)}</small>` : fmtUSD(usd);
  return { clase: '', html };
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2600);
}
function fallo(error, que = 'guardar') {
  console.error(error);
  toast(`No se pudo ${que}: ${error.message || error}`);
}

// Abre un <dialog> con formulario y devuelve el botón elegido ("ok", "cancelar", "borrar")
function abrirDialogo(dlg) {
  return new Promise((resolve) => {
    dlg.returnValue = 'cancelar';
    dlg.addEventListener('close', () => resolve(dlg.returnValue || 'cancelar'), { once: true });
    dlg.showModal();
  });
}

// ---------------------------------------------------------------- estado
const estado = {
  periodo: primerDia(hoy()),
  tab: 'mes',
  vencimientos: [],
  cuentas: [],
  saldos: [],
  dentro: false,
};

// ---------------------------------------------------------------- orden de las listas
const OPCIONES_ORDEN = {
  mes: [['fecha', 'Fecha de vencimiento'], ['alfa', 'Alfabético'], ['monto', 'Monto (mayor primero)'],
        ['modif', 'Última modificación'], ['cuentas', 'Como en Cuentas'], ['personal', 'Personalizado']],
  cuentas: [['dia', 'Día de vencimiento'], ['alfa', 'Alfabético'], ['monto', 'Monto estimado'],
            ['modif', 'Última modificación'], ['personal', 'Personalizado']],
  saldos: [['moneda', 'Moneda y nombre'], ['alfa', 'Alfabético'], ['monto', 'Saldo (mayor primero)'],
           ['modif', 'Última actualización'], ['personal', 'Personalizado']],
};
const leerPref = (k, def) => { try { return localStorage.getItem(k) ?? def; } catch { return def; } };
const guardarPref = (k, v) => { try { localStorage.setItem(k, v); } catch { /* sin almacenamiento */ } };
const prefOrden = (lista, def) => {
  const v = leerPref(`orden.${lista}`, def);
  return OPCIONES_ORDEN[lista].some(([k]) => k === v) ? v : def;
};
estado.orden = {
  mes: prefOrden('mes', 'fecha'),
  cuentas: prefOrden('cuentas', 'dia'),
  saldos: prefOrden('saldos', 'moneda'),
};
estado.reordenando = null; // 'mes' | 'cuentas' | 'saldos' | null
// Agrupar: en Mes por estado (pendientes/pagados), categoría, medio o nada; en Cuentas por categoría, medio o nada
const OPCIONES_AGRUPAR = {
  mes: [['estado', 'Pendientes / pagados'], ['categoria', 'Categoría'], ['medio', 'Medio de pago'], ['ninguno', 'Sin agrupar']],
  cuentas: [['ninguno', 'Sin agrupar'], ['categoria', 'Categoría'], ['medio', 'Medio de pago']],
};
const prefAgrupar = (lista, def) => {
  const v = leerPref(`agrupar.${lista}`, lista === 'mes' && leerPref('mes.agrupar', '1') === '0' ? 'ninguno' : def);
  return OPCIONES_AGRUPAR[lista].some(([k]) => k === v) ? v : def;
};
estado.agrupar = { mes: prefAgrupar('mes', 'estado'), cuentas: prefAgrupar('cuentas', 'ninguno') };

// Separa una lista ya ordenada en grupos por categoría o medio (alfabéticos; "Sin …" al final)
function agruparPor(arr, modo) {
  const sinNombre = modo === 'categoria' ? 'Sin categoría' : 'Sin medio de pago';
  const mapa = new Map();
  arr.forEach((x) => {
    const d = datosFiltro(x), k = (modo === 'categoria' ? d.cat : d.medio) || '';
    if (!mapa.has(k)) mapa.set(k, []);
    mapa.get(k).push(x);
  });
  return [...mapa.entries()]
    .sort(([a], [b]) => (a === '') - (b === '') || cmpTexto(a, b))
    .map(([k, items]) => ({ nombre: k || sinNombre, items }));
}
function encabezadoGrupo(nombre, cant, ars, usd, etiqueta = '') {
  const usdTxt = tieneUSD(usd) ? ` <small>+ ${fmtUSD(usd)}</small>` : '';
  return `<div class="grupo"><span class="g-nom" title="${esc(nombre)}">${esc(nombre)} (${cant})</span><span class="subtotal">${etiqueta}${pesos.format(ars)}${usdTxt}</span></div>`;
}

const cmpTexto = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'es', { sensitivity: 'base', numeric: true });
const cmpNum = (a, b) => (a ?? Infinity) - (b ?? Infinity);
const fechaMs = (x) => (x ? new Date(x).getTime() : 0);

const ORDEN_MONEDA = { ARS: 0, USD: 1, CLP: 2 };
function ordenar(lista, arr) {
  const modo = estado.orden[lista];
  const nombre = (x) => (lista === 'mes' ? x.cuentas?.nombre ?? x.nombre : x.nombre);
  const porNombre = (a, b) => cmpTexto(nombre(a), nombre(b));
  let cmp;
  if (modo === 'alfa') cmp = porNombre;
  else if (modo === 'modif') cmp = (a, b) => fechaMs(b.actualizado_en) - fechaMs(a.actualizado_en) || porNombre(a, b);
  else if (modo === 'cuentas' && lista === 'mes') {
    // Mismo orden que se ve en la pestaña Cuentas, con el criterio que esté elegido ahí
    const pos = new Map(ordenar('cuentas', estado.cuentas).map((c, i) => [c.id, i]));
    cmp = (a, b) => cmpNum(pos.get(a.cuenta_id), pos.get(b.cuenta_id)) || porNombre(a, b);
  } else if (modo === 'personal') {
    const ord = (x) => (lista === 'mes' ? x.cuentas?.orden_mes : x.orden);
    cmp = (a, b) => cmpNum(ord(a), ord(b)) || porNombre(a, b);
  } else if (modo === 'monto') {
    if (lista === 'mes') cmp = (a, b) => (Number(b.monto) || 0) - (Number(a.monto) || 0) || (Number(b.monto_usd) || 0) - (Number(a.monto_usd) || 0) || porNombre(a, b);
    else if (lista === 'cuentas') cmp = (a, b) => (Number(b.monto_estimado) || 0) - (Number(a.monto_estimado) || 0) || (Number(b.monto_estimado_usd) || 0) - (Number(a.monto_estimado_usd) || 0) || porNombre(a, b);
    else cmp = (a, b) => cmpTexto(a.moneda, b.moneda) || Number(b.saldo) - Number(a.saldo) || porNombre(a, b);
  } else if (modo === 'dia') cmp = (a, b) => a.dia_vencimiento - b.dia_vencimiento || porNombre(a, b);
  // pesos primero, después dólares y al final pesos chilenos
  else if (modo === 'moneda') cmp = (a, b) => (ORDEN_MONEDA[a.moneda] ?? 9) - (ORDEN_MONEDA[b.moneda] ?? 9) || porNombre(a, b);
  else cmp = (a, b) => cmpTexto(a.fecha_vencimiento, b.fecha_vencimiento) || porNombre(a, b); // fecha
  const res = [...arr].sort(cmp);
  // En Cuentas, las inactivas siempre al final
  if (lista === 'cuentas') return [...res.filter((c) => c.activa), ...res.filter((c) => !c.activa)];
  return res;
}

function prepararSelectorOrden(lista, render) {
  const sel = $(`#orden-${lista}`);
  sel.innerHTML = OPCIONES_ORDEN[lista].map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
  sel.value = estado.orden[lista];
  const btn = $(`#reordenar-${lista}`);
  const actualizarBoton = () => { if (btn) btn.hidden = estado.orden[lista] !== 'personal'; };
  actualizarBoton();
  sel.addEventListener('change', () => {
    if (estado.reordenando === lista) terminarReordenar(lista, false);
    estado.orden[lista] = sel.value;
    guardarPref(`orden.${lista}`, sel.value);
    actualizarBoton();
    render();
  });
  if (btn) btn.addEventListener('click', () => (estado.reordenando === lista ? terminarReordenar(lista, true) : empezarReordenar(lista)));
}

const renderDe = (lista) => ({ mes: renderMes, cuentas: renderCuentas, saldos: renderSaldos }[lista]);

function empezarReordenar(lista) {
  document.body.classList.add('reordenando');
  if (document.body.classList.contains('plegado')) ponerPlegado(false);
  estado.reordenando = lista;
  const btn = $(`#reordenar-${lista}`);
  btn.textContent = '✓ Listo'; btn.classList.add('activo');
  $(`#orden-${lista}`).disabled = true;
  renderDe(lista)();
}

async function terminarReordenar(lista, guardar) {
  estado.reordenando = null;
  document.body.classList.remove('reordenando');
  const btn = $(`#reordenar-${lista}`);
  btn.textContent = '↕ Reordenar'; btn.classList.remove('activo');
  $(`#orden-${lista}`).disabled = false;
  if (guardar) {
    let ids, fn;
    if (lista === 'mes') {
      // Orden propio de Mes: las cuentas de este mes como quedaron; después, el resto como estaban
      const delMes = ordenar('mes', estado.vencimientos).map((v) => v.cuenta_id).filter(Boolean);
      const resto = [...estado.cuentas].sort((a, b) => cmpNum(a.orden_mes, b.orden_mes)).map((c) => c.id).filter((id) => !delMes.includes(id));
      ids = [...delMes, ...resto]; fn = 'reordenar_mes';
    } else {
      ids = ordenar(lista, lista === 'cuentas' ? estado.cuentas : estado.saldos).map((x) => x.id);
      fn = lista === 'cuentas' ? 'reordenar_cuentas' : 'reordenar_saldos';
    }
    const { error } = await sb.rpc(fn, { p_ids: ids });
    if (error) fallo(error, 'guardar el orden'); else toast('Orden guardado');
    if (lista === 'saldos') await cargarSaldos(); else { await cargarCuentas(); await cargarMes(); }
  } else renderDe(lista)();
}

// Mueve un elemento una posición arriba (-1) o abajo (+1) dentro del orden personalizado
function mover(lista, id, dir) {
  const arr = { mes: estado.vencimientos, cuentas: estado.cuentas, saldos: estado.saldos }[lista];
  const vista = ordenar(lista, arr);
  const i = vista.findIndex((x) => x.id === id), j = i + dir;
  if (i < 0 || j < 0 || j >= vista.length) return;
  if (lista === 'cuentas' && vista[i].activa !== vista[j].activa) return;
  [vista[i], vista[j]] = [vista[j], vista[i]];
  if (lista === 'mes') vista.forEach((v, k) => { if (v.cuentas) v.cuentas.orden_mes = k + 1; });
  else vista.forEach((x, k) => (x.orden = k + 1));
  renderDe(lista)();
}

function flechasHTML(lista, x, i, total) {
  return `<div class="flechas">
    <button data-mover="-1" data-id="${x.id}" ${i === 0 ? 'disabled' : ''} aria-label="Subir">▲</button>
    <button data-mover="1" data-id="${x.id}" ${i === total - 1 ? 'disabled' : ''} aria-label="Bajar">▼</button>
  </div>`;
}

// ---------------------------------------------------------------- sesión
sb.auth.onAuthStateChange((evento, sesion) => {
  if (sesion && !estado.dentro) { estado.dentro = true; setTimeout(entrar, 0); }
  if (!sesion) { estado.dentro = false; mostrarLogin(); }
});

function mostrarLogin() {
  $('#vista-app').hidden = true;
  $('#vista-login').hidden = false;
}

$('#form-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  $('#login-error').textContent = '';
  const { error } = await sb.auth.signInWithPassword({ email: f.get('email'), password: f.get('password') });
  if (error) $('#login-error').textContent = 'Email o contraseña incorrectos.';
});


async function entrar() {
  $('#vista-login').hidden = true;
  $('#vista-app').hidden = false;
  estado.uid = (await sb.auth.getSession()).data.session?.user?.id;
  // Al abrir: generar el mes actual si falta y marcar débitos automáticos vencidos
  const r1 = await sb.rpc('generar_mes', { p_periodo: iso(primerDia(hoy())) });
  if (r1.error) fallo(r1.error, 'generar el mes');
  const r2 = await sb.rpc('actualizar_debitos');
  if (r2.error) fallo(r2.error, 'actualizar débitos');
  await Promise.all([cargarCuentas(), cargarSaldos(), cargarListas(), cargarAdheridos(), cargarNota()]);
  actualizarCotizaciones();
  await cargarMes();
  refrescarSuscripcion();
  recordarEspacio();
  revisarCompartido();
}

// ---------------------------------------------------------------- carga de datos
const SEL_VENC = '*, cuentas(nombre, categoria, medio_pago, debito_automatico, orden, orden_mes, cuotas), adjuntos(id, tipo, nombre, ruta, mime, tamano, url)';
async function cargarMes() {
  actualizarTitulo();
  const { data, error } = await sb.from('vencimientos')
    .select(SEL_VENC)
    .eq('periodo', iso(estado.periodo))
    .order('fecha_vencimiento');
  if (error) return fallo(error, 'cargar el mes');
  estado.vencimientos = data;
  renderMes();
  renderCuentas();
}
async function cargarCuentas() {
  const { data, error } = await sb.from('cuentas').select('*').order('activa', { ascending: false }).order('dia_vencimiento');
  if (error) return fallo(error, 'cargar las cuentas');
  estado.cuentas = data;
  renderCuentas();
}
async function cargarSaldos() {
  const { data, error } = await sb.from('saldos').select('*').order('moneda').order('nombre');
  if (error) return fallo(error, 'cargar los saldos');
  estado.saldos = data;
  renderSaldos();
}

// ---------------------------------------------------------------- vista MES
function claseVenc(v) {
  if (v.estado === 'pagado' || v.estado === 'debitado') return 'hecho';
  const d = diasEntre(hoy(), deISO(v.fecha_vencimiento));
  if (d < 0) return 'vencido';
  if (d <= 3) return 'proximo';
  return '';
}

// Falta cargar el monto exacto: vencimientos de cuentas (pagados o no) cuyo monto sigue siendo estimado
const faltaExacto = (v) => !!v.cuenta_id && !v.monto_exacto;
// Débito automático pendiente cuyo saldo en la cuenta todavía no se verificó
// Pagado a mano sin ningún comprobante de pago adjunto
const faltaComprobante = (v) => v.estado === 'pagado' && !(v.adjuntos ?? []).some((a) => a.tipo === 'comprobante');
const faltaSaldo = (v) => !!v.cuentas?.debito_automatico && !v.saldo_ok && (v.estado === 'pendiente' || v.estado === 'a_revisar');

function itemVenc(v, flechas = '') {
  const f = deISO(v.fecha_vencimiento);
  const c = v.cuentas || { nombre: v.nombre, categoria: v.categoria, medio_pago: v.medio_pago };
  const hecho = v.estado === 'pagado' || v.estado === 'debitado';
  const clase = claseVenc(v);
  const chips = [];
  if (v.estado === 'a_revisar') chips.push('<span class="chip ambar">a revisar</span>');
  if (v.estado === 'debitado') chips.push('<span class="chip verde">debitado</span>');
  else if (c.debito_automatico && !hecho) chips.push(v.saldo_ok
    ? '<span class="chip verde" title="Saldo verificado">débito auto · saldo ✓</span>'
    : `<button type="button" class="chip alerta" data-saldo-ok="${v.id}" title="Tocá cuando verifiques que la cuenta tiene saldo">⚠ verificar saldo</button>`);
  if (clase === 'vencido') chips.push('<span class="chip rojo">vencido</span>');
  if (!v.cuenta_id) chips.push('<span class="chip suelto">único</span>');
  if (v.cuota_numero) chips.push(`<span class="chip frec" title="Compra en cuotas">cuota ${v.cuota_numero}/${v.cuentas?.cuotas ?? '?'}</span>`);
  if (v.adjuntos?.length) {
    const nf = v.adjuntos.filter((a) => a.tipo === 'factura').length, nc = v.adjuntos.length - nf;
    chips.push(`<span class="chip clip" title="${[nf && `${nf} factura${nf > 1 ? 's' : ''}`, nc && `${nc} comprobante${nc > 1 ? 's' : ''}`].filter(Boolean).join(' · ')}">📎 ${v.adjuntos.length}</span>`);
  }
  const sub = [c.categoria, c.medio_pago, v.notas].filter(Boolean).join(' · ');
  const m = montoHTML(v.monto, v.monto_usd);
  const est = faltaExacto(v);
  return `
    <div class="item ${clase} ${est ? 'estimado' : ''}" data-venc="${v.id}">
      <div class="dia"><b>${f.getDate()}</b><small>${DIAS[f.getDay()]}</small></div>
      <div class="info">
        <div class="nombre">${resaltar(c.nombre)}${chips.join('')}</div>
        <div class="sub">${esc(sub)}</div>
        ${incluyeEnMes(v)}
      </div>
      <div class="monto ${m.clase}" ${est ? 'title="Monto estimado: falta cargar el exacto"' : ''}>${m.html}${est ? '<span class="etq-estimado">≈ estimado</span>' : ''}</div>
      ${flechas || `<button class="pagar ${hecho ? 'hecho' : ''}" data-pagar="${v.id}" aria-label="${hecho ? 'Deshacer pago' : 'Marcar pagado'}">${hecho ? '✓' : 'Pagar'}</button>`}
    </div>`;
}

function renderMes() {
  renderFiltrosActivos('mes');
  const t = calcularMes();
  const ord = ordenar('mes', t.vs);
  const pendientes = ord.filter((v) => v.estado === 'pendiente' || v.estado === 'a_revisar');
  const hechos = ord.filter((v) => v.estado === 'pagado' || v.estado === 'debitado');
  const hayUSD = [t.faltaU, t.pagoU, t.liqU].some((n) => n !== 0);

  const poner = (id, ars, usd) => {
    const el = $(`#r-${id}`), sm = $(`#r-${id}-usd`);
    el.textContent = pesos.format(ars);
    el.classList.toggle('negativo', ars < 0);
    sm.textContent = hayUSD ? fmtUSD(usd) : '';
    sm.classList.toggle('negativo', usd < 0);
  };
  poner('pendiente', t.faltaA, t.faltaU);
  poner('pagado', t.pagoA, t.pagoU);
  poner('liquidez', t.liqA, t.liqU);
  if (t.depositar) poner('queda', Math.max(0, -t.quedaA), Math.max(0, -t.quedaU));
  else poner('queda', t.quedaA, t.quedaU);
  // Con un medio de pago vinculado a una cuenta de Liquidez: saldo de esa cuenta y cuánto depositar
  $('#r-liquidez-tit').textContent = t.vinculados.length ? 'Saldo vinculado' : 'Liquidez';
  $('#r-queda-tit').textContent = t.depositar ? 'A depositar' : 'Queda';
  $('#r-queda').closest('.dato').classList.toggle('a-depositar', t.depositar);
  const datoLiq = $('#r-liquidez').closest('.dato');
  let nota = datoLiq.querySelector('.nota-vinculo');
  if (!nota) { nota = document.createElement('small'); nota.className = 'nota-vinculo'; datoLiq.appendChild(nota); }
  nota.textContent = t.vinculados.map((s) => s.nombre).join(' + ');
  nota.hidden = !t.vinculados.length;

  const sinMonto = pendientes.filter((v) => v.monto == null && v.monto_usd == null).length;
  let html = '';
  const re = estado.reordenando === 'mes';
  $('#lista-mes').classList.toggle('reordenando', re);
  if (re) {
    html += `<div class="grupo">Mové con ▲▼ y tocá ✓ Listo</div>`;
    html += ord.map((v, i) => itemVenc(v, v.cuenta_id ? flechasHTML('mes', v, i, ord.length) : '<div class="flechas vacia"></div>')).join('');
  } else if (estado.agrupar.mes === 'categoria' || estado.agrupar.mes === 'medio') {
    for (const g of agruparPor(ord, estado.agrupar.mes)) {
      const pend = g.items.filter((v) => v.estado === 'pendiente' || v.estado === 'a_revisar');
      const etiqueta = pend.length ? 'falta ' : 'pagado ';
      const base = pend.length ? pend : g.items;
      html += encabezadoGrupo(g.nombre, g.items.length, sumar(base, 'monto'), sumar(base, 'monto_usd'), etiqueta);
      html += g.items.map((v) => itemVenc(v)).join('');
    }
  } else if (estado.agrupar.mes === 'ninguno') {
    if (ord.length) html += `<div class="grupo">Todos (${ord.length})${sinMonto ? ` · ${sinMonto} sin monto` : ''}</div>` + ord.map((v) => itemVenc(v)).join('');
  } else {
    if (pendientes.length) {
      html += `<div class="grupo">Por pagar (${pendientes.length})${sinMonto ? ` · ${sinMonto} sin monto` : ''}</div>`;
      html += pendientes.map((v) => itemVenc(v)).join('');
    }
    if (hechos.length) {
      html += `<div class="grupo">Pagado (${hechos.length})</div>`;
      html += hechos.map((v) => itemVenc(v)).join('');
    }
  }
  if (!t.vs.length && estado.vencimientos.length) html = `<div class="vacio"><p>Ningún vencimiento de este mes coincide con ${estado.busqueda ? 'la búsqueda' : 'el filtro'}.</p></div>`;
  $('#buscar-todo').hidden = normalizar(estado.busqueda).length < 2;
  $('#lista-mes').innerHTML = html;
  actualizarCompactos();
  $('#mes-vacio').hidden = estado.vencimientos.length > 0;
}

$('#lista-mes').addEventListener('click', async (e) => {
  const mv = e.target.closest('[data-mover]');
  if (mv) return mover('mes', mv.dataset.id, Number(mv.dataset.mover));
  if (estado.reordenando === 'mes') return;
  const btn = e.target.closest('[data-pagar]');
  if (btn) { e.stopPropagation(); return alternarPago(btn.dataset.pagar); }
  const so = e.target.closest('[data-saldo-ok]');
  if (so) { e.stopPropagation(); return marcarSaldoOk(so.dataset.saldoOk); }
  const item = e.target.closest('[data-venc]');
  if (item) editarVenc(item.dataset.venc);
});

async function marcarSaldoOk(id) {
  const v = estado.vencimientos.find((x) => x.id === id);
  if (!confirm(`¿Confirmás que la cuenta de "${v.cuentas?.nombre}" tiene saldo para el débito?`)) return;
  v.saldo_ok = true; renderMes();
  const { error } = await sb.from('vencimientos').update({ saldo_ok: true }).eq('id', id);
  if (error) { fallo(error); return cargarMes(); }
  toast('Saldo verificado');
}

// ---- Saldo al pagar: el medio de pago puede estar vinculado a una cuenta de Liquidez
// (Configuración → Medios de pago). Al pagar se ofrece descontar el monto de ahí; el trigger de la
// base lo descuenta y lo devuelve solo si después se vuelve a "pendiente", se cambia el monto o se borra.
const medioDe = (v) => v.cuentas?.medio_pago ?? v.medio_pago ?? '';
const saldoVinculadoDe = (medio) => estado.medios.find((m) => m.nombre === medio && m.saldo_id)?.saldo_id ?? '';
const importeEn = (v, s) => Number((s?.moneda === 'USD' ? v.monto_usd : v.monto) || 0);
const dineroDe = (s, n) => (s?.moneda === 'USD' ? fmtUSD(n) : pesos.format(n));
function opcionesSaldo(elegido) {
  return '<option value="">No descontar</option>' + estado.saldos.filter((s) => s.moneda !== 'CLP').map((s) =>
    `<option value="${s.id}" ${s.id === elegido ? 'selected' : ''}>${esc(s.nombre)} · ${dineroDe(s, Number(s.saldo))}</option>`).join('');
}
// Diálogo previo al pago (solo si el medio está vinculado). Devuelve el id elegido ('' = no
// descontar) o undefined si se canceló.
async function pedirSaldoAlPagar(v, vinculado) {
  const f = $('#form-pagar');
  $('#pagar-titulo').textContent = `Pagar ${v.cuentas?.nombre ?? v.nombre ?? ''}`;
  $('#pagar-monto').innerHTML = montoHTML(v.monto, v.monto_usd).html + (faltaExacto(v) ? ' <span class="etq-estimado" style="display:inline-block">≈ estimado</span>' : '');
  f.saldo.innerHTML = opcionesSaldo(vinculado);
  const ayuda = () => {
    const s = estado.saldos.find((x) => x.id === f.saldo.value);
    $('#pagar-ayuda').textContent = s ? `${s.nombre} queda con ${dineroDe(s, Number(s.saldo) - importeEn(v, s))}.` : 'La liquidez no se toca.';
  };
  f.saldo.onchange = ayuda; ayuda();
  const r = await abrirDialogo($('#dlg-pagar'));
  return r === 'ok' ? f.saldo.value : undefined;
}

async function alternarPago(id) {
  const v = estado.vencimientos.find((x) => x.id === id);
  const hecho = v.estado === 'pagado' || v.estado === 'debitado';
  const antes = { sid: v.saldo_descontado_id, monto: v.monto_descontado };
  let elegido = '';
  if (!hecho) {
    const vinc = saldoVinculadoDe(medioDe(v));
    if (vinc && estado.saldos.some((s) => s.id === vinc)) {
      elegido = await pedirSaldoAlPagar(v, vinc);
      if (elegido === undefined) return;   // canceló
    }
  }
  const cambios = hecho ? { estado: 'pendiente', fecha_pago: null }
    : { estado: 'pagado', fecha_pago: iso(hoy()), saldo_descontado_id: elegido || null };
  Object.assign(v, cambios); renderMes();                 // respuesta inmediata
  const { data, error } = await sb.from('vencimientos').update(cambios).eq('id', id).select('saldo_descontado_id, monto_descontado').single();
  if (error) { fallo(error); return cargarMes(); }
  Object.assign(v, data);
  const nombre = v.cuentas?.nombre ?? v.nombre ?? 'Vencimiento';
  if (elegido || antes.sid) { await cargarSaldos(); renderMes(); }
  const s = (sid) => estado.saldos.find((x) => x.id === sid);
  if (!hecho) {
    toast(`${nombre}: pagado${data?.monto_descontado != null ? ` · se descontaron ${dineroDe(s(data.saldo_descontado_id), Number(data.monto_descontado))} de ${s(data.saldo_descontado_id)?.nombre ?? 'la cuenta'}` : ''}${faltaExacto(v) ? ' · el monto sigue como estimado' : ''}`);
  } else if (antes.sid && antes.monto != null) {
    toast(`${nombre}: pendiente · se devolvieron ${dineroDe(s(antes.sid), Number(antes.monto))} a ${s(antes.sid)?.nombre ?? 'la cuenta'}`);
  }
}

async function editarVenc(id) {
  const v = estado.vencimientos.find((x) => x.id === id);
  if (!v.cuenta_id) return editarSuelto(v);
  const dlg = $('#dlg-venc'); const f = $('#form-venc');
  $('#venc-titulo').textContent = v.cuentas?.nombre ?? 'Vencimiento';
  f.monto.value = montoTexto(v.monto);
  f.monto_usd.value = montoTexto(v.monto_usd);
  f.fecha_vencimiento.value = v.fecha_vencimiento;
  f.estado.value = v.estado;
  f.fecha_pago.value = v.fecha_pago ?? '';
  f.notas.value = v.notas ?? '';
  $('#venc-saldo-fila').hidden = !v.cuentas?.debito_automatico;
  const yaPago = v.estado === 'pagado' || v.estado === 'debitado';
  f.saldo_descontado.innerHTML = opcionesSaldo(yaPago ? (v.saldo_descontado_id ?? '') : saldoVinculadoDe(medioDe(v)));
  const verDescontar = () => { $('#venc-descontar-fila').hidden = !['pagado', 'debitado'].includes(f.estado.value); };
  f.estado.onchange = verDescontar; verDescontar();
  renderAdjuntos($('#adj-venc'), v);
  f.saldo_ok.checked = !!v.saldo_ok;
  f.querySelector(`[name=monto_tipo][value=${v.monto_exacto ? 'exacto' : 'estimado'}]`).checked = true;
  setTimeout(() => { f.monto.focus(); f.monto.select(); }, 50);

  const r = await abrirDialogo(dlg);
  if (r === 'borrar') {
    if (!confirm(`¿Quitar "${v.cuentas?.nombre}" de este mes?\n(La cuenta sigue activa para los próximos meses.)`)) return;
    await borrarArchivosDe({ vencId: id });
    const { error } = await sb.from('vencimientos').delete().eq('id', id);
    if (error) return fallo(error, 'quitar');
    return cargarMes();
  }
  if (r !== 'ok') return;
  const cambios = {
    monto: parseMonto(f.monto.value),
    monto_usd: parseMonto(f.monto_usd.value),
    fecha_vencimiento: f.fecha_vencimiento.value,
    estado: f.estado.value,
    fecha_pago: f.fecha_pago.value || null,
    notas: f.notas.value.trim() || null,
    monto_exacto: f.monto_tipo.value === 'exacto',
    saldo_ok: f.saldo_ok.checked,
    saldo_descontado_id: f.saldo_descontado.value || null,
  };
  if ((cambios.estado === 'pagado' || cambios.estado === 'debitado') && !cambios.fecha_pago) cambios.fecha_pago = iso(hoy());
  if (cambios.estado === 'pendiente' || cambios.estado === 'a_revisar') cambios.fecha_pago = null;
  const { error } = await sb.from('vencimientos').update(cambios).eq('id', id);
  if (error) return fallo(error);
  await Promise.all([cargarMes(), cargarSaldos()]);
}

// Al escribir un monto, pasa a "Exacto" (si es un estimado nuevo, se vuelve a elegir "Estimado")
$('#form-venc').addEventListener('input', (e) => {
  if (e.target.name === 'monto' || e.target.name === 'monto_usd') $('#form-venc').querySelector('[name=monto_tipo][value=exacto]').checked = true;
});

// ---------------------------------------------------------------- pagos sueltos
async function editarSuelto(v) {
  const dlg = $('#dlg-suelto'), f = $('#form-suelto');
  f.reset();
  $('#suelto-titulo').textContent = v ? 'Pago único' : 'Nuevo pago único';
  $('#suelto-borrar').hidden = !v;
  $('#suelto-copiar').hidden = !v;
  llenarSelect(f.categoria, 'categorias', v?.categoria || 'Otro');
  llenarSelect(f.medio_pago, 'medios', v?.medio_pago ?? '');
  const hoyIso = iso(hoy());
  const enEsteMes = iso(primerDia(hoy())) === iso(estado.periodo);
  if (v) {
    f.nombre.value = v.nombre ?? '';
    f.fecha_vencimiento.value = v.fecha_vencimiento; f.monto.value = montoTexto(v.monto); f.monto_usd.value = montoTexto(v.monto_usd);
    f.notas.value = v.notas ?? '';
    f.pagado.checked = v.estado === 'pagado' || v.estado === 'debitado';
  } else {
    f.fecha_vencimiento.value = enEsteMes ? hoyIso : iso(estado.periodo);
  }
  renderAdjuntos($('#adj-suelto'), v);
  // Descontado de: lo ya descontado si estaba pagado; si no, la cuenta vinculada al medio elegido
  const yaPago = v && (v.estado === 'pagado' || v.estado === 'debitado');
  const llenarDescontar = () => { f.saldo_descontado.innerHTML = opcionesSaldo(yaPago ? (v.saldo_descontado_id ?? '') : saldoVinculadoDe(f.medio_pago.value)); };
  const verDescontar = () => { $('#suelto-descontar-fila').hidden = !f.pagado.checked; };
  llenarDescontar(); verDescontar();
  f.pagado.onchange = verDescontar;
  f.medio_pago.onchange = (e) => { if (!yaPago && e.target.value !== '__nuevo__') llenarDescontar(); };
  setTimeout(() => f.nombre.focus(), 50);
  const r = await abrirDialogo(dlg);
  if (r === 'borrar') {
    if (!confirm(`¿Eliminar el pago único "${v.nombre}"?`)) return;
    await borrarArchivosDe({ vencId: v.id });
    const { error } = await sb.from('vencimientos').delete().eq('id', v.id);
    if (error) return fallo(error, 'eliminar');
    return cargarMes();
  }
  if (r === 'copiar') return copiarUnico(v);
  if (r !== 'ok') return;
  const fecha = f.fecha_vencimiento.value;
  const pagado = f.pagado.checked;
  const datos = {
    nombre: f.nombre.value.trim(),
    categoria: f.categoria.value,
    medio_pago: f.medio_pago.value || null,
    fecha_vencimiento: fecha,
    periodo: `${fecha.slice(0, 7)}-01`,
    monto: parseMonto(f.monto.value),
    monto_usd: parseMonto(f.monto_usd.value),
    notas: f.notas.value.trim() || null,
    estado: pagado ? (v?.estado === 'debitado' ? 'debitado' : 'pagado') : 'pendiente',
    fecha_pago: pagado ? (v?.fecha_pago || hoyIso) : null,
    saldo_descontado_id: pagado ? (f.saldo_descontado.value || null) : null,
  };
  const { error } = v
    ? await sb.from('vencimientos').update(datos).eq('id', v.id)
    : await sb.from('vencimientos').insert({ ...datos, origen: 'manual' });
  if (error) return fallo(error);
  if (datos.periodo !== iso(estado.periodo)) toast(`Guardado en ${MESES[Number(fecha.slice(5, 7)) - 1]} ${fecha.slice(0, 4)}`);
  else toast(v ? 'Pago único actualizado' : 'Pago único agregado');
  await Promise.all([cargarMes(), cargarSaldos()]);
}
$('#btn-pago-suelto').addEventListener('click', () => editarSuelto(null));

$('#btn-generar').addEventListener('click', async () => {
  const { data, error } = await sb.rpc('generar_mes', { p_periodo: iso(estado.periodo) });
  if (error) return fallo(error, 'generar el mes');
  toast(data ? `Se crearon ${data} vencimientos` : 'No hay cuentas activas para este mes');
  await cargarMes();
});

function cambiarMes(paso) {
  if (estado.reordenando === 'mes') terminarReordenar('mes', false);
  estado.periodo = sumarMeses(estado.periodo, paso);
  irATab('mes');
  cargarMes();
  const t = $('#titulo-mes');
  t.classList.remove('desde-der', 'desde-izq');
  void t.offsetWidth; // reinicia la animación
  t.classList.add(paso > 0 ? 'desde-der' : 'desde-izq');
}
document.querySelectorAll('[data-mes]').forEach((b) => b.addEventListener('click', () => cambiarMes(Number(b.dataset.mes))));

// Deslizar sobre la barra azul cambia de mes: hacia la izquierda = siguiente, hacia la derecha = anterior
(() => {
  const barraMes = $('.barra');
  let x0 = null, y0 = null, t0 = 0;
  barraMes.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || estado.tab !== 'mes' || e.target.closest('.busqueda')) { x0 = null; return; }
    x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; t0 = Date.now();
  }, { passive: true });
  barraMes.addEventListener('touchend', (e) => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
    x0 = null;
    if (Math.abs(dx) >= 50 && Math.abs(dx) > 1.5 * Math.abs(dy) && Date.now() - t0 < 800) cambiarMes(dx < 0 ? 1 : -1);
  }, { passive: true });
  // PC: desplazamiento horizontal del touchpad (o Shift + rueda)
  let acumulado = 0, espera = 0;
  barraMes.addEventListener('wheel', (e) => {
    const dx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : (e.shiftKey ? e.deltaY : 0);
    if (!dx || estado.tab !== 'mes' || e.target.closest('.busqueda')) return;
    e.preventDefault();
    if (Date.now() < espera) return;
    acumulado += dx;
    if (Math.abs(acumulado) >= 60) {
      cambiarMes(acumulado > 0 ? 1 : -1);
      acumulado = 0;
      espera = Date.now() + 450; // un mes por gesto
    }
  }, { passive: false });
})();

// Tarjeta de total: pesos grande, dólares abajo
function datoHTML(titulo, ars, usd, nota = '') {
  return `<div class="dato"><span>${esc(titulo)}</span><strong>${pesos.format(ars)}</strong>` +
    `<small class="usd">${fmtUSD(usd)}</small>${nota ? `<small class="nota">${esc(nota)}</small>` : ''}</div>`;
}
const redondear = (n) => Math.round(n * 100) / 100;
const sumar = (arr, campo) => redondear(arr.reduce((a, x) => a + (Number(x[campo]) || 0), 0));

// ---------------------------------------------------------------- frecuencia de las cuentas
const PASO_FREC = { mensual: 1, bimestral: 2, trimestral: 3, cuatrimestral: 4, semestral: 6, anual: 12 };
const MES_CORTO = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const pasoDe = (c) => PASO_FREC[c.frecuencia] || 1;
function mesesDe(frecuencia, mesInicio) {
  const paso = PASO_FREC[frecuencia] || 1, ini = mesInicio || 1;
  return Array.from({ length: 12 / paso }, (_, k) => ((ini - 1 + k * paso) % 12) + 1).sort((a, b) => a - b);
}
function textoFrecuencia(c) {
  if (c.cuotas && c.cuota_desde) {
    const d = deISO(c.cuota_desde), fin = sumarMeses(d, c.cuotas - 1);
    const mm = (x) => `${MES_CORTO[x.getMonth()]} ${String(x.getFullYear()).slice(2)}`;
    return `${c.cuotas} cuota${c.cuotas === 1 ? '' : 's'} · ${mm(d)} a ${mm(fin)}`;
  }
  const f = c.frecuencia || 'mensual';
  if (f === 'mensual') return '';
  if (f === 'anual') return `anual · ${MES_CORTO[(c.mes_inicio || 1) - 1]}`;
  return `${f} · ${mesesDe(f, c.mes_inicio).map((m) => MES_CORTO[m - 1]).join(', ')}`;
}
// Estimado por mes: las mensuales completas; las demás prorrateadas (un anual de $12.000 suma $1.000)
const estimadoMensual = (arr, campo) => redondear(arr.reduce((a, c) => a + (Number(c[campo]) || 0) / pasoDe(c), 0));

// ---------------------------------------------------------------- vista CUENTAS
function renderCuentas() {
  queueMicrotask(actualizarCompactos);
  const lista = $('#lista-cuentas');
  renderFiltrosActivos('cuentas');
  const base = buscar(filtrar('cuentas', estado.cuentas));
  const act = base.filter((c) => c.activa);
  const inactivas = base.length - act.length;
  const realMes = buscar(filtrar('mes', estado.vencimientos, estado.filtros.cuentas));
  $('#resumen-cuentas').innerHTML = estado.cuentas.length
    ? datoHTML('Total estimado por mes', estimadoMensual(act, 'monto_estimado'), estimadoMensual(act, 'monto_estimado_usd'),
        `${act.length} activa${act.length === 1 ? '' : 's'}${act.some((c) => pasoDe(c) > 1) ? ' · no mensuales prorrateadas' : ''}${inactivas ? ` · ${inactivas} inactiva${inactivas === 1 ? '' : 's'} no suma${inactivas === 1 ? '' : 'n'}` : ''}`) +
      datoHTML('Real de este mes', sumar(realMes, 'monto'), sumar(realMes, 'monto_usd'),
        `${MESES[estado.periodo.getMonth()]} ${estado.periodo.getFullYear()}`)
    : '';
  if (!estado.cuentas.length) {
    lista.innerHTML = '<div class="vacio"><p>Cargá tus tarjetas, servicios e impuestos una sola vez.<br>Después cada mes se generan solos.</p></div>';
    return;
  }
  if (!base.length) { lista.innerHTML = `<div class="vacio"><p>Ninguna cuenta coincide con ${estado.busqueda ? 'la búsqueda' : 'el filtro'}.</p></div>`; return; }
  const re = estado.reordenando === 'cuentas';
  lista.classList.toggle('reordenando', re);
  const vista = ordenar('cuentas', base);
  const activas = vista.filter((c) => c.activa).length;
  const itemCuenta = (c, i) => `
    <div class="item ${c.activa ? '' : 'inactiva'}" data-cuenta="${c.id}">
      <div class="dia"><b>${c.dia_vencimiento}</b><small>día</small></div>
      <div class="info">
        <div class="nombre">${resaltar(c.nombre)}${textoFrecuencia(c) ? `<span class="chip frec">${esc(textoFrecuencia(c))}</span>` : ''}${c.debito_automatico ? '<span class="chip">débito auto</span>' : ''}${c.activa ? '' : '<span class="chip">inactiva</span>'}</div>
        <div class="sub">${esc([c.categoria, c.medio_pago].filter(Boolean).join(' · '))}</div>
      </div>
      <div class="monto">${c.monto_estimado == null && c.monto_estimado_usd == null ? '—' : montoHTML(c.monto_estimado, c.monto_estimado_usd).html}</div>
      ${re ? (c.activa ? flechasHTML('cuentas', c, i, activas) : flechasHTML('cuentas', c, i - activas, vista.length - activas)) : ''}
    </div>`;
  if (!re && estado.agrupar.cuentas !== 'ninguno') {
    lista.innerHTML = agruparPor(vista, estado.agrupar.cuentas).map((g) => {
      const act = g.items.filter((c) => c.activa);
      return encabezadoGrupo(g.nombre, g.items.length, estimadoMensual(act, 'monto_estimado'), estimadoMensual(act, 'monto_estimado_usd'), 'por mes ') +
        g.items.map((c) => itemCuenta(c, 0)).join('');
    }).join('');
  } else lista.innerHTML = vista.map(itemCuenta).join('');
}

$('#lista-cuentas').addEventListener('click', (e) => {
  const mv = e.target.closest('[data-mover]');
  if (mv) return mover('cuentas', mv.dataset.id, Number(mv.dataset.mover));
  if (estado.reordenando === 'cuentas') return;
  const it = e.target.closest('[data-cuenta]');
  if (it) editarCuenta(estado.cuentas.find((c) => c.id === it.dataset.cuenta));
});
$('#btn-nueva-cuenta').addEventListener('click', () => editarCuenta(null));

function mostrarMesInicio() {
  const f = $('#form-cuenta'), frec = f.frecuencia.value;
  $('#bloque-mes-inicio').hidden = frec === 'mensual';
  $('#mes-inicio-tit').firstChild.textContent = frec === 'anual' ? 'Mes en que vence ' : 'Uno de los meses en que vence ';
  $('#meses-frecuencia').textContent = frec === 'mensual' ? '' :
    `Vence en: ${mesesDe(frec, Number(f.mes_inicio.value)).map((m) => MESES[m - 1]).join(', ')}.`;
}
$('#form-cuenta').frecuencia.addEventListener('change', mostrarMesInicio);
// Cuotas: siempre mensuales; se muestra de qué mes a qué mes van y cuál cae en el mes actual
function mostrarCuotas() {
  const f = $('#form-cuenta'), on = f.en_cuotas.checked;
  $('#bloque-cuotas').hidden = !on;
  f.cuotas.required = f.cuota_desde.required = on;
  f.frecuencia.disabled = on;
  if (on) { f.frecuencia.value = 'mensual'; mostrarMesInicio(); }
  const n = Number(f.cuotas.value), desde = f.cuota_desde.value;
  if (!on || !n || !desde) { $('#cuotas-ayuda').textContent = on ? 'Indicá cuántas cuotas son y en qué mes vence la primera.' : ''; return; }
  const d = deISO(desde + '-01'), fin = sumarMeses(d, n - 1), hoyMes = primerDia(hoy());
  const actual = (hoyMes.getFullYear() - d.getFullYear()) * 12 + hoyMes.getMonth() - d.getMonth() + 1;
  $('#cuotas-ayuda').textContent = `De ${MESES[d.getMonth()]} ${d.getFullYear()} a ${MESES[fin.getMonth()]} ${fin.getFullYear()}. `
    + (actual < 1 ? 'Todavía no empezó.' : actual > n ? 'Ya terminó: la cuenta queda inactiva.' : `Este mes es la cuota ${actual} de ${n}.`)
    + ' Después de la última, la cuenta se desactiva sola.';
}
['en_cuotas', 'cuotas', 'cuota_desde'].forEach((n) => $('#form-cuenta')[n].addEventListener('input', mostrarCuotas));
$('#form-cuenta').mes_inicio.addEventListener('change', mostrarMesInicio);

async function editarCuenta(c) {
  const dlg = $('#dlg-cuenta'); const f = $('#form-cuenta');
  f.reset();
  $('#cuenta-titulo').textContent = c ? 'Editar cuenta' : 'Nueva cuenta';
  $('#cuenta-borrar').hidden = !c;
  $('#cuenta-anticipada').hidden = !c;
  pintarFuturosDeCuenta(c);
  llenarSelect(f.categoria, 'categorias', c?.categoria ?? 'Tarjeta');
  f.frecuencia.value = c?.frecuencia || 'mensual';
  f.mes_inicio.value = String(c?.mes_inicio || estado.periodo.getMonth() + 1);
  mostrarMesInicio();
  f.en_cuotas.checked = !!c?.cuotas;
  f.cuotas.value = c?.cuotas ?? '';
  f.cuota_desde.value = c?.cuota_desde ? c.cuota_desde.slice(0, 7) : iso(primerDia(hoy())).slice(0, 7);
  mostrarCuotas();
  llenarSelect(f.medio_pago, 'medios', c?.medio_pago ?? '');
  if (c) {
    f.nombre.value = c.nombre;
    f.dia_vencimiento.value = c.dia_vencimiento; f.monto_estimado.value = montoTexto(c.monto_estimado); f.monto_estimado_usd.value = montoTexto(c.monto_estimado_usd);
    f.debito_automatico.checked = c.debito_automatico;
    f.alias_email.value = c.alias_email ?? ''; f.notas.value = c.notas ?? ''; f.activa.checked = c.activa;
  }
  const r = await abrirDialogo(dlg);
  if (r === 'anticipada') return abrirAnticipada(c);
  if (r === 'borrar') {
    if (!confirm(`¿Eliminar "${c.nombre}" y TODO su historial de vencimientos?\n\nSi solo dejaste de pagarla, mejor destildá "Activa".`)) return;
    await borrarArchivosDe({ cuentaId: c.id });
    const { error } = await sb.from('cuentas').delete().eq('id', c.id);
    if (error) return fallo(error, 'eliminar');
    await Promise.all([cargarCuentas(), cargarMes()]);
    return;
  }
  if (r !== 'ok') return;
  const datos = {
    nombre: f.nombre.value.trim(),
    categoria: f.categoria.value,
    dia_vencimiento: Number(f.dia_vencimiento.value),
    monto_estimado: parseMonto(f.monto_estimado.value),
    monto_estimado_usd: parseMonto(f.monto_estimado_usd.value),
    medio_pago: f.medio_pago.value || null,
    frecuencia: f.en_cuotas.checked ? 'mensual' : f.frecuencia.value,
    mes_inicio: f.en_cuotas.checked || f.frecuencia.value === 'mensual' ? null : Number(f.mes_inicio.value),
    cuotas: f.en_cuotas.checked ? Number(f.cuotas.value) : null,
    cuota_desde: f.en_cuotas.checked ? `${f.cuota_desde.value}-01` : null,
    debito_automatico: f.debito_automatico.checked,
    alias_email: f.alias_email.value.trim() || null,
    notas: f.notas.value.trim() || null,
    activa: f.activa.checked,
  };
  const { error } = c
    ? await sb.from('cuentas').update(datos).eq('id', c.id)
    : await sb.from('cuentas').insert(datos);
  if (error) return fallo(error);
  // Si cambió el monto estimado: ofrecer aplicarlo a los meses ya generados que siguen estimados (de este mes en adelante)
  if (c && (c.monto_estimado !== datos.monto_estimado || (c.monto_estimado_usd ?? null) !== datos.monto_estimado_usd)) {
    const { data: afect } = await sb.from('vencimientos').select('id, periodo')
      .eq('cuenta_id', c.id).eq('monto_exacto', false).gte('periodo', iso(primerDia(hoy()))).order('periodo');
    if (afect?.length) {
      const meses = afect.map((x) => `${MESES[Number(x.periodo.slice(5, 7)) - 1]} ${x.periodo.slice(0, 4)}`).join(', ');
      if (confirm(`¿Aplicar el nuevo estimado también a ${afect.length === 1 ? 'este mes ya generado, que sigue estimado' : 'estos meses ya generados, que siguen estimados'}?\n\n${meses}\n\n(Los que ya tienen el monto exacto no se tocan.)`)) {
        const r3 = await sb.from('vencimientos').update({ monto: datos.monto_estimado, monto_usd: datos.monto_estimado_usd })
          .in('id', afect.map((x) => x.id));
        if (r3.error) fallo(r3.error, 'aplicar el estimado');
      }
    }
  }
  // Si cambió la frecuencia, se quitan los pendientes automáticos que ya no corresponden (de este mes en adelante)
  let quitados = 0;
  if (c && (c.frecuencia !== datos.frecuencia || (c.mes_inicio ?? null) !== datos.mes_inicio
    || (c.cuotas ?? null) !== datos.cuotas || (c.cuota_desde ?? null) !== datos.cuota_desde)) {
    const r2 = await sb.rpc('ajustar_frecuencia', { p_cuenta: c.id });
    quitados = r2.data || 0;
  }
  // Una cuenta nueva (o reactivada) se suma al mes en curso, si le toca
  await sb.rpc('generar_mes', { p_periodo: iso(primerDia(hoy())) });
  await sb.rpc('actualizar_debitos');
  const cuotaHoy = datos.cuotas ? (() => { const d = deISO(datos.cuota_desde), h = primerDia(hoy());
    const k = (h.getFullYear() - d.getFullYear()) * 12 + h.getMonth() - d.getMonth(); return k >= 0 && k < datos.cuotas; })() : true;
  const tocaHoy = cuotaHoy && mesesDe(datos.frecuencia, datos.mes_inicio).includes(hoy().getMonth() + 1);
  toast(c ? `Cuenta actualizada${quitados === 1 ? ' · se quitó 1 vencimiento que ya no corresponde' : quitados > 1 ? ` · se quitaron ${quitados} vencimientos que ya no corresponden` : ''}`
    : tocaHoy ? 'Cuenta creada y agregada a este mes'
    : datos.cuotas ? `Cuenta creada · ${textoFrecuencia(datos)}`
    : `Cuenta creada · vence en ${mesesDe(datos.frecuencia, datos.mes_inicio).map((m) => MESES[m - 1]).join(', ')}`);
  await Promise.all([cargarCuentas(), cargarMes()]);
}

// ---------------------------------------------------------------- vista LIQUIDEZ
function renderSaldos() {
  queueMicrotask(actualizarCompactos);
  const lista = $('#lista-saldos');
  const visibles = buscar(estado.saldos);
  const suman = visibles.filter((s) => s.incluir_en_liquidez), noSuman = visibles.filter((s) => !s.incluir_en_liquidez);
  const porMoneda = sumaSaldos;
  $('#resumen-saldos').innerHTML = estado.saldos.length
    ? datoHTML('Disponible', porMoneda(suman, 'ARS'), porMoneda(suman, 'USD'), `${suman.length} suman a la liquidez`) +
      (noSuman.length
        ? datoHTML('No suman', porMoneda(noSuman, 'ARS'), porMoneda(noSuman, 'USD'), `${noSuman.length} reservado${noSuman.length === 1 ? '' : 's'}`)
        : datoHTML('Total general', porMoneda(visibles, 'ARS'), porMoneda(visibles, 'USD'), 'todos los saldos'))
    : '';
  if (!estado.saldos.length) {
    lista.innerHTML = '<div class="vacio"><p>Agregá tus cuentas bancarias, efectivo y billeteras para ver cuánto te queda después de pagar.</p></div>';
  } else {
    const iconos = { banco: '🏦', efectivo: '💵', billetera: '📱', otro: '•' };
    const re = estado.reordenando === 'saldos';
    lista.classList.toggle('reordenando', re);
    const vista = ordenar('saldos', visibles);
    if (!vista.length) lista.innerHTML = '<div class="vacio"><p>Ningún saldo coincide con la búsqueda.</p></div>';
    else lista.innerHTML = vista.map((s, i) => {
      const fecha = new Date(s.actualizado_en);
      return `
      <div class="item ${s.incluir_en_liquidez ? '' : 'inactiva'} ${s.moneda === 'CLP' ? 'saldo-clp' : s.moneda === 'USD' ? 'saldo-usd' : 'saldo-ars'}" data-saldo="${s.id}">
        <div class="dia"><b>${iconos[s.tipo] ?? '•'}</b></div>
        <div class="info">
          <div class="nombre">${resaltar(s.nombre)}</div>
          <div class="sub">Actualizado ${fecha.toLocaleDateString('es-AR', { day: 'numeric', month: 'short' })}</div>
        </div>
        <div class="monto">${s.moneda === 'CLP'
          ? `<span class="monto-clp">${fmtCLP(s.saldo)}</span>${clpPorUsd() ? fmtUSD(usdDeCLP(s.saldo)) : '<small class="sin-cotiz">sin cotización</small>'}`
          : s.moneda === 'USD' ? fmtUSD(s.saldo) : pesos.format(s.saldo)}</div>
        ${re ? flechasHTML('saldos', s, i, vista.length) : ''}
      </div>`;
    }).join('');
  }
  if (estado.vencimientos) renderMes();
}

$('#lista-saldos').addEventListener('click', (e) => {
  const mv = e.target.closest('[data-mover]');
  if (mv) return mover('saldos', mv.dataset.id, Number(mv.dataset.mover));
  if (estado.reordenando === 'saldos') return;
  const it = e.target.closest('[data-saldo]');
  if (it) editarSaldo(estado.saldos.find((s) => s.id === it.dataset.saldo));
});
$('#btn-nuevo-saldo').addEventListener('click', () => editarSaldo(null));

async function editarSaldo(s) {
  const dlg = $('#dlg-saldo'); const f = $('#form-saldo');
  f.reset();
  $('#saldo-titulo').textContent = s ? s.nombre : 'Nuevo saldo';
  $('#saldo-borrar').hidden = !s;
  if (s) {
    f.nombre.value = s.nombre; f.tipo.value = s.tipo; f.moneda.value = s.moneda ?? 'ARS';
    f.saldo.value = montoTexto(s.saldo); f.incluir_en_liquidez.checked = s.incluir_en_liquidez;
    setTimeout(() => { f.saldo.focus(); f.saldo.select(); }, 50);
  }
  const ayudaCLP = () => {
    const el = $('#saldo-ayuda-clp');
    el.hidden = f.moneda.value !== 'CLP';
    const n = parseMonto(f.saldo.value);
    el.textContent = 'Cargá el saldo en pesos chilenos: la app lo muestra y lo suma convertido a dólares con la cotización del día'
      + (clpPorUsd() && n ? ` (hoy ≈ ${fmtUSD(usdDeCLP(n))}, a ${new Intl.NumberFormat('es-AR').format(clpPorUsd())} CLP por US$).` : '.');
  };
  f.moneda.onchange = ayudaCLP; f.saldo.oninput = ayudaCLP; ayudaCLP();
  const r = await abrirDialogo(dlg);
  if (r === 'borrar') {
    if (!confirm(`¿Eliminar "${s.nombre}"?`)) return;
    const { error } = await sb.from('saldos').delete().eq('id', s.id);
    if (error) return fallo(error, 'eliminar');
    return cargarSaldos();
  }
  if (r !== 'ok') return;
  const datos = {
    nombre: f.nombre.value.trim(),
    tipo: f.tipo.value,
    moneda: f.moneda.value,
    saldo: parseMonto(f.saldo.value) ?? 0,
    incluir_en_liquidez: f.incluir_en_liquidez.checked,
    actualizado_en: new Date().toISOString(),
  };
  const { error } = s
    ? await sb.from('saldos').update(datos).eq('id', s.id)
    : await sb.from('saldos').insert(datos);
  if (error) return fallo(error);
  await cargarSaldos();
}

// ---------------------------------------------------------------- pestañas
// Título de la barra: el mes en la pestaña Mes; el nombre de la pestaña en las otras
function actualizarTitulo() {
  const t = estado.tab || 'mes';
  $('#titulo-mes').textContent = t === 'mes'
    ? `${MESES[estado.periodo.getMonth()]} ${estado.periodo.getFullYear()}`
    : { cuentas: 'Cuentas', liquidez: 'Liquidez', adheridos: 'Débitos adheridos' }[t];
  document.body.dataset.tab = t;
}

function irATab(tab) {
  cerrarMenu();
  queueMicrotask(actualizarFab);
  if (estado.reordenando && estado.reordenando !== tab.replace('liquidez', 'saldos')) terminarReordenar(estado.reordenando, false);
  estado.tab = tab;
  document.querySelectorAll('.tab').forEach((t) => (t.hidden = t.id !== `tab-${tab}`));
  document.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('activa', b.dataset.tab === tab));
  actualizarTitulo();
}
document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => irATab(b.dataset.tab)));

// Al volver a la app (ej. desde otra pestaña o del fondo en el celular), refrescar
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && estado.dentro) {
    sb.rpc('actualizar_debitos').then(() => Promise.all([cargarSaldos(), cargarMes()]));
  }
});

prepararSelectorOrden('mes', () => renderMes());
for (const lista of ['mes', 'cuentas']) {
  const sel = $(`#agrupar-${lista}`);
  sel.innerHTML = OPCIONES_AGRUPAR[lista].map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
  sel.value = estado.agrupar[lista];
  sel.addEventListener('change', () => {
    estado.agrupar[lista] = sel.value;
    guardarPref(`agrupar.${lista}`, sel.value);
    renderDe(lista)();
  });
}
prepararSelectorOrden('cuentas', () => { renderCuentas(); renderMes(); });
prepararSelectorOrden('saldos', () => renderSaldos());

// ---------------------------------------------------------------- exportar a Excel / PDF
const ESTADOS = { pendiente: 'Pendiente', pagado: 'Pagado', debitado: 'Debitado', a_revisar: 'A revisar' };
const TIPOS_SALDO = { banco: 'Banco', efectivo: 'Efectivo', billetera: 'Billetera virtual', otro: 'Otro' };
const siNo = (b) => (b ? 'Sí' : 'No');
const num = (n) => (n == null || n === '' ? null : Number(n));
const nombreMes = () => `${MESES[estado.periodo.getMonth()]} ${estado.periodo.getFullYear()}`;
const totalesTexto = (ars, usd) => `${pesos.format(ars)}  ·  ${fmtUSD(usd)}`.replace(/\u00a0/g, ' ');

function tablaMes() {
  const t = calcularMes();
  const ord = ordenar('mes', t.vs);
  const esHecho = (v) => v.estado === 'pagado' || v.estado === 'debitado';
  const modo = estado.agrupar.mes;
  const vs = modo === 'estado' ? [...ord.filter((v) => !esHecho(v)), ...ord.filter(esHecho)]
    : modo === 'categoria' || modo === 'medio' ? agruparPor(ord, modo).flatMap((g) => g.items) : ord;
  const hechos = t.hechos, fA = t.faltaA, fU = t.faltaU;
  const tituloLiq = t.vinculados.length ? 'Saldo vinculado' : 'Liquidez';
  const tituloQueda = t.depositar ? 'A depositar' : 'Queda';
  const qA = t.depositar ? Math.max(0, -t.quedaA) : t.quedaA, qU = t.depositar ? Math.max(0, -t.quedaU) : t.quedaU;
  const filtro = describirFiltro('mes');
  return {
    titulo: `Vencimientos — ${nombreMes()}`,
    subtitulo: `${vs.length} vencimientos · ${t.pend.length} por pagar · ${hechos.length} pagados${filtro ? ` · ${filtro}` : ''}`,
    archivo: `Vencimientos GLC - Mes ${iso(estado.periodo).slice(0, 7)}${filtro ? ' (filtrado)' : ''}`,
    hoja: nombreMes(), horizontal: true,
    resumenNum: [
      { etiqueta: 'Falta pagar', ars: fA, usd: fU },
      { etiqueta: 'Pagado', ars: t.pagoA, usd: t.pagoU },
      { etiqueta: tituloLiq, ars: t.liqA, usd: t.liqU },
      { etiqueta: tituloQueda, ars: qA, usd: qU },
    ],
    marcas: vs.map((v) => (esHecho(v) ? 'hecho' : claseVenc(v) === 'vencido' ? 'vencido' : claseVenc(v) === 'proximo' ? 'pronto' : null)),
    resumen: [
      ['Falta pagar', totalesTexto(fA, fU)],
      ['Pagado', totalesTexto(t.pagoA, t.pagoU)],
      [tituloLiq, totalesTexto(t.liqA, t.liqU)],
      [tituloQueda, totalesTexto(qA, qU)],
    ],
    columnas: [
      { titulo: 'Vence', tipo: 'fecha', ancho: 13 }, { titulo: 'Cuenta', tipo: 'texto', ancho: 28 },
      { titulo: 'Categoría', tipo: 'texto', ancho: 14 }, { titulo: 'Medio de pago', tipo: 'texto', ancho: 36 },
      { titulo: 'Monto $', tipo: 'pesos', ancho: 18 }, { titulo: 'Monto US$', tipo: 'usd', ancho: 14 },
      { titulo: 'Estado', tipo: 'estado', ancho: 13 }, { titulo: 'Pagado el', tipo: 'fecha', ancho: 13 },
      { titulo: 'Notas', tipo: 'texto', ancho: 24 },
    ],
    filas: vs.map((v) => [v.fecha_vencimiento, (v.cuentas?.nombre ?? v.nombre ?? '') + (v.cuenta_id ? '' : ' (único)'), v.cuentas?.categoria ?? v.categoria ?? '', v.cuentas?.medio_pago ?? v.medio_pago ?? '',
      num(v.monto), num(v.monto_usd), claseVenc(v) === 'vencido' ? 'Vencido' : ESTADOS[v.estado] ?? v.estado, v.fecha_pago, v.notas ?? '']),
    totales: [
      [null, 'Por pagar', null, null, fA, fU, null, null, null],
      [null, 'Pagado', null, null, sumar(hechos, 'monto'), sumar(hechos, 'monto_usd'), null, null, null],
      [null, 'Total del mes', null, null, sumar(vs, 'monto'), sumar(vs, 'monto_usd'), null, null, null],
    ],
  };
}

function tablaCuentas() {
  const vista = ordenar('cuentas', buscar(filtrar('cuentas', estado.cuentas))), act = vista.filter((c) => c.activa);
  const realMes = buscar(filtrar('mes', estado.vencimientos, estado.filtros.cuentas));
  const filtro = describirFiltro('cuentas');
  return {
    titulo: 'Cuentas',
    subtitulo: `${vista.length} cuentas · ${act.length} activas · al ${iso(hoy()).split('-').reverse().join('/')}${filtro ? ` · ${filtro}` : ''}`,
    archivo: `Vencimientos GLC - Cuentas ${iso(hoy())}${filtro ? ' (filtrado)' : ''}`, hoja: 'Cuentas', horizontal: true,
    resumenNum: [
      { etiqueta: 'Estimado por mes (activas)', ars: estimadoMensual(act, 'monto_estimado'), usd: estimadoMensual(act, 'monto_estimado_usd') },
      { etiqueta: 'Real de ' + nombreMes(), ars: sumar(realMes, 'monto'), usd: sumar(realMes, 'monto_usd') },
    ],
    marcas: vista.map((c) => (c.activa ? null : 'hecho')),
    resumen: [['Total estimado por mes (activas)', totalesTexto(estimadoMensual(act, 'monto_estimado'), estimadoMensual(act, 'monto_estimado_usd'))]],
    columnas: [
      { titulo: 'Cuenta', tipo: 'texto', ancho: 28 }, { titulo: 'Categoría', tipo: 'texto', ancho: 14 },
      { titulo: 'Día de vto.', tipo: 'numero', ancho: 10 }, { titulo: 'Frecuencia', tipo: 'texto', ancho: 22 }, { titulo: 'Monto est. $', tipo: 'pesos', ancho: 18 },
      { titulo: 'Monto est. US$', tipo: 'usd', ancho: 14 }, { titulo: 'Medio de pago', tipo: 'texto', ancho: 36 },
      { titulo: 'Débito aut.', tipo: 'sino', ancho: 12 }, { titulo: 'Activa', tipo: 'sino', ancho: 10 },
      { titulo: 'Notas', tipo: 'texto', ancho: 24 },
    ],
    filas: vista.map((c) => [c.nombre, c.categoria, c.dia_vencimiento, textoFrecuencia(c) || 'mensual', num(c.monto_estimado), num(c.monto_estimado_usd),
      c.medio_pago ?? '', siNo(c.debito_automatico), siNo(c.activa), c.notas ?? '']),
    totales: [[ 'Estimado por mes (activas)', null, null, null, estimadoMensual(act, 'monto_estimado'), estimadoMensual(act, 'monto_estimado_usd'), null, null, null, null ]],
  };
}

function tablaSaldos() {
  const vista = ordenar('saldos', buscar(estado.saldos));
  const tot = sumaSaldos;
  const suman = vista.filter((s) => s.incluir_en_liquidez), noSuman = vista.filter((s) => !s.incluir_en_liquidez);
  const totales = [['Disponible (suman)', null, null, tot(suman, 'ARS'), tot(suman, 'USD'), null, null]];
  if (noSuman.length) totales.push(['No suman', null, null, tot(noSuman, 'ARS'), tot(noSuman, 'USD'), null, null]);
  totales.push(['Total general', null, null, tot(vista, 'ARS'), tot(vista, 'USD'), null, null]);
  return {
    titulo: 'Liquidez',
    subtitulo: `${vista.length} saldos · al ${iso(hoy()).split('-').reverse().join('/')}`,
    archivo: `Vencimientos GLC - Liquidez ${iso(hoy())}`, hoja: 'Liquidez', horizontal: false,
    resumenNum: [
      { etiqueta: 'Disponible', ars: tot(suman, 'ARS'), usd: tot(suman, 'USD') },
      ...(noSuman.length ? [{ etiqueta: 'No suman', ars: tot(noSuman, 'ARS'), usd: tot(noSuman, 'USD') }] : []),
      { etiqueta: 'Total general', ars: tot(vista, 'ARS'), usd: tot(vista, 'USD') },
    ],
    marcas: vista.map((s) => (s.incluir_en_liquidez ? null : 'hecho')),
    resumen: [['Disponible', totalesTexto(tot(suman, 'ARS'), tot(suman, 'USD'))],
              ['Total general', totalesTexto(tot(vista, 'ARS'), tot(vista, 'USD'))]],
    columnas: [
      { titulo: 'Nombre', tipo: 'texto', ancho: 26 }, { titulo: 'Tipo', tipo: 'texto', ancho: 16 },
      { titulo: 'Moneda', tipo: 'texto', ancho: 11 }, { titulo: 'Saldo $', tipo: 'pesos', ancho: 18 },
      { titulo: 'Saldo US$', tipo: 'usd', ancho: 14 }, { titulo: 'Suma a liquidez', tipo: 'sino', ancho: 15 },
      { titulo: 'Actualizado', tipo: 'fecha', ancho: 13 },
    ],
    filas: vista.map((s) => {
      const usd = s.moneda === 'USD', clp = s.moneda === 'CLP';
      return [s.nombre, TIPOS_SALDO[s.tipo] ?? s.tipo, clp ? fmtCLP(s.saldo) : usd ? 'US$' : '$',
        usd || clp ? null : num(s.saldo), usd ? num(s.saldo) : clp ? (clpPorUsd() ? redondear(usdDeCLP(s.saldo)) : null) : null,
        siNo(s.incluir_en_liquidez), s.actualizado_en ? iso(new Date(s.actualizado_en)) : null];
    }),
    totales,
  };
}

document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-exportar]');
  if (!b) return;
  cerrarMenu();
  const lista = b.dataset.exportar === 'actual' ? listaActual() : b.dataset.exportar;
  const tabla = { mes: tablaMes, cuentas: tablaCuentas, saldos: tablaSaldos, adheridos: tablaAdheridos }[lista]();
  if (!tabla.filas.length) return toast('No hay nada para descargar en esta lista');
  const botones = document.querySelectorAll('[data-exportar]');
  botones.forEach((x) => (x.disabled = true));
  try {
    const m = await import(`./exportar.js?v=${VERSION}`);
    await (b.dataset.formato === 'pdf' ? m.descargarPDF(tabla) : m.descargarExcel(tabla));
    toast('Descarga lista');
  } catch (err) {
    fallo(err, 'generar el archivo');
  } finally {
    botones.forEach((x) => (x.disabled = false));
  }
});

// ---------------------------------------------------------------- cabecera fija
// La altura real de la barra azul (cambia con el tamaño de pantalla) para que los totales queden justo debajo
const barra = $('.barra');
const medirBarra = () => document.documentElement.style.setProperty('--alto-barra', `${barra.offsetHeight}px`);
new ResizeObserver(medirBarra).observe(barra);
medirBarra();
// Sombra suave cuando la lista pasa por debajo de los totales
window.addEventListener('scroll', () => {
  document.querySelectorAll('.tab:not([hidden]) .fijo').forEach((f) => f.classList.toggle('con-sombra', window.scrollY > 4));
}, { passive: true });

// ---------------------------------------------------------------- plegar totales (celular)
function ponerPlegado(sí) {
  document.body.classList.toggle('plegado', sí);
  guardarPref('plegado', sí ? '1' : '0');
  actualizarCompactos();
}
// Línea resumida: el primer y el último total de cada pestaña ("Falta pagar $ … · Queda $ …")
function actualizarCompactos() {
  document.querySelectorAll('.fijo').forEach((f) => {
    const datos = [...f.querySelectorAll('.resumen .dato')];
    const elegidos = datos.length > 1 ? [datos[0], datos.at(-1)] : datos;
    const partes = elegidos.map((d) => {
      const fuerte = d.querySelector('strong');
      const neg = fuerte?.classList.contains('negativo') || (fuerte?.textContent || '').trim().startsWith('-');
      const corto = { 'Falta pagar': 'Falta', 'Total estimado por mes': 'Estimado', 'Real de este mes': 'Real', 'Total general': 'Total' };
      const etiqueta = (d.querySelector('span')?.textContent || '').trim();
      const monto = (fuerte?.textContent || '').replace(/,\d{2}$/, ''); // sin centavos, para que entre en una línea
      return `${esc(corto[etiqueta] ?? etiqueta)} <b class="${neg ? 'neg' : ''}">${esc(monto)}</b>`;
    });
    f.querySelector('.compacto').innerHTML = `<span class="linea">${partes.join(' · ') || 'Totales'}</span><span class="abrir" aria-hidden="true">▾</span>`;
  });
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('[data-plegar]')) return;
  ponerPlegado(!document.body.classList.contains('plegado'));
});
document.body.classList.toggle('plegado', leerPref('plegado', '0') === '1');

// ---------------------------------------------------------------- menú ⋮
const menu = $('#menu'), btnMenu = $('#btn-menu');
const NIVELES_LETRA = [0.85, 0.92, 1, 1.08, 1.16, 1.25];
const NOMBRE_TAB = { mes: 'este mes', cuentas: 'las cuentas', liquidez: 'la liquidez', adheridos: 'los débitos adheridos' };
const listaActual = () => ({ mes: 'mes', cuentas: 'cuentas', liquidez: 'saldos', adheridos: 'adheridos' }[estado.tab]);

function letraActual() { const z = parseFloat(leerPref('letra', '1')) || 1; return NIVELES_LETRA.includes(z) ? z : 1; }
function ponerLetra(z) {
  guardarPref('letra', String(z));
  document.documentElement.style.zoom = z === 1 ? '' : String(z);
  medirBarra();
  const o = $('#letra-actual'); if (o) o.textContent = `${Math.round(z * 100)}%`;
}

function abrirMenu() {
  const lista = listaActual(), actual = estado.orden[lista];
  let html = OPCIONES_ORDEN[lista] ? '<div class="titulo-sec">Ordenar</div>' + OPCIONES_ORDEN[lista].map(([v, t]) =>
    `<button class="opcion ${actual === v ? 'elegida' : ''}" role="menuitemradio" aria-checked="${actual === v}" data-menu-orden="${v}"><span class="marca">${actual === v ? '✓' : ''}</span>${t}</button>`).join('') : '';
  if (lista === 'mes' || lista === 'cuentas') {
    html += '<hr><div class="titulo-sec">Agrupar por</div>' + OPCIONES_AGRUPAR[lista].map(([v, t]) => {
      const sel = estado.agrupar[lista] === v;
      return `<button class="opcion ${sel ? 'elegida' : ''}" role="menuitemradio" aria-checked="${sel}" data-menu-agrupar="${v}"><span class="marca">${sel ? '✓' : ''}</span>${t}</button>`;
    }).join('');
  }
  if (actual === 'personal') html += '<button class="opcion" role="menuitem" data-menu-reordenar><span class="marca">↕</span>Reordenar…</button>';
  if (lista === 'mes' || lista === 'cuentas') {
    const n = cantidadFiltros(lista);
    html += `<hr><button class="opcion ${n ? 'elegida' : ''}" role="menuitem" data-menu-filtrar><span class="marca">⚲</span>Filtrar…${n ? ` (${n} activo${n === 1 ? '' : 's'})` : ''}</button>`;
    if (lista === 'mes') {
      const on = estado.filtros.mes.sinExacto, cant = estado.vencimientos.filter(faltaExacto).length;
      html += `<button class="opcion ${on ? 'elegida' : ''}" role="menuitemcheckbox" aria-checked="${on}" data-menu-sinexacto><span class="marca">${on ? '✓' : '≈'}</span>Falta monto exacto (${cant})</button>`;
    }
  }
  html += `${html ? '<hr>' : ''}<div class="titulo-sec">Descargar ${NOMBRE_TAB[estado.tab]}</div>
    <button class="opcion" role="menuitem" data-exportar="actual" data-formato="xlsx"><span class="marca">⬇</span>Excel</button>
    <button class="opcion" role="menuitem" data-exportar="actual" data-formato="pdf"><span class="marca">⬇</span>PDF</button>
    <hr><div class="titulo-sec">Configuración</div>
    <button class="opcion" role="menuitem" data-menu-lista="categorias"><span class="marca">▤</span>Categorías…</button>
    <button class="opcion" role="menuitem" data-menu-lista="medios"><span class="marca">▤</span>Medios de pago…</button>
    <button class="opcion" role="menuitem" data-menu-avisos><span class="marca">🔔</span>Avisos…</button>
    ${htmlEspacio()}
    <button class="opcion" role="menuitem" data-menu-drive><span class="marca">⇪</span>Pasar adjuntos a Google Drive</button>
    <div class="sub-sec">Tema</div>
    ${[['auto', 'Automático (como el sistema)'], ['claro', '☀️ Claro'], ['oscuro', '🌙 Oscuro']].map(([k, t]) => {
      const sel = leerPref('tema', 'auto') === k;
      return `<button class="opcion ${sel ? 'elegida' : ''}" role="menuitemradio" aria-checked="${sel}" data-menu-tema="${k}"><span class="marca">${sel ? '✓' : ''}</span>${t}</button>`;
    }).join('')}
    <div class="sub-sec solo-cel-bloque">Botón + en el celular</div>
    ${[['ocultar', 'Se oculta al bajar'], ['achicar', 'Se achica al bajar']].map(([k, t]) => {
      const sel = modoFab() === k;
      return `<button class="opcion solo-cel-bloque ${sel ? 'elegida' : ''}" role="menuitemradio" aria-checked="${sel}" data-menu-fab="${k}"><span class="marca">${sel ? '✓' : ''}</span>${t}</button>`;
    }).join('')}
    <div class="sub-sec">Tamaño de letra</div>
    <div class="letra"><button class="btn chico" data-letra="-1" aria-label="Achicar letra">A−</button>
      <output id="letra-actual">${Math.round(letraActual() * 100)}%</output>
      <button class="btn chico" data-letra="1" aria-label="Agrandar letra">A+</button>
      <button class="btn chico" data-letra="0">Normal</button></div>
    <hr><button class="opcion salir" role="menuitem" data-menu-salir><span class="marca">⎋</span>Cerrar sesión</button>
    <div class="version">Vencimientos GLC · versión ${VERSION}</div>`;
  const scroll = menu.hidden ? 0 : menu.scrollTop;
  menu.innerHTML = html;
  const r = btnMenu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 268))}px`;
  menu.hidden = false;
  menu.scrollTop = scroll;
  btnMenu.setAttribute('aria-expanded', 'true');
}
function cerrarMenu() { if (!menu.hidden) { menu.hidden = true; btnMenu.setAttribute('aria-expanded', 'false'); } }

btnMenu.addEventListener('click', (e) => { e.stopPropagation(); menu.hidden ? abrirMenu() : cerrarMenu(); });
menu.addEventListener('click', (e) => {
  const lista = listaActual();
  const o = e.target.closest('[data-menu-orden]');
  if (o) {
    const sel = $(`#orden-${lista}`);
    sel.value = o.dataset.menuOrden;
    sel.dispatchEvent(new Event('change'));
    return abrirMenu(); // queda abierto, con la marca actualizada
  }
  const ag = e.target.closest('[data-menu-agrupar]');
  if (ag) {
    const sel = $(`#agrupar-${lista}`);
    sel.value = ag.dataset.menuAgrupar;
    sel.dispatchEvent(new Event('change'));
    return abrirMenu();
  }
  if (e.target.closest('[data-menu-sinexacto]')) { estado.filtros.mes.sinExacto = !estado.filtros.mes.sinExacto; cerrarMenu(); return renderDe('mes')(); }
  if (e.target.closest('[data-menu-avisos]')) { cerrarMenu(); return abrirAvisos(); }
  if (e.target.closest('[data-menu-drive]')) { cerrarMenu(); return abrirDrive(); }
  if (e.target.closest('[data-menu-filtrar]')) { cerrarMenu(); return abrirFiltro(lista); }
  const ml = e.target.closest('[data-menu-lista]');
  if (ml) { cerrarMenu(); return configurarLista(ml.dataset.menuLista); }
  if (e.target.closest('[data-menu-salir]')) {
    cerrarMenu();
    if (confirm('¿Cerrar sesión?\nPara volver a entrar vas a necesitar tu email y contraseña.')) sb.auth.signOut();
    return;
  }
  const tm = e.target.closest('[data-menu-tema]');
  if (tm) { guardarPref('tema', tm.dataset.menuTema); aplicarTema(); return abrirMenu(); }
  const fb = e.target.closest('[data-menu-fab]');
  if (fb) { guardarPref('fab', fb.dataset.menuFab); actualizarFab(); return abrirMenu(); }
  if (e.target.closest('[data-menu-reordenar]')) { cerrarMenu(); return $(`#reordenar-${lista}`).click(); }
  const l = e.target.closest('[data-letra]');
  if (l) {
    const paso = Number(l.dataset.letra), i = NIVELES_LETRA.indexOf(letraActual());
    ponerLetra(paso === 0 ? 1 : NIVELES_LETRA.at(Math.min(NIVELES_LETRA.length - 1, Math.max(0, i + paso))));
  }
});
// Tocar fuera del menú solo lo cierra (no abre lo que estaba debajo)
document.addEventListener('click', (e) => {
  if (menu.hidden || menu.contains(e.target) || btnMenu.contains(e.target)) return;
  cerrarMenu();
  e.stopPropagation();
  e.preventDefault();
}, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') cerrarMenu(); });

// ---------------------------------------------------------------- listas configurables (categorías y medios de pago)
estado.categorias = [];
estado.medios = [];
const TABLA_LISTA = { categorias: 'categorias', medios: 'medios_pago' };
const CAMPO_LISTA = { categorias: 'categoria', medios: 'medio_pago' };

async function cargarListas() {
  const [c, m] = await Promise.all([
    sb.from('categorias').select('*').order('nombre'),
    sb.from('medios_pago').select('*').order('nombre'),
  ]);
  if (c.error) fallo(c.error, 'cargar las categorías'); else estado.categorias = c.data;
  if (m.error) fallo(m.error, 'cargar los medios de pago'); else estado.medios = m.data;
}

// Nombres de la lista + los que ya se usan (por si alguno no está en la lista), sin repetir, alfabético
function nombresLista(tipo, extra) {
  const campo = CAMPO_LISTA[tipo];
  const set = new Set(estado[tipo].map((x) => x.nombre));
  estado.cuentas.forEach((c) => c[campo] && set.add(c[campo]));
  estado.vencimientos.forEach((v) => v[campo] && set.add(v[campo]));
  if (extra) set.add(extra);
  return [...set].sort(cmpTexto);
}

function llenarSelect(sel, tipo, actual) {
  let html = tipo === 'medios' ? '<option value="">— Sin medio de pago —</option>' : '';
  html += nombresLista(tipo, actual).map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
  html += '<option value="__nuevo__">+ Agregar nuevo…</option>';
  sel.innerHTML = html;
  sel.value = actual ?? '';
  sel.dataset.anterior = sel.value;
}

async function agregarALista(tipo, nombre) {
  const { error } = await sb.from(TABLA_LISTA[tipo]).insert({ nombre });
  if (error && error.code !== '23505') { fallo(error); return false; } // 23505 = ya existía
  await cargarListas();
  return true;
}

// "+ Agregar nuevo…" dentro de un selector
document.addEventListener('change', async (e) => {
  const sel = e.target.closest('select[data-lista]');
  if (!sel) return;
  if (sel.value !== '__nuevo__') { sel.dataset.anterior = sel.value; return; }
  const tipo = sel.dataset.lista;
  const nombre = (prompt(tipo === 'medios' ? 'Nombre del nuevo medio de pago:' : 'Nombre de la nueva categoría:') || '').trim();
  if (!nombre) { sel.value = sel.dataset.anterior || ''; return; }
  if (await agregarALista(tipo, nombre)) llenarSelect(sel, tipo, nombre);
  else sel.value = sel.dataset.anterior || '';
});

function usosDe(tipo, nombre) {
  const campo = CAMPO_LISTA[tipo];
  return estado.cuentas.filter((c) => c[campo] === nombre).length +
    estado.vencimientos.filter((v) => !v.cuenta_id && v[campo] === nombre).length;
}

function renderListaConfig(tipo) {
  const items = [...estado[tipo]].sort((a, b) => cmpTexto(a.nombre, b.nombre));
  const saldos = [...estado.saldos].sort((a, b) => cmpTexto(a.nombre, b.nombre) || cmpTexto(a.moneda, b.moneda));
  $('#lista-items').innerHTML = items.length ? items.map((x) => {
    const n = usosDe(tipo, x.nombre);
    const vinculo = tipo !== 'medios' ? '' : `<label>Cuenta de Liquidez vinculada
        <select data-vinculo="${x.id}"><option value="">— Ninguna —</option>${saldos.map((s) =>
          `<option value="${s.id}" ${s.id === x.saldo_id ? 'selected' : ''}>${esc(s.nombre)} (${s.moneda === 'USD' ? 'US$' : s.moneda === 'CLP' ? 'CLP' : '$'})</option>`).join('')}</select></label>`;
    return `<div class="fila-config">
      <div class="arriba"><span class="nom">${esc(x.nombre)}</span><span class="uso">${n ? `${n} en uso` : 'sin uso'}</span>
        <button type="button" class="mini" data-renombrar="${x.id}" title="Renombrar" aria-label="Renombrar">✎</button>
        <button type="button" class="mini borrar" data-borrar="${x.id}" title="Borrar" aria-label="Borrar">🗑</button></div>
      ${vinculo}</div>`;
  }).join('') : '<p class="ayuda-dlg">Todavía no hay elementos.</p>';
}

async function configurarLista(tipo) {
  const dlg = $('#dlg-lista');
  dlg.dataset.tipo = tipo;
  $('#lista-titulo').textContent = tipo === 'medios' ? 'Medios de pago' : 'Categorías';
  $('#lista-ayuda').textContent = tipo === 'medios'
    ? 'Vinculá cada medio con su cuenta de Liquidez: al filtrar por ese medio vas a ver cuánto depositar. Para unir dos medios, renombrá uno con el nombre del otro.'
    : 'Para unir dos categorías, renombrá una con el nombre de la otra.';
  $('#lista-nuevo').value = '';
  renderListaConfig(tipo);
  await abrirDialogo(dlg);
  await Promise.all([cargarCuentas(), cargarListas()]);
  await cargarMes();
}

$('#lista-agregar').addEventListener('click', async () => {
  const tipo = $('#dlg-lista').dataset.tipo, inp = $('#lista-nuevo');
  const nombre = inp.value.trim();
  if (!nombre) return inp.focus();
  if (await agregarALista(tipo, nombre)) { inp.value = ''; renderListaConfig(tipo); }
});
$('#lista-nuevo').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#lista-agregar').click(); } });

$('#lista-items').addEventListener('click', async (e) => {
  const tipo = $('#dlg-lista').dataset.tipo;
  const rn = e.target.closest('[data-renombrar]'), br = e.target.closest('[data-borrar]');
  if (rn) {
    const x = estado[tipo].find((i) => i.id === rn.dataset.renombrar);
    const nuevo = (prompt('Nuevo nombre:', x.nombre) || '').trim();
    if (!nuevo || nuevo === x.nombre) return;
    const existe = estado[tipo].some((i) => i.nombre === nuevo && i.id !== x.id);
    if (existe && !confirm(`Ya existe "${nuevo}". Se van a unir: todo lo que usa "${x.nombre}" pasa a "${nuevo}". ¿Seguir?`)) return;
    const { error } = await sb.rpc(tipo === 'medios' ? 'renombrar_medio' : 'renombrar_categoria', { p_id: x.id, p_nombre: nuevo });
    if (error) return fallo(error, 'renombrar');
    await Promise.all([cargarListas(), cargarCuentas()]);
    renderListaConfig(tipo);
    toast(existe ? 'Unidos' : 'Renombrado');
  }
  if (br) {
    const x = estado[tipo].find((i) => i.id === br.dataset.borrar);
    const n = usosDe(tipo, x.nombre);
    const queda = tipo === 'medios' ? 'quedan sin medio de pago' : 'pasan a la categoría "Otro"';
    if (!confirm(`¿Borrar "${x.nombre}"?${n ? `\n\n${n} elemento${n === 1 ? '' : 's'} que lo usa${n === 1 ? '' : 'n'} ${queda}.` : ''}`)) return;
    const { error } = await sb.rpc(tipo === 'medios' ? 'borrar_medio' : 'borrar_categoria', { p_id: x.id });
    if (error) return fallo(error, 'borrar');
    await Promise.all([cargarListas(), cargarCuentas()]);
    renderListaConfig(tipo);
  }
});
$('#lista-items').addEventListener('change', async (e) => {
  const s = e.target.closest('[data-vinculo]');
  if (!s) return;
  const { error } = await sb.from('medios_pago').update({ saldo_id: s.value || null }).eq('id', s.dataset.vinculo);
  if (error) return fallo(error);
  await cargarListas();
  toast(s.value ? 'Vinculado' : 'Sin vínculo');
});

// ---------------------------------------------------------------- filtros (Mes y Cuentas)
const filtroVacio = () => ({ medios: [], categorias: [], desde: null, hasta: null, sinExacto: false, sinSaldo: false, sinComp: false, vence: 'todos' });
estado.filtros = { mes: filtroVacio(), cuentas: filtroVacio() };
const cantidadFiltros = (lista) => { const f = estado.filtros[lista]; return (f.medios.length ? 1 : 0) + (f.categorias.length ? 1 : 0) + (f.desde || f.hasta ? 1 : 0) + (f.sinExacto ? 1 : 0) + (f.sinSaldo ? 1 : 0) + (f.sinComp ? 1 : 0) + (f.vence && f.vence !== 'todos' ? 1 : 0); };

function datosFiltro(x) {
  if (x.fecha_vencimiento) return {  // vencimiento
    medio: x.cuentas?.medio_pago ?? x.medio_pago ?? '', cat: x.cuentas?.categoria ?? x.categoria ?? '', dia: Number(x.fecha_vencimiento.slice(8, 10)) };
  return { medio: x.medio_pago ?? '', cat: x.categoria ?? '', dia: x.dia_vencimiento }; // cuenta
}
function filtrar(lista, arr, f = estado.filtros[lista]) {
  if (!f.medios.length && !f.categorias.length && !f.desde && !f.hasta && !f.sinExacto && !f.sinSaldo && !f.sinComp && (f.vence ?? 'todos') === 'todos') return arr;
  return arr.filter((x) => {
    if (x.fecha_vencimiento) {
      if (f.sinExacto && !faltaExacto(x)) return false;
      if (f.sinSaldo && !faltaSaldo(x)) return false;
      if (f.sinComp && !faltaComprobante(x)) return false;
      if (f.vence === 'vencidos' && claseVenc(x) !== 'vencido') return false;
      if (f.vence === 'proximos' && !['vencido', 'proximo'].includes(claseVenc(x))) return false;
    }
    const d = datosFiltro(x);
    if (f.medios.length && !f.medios.includes(d.medio)) return false;
    if (f.categorias.length && !f.categorias.includes(d.cat)) return false;
    if (f.desde && d.dia < f.desde) return false;
    if (f.hasta && d.dia > f.hasta) return false;
    return true;
  });
}

// Totales del mes con el filtro aplicado; si el filtro es por medios vinculados, la liquidez es la de esas cuentas
function calcularMes() {
  const vs = buscar(filtrar('mes', estado.vencimientos));
  const esHecho = (v) => v.estado === 'pagado' || v.estado === 'debitado';
  const pend = vs.filter((v) => !esHecho(v)), hechos = vs.filter(esHecho);
  const fm = estado.filtros.mes;
  const vinculados = fm.medios.length
    ? [...new Map(estado.medios.filter((m) => fm.medios.includes(m.nombre) && m.saldo_id)
        .map((m) => [m.saldo_id, estado.saldos.find((s) => s.id === m.saldo_id)])).values()].filter(Boolean)
    : [];
  const base = vinculados.length ? vinculados : estado.saldos.filter((s) => s.incluir_en_liquidez);
  const liq = (m) => sumaSaldos(base, m);
  const t = { vs, pend, hechos, vinculados,
    faltaA: sumar(pend, 'monto'), faltaU: sumar(pend, 'monto_usd'), pagoA: sumar(hechos, 'monto'), pagoU: sumar(hechos, 'monto_usd'),
    liqA: liq('ARS'), liqU: liq('USD') };
  t.quedaA = redondear(t.liqA - t.faltaA);
  t.quedaU = redondear(t.liqU - t.faltaU);
  t.depositar = vinculados.length > 0 && (t.quedaA < 0 || t.quedaU < 0);
  return t;
}

function textoDias(f) {
  if (f.desde && f.hasta) return f.desde === f.hasta ? `Día ${f.desde}` : `Días ${f.desde} a ${f.hasta}`;
  return f.desde ? `Desde el día ${f.desde}` : `Hasta el día ${f.hasta}`;
}
const nombreMedio = (n) => n || 'Sin medio';
const TEXTO_VENCE = { vencidos: 'Vencidos', proximos: 'Vencidos y próximos (3 días)' };
function describirFiltro(lista) {
  const f = estado.filtros[lista], partes = [];
  if (f.medios.length) partes.push(`Medio: ${f.medios.map(nombreMedio).join(', ')}`);
  if (f.categorias.length) partes.push(`Categoría: ${f.categorias.join(', ')}`);
  if (f.desde || f.hasta) partes.push(textoDias(f));
  if (f.sinExacto) partes.push('Sin monto exacto');
  if (f.sinSaldo) partes.push('Débitos sin saldo verificado');
  if (f.sinComp) partes.push('Pagados sin comprobante');
  if (f.vence && f.vence !== 'todos') partes.push(TEXTO_VENCE[f.vence]);
  return partes.length ? `Filtro: ${partes.join(' · ')}` : '';
}

function renderFiltrosActivos(lista) {
  const cont = $(`#filtros-${lista}`), f = estado.filtros[lista];
  const chips = [];
  const chip = (clave, texto) => `<button type="button" class="filtro-chip" data-abrir-filtro="${lista}" title="${esc(texto)}"><span class="txt">${esc(texto)}</span><span class="x" data-quitar="${clave}" data-lista="${lista}" aria-label="Quitar">✕</span></button>`;
  if (f.medios.length) chips.push(chip('medios', f.medios.length === 1 ? nombreMedio(f.medios[0]) : `${f.medios.length} medios de pago`));
  if (f.categorias.length) chips.push(chip('categorias', f.categorias.length === 1 ? f.categorias[0] : `${f.categorias.length} categorías`));
  if (f.desde || f.hasta) chips.push(chip('dias', textoDias(f)));
  if (f.sinExacto) chips.push(chip('sinExacto', 'Sin monto exacto'));
  if (f.sinSaldo) chips.push(chip('sinSaldo', 'Débitos sin saldo verificado'));
  if (f.sinComp) chips.push(chip('sinComp', 'Pagados sin comprobante'));
  if (f.vence && f.vence !== 'todos') chips.push(chip('vence', TEXTO_VENCE[f.vence]));
  cont.innerHTML = chips.join('') + (chips.length > 1 ? `<button type="button" class="limpiar" data-quitar="todo" data-lista="${lista}">Quitar filtros</button>` : '');
  cont.hidden = !chips.length;
  document.querySelectorAll(`[data-filtrar="${lista}"]`).forEach((b) => (b.textContent = chips.length ? `⚲ Filtrar (${chips.length})` : '⚲ Filtrar'));
}

document.addEventListener('click', (e) => {
  const q = e.target.closest('[data-quitar]');
  if (q) {
    e.stopPropagation();
    const lista = q.dataset.lista, f = estado.filtros[lista];
    if (q.dataset.quitar === 'todo') estado.filtros[lista] = filtroVacio();
    else if (q.dataset.quitar === 'dias') { f.desde = null; f.hasta = null; }
    else if (q.dataset.quitar === 'sinExacto') f.sinExacto = false;
    else if (q.dataset.quitar === 'sinSaldo') f.sinSaldo = false;
    else if (q.dataset.quitar === 'sinComp') f.sinComp = false;
    else if (q.dataset.quitar === 'vence') f.vence = 'todos';
    else f[q.dataset.quitar] = [];
    return renderDe(lista)();
  }
  const a = e.target.closest('[data-abrir-filtro], [data-filtrar]');
  if (a) abrirFiltro(a.dataset.abrirFiltro || a.dataset.filtrar);
});

async function abrirFiltro(lista) {
  const f = estado.filtros[lista], dlg = $('#dlg-filtro'), form = $('#form-filtro');
  $('#filtro-titulo').textContent = lista === 'mes' ? `Filtrar ${nombreMes()}` : 'Filtrar cuentas';
  const casillas = (nombres, elegidos, grupo) => nombres.map((n) =>
    `<label class="check"><input type="checkbox" data-grupo="${grupo}" value="${esc(n)}" ${elegidos.includes(n) ? 'checked' : ''}> ${esc(grupo === 'medios' ? nombreMedio(n) : n)}${grupo === 'medios' && estado.medios.find((m) => m.nombre === n)?.saldo_id ? ' <span class="chip">vinculado</span>' : ''}</label>`).join('');
  $('#filtro-medios').innerHTML = casillas([...nombresLista('medios'), ''], f.medios, 'medios');
  $('#filtro-categorias').innerHTML = casillas(nombresLista('categorias'), f.categorias, 'categorias');
  form.desde.value = f.desde ?? ''; form.hasta.value = f.hasta ?? '';
  $('#filtro-exacto').hidden = $('#filtro-vence').hidden = lista !== 'mes';
  form.sin_exacto.checked = !!f.sinExacto;
  form.sin_saldo.checked = !!f.sinSaldo;
  form.sin_comp.checked = !!f.sinComp;
  form.querySelector(`[name=vence][value=${f.vence || 'todos'}]`).checked = true;
  const r = await abrirDialogo(dlg);
  if (r === 'limpiar') estado.filtros[lista] = filtroVacio();
  else if (r === 'ok') {
    const marcados = (g) => [...form.querySelectorAll(`input[data-grupo="${g}"]:checked`)].map((i) => i.value);
    let desde = Number(form.desde.value) || null, hasta = Number(form.hasta.value) || null;
    if (desde && hasta && desde > hasta) [desde, hasta] = [hasta, desde];
    estado.filtros[lista] = { medios: marcados('medios'), categorias: marcados('categorias'), desde, hasta,
      sinExacto: lista === 'mes' && form.sin_exacto.checked, sinSaldo: lista === 'mes' && form.sin_saldo.checked,
      sinComp: lista === 'mes' && form.sin_comp.checked,
      vence: lista === 'mes' ? form.vence.value : 'todos' };
  } else return;
  renderDe(lista)();
}

// ---------------------------------------------------------------- copiar un pago único a otro mes
async function copiarUnico(v) {
  const dlg = $('#dlg-copiar'), f = $('#form-copiar');
  const sig = sumarMeses(deISO(v.fecha_vencimiento), 1);
  f.mes.value = iso(sig).slice(0, 7);
  $('#copiar-que').textContent = `${v.nombre}${v.monto != null ? ` · ${pesos.format(v.monto)}` : ''}`;
  if (await abrirDialogo(dlg) !== 'ok' || !f.mes.value) return;
  const [y, m] = f.mes.value.split('-').map(Number);
  const ultimo = new Date(y, m, 0).getDate();
  const dia = Math.min(Number(v.fecha_vencimiento.slice(8, 10)), ultimo);
  const fecha = `${f.mes.value}-${String(dia).padStart(2, '0')}`;
  const { error } = await sb.from('vencimientos').insert({
    nombre: v.nombre, categoria: v.categoria, medio_pago: v.medio_pago, monto: v.monto, monto_usd: v.monto_usd,
    notas: v.notas, fecha_vencimiento: fecha, periodo: `${f.mes.value}-01`, estado: 'pendiente', origen: 'manual',
  });
  if (error) return fallo(error, 'copiar');
  toast(`Copiado a ${MESES[m - 1]} ${y}`);
  await cargarMes();
}

// ---------------------------------------------------------------- buscador
estado.busqueda = '';
// Sin tildes ni mayúsculas
const normalizar = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const soloDigitos = (s) => String(s ?? '').replace(/\D/g, '');

function textoBuscable(x) {
  if (x.fecha_vencimiento) // vencimiento
    return [x.cuentas?.nombre ?? x.nombre, x.cuentas?.categoria ?? x.categoria, x.cuentas?.medio_pago ?? x.medio_pago, x.notas];
  if ('dia_vencimiento' in x) return [x.nombre, x.categoria, x.medio_pago, x.notas, x.alias_email, textoFrecuencia(x)]; // cuenta
  if ('tarjeta_id' in x) return [x.nombre, x.categoria, x.notas, estado.tarjetas.find((t) => t.id === x.tarjeta_id)?.nombre]; // débito adherido
  return [x.nombre]; // saldo: solo por nombre
}
const montosDe = (x) => [x.monto, x.monto_usd, x.monto_estimado, x.monto_estimado_usd, x.saldo].filter((n) => n != null && n !== '');

// Todas las palabras tienen que aparecer; un número busca también en los montos (45000, 45.000 y 45.000,50 coinciden)
function coincide(x, q) {
  const palabras = normalizar(q).split(/\s+/).filter(Boolean);
  if (!palabras.length) return true;
  const texto = normalizar(textoBuscable(x).filter(Boolean).join(' · '));
  const montos = montosDe(x).map((n) => String(Math.trunc(Math.abs(Number(n)))));
  return palabras.every((p) => texto.includes(p) || (/\d/.test(p) && soloDigitos(p).length >= 2 &&
    montos.some((m) => m.startsWith(soloDigitos(p.split(',')[0])))));
}
const buscar = (arr) => (estado.busqueda ? arr.filter((x) => coincide(x, estado.busqueda)) : arr);

const barraBusqueda = $('#barra-busqueda'), campoBuscar = $('#buscar'), btnBuscar = $('#btn-buscar');
function abrirBuscador() {
  barraBusqueda.hidden = false;
  btnBuscar.setAttribute('aria-expanded', 'true');
  campoBuscar.focus();
}
function cerrarBuscador() {
  barraBusqueda.hidden = true;
  btnBuscar.setAttribute('aria-expanded', 'false');
  campoBuscar.value = '';
  if (estado.busqueda) { estado.busqueda = ''; renderMes(); renderCuentas(); renderSaldos(); renderAdheridos(); }
}
btnBuscar.addEventListener('click', () => (barraBusqueda.hidden ? abrirBuscador() : cerrarBuscador()));
$('#buscar-cerrar').addEventListener('click', cerrarBuscador);
let esperaBusqueda;
campoBuscar.addEventListener('input', () => {
  clearTimeout(esperaBusqueda);
  esperaBusqueda = setTimeout(() => { estado.busqueda = campoBuscar.value; renderMes(); renderCuentas(); renderSaldos(); renderAdheridos(); }, 150);
});
campoBuscar.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') cerrarBuscador();
  if (e.key === 'Enter') campoBuscar.blur(); // en el celular baja el teclado
});

// Resaltar lo buscado en un texto ya escapado
function resaltar(texto) {
  const t = esc(texto), q = normalizar(estado.busqueda);
  if (!q) return t;
  const plano = normalizar(texto);
  let out = '', i = 0;
  for (const p of q.split(/\s+/).filter((x) => x && !/^\d/.test(x))) {
    const k = plano.indexOf(p, i);
    if (k < 0) continue;
    out += esc(texto.slice(i, k)) + '<mark>' + esc(texto.slice(k, k + p.length)) + '</mark>';
    i = k + p.length;
  }
  return out ? out + esc(texto.slice(i)) : t;
}

// Buscar en todos los meses (trae todo el historial una vez y filtra acá: sin tildes ni mayúsculas)
$('#btn-buscar-todo').addEventListener('click', async () => {
  const q = estado.busqueda;
  const { data, error } = await sb.from('vencimientos')
    .select('id, periodo, fecha_vencimiento, monto, monto_usd, estado, nombre, categoria, medio_pago, notas, cuenta_id, cuentas(nombre, categoria, medio_pago)')
    .order('fecha_vencimiento', { ascending: false }).limit(5000);
  if (error) return fallo(error, 'buscar');
  const encontrados = data.filter((v) => coincide(v, q));
  const porMes = new Map();
  encontrados.forEach((v) => { if (!porMes.has(v.periodo)) porMes.set(v.periodo, []); porMes.get(v.periodo).push(v); });
  const totA = sumar(encontrados, 'monto'), totU = sumar(encontrados, 'monto_usd');
  $('#resultados-titulo').textContent = `«${q.trim()}» en todos los meses`;
  $('#resultados-resumen').textContent = encontrados.length
    ? `${encontrados.length} resultado${encontrados.length === 1 ? '' : 's'} en ${porMes.size} mes${porMes.size === 1 ? '' : 'es'} · total ${pesos.format(totA)}${tieneUSD(totU) ? ` + ${fmtUSD(totU)}` : ''}. Tocá uno para ir a ese mes.`
    : 'No hay vencimientos que coincidan en ningún mes.';
  $('#resultados-lista').innerHTML = [...porMes.entries()].map(([per, vs]) => {
    const [y, m] = per.split('-').map(Number);
    return `<div class="r-mes"><span>${MESES[m - 1]} ${y}</span><span>${pesos.format(sumar(vs, 'monto'))}</span></div>` + vs.map((v) => {
      const nom = v.cuentas?.nombre ?? v.nombre ?? '';
      const est = v.estado === 'pagado' || v.estado === 'debitado' ? ESTADOS[v.estado] : claseVenc(v) === 'vencido' ? 'Vencido' : ESTADOS[v.estado];
      return `<button type="button" class="resultado" data-ir="${per}">
        <span class="r-fecha">${v.fecha_vencimiento.slice(8, 10)}/${v.fecha_vencimiento.slice(5, 7)}</span>
        <span class="r-info"><span class="r-nom">${resaltar(nom)}</span><span class="r-sub">${esc([v.cuentas?.medio_pago ?? v.medio_pago, est].filter(Boolean).join(' · '))}</span></span>
        <span class="r-monto">${v.monto != null ? pesos.format(v.monto) : '—'}${tieneUSD(v.monto_usd) ? `<small>+ ${fmtUSD(v.monto_usd)}</small>` : ''}</span>
      </button>`;
    }).join('');
  }).join('');
  abrirDialogo($('#dlg-resultados'));
});
$('#resultados-lista').addEventListener('click', (e) => {
  const r = e.target.closest('[data-ir]');
  if (!r) return;
  $('#dlg-resultados').close('cerrar');
  const [y, m] = r.dataset.ir.split('-').map(Number);
  const destino = new Date(y, m - 1, 1);
  const paso = (destino.getFullYear() - estado.periodo.getFullYear()) * 12 + destino.getMonth() - estado.periodo.getMonth();
  if (paso) cambiarMes(paso);
});

// ---------------------------------------------------------------- botón flotante + (celular)
const fab = $('#fab');
const modoFab = () => (leerPref('fab', 'ocultar') === 'achicar' ? 'achicar' : 'ocultar');
const ACCIONES_FAB = {
  mes: ['Pago único', () => editarSuelto(null)],
  cuentas: ['Nueva cuenta', () => editarCuenta(null)],
  liquidez: ['Nuevo saldo', () => editarSaldo(null)],
  adheridos: ['Débito adherido', () => editarAdherido(null)],
};
function actualizarFab() {
  const [texto] = ACCIONES_FAB[estado.tab];
  fab.querySelector('.fab-texto').textContent = texto;
  fab.setAttribute('aria-label', texto);
  fab.dataset.modo = modoFab();
  fab.classList.remove('replegado');
}
fab.addEventListener('click', () => ACCIONES_FAB[estado.tab][1]());
// Cambia solo con un desplazamiento claro en una dirección (evita que tiemble con movimientos chicos
// o con el rebote elástico al final de la lista)
let ultimoY = window.scrollY, recorrido = 0, pendienteFab = false;
window.addEventListener('scroll', () => {
  if (pendienteFab) return;
  pendienteFab = true;
  requestAnimationFrame(() => {
    pendienteFab = false;
    const y = Math.max(0, window.scrollY), dy = y - ultimoY;
    ultimoY = y;
    if (dy === 0) return;
    if (Math.sign(dy) !== Math.sign(recorrido)) recorrido = 0;
    recorrido += dy;
    const alFinal = window.innerHeight + y >= document.documentElement.scrollHeight - 4;
    if (y < 24) return fab.classList.remove('replegado');            // arriba de todo: siempre completo
    if (fab.dataset.modo === 'ocultar' && alFinal) return fab.classList.remove('replegado');
    if (recorrido > 32) fab.classList.add('replegado');               // bajando de verdad
    else if (recorrido < -24) fab.classList.remove('replegado');      // subiendo de verdad
  });
}, { passive: true });
actualizarFab();

// ---------------------------------------------------------------- avisos (notificaciones push)
const dlgAvisos = $('#dlg-avisos'), formAvisos = $('#form-avisos');
const pushSoportado = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const b64aBytes = (b64) => {
  const s = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};
const bytesAb64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function nombreDispositivo() {
  const ua = navigator.userAgent;
  const so = /Android/i.test(ua) ? 'Android' : /iPhone|iPad/i.test(ua) ? 'iPhone/iPad' : /Windows/i.test(ua) ? 'Windows' : /Mac/i.test(ua) ? 'Mac' : 'Otro';
  const nav = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox/.test(ua) ? 'Firefox' : /Chrome/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : '';
  return `${so}${nav ? ' · ' + nav : ''}`;
}
async function llamarAvisos(accion) {
  const { data, error } = await sb.functions.invoke('avisos', { body: { accion } });
  if (error) {
    let msg = error.message;
    try { msg = (await error.context.json()).error || msg; } catch { /* sin detalle */ }
    throw new Error(msg);
  }
  return data;
}
async function suscripcionActual() {
  if (!pushSoportado()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}
async function guardarSuscripcion(sub) {
  const j = sub.toJSON();
  const { error } = await sb.from('push_suscripciones').upsert(
    { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, dispositivo: nombreDispositivo() }, { onConflict: 'endpoint' });
  if (error) throw error;
}
async function activarAvisos() {
  if (!pushSoportado()) throw new Error('este navegador no permite avisos');
  const permiso = await Notification.requestPermission();
  if (permiso !== 'granted') throw new Error(permiso === 'denied'
    ? 'las notificaciones están bloqueadas para esta página (habilitalas desde el candado de la barra de direcciones o en los ajustes de la app)'
    : 'no se dio permiso');
  const { clave } = await llamarAvisos('clave');
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && sub.options?.applicationServerKey && bytesAb64(sub.options.applicationServerKey) !== clave) { await sub.unsubscribe(); sub = null; }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64aBytes(clave) });
  await guardarSuscripcion(sub);
}
async function desactivarAvisos() {
  const sub = await suscripcionActual();
  if (!sub) return;
  await sb.from('push_suscripciones').delete().eq('endpoint', sub.endpoint);
  await sub.unsubscribe();
}
// Al entrar: si este dispositivo ya tenía avisos, se asegura de que siga registrado
async function refrescarSuscripcion() {
  try {
    if (!pushSoportado() || Notification.permission !== 'granted') return;
    const sub = await suscripcionActual();
    if (sub) await guardarSuscripcion(sub);
  } catch (e) { console.warn('Avisos:', e); }
}

async function pintarEstadoAvisos() {
  const est = $('#avisos-estado');
  est.classList.remove('ok');
  const [sub, { count }] = await Promise.all([
    suscripcionActual().catch(() => null),
    sb.from('push_suscripciones').select('id', { count: 'exact', head: true }),
  ]);
  const otros = (count ?? 0) - (sub ? 1 : 0);
  const extra = otros > 0 ? ` También ${otros === 1 ? 'hay 1 dispositivo más' : `hay ${otros} dispositivos más`} con avisos.` : '';
  if (!pushSoportado()) {
    est.textContent = /iPhone|iPad/i.test(navigator.userAgent)
      ? 'En iPhone los avisos funcionan solo con la app instalada en la pantalla de inicio (Compartir → Agregar a inicio).' + extra
      : 'Este navegador no permite avisos.' + extra;
  } else if (Notification.permission === 'denied') {
    est.textContent = 'Las notificaciones están bloqueadas para esta app en este dispositivo. Habilitalas desde los ajustes del navegador o de la app.' + extra;
  } else if (sub) {
    est.textContent = '✓ Este dispositivo recibe avisos.' + extra;
    est.classList.add('ok');
  } else {
    est.textContent = 'Este dispositivo todavía no recibe avisos.' + extra;
  }
  $('#avisos-activar').hidden = !!sub || !pushSoportado();
  $('#avisos-desactivar').hidden = !sub;
}

async function abrirAvisos() {
  const f = formAvisos.elements;
  if (!f.hora.options.length) {
    f.hora.innerHTML = Array.from({ length: 24 }, (_, h) => `<option value="${h}">${String(h).padStart(2, '0')}:00</option>`).join('');
    f.dias_antes.innerHTML = Array.from({ length: 10 }, (_, i) => `<option value="${i + 1}">${i + 1} día${i ? 's' : ''} antes</option>`).join('');
  }
  $('#avisos-resultado').textContent = '';
  const { data } = await sb.from('avisos_preferencias').select('*').maybeSingle();
  const p = { activos: true, hora: 8, dias_antes: 3, avisar_debitos: false, resumen_semanal: true, alerta_liquidez: true, ...(data ?? {}) };
  for (const k of ['activos', 'avisar_debitos', 'resumen_semanal', 'alerta_liquidez']) f[k].checked = !!p[k];
  f.hora.value = String(p.hora); f.dias_antes.value = String(p.dias_antes);
  $('#avisos-estado').textContent = 'Revisando…';
  dlgAvisos.showModal();
  pintarEstadoAvisos();
}

formAvisos.addEventListener('change', async (e) => {
  if (!e.target.closest('#avisos-prefs')) return;
  const f = formAvisos.elements;
  const { data: { user } } = await sb.auth.getUser();
  const { error } = await sb.from('avisos_preferencias').upsert({
    user_id: user.id, activos: f.activos.checked, hora: Number(f.hora.value), dias_antes: Number(f.dias_antes.value),
    avisar_debitos: f.avisar_debitos.checked, resumen_semanal: f.resumen_semanal.checked, alerta_liquidez: f.alerta_liquidez.checked,
    actualizado_en: new Date().toISOString(),
  }, { onConflict: 'user_id' });
  if (error) fallo(error, 'guardar las preferencias'); else toast('Preferencias de avisos guardadas');
});

async function conEspera(boton, accion) {
  const res = $('#avisos-resultado');
  boton.disabled = true;
  res.textContent = 'Un momento…';
  try { await accion(res); } catch (e) { res.textContent = `No se pudo: ${e.message || e}`; }
  finally { boton.disabled = false; }
}
$('#avisos-activar').addEventListener('click', (e) => conEspera(e.currentTarget, async (res) => {
  await activarAvisos();
  res.textContent = 'Listo. Probá con “Enviar aviso de prueba”.';
  await pintarEstadoAvisos();
}));
$('#avisos-desactivar').addEventListener('click', (e) => conEspera(e.currentTarget, async (res) => {
  await desactivarAvisos();
  res.textContent = 'Este dispositivo ya no recibe avisos.';
  await pintarEstadoAvisos();
}));
$('#avisos-prueba').addEventListener('click', (e) => conEspera(e.currentTarget, async (res) => {
  const r = await llamarAvisos('prueba');
  res.textContent = r.dispositivos
    ? `Enviado a ${r.dispositivos} dispositivo${r.dispositivos === 1 ? '' : 's'}. Debería llegar en unos segundos.`
    : 'No hay ningún dispositivo con avisos activados. Tocá “Activar en este dispositivo”.';
  await pintarEstadoAvisos();
}));
$('#avisos-revisar').addEventListener('click', (e) => conEspera(e.currentTarget, async (res) => {
  const r = await llamarAvisos('revisar');
  res.textContent = r.avisos
    ? `Se enviaron ${r.avisos} aviso${r.avisos === 1 ? '' : 's'}${r.dispositivos ? '' : ' (pero ningún dispositivo los recibe todavía)'}: ${r.titulos.join(' · ')}`
    : 'Hoy no hay nada para avisar.';
}));

// ---------------------------------------------------------------- adjuntos (facturas y comprobantes)
const ADJ_LIMITE = 1024 ** 3;              // 1 GB del plan gratuito de Supabase (incluye todo el almacenamiento)
const ADJ_MAX_ARCHIVO = 10 * 1024 ** 2;    // 10 MB por archivo
const ADJ_TIPOS = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'text/plain': 'txt' };
const ADJ_ACEPTA = '.pdf,.jpg,.jpeg,.png,.txt,application/pdf,image/jpeg,image/png,text/plain';
const ADJ_TITULO = { factura: 'Facturas', comprobante: 'Comprobantes de pago' };
estado.espacioAdj = 0;

const tamTexto = (b) => b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toLocaleString('es-AR', { maximumFractionDigits: 1 })} MB`;
const pctEspacio = () => Math.round((estado.espacioAdj / ADJ_LIMITE) * 100);
function mimeDe(file) {
  if (ADJ_TIPOS[file.type]) return file.type;
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  return { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', txt: 'text/plain' }[ext] || null;
}
const nombreLimpio = (n) => n.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w.-]+/g, '_').slice(-80);

// Fotos: se achican antes de subir (lado mayor 2000 px, JPEG 82%). Si no gana espacio, queda la original.
async function achicar(file, mime) {
  if (!mime.startsWith('image/') || file.size < 400 * 1024) return { blob: file, mime, nombre: file.name };
  try {
    const img = await createImageBitmap(file);
    const k = Math.min(1, 2000 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.82));
    if (!blob || blob.size >= file.size) return { blob: file, mime, nombre: file.name };
    return { blob, mime: 'image/jpeg', nombre: file.name.replace(/\.(png|jpe?g)$/i, '') + '.jpg' };
  } catch { return { blob: file, mime, nombre: file.name }; }
}

async function calcularEspacio() {
  const { data } = await sb.from('adjuntos').select('tamano').not('ruta', 'is', null);
  estado.espacioAdj = (data ?? []).reduce((a, x) => a + Number(x.tamano || 0), 0);
}
function avisoEspacio() {
  const p = pctEspacio();
  if (p < 80) return '';
  return p >= 95
    ? `El espacio para adjuntos está casi lleno (${p}%). Pasá a Google Drive los adjuntos de meses viejos y borralos de la app (⋮ → Pasar adjuntos a Google Drive).`
    : `El espacio para adjuntos va por el ${p}%. Es buen momento para pasar a Google Drive los adjuntos de meses viejos y borrarlos de la app (⋮ → Pasar adjuntos a Google Drive).`;
}
function htmlEspacio() {
  const p = pctEspacio();
  return `<div class="espacio ${p >= 95 ? 'lleno' : p >= 80 ? 'alto' : ''}">
    <div class="espacio-txt">📎 Adjuntos: ${tamTexto(estado.espacioAdj)} de 1 GB (${p}%)</div>
    <div class="espacio-barra"><span style="width:${Math.min(100, Math.max(p, estado.espacioAdj ? 1 : 0))}%"></span></div>
    ${avisoEspacio() ? `<div class="espacio-aviso">${avisoEspacio()}</div>` : ''}</div>`;
}
// Recordatorio al entrar (una vez por día) cuando el espacio pasa el 80%
async function recordarEspacio() {
  await calcularEspacio();
  const hoyTxt = iso(hoy());
  if (pctEspacio() >= 80 && leerPref('aviso-espacio', '') !== hoyTxt) {
    guardarPref('aviso-espacio', hoyTxt);
    toast(`Adjuntos al ${pctEspacio()}%: conviene pasar los viejos a Google Drive`);
  }
}

// Dibuja las dos zonas (facturas / comprobantes) dentro del diálogo
function renderAdjuntos(cont, v) {
  if (!v) { cont.innerHTML = '<p class="ayuda-dlg">Guardá el pago para poder adjuntarle facturas y comprobantes.</p>'; return; }
  cont.dataset.venc = v.id;
  cont._venc = v;   // por si el vencimiento no es del mes que se está viendo (factura anticipada)
  const lista = v.adjuntos ?? [];
  const bloque = (tipo) => {
    const items = lista.filter((a) => a.tipo === tipo);
    return `<div class="adj-bloque" data-tipo="${tipo}">
      <div class="adj-cab"><span>${ADJ_TITULO[tipo]}${items.length ? ` (${items.length})` : ''}</span>
        <span class="adj-botones">
          <button type="button" class="btn chico" data-pegar="${tipo}" title="Pegar una imagen o un texto copiado">📋 Pegar</button>
          <label class="btn chico adj-elegir">+ Adjuntar<input type="file" multiple accept="${ADJ_ACEPTA}" data-subir="${tipo}" hidden></label>
        </span></div>
      ${items.map((a) => `<div class="adj-item">
          <button type="button" class="adj-ver" data-ver-adj="${a.id}" title="${a.ruta ? 'Ver' : 'Abrir el enlace'}">${a.mime === 'enlace' ? '🔗' : a.mime === 'application/pdf' ? '📄' : a.mime === 'text/plain' ? '📝' : '🖼️'} <span>${esc(a.nombre)}</span></button>
          <small>${a.ruta ? tamTexto(a.tamano) : ''}${a.url && a.mime !== 'enlace' ? `${a.ruta ? ' · ' : ''}<a class="en-drive" href="${esc(a.url)}" target="_blank" rel="noopener" title="Abrir la copia en Google Drive">Drive ✓</a>` : ''}</small>
          <button type="button" class="adj-borrar" data-borrar-adj="${a.id}" aria-label="Borrar ${esc(a.nombre)}">✕</button>
        </div>`).join('')}
      <div class="adj-soltar">${items.length ? 'Arrastrá más archivos acá' : 'Arrastrá archivos acá o tocá “+ Adjuntar”'} · PDF, JPG, PNG o TXT</div>
      <div class="adj-enlace"><input type="url" inputmode="url" placeholder="o pegá un enlace de Google Drive" data-enlace="${tipo}" autocomplete="off">
        <button type="button" class="btn chico" data-agregar-enlace="${tipo}">Agregar</button></div>
    </div>`;
  };
  cont.innerHTML = bloque('factura') + bloque('comprobante') + (avisoEspacio() ? `<p class="espacio-aviso">${avisoEspacio()}</p>` : '');
}
const vencDeZona = (cont) => estado.vencimientos.find((x) => x.id === cont.dataset.venc) ?? cont._venc;

async function subirAdjuntos(cont, tipo, archivos) {
  const v = vencDeZona(cont);
  if (!v || !archivos.length) return;
  let ok = 0;
  for (const file of archivos) {
    const mime = mimeDe(file);
    if (!mime) { toast(`"${file.name}": solo se aceptan PDF, JPG, PNG o TXT`); continue; }
    cont.querySelector(`[data-tipo="${tipo}"] .adj-soltar`).textContent = `Subiendo ${file.name}…`;
    const a = await achicar(file, mime);
    if (a.blob.size > ADJ_MAX_ARCHIVO) { toast(`"${file.name}" pesa ${tamTexto(a.blob.size)}: el máximo es 10 MB`); continue; }
    if (estado.espacioAdj + a.blob.size > ADJ_LIMITE) { toast('No hay más espacio para adjuntos: pasá los viejos a Google Drive y borralos de la app'); break; }
    const ruta = `${estado.uid}/${v.id}/${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}-${nombreLimpio(a.nombre)}`;
    const up = await sb.storage.from('adjuntos').upload(ruta, a.blob, { contentType: a.mime === 'text/plain' ? 'text/plain;charset=utf-8' : a.mime, upsert: false });
    if (up.error) { fallo(up.error, `subir "${file.name}"`); continue; }
    const fila = { vencimiento_id: v.id, tipo, nombre: a.nombre, ruta, mime: a.mime, tamano: a.blob.size };
    const ins = await sb.from('adjuntos').insert(fila).select('id, tipo, nombre, ruta, mime, tamano, url').single();
    if (ins.error) { await sb.storage.from('adjuntos').remove([ruta]); fallo(ins.error, `guardar "${file.name}"`); continue; }
    (v.adjuntos ??= []).push(ins.data);
    estado.espacioAdj += a.blob.size;
    ok++;
  }
  renderAdjuntos(cont, v);
  renderMes();
  if (ok) toast(ok === 1 ? 'Archivo adjuntado' : `${ok} archivos adjuntados`);
}

async function verAdjunto(cont, id) {
  const v = vencDeZona(cont), a = v?.adjuntos?.find((x) => x.id === id);
  if (!a) return;
  if (!a.ruta) { window.open(a.url, '_blank', 'noopener'); return; }
  const w = window.open('', '_blank');   // se abre ya (si no, el navegador lo bloquea) y después se carga
  const { data, error } = await sb.storage.from('adjuntos').createSignedUrl(a.ruta, 600);
  if (error) { w?.close(); return fallo(error, 'abrir el archivo'); }
  if (w) w.location.href = data.signedUrl; else location.href = data.signedUrl;
}

async function borrarAdjunto(cont, id) {
  const v = vencDeZona(cont), a = v?.adjuntos?.find((x) => x.id === id);
  if (!a || !confirm(a.ruta ? `¿Borrar "${a.nombre}"?\nNo se puede deshacer.` : `¿Quitar el enlace "${a.nombre}"?\n(El archivo en Google Drive no se toca.)`)) return;
  if (a.ruta) {
    const r1 = await sb.storage.from('adjuntos').remove([a.ruta]);
    if (r1.error) return fallo(r1.error, 'borrar el archivo');
  }
  const r2 = await sb.from('adjuntos').delete().eq('id', a.id);
  if (r2.error) return fallo(r2.error, 'borrar el archivo');
  v.adjuntos = v.adjuntos.filter((x) => x.id !== id);
  estado.espacioAdj = Math.max(0, estado.espacioAdj - Number(a.tamano || 0));
  renderAdjuntos(cont, v);
  renderMes();
  toast(a.ruta ? 'Archivo borrado' : 'Enlace quitado');
}

// Pegar desde el portapapeles: una imagen se guarda como PNG/JPG; un texto, como .txt.
// Si lo copiado es solo un enlace (https://...), se agrega como enlace.
// Lee el portapapeles: { archivo } (imagen o texto como .txt), { enlaces } (solo https://...) o null
async function leerPortapapeles() {
  const sello = new Date().toLocaleString('sv-SE', { hour12: false }).slice(0, 16).replace(' ', '_').replace(':', '-');
  let archivo = null, texto = '';
  try {
    if (navigator.clipboard?.read) {
      for (const item of await navigator.clipboard.read()) {
        const img = item.types.find((t) => t.startsWith('image/'));
        if (img) {
          let blob = await item.getType(img);
          if (!['image/png', 'image/jpeg'].includes(blob.type)) {   // otros formatos (p. ej. webp) se pasan a PNG
            const bmp = await createImageBitmap(blob), c = document.createElement('canvas');
            c.width = bmp.width; c.height = bmp.height; c.getContext('2d').drawImage(bmp, 0, 0);
            blob = await new Promise((r) => c.toBlob(r, 'image/png'));
          }
          const ext = blob.type === 'image/jpeg' ? 'jpg' : 'png';
          archivo = new File([blob], `imagen-pegada_${sello}.${ext}`, { type: blob.type });
          break;
        }
        if (!texto && item.types.includes('text/plain')) texto = await (await item.getType('text/plain')).text();
      }
    } else if (navigator.clipboard?.readText) {
      texto = await navigator.clipboard.readText();
    } else {
      toast('Este navegador no permite pegar desde el portapapeles'); return null;
    }
  } catch (err) {
    toast(err?.name === 'NotAllowedError'
      ? 'No hay permiso para leer el portapapeles: habilitalo en el candado de la barra de direcciones'
      : 'No se pudo leer el portapapeles');
    return null;
  }
  if (!archivo) {
    texto = (texto || '').trim();
    if (!texto) { toast('El portapapeles está vacío (copiá una imagen o un texto)'); return null; }
    if (texto.split(/\s+/).every((u) => /^https?:\/\/\S+$/i.test(u))) return { enlaces: texto };
    archivo = new File([texto], `texto-pegado_${sello}.txt`, { type: 'text/plain' });
  }
  return { archivo };
}
async function pegarPortapapeles(cont, tipo) {
  const r = await leerPortapapeles();
  if (!r) return;
  if (r.enlaces) {
    cont.querySelector(`[data-enlace="${tipo}"]`).value = r.enlaces;
    return agregarEnlace(cont, tipo);
  }
  return subirAdjuntos(cont, tipo, [r.archivo]);
}

// Enlaces (p. ej. archivos que ya están en Google Drive): uno o varios por zona, separados por espacio o renglón
async function agregarEnlace(cont, tipo) {
  const v = vencDeZona(cont), inp = cont.querySelector(`[data-enlace="${tipo}"]`);
  const urls = inp.value.split(/\s+/).map((x) => x.trim()).filter(Boolean);
  if (!v || !urls.length) return;
  const malos = urls.filter((u) => !/^https?:\/\/\S+$/i.test(u));
  if (malos.length) return toast('Eso no parece un enlace: tiene que empezar con https://');
  let n = (v.adjuntos ?? []).filter((a) => a.tipo === tipo && a.mime === 'enlace').length;
  for (const url of urls) {
    n++;
    let nombre;
    try {
      const h = new URL(url).hostname;
      nombre = /(^|\.)google\.com$/.test(h) ? `${tipo === 'factura' ? 'Factura' : 'Comprobante'} en Google Drive${n > 1 ? ` (${n})` : ''}` : h.replace(/^www\./, '');
    } catch { nombre = 'Enlace'; }
    const ins = await sb.from('adjuntos').insert({ vencimiento_id: v.id, tipo, nombre, ruta: null, url, mime: 'enlace', tamano: 0 })
      .select('id, tipo, nombre, ruta, mime, tamano, url').single();
    if (ins.error) return fallo(ins.error, 'agregar el enlace');
    (v.adjuntos ??= []).push(ins.data);
  }
  renderAdjuntos(cont, v);
  renderMes();
  toast(urls.length === 1 ? 'Enlace agregado' : `${urls.length} enlaces agregados`);
}

// Antes de borrar vencimientos (o una cuenta entera): se borran sus archivos para que no queden huérfanos
async function borrarArchivosDe({ vencId, cuentaId }) {
  let q = sb.from('adjuntos').select('ruta, tamano, vencimientos!inner(cuenta_id)');
  q = vencId ? q.eq('vencimiento_id', vencId) : q.eq('vencimientos.cuenta_id', cuentaId);
  const { data } = await q;
  const conArchivo = (data ?? []).filter((x) => x.ruta);
  if (!conArchivo.length) return;
  await sb.storage.from('adjuntos').remove(conArchivo.map((x) => x.ruta));
  estado.espacioAdj = Math.max(0, estado.espacioAdj - conArchivo.reduce((s, x) => s + Number(x.tamano || 0), 0));
}

document.querySelectorAll('.zona-adjuntos').forEach((cont) => {
  cont.addEventListener('change', (e) => {
    const inp = e.target.closest('[data-subir]');
    if (inp) { subirAdjuntos(cont, inp.dataset.subir, [...inp.files]); inp.value = ''; }
  });
  cont.addEventListener('click', (e) => {
    const ver = e.target.closest('[data-ver-adj]');
    if (ver) return verAdjunto(cont, ver.dataset.verAdj);
    const bo = e.target.closest('[data-borrar-adj]');
    if (bo) return borrarAdjunto(cont, bo.dataset.borrarAdj);
    const ae = e.target.closest('[data-agregar-enlace]');
    if (ae) return agregarEnlace(cont, ae.dataset.agregarEnlace);
    const pg = e.target.closest('[data-pegar]');
    if (pg) return pegarPortapapeles(cont, pg.dataset.pegar);
  });
  // Enter en el campo de enlace agrega el enlace (y no guarda/cierra el formulario)
  cont.addEventListener('keydown', (e) => {
    const inp = e.target.closest('[data-enlace]');
    if (inp && e.key === 'Enter') { e.preventDefault(); agregarEnlace(cont, inp.dataset.enlace); }
  });
  cont.addEventListener('dragover', (e) => {
    const b = e.target.closest('.adj-bloque');
    if (!b) return;
    e.preventDefault();
    cont.querySelectorAll('.adj-bloque').forEach((x) => x.classList.toggle('encima', x === b));
  });
  cont.addEventListener('dragleave', (e) => { if (!cont.contains(e.relatedTarget)) cont.querySelectorAll('.adj-bloque').forEach((x) => x.classList.remove('encima')); });
  cont.addEventListener('drop', (e) => {
    const b = e.target.closest('.adj-bloque');
    cont.querySelectorAll('.adj-bloque').forEach((x) => x.classList.remove('encima'));
    if (!b) return;
    e.preventDefault();
    subirAdjuntos(cont, b.dataset.tipo, [...e.dataTransfer.files]);
  });
});
// Soltar un archivo fuera de las zonas no debe abrirlo en el navegador (y salir de la app)
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

// ---------------------------------------------------------------- pasar adjuntos a Google Drive
// Client ID de Google (OAuth, tipo "Aplicación web"). Es público: solo identifica a la app ante Google.
const GOOGLE_CLIENT_ID = '471719964419-2iboq80m3qtqj1uj3jqou1ptt4qvbn2o.apps.googleusercontent.com';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file'; // solo ve los archivos y carpetas que crea esta app
const DRIVE_CARPETA = 'Vencimientos GLC';
const dlgDrive = $('#dlg-drive');
let driveListos = [];    // adjuntos con archivo en la app (candidatos a pasar)
let gisCargado = null, driveToken = null;

function cargarGIS() {
  gisCargado ??= new Promise((ok, mal) => {
    const sc = document.createElement('script');
    sc.src = 'https://accounts.google.com/gsi/client';
    sc.onload = ok; sc.onerror = () => { gisCargado = null; mal(new Error('no se pudo cargar el acceso de Google')); };
    document.head.append(sc);
  });
  return gisCargado;
}
// Pide permiso a Google (ventanita de Google). Debe llamarse directo desde el clic.
function pedirTokenDrive() {
  if (driveToken && driveToken.vence > Date.now() + 60_000) return Promise.resolve(driveToken.valor);
  return new Promise((ok, mal) => {
    const cli = google.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID, scope: DRIVE_SCOPE, prompt: '',
      callback: (r) => {
        if (r.error) return mal(new Error(r.error === 'access_denied' ? 'no se dio permiso a Google Drive' : r.error));
        driveToken = { valor: r.access_token, vence: Date.now() + Number(r.expires_in || 3600) * 1000 };
        ok(driveToken.valor);
      },
      error_callback: (e) => mal(new Error(e?.type === 'popup_closed' ? 'se cerró la ventana de Google' : (e?.message || 'Google no respondió'))),
    });
    cli.requestAccessToken();
  });
}
async function driveApi(tok, url, opciones = {}) {
  const r = await fetch(url, { ...opciones, headers: { Authorization: `Bearer ${tok}`, ...(opciones.headers || {}) } });
  if (!r.ok) throw new Error(`Google Drive respondió ${r.status}: ${(await r.text()).slice(0, 160)}`);
  return r.json();
}
const carpetasDrive = new Map();
async function carpeta(tok, nombre, padre) {
  const clave = `${padre || 'root'}/${nombre}`;
  if (carpetasDrive.has(clave)) return carpetasDrive.get(clave);
  // La carpeta principal se busca en todo el Drive: si la moviste a otra carpeta, la app la sigue usando ahí
  const q = `name='${nombre.replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and trashed=false${padre ? ` and '${padre}' in parents` : ''}`;
  const l = await driveApi(tok, `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id)&spaces=drive`);
  const id = l.files?.[0]?.id ?? (await driveApi(tok, 'https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: nombre, mimeType: 'application/vnd.google-apps.folder', ...(padre ? { parents: [padre] } : {}) }),
  })).id;
  carpetasDrive.set(clave, id);
  return id;
}
const mesDePeriodo = (periodo) => `${MESES[Number(periodo.slice(5, 7)) - 1]} ${periodo.slice(0, 4)}`;
const conceptoDe = (a) => a.vencimientos?.cuentas?.nombre ?? a.vencimientos?.nombre ?? 'Pago';

async function abrirDrive() {
  const cont = $('#drive-meses'), res = $('#drive-resultado');
  res.textContent = ''; res.classList.remove('exito', 'error');
  $('#drive-progreso').hidden = true;
  $('#drive-falta-config').hidden = !!GOOGLE_CLIENT_ID;
  $('#drive-pasar').disabled = !GOOGLE_CLIENT_ID;
  cont.innerHTML = '<p class="ayuda-dlg">Buscando adjuntos…</p>';
  dlgDrive.showModal();
  if (GOOGLE_CLIENT_ID) cargarGIS().catch(() => {});
  const { data, error } = await sb.from('adjuntos')
    .select('id, tipo, nombre, ruta, mime, tamano, url, vencimientos!inner(periodo, nombre, cuentas(nombre))')
    .not('ruta', 'is', null);
  if (error) { cont.innerHTML = ''; return fallo(error, 'leer los adjuntos'); }
  driveListos = data ?? [];
  const meses = new Map();
  for (const a of driveListos) {
    const p = a.vencimientos.periodo;
    const m = meses.get(p) ?? { n: 0, b: 0, ya: 0 };
    m.n++; m.b += Number(a.tamano || 0); if (a.url) m.ya++;
    meses.set(p, m);
  }
  const lista = [...meses].sort(([a], [b]) => a.localeCompare(b));
  const actual = iso(primerDia(hoy()));
  cont.innerHTML = lista.length ? lista.map(([p, m]) => `<label class="check"><input type="checkbox" name="mes" value="${p}" ${p < actual ? 'checked' : ''}>
      ${mesDePeriodo(p)} <small>· ${m.n} archivo${m.n === 1 ? '' : 's'} · ${tamTexto(m.b)}${m.ya ? ` · ${m.ya} ya en Drive` : ''}</small></label>`).join('')
    : '<p class="ayuda-dlg">No hay archivos adjuntos guardados en la app.</p>';
  $('#drive-pasar').disabled = !GOOGLE_CLIENT_ID || !lista.length;
}

$('#drive-pasar').addEventListener('click', async (e) => {
  const boton = e.currentTarget, res = $('#drive-resultado'), f = $('#form-drive');
  const meses = [...f.querySelectorAll('[name=mes]:checked')].map((x) => x.value);
  if (!meses.length) { res.textContent = 'Elegí al menos un mes.'; return; }
  const borrar = f.borrar.checked;
  const elegidos = driveListos.filter((a) => meses.includes(a.vencimientos.periodo));
  if (borrar && !confirm(`Se van a pasar ${elegidos.length} archivo${elegidos.length === 1 ? '' : 's'} a tu Google Drive y después se borrarán de la app (quedan como enlace al archivo en Drive).\n\n¿Seguir?`)) return;
  let tok;
  try {
    if (typeof google === 'undefined') { await cargarGIS(); res.textContent = 'Listo para conectar: tocá de nuevo “Pasar a Drive”.'; return; }
    tok = await pedirTokenDrive();
  } catch (err) { res.textContent = `No se pudo conectar con Google: ${err.message}`; return; }
  boton.disabled = true;
  res.classList.remove('exito', 'error');
  const barra = $('#drive-progreso'), relleno = barra.querySelector('span');
  barra.hidden = false; relleno.style.width = '0%';
  let pasados = 0, borrados = 0, liberado = 0;
  const errores = [];
  try {
    const raiz = await carpeta(tok, DRIVE_CARPETA);
    for (const [i, a] of elegidos.entries()) {
      res.textContent = `Pasando ${i + 1} de ${elegidos.length}: ${a.nombre}…`;
      relleno.style.width = `${Math.round((i / elegidos.length) * 100)}%`;
      try {
        let url = a.url;
        if (!url) {
          const sub = await carpeta(tok, `${a.vencimientos.periodo.slice(0, 7)} ${MESES[Number(a.vencimientos.periodo.slice(5, 7)) - 1]}`, raiz);
          const dl = await sb.storage.from('adjuntos').download(a.ruta);
          if (dl.error) throw dl.error;
          const meta = { name: `${conceptoDe(a)} - ${a.tipo === 'factura' ? 'Factura' : 'Comprobante'} - ${a.nombre}`, parents: [sub], mimeType: a.mime };
          const fd = new FormData();
          fd.append('metadata', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
          fd.append('file', dl.data);
          const up = await driveApi(tok, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink', { method: 'POST', body: fd });
          url = up.webViewLink || `https://drive.google.com/file/d/${up.id}/view`;
          const u = await sb.from('adjuntos').update({ url }).eq('id', a.id);
          if (u.error) throw u.error;
          a.url = url; pasados++;
        }
        if (borrar) {   // solo se borra si el archivo ya quedó en Drive
          const rm = await sb.storage.from('adjuntos').remove([a.ruta]);
          if (rm.error) throw rm.error;
          const u2 = await sb.from('adjuntos').update({ ruta: null, tamano: 0 }).eq('id', a.id);
          if (u2.error) throw u2.error;
          liberado += Number(a.tamano || 0); borrados++;
        }
      } catch (err) { errores.push(`${a.nombre}: ${err.message || err}`); }
      relleno.style.width = `${Math.round(((i + 1) / elegidos.length) * 100)}%`;
    }
  } catch (err) { errores.push(err.message || String(err)); }
  boton.disabled = false;
  estado.espacioAdj = Math.max(0, estado.espacioAdj - liberado);
  const okTotal = elegidos.length - errores.length;
  const pl = (n, s1, s2) => `${n} ${n === 1 ? s1 : s2}`;
  res.classList.add(errores.length ? 'error' : 'exito');
  res.textContent = errores.length
    ? [`Se pasaron ${pl(okTotal, 'archivo', 'archivos')} de ${elegidos.length}.`,
       `No se pudieron pasar ${errores.length}: ${errores.slice(0, 3).join(' · ')}`].join(' ')
    : `✓ Listo: ${okTotal === 1 ? 'el archivo se pasó' : `los ${okTotal} archivos se pasaron`} con éxito a tu Google Drive, carpeta “${DRIVE_CARPETA}”.`
      + (pasados < okTotal ? ` (${pl(okTotal - pasados, 'ya estaba', 'ya estaban')} en Drive.)` : '')
      + (borrar ? ` Se ${borrados === 1 ? 'borró' : 'borraron'} de la app y se liberaron ${tamTexto(liberado)}.` : '');
  toast(errores.length ? 'Algunos archivos no se pudieron pasar a Drive' : 'Adjuntos pasados a Google Drive con éxito');
  await Promise.all([cargarMes(), calcularEspacio()]);
  abrirDriveRefrescar();
});
// Re-lista los meses sin borrar el resultado
async function abrirDriveRefrescar() {
  const r = $('#drive-resultado'), txt = r.textContent, clase = r.className;
  if (dlgDrive.open) { dlgDrive.close(); await abrirDrive(); r.textContent = txt; r.className = clase; $('#drive-progreso').hidden = false; }
}

// ---------------------------------------------------------------- "Compartir → Vtos GLC" (desde otras apps del celular)
const dlgCompartir = $('#dlg-compartir');
let compartido = null;   // { archivos: File[], texto: string }

async function leerCompartido() {
  if (!('caches' in window)) return null;
  const c = await caches.open('vtos-compartido');
  const meta = await c.match('./compartido/meta');
  if (!meta) return null;
  const { n, texto } = await meta.json();
  const archivos = [];
  for (let i = 0; i < n; i++) {
    const r = await c.match(`./compartido/${i}`);
    if (!r) continue;
    const blob = await r.blob();
    archivos.push(new File([blob], decodeURIComponent(r.headers.get('X-Nombre') || `archivo-${i + 1}`), { type: blob.type }));
  }
  return { archivos, texto: (texto || '').trim() };
}
const borrarCompartido = () => ('caches' in window ? caches.delete('vtos-compartido') : Promise.resolve());

// Al entrar con ?compartido=1: abre el diálogo para elegir el vencimiento
async function revisarCompartido() {
  const q = new URLSearchParams(location.search).get('compartido');
  if (!q) return;
  history.replaceState(null, '', location.pathname);
  if (q === 'error') return toast('No se pudo recibir lo compartido. Probá de nuevo.');
  try { compartido = await leerCompartido(); } catch { compartido = null; }
  if (!compartido || (!compartido.archivos.length && !compartido.texto)) return toast('No llegó ningún archivo para adjuntar');
  abrirCompartido();
}

// Lista propia en lugar de un <select>: el desplegable nativo de Android usa letra grande que no
// se puede achicar, y con muchos vencimientos se hacía largo de recorrer.
function listaVencCompartir() {
  const pend = (v) => v.estado === 'pendiente' || v.estado === 'a_revisar';
  const nom = (v) => v.cuentas?.nombre ?? v.nombre ?? 'Pago';
  const fila = (v) => {
    const f = deISO(v.fecha_vencimiento);
    return `<button type="button" class="comp-fila" role="option" data-venc="${v.id}">
      <span class="cf-dia">${f.getDate()}<small>${DIAS[f.getDay()]}</small></span>
      <span class="cf-nom">${esc(nom(v))}</span>
      <span class="cf-monto">${v.monto != null ? pesos.format(v.monto) : '—'}</span></button>`;
  };
  const porFecha = (a, b) => a.fecha_vencimiento.localeCompare(b.fecha_vencimiento) || nom(a).localeCompare(nom(b));
  const p = estado.vencimientos.filter(pend).sort(porFecha), h = estado.vencimientos.filter((v) => !pend(v)).sort(porFecha);
  return (p.length ? `<div class="comp-grupo">Pendientes</div>${p.map(fila).join('')}` : '')
    + (h.length ? `<div class="comp-grupo">Ya pagados</div>${h.map(fila).join('')}` : '')
    || '<p class="ayuda-dlg">No hay vencimientos en este mes.</p>';
}
$('#comp-lista').addEventListener('click', (e) => {
  const b = e.target.closest('[data-venc]');
  if (!b) return;
  const f = $('#form-compartir');
  f.venc.value = b.dataset.venc;
  $('#comp-lista').querySelectorAll('.comp-fila').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
  $('#comp-resultado').textContent = '';
  actualizarPagadoCompartir();
});

function abrirCompartido() {
  const f = $('#form-compartir'), { archivos, texto } = compartido;
  const soloEnlaces = !archivos.length && texto.split(/\s+/).every((u) => /^https?:\/\/\S+$/i.test(u));
  const desc = archivos.length
    ? archivos.map((a) => `${a.type === 'application/pdf' ? '📄' : a.type.startsWith('image/') ? '🖼️' : '📝'} ${esc(a.name)} <small>(${tamTexto(a.size)})</small>`).join('<br>')
    : soloEnlaces ? `🔗 ${esc(texto)}` : `📝 Texto: “${esc(texto.slice(0, 120))}${texto.length > 120 ? '…' : ''}”`;
  const img = archivos.find((a) => a.type.startsWith('image/'));
  $('#comp-archivos').innerHTML = desc + (img ? `<img class="comp-vista" alt="" src="${URL.createObjectURL(img)}">` : '');
  $('#comp-mes').textContent = `${MESES[estado.periodo.getMonth()]} ${estado.periodo.getFullYear()}`;
  f.venc.value = '';
  $('#comp-lista').innerHTML = listaVencCompartir();
  $('#comp-lista').scrollTop = 0;
  f.querySelector('[name=tipo][value=comprobante]').checked = true;
  f.pagado.checked = true;
  actualizarPagadoCompartir();
  $('#comp-resultado').textContent = '';
  dlgCompartir.showModal();
}
function actualizarPagadoCompartir() {
  const f = $('#form-compartir'), v = estado.vencimientos.find((x) => x.id === f.venc.value);
  const pend = !v || v.estado === 'pendiente' || v.estado === 'a_revisar';
  $('#comp-pagado-fila').hidden = f.tipo.value !== 'comprobante' || !pend;
}
$('#form-compartir').addEventListener('change', actualizarPagadoCompartir);

$('#comp-adjuntar').addEventListener('click', async (e) => {
  const f = $('#form-compartir'), boton = e.currentTarget, res = $('#comp-resultado');
  const v = estado.vencimientos.find((x) => x.id === f.venc.value);
  if (!v) { res.textContent = 'Elegí a qué vencimiento va (tocá uno de la lista).'; return; }
  const tipo = f.tipo.value, pagar = !$('#comp-pagado-fila').hidden && f.pagado.checked;
  boton.disabled = true; res.textContent = 'Adjuntando…';
  // Se reutiliza la misma lógica de adjuntos del diálogo del vencimiento (en una zona invisible)
  const zona = document.createElement('div');
  zona.hidden = true; document.body.append(zona);
  renderAdjuntos(zona, v);
  const antes = (v.adjuntos ?? []).length;
  try {
    const { archivos, texto } = compartido;
    if (archivos.length) await subirAdjuntos(zona, tipo, archivos);
    else if (texto.split(/\s+/).every((u) => /^https?:\/\/\S+$/i.test(u))) {
      zona.querySelector(`[data-enlace="${tipo}"]`).value = texto;
      await agregarEnlace(zona, tipo);
    } else {
      const sello = new Date().toLocaleString('sv-SE', { hour12: false }).slice(0, 16).replace(' ', '_').replace(':', '-');
      await subirAdjuntos(zona, tipo, [new File([texto], `texto-compartido_${sello}.txt`, { type: 'text/plain' })]);
    }
  } finally { zona.remove(); boton.disabled = false; }
  if ((v.adjuntos ?? []).length === antes) { res.textContent = 'No se pudo adjuntar. Probá de nuevo.'; return; }
  if (pagar) await alternarPago(v.id);
  await borrarCompartido();
  compartido = null;
  dlgCompartir.close();
  toast(`Adjuntado a ${v.cuentas?.nombre ?? v.nombre ?? 'el vencimiento'}${pagar ? ' y marcado como pagado' : ''}`);
});
// Desde "Compartir": elegir la cuenta y seguir como factura anticipada
$('#comp-a-anticipada').addEventListener('click', () => {
  const activas = [...estado.cuentas].filter((c) => c.activa).sort((a, b) => a.nombre.localeCompare(b.nombre));
  $('#comp-lista').innerHTML = '<div class="comp-grupo">¿De qué cuenta es la factura?</div>' + activas.map((c) =>
    `<button type="button" class="comp-fila" data-ant-cuenta="${c.id}"><span class="cf-dia">${c.dia_vencimiento}<small>día</small></span>
      <span class="cf-nom">${esc(c.nombre)}</span><span class="cf-monto">${esc(c.categoria ?? '')}</span></button>`).join('');
  $('#comp-lista').scrollTop = 0;
});
$('#comp-lista').addEventListener('click', (e) => {
  const b = e.target.closest('[data-ant-cuenta]');
  if (!b) return;
  e.stopImmediatePropagation();
  const c = estado.cuentas.find((x) => x.id === b.dataset.antCuenta);
  const { archivos, texto } = compartido;
  const items = archivos.length ? archivos
    : texto.split(/\s+/).every((u) => /^https?:\/\/\S+$/i.test(u)) ? texto.split(/\s+/)
    : [new File([texto], 'texto-compartido.txt', { type: 'text/plain' })];
  dlgCompartir.close();
  abrirAnticipada(c, items, async () => { await borrarCompartido(); compartido = null; });
}, true);
$('#comp-cancelar').addEventListener('click', async () => { await borrarCompartido(); compartido = null; dlgCompartir.close(); });

// ---------------------------------------------------------------- factura anticipada
// En el diálogo de la cuenta: los meses próximos que ya están cargados (por una factura anticipada),
// para ver de un vistazo que la factura quedó guardada y en qué meses.
async function pintarFuturosDeCuenta(c) {
  const cont = $('#cuenta-futuros');
  cont.hidden = true; cont.innerHTML = '';
  if (!c) return;
  const desde = iso(sumarMeses(primerDia(hoy()), 1));
  const { data } = await sb.from('vencimientos').select('id, periodo, fecha_vencimiento, monto, monto_usd, monto_exacto, adjuntos(id)')
    .eq('cuenta_id', c.id).gte('periodo', desde).order('periodo');
  if (!data?.length) return;
  cont.innerHTML = '<div class="comp-elegir-tit">Meses próximos ya cargados</div>' + data.map((v) => {
    const f = deISO(v.fecha_vencimiento), n = v.adjuntos?.length ?? 0;
    return `<div class="futuro"><b>${MESES[f.getMonth()]} ${f.getFullYear()}</b> · vence ${f.getDate()}/${f.getMonth() + 1}
      · ${montoHTML(v.monto, v.monto_usd).html.replace(/<br>/g, ' ')}${v.monto_exacto ? '' : ' <span class="etq-estimado" style="display:inline-block;margin:0">≈ estimado</span>'}
      ${n ? ` · 📎 ${n}` : ''}</div>`;
  }).join('') + '<div class="ayuda-dlg">Para verlos o cambiarlos, andá a la pestaña Mes y avanzá con ›.</div>';
  cont.hidden = false;
}

// Una factura que llega antes de que exista el mes (p. ej. AYSAM manda en diciembre una factura con
// vencimientos el 4/1 y el 4/2): se crea ya el vencimiento de cada mes con fecha y monto exactos y la
// factura adjunta. generar_mes después no lo duplica (único por cuenta + mes) y, como queda con
// origen 'adelantado', la limpieza al cambiar la frecuencia no lo borra.
const dlgAnt = $('#dlg-anticipada');
let ant = null;   // { cuenta, items: (File | string enlace)[], alGuardar }

function filaAnticipada(fecha = '', monto = '', usd = '') {
  return `<div class="ant-fila">
    <label>Vence <input type="date" name="af_fecha" value="${fecha}" required></label>
    <label>Monto $ <input name="af_monto" inputmode="decimal" autocomplete="off" placeholder="exacto" value="${monto}"></label>
    <label>US$ <input name="af_usd" inputmode="decimal" autocomplete="off" placeholder="opcional" value="${usd}"></label>
    <button type="button" class="adj-borrar" data-quitar-fila aria-label="Quitar este vencimiento">✕</button></div>`;
}
function pintarArchivosAnt() {
  $('#ant-archivos').innerHTML = ant.items.map((x, i) => typeof x === 'string'
    ? `<div class="adj-item"><span class="adj-ver">🔗 <span>${esc(x)}</span></span><button type="button" class="adj-borrar" data-quitar-arch="${i}" aria-label="Quitar">✕</button></div>`
    : `<div class="adj-item"><span class="adj-ver">${x.type === 'application/pdf' ? '📄' : x.type === 'text/plain' ? '📝' : '🖼️'} <span>${esc(x.name)}</span></span><small>${tamTexto(x.size)}</small><button type="button" class="adj-borrar" data-quitar-arch="${i}" aria-label="Quitar">✕</button></div>`).join('');
}
function abrirAnticipada(cuenta, items = [], alGuardar = null) {
  ant = { cuenta, items: [...items], alGuardar };
  $('#ant-titulo').textContent = `Factura anticipada — ${cuenta.nombre}`;
  // Propone el mes siguiente, en el día de vencimiento de la cuenta
  const m = sumarMeses(primerDia(hoy()), 1), ult = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
  const fecha = iso(new Date(m.getFullYear(), m.getMonth(), Math.min(cuenta.dia_vencimiento || 1, ult)));
  $('#ant-filas').innerHTML = filaAnticipada(fecha);
  $('#ant-resultado').textContent = '';
  pintarArchivosAnt();
  dlgAnt.showModal();
}
function agregarArchivosAnt(files) {
  for (const f of files) {
    if (!mimeDe(f)) { toast(`"${f.name}": solo se aceptan PDF, JPG, PNG o TXT`); continue; }
    ant.items.push(f);
  }
  pintarArchivosAnt();
}
$('#ant-archivo').addEventListener('change', (e) => { agregarArchivosAnt([...e.target.files]); e.target.value = ''; });
$('#ant-pegar').addEventListener('click', async () => {
  const r = await leerPortapapeles();
  if (!r) return;
  if (r.enlaces) { ant.items.push(...r.enlaces.split(/\s+/)); pintarArchivosAnt(); } else agregarArchivosAnt([r.archivo]);
});
const zonaAnt = $('#ant-zona');
zonaAnt.addEventListener('dragover', (e) => { e.preventDefault(); zonaAnt.classList.add('encima'); });
zonaAnt.addEventListener('dragleave', (e) => { if (!zonaAnt.contains(e.relatedTarget)) zonaAnt.classList.remove('encima'); });
zonaAnt.addEventListener('drop', (e) => { e.preventDefault(); zonaAnt.classList.remove('encima'); agregarArchivosAnt([...e.dataTransfer.files]); });
$('#form-anticipada').addEventListener('click', (e) => {
  const qa = e.target.closest('[data-quitar-arch]');
  if (qa) { ant.items.splice(Number(qa.dataset.quitarArch), 1); return pintarArchivosAnt(); }
  if (e.target.closest('[data-quitar-fila]') && $('#ant-filas').children.length > 1) e.target.closest('.ant-fila').remove();
});
$('#ant-agregar').addEventListener('click', () => {
  // el siguiente propone un mes después del último
  const ultimas = [...$('#ant-filas').querySelectorAll('[name=af_fecha]')].map((x) => x.value).filter(Boolean).sort();
  const base = ultimas.length ? deISO(ultimas[ultimas.length - 1]) : hoy();
  const sig = sumarMeses(new Date(base.getFullYear(), base.getMonth(), 1), 1);
  const ult = new Date(sig.getFullYear(), sig.getMonth() + 1, 0).getDate();
  $('#ant-filas').insertAdjacentHTML('beforeend', filaAnticipada(iso(new Date(sig.getFullYear(), sig.getMonth(), Math.min(base.getDate(), ult)))));
});
$('#ant-cancelar').addEventListener('click', () => { dlgAnt.close(); ant = null; });

$('#ant-guardar').addEventListener('click', async (e) => {
  const boton = e.currentTarget, res = $('#ant-resultado'), c = ant.cuenta;
  const filas = [...$('#ant-filas').querySelectorAll('.ant-fila')].map((fl) => ({
    fecha: fl.querySelector('[name=af_fecha]').value,
    monto: parseMonto(fl.querySelector('[name=af_monto]').value),
    usd: parseMonto(fl.querySelector('[name=af_usd]').value),
  }));
  if (filas.some((x) => !x.fecha)) { res.textContent = 'Completá la fecha de cada vencimiento.'; return; }
  const meses = filas.map((x) => x.fecha.slice(0, 7));
  if (new Set(meses).size !== meses.length) { res.textContent = 'Hay dos vencimientos en el mismo mes: una cuenta tiene uno por mes.'; return; }
  boton.disabled = true;
  const hechos = [];
  try {
    for (const x of filas) {
      res.textContent = `Guardando ${MESES[Number(x.fecha.slice(5, 7)) - 1]}…`;
      const periodo = `${x.fecha.slice(0, 7)}-01`;
      const ex = await sb.from('vencimientos').select(SEL_VENC).eq('cuenta_id', c.id).eq('periodo', periodo).maybeSingle();
      if (ex.error) throw ex.error;
      let v;
      if (ex.data) {   // el mes ya existe: se completa
        const cambios = { fecha_vencimiento: x.fecha };
        if (x.monto != null) Object.assign(cambios, { monto: x.monto, monto_exacto: true });
        if (x.usd != null) cambios.monto_usd = x.usd;
        const u = await sb.from('vencimientos').update(cambios).eq('id', ex.data.id).select(SEL_VENC).single();
        if (u.error) throw u.error;
        v = u.data;
      } else {
        const d = deISO(periodo);
        const k = c.cuotas && c.cuota_desde ? (d.getFullYear() - deISO(c.cuota_desde).getFullYear()) * 12 + d.getMonth() - deISO(c.cuota_desde).getMonth() : null;
        const ins = await sb.from('vencimientos').insert({
          cuenta_id: c.id, periodo, fecha_vencimiento: x.fecha, estado: 'pendiente', origen: 'adelantado',
          monto: x.monto ?? c.monto_estimado, monto_usd: x.usd ?? c.monto_estimado_usd, monto_exacto: x.monto != null,
          cuota_numero: k != null && k >= 0 && k < c.cuotas ? k + 1 : null,
        }).select(SEL_VENC).single();
        if (ins.error) throw ins.error;
        v = ins.data;
      }
      // La factura se adjunta a cada mes (una copia por mes: si se borra uno, el otro la conserva)
      const zona = document.createElement('div');
      zona.hidden = true; document.body.append(zona);
      try {
        renderAdjuntos(zona, v);
        const archivos = ant.items.filter((i) => typeof i !== 'string'), enlaces = ant.items.filter((i) => typeof i === 'string');
        if (archivos.length) await subirAdjuntos(zona, 'factura', archivos);
        if (enlaces.length) { zona.querySelector('[data-enlace="factura"]').value = enlaces.join(' '); await agregarEnlace(zona, 'factura'); }
      } finally { zona.remove(); }
      hechos.push(`${MESES[Number(x.fecha.slice(5, 7)) - 1]} ${x.fecha.slice(0, 4)}`);
    }
  } catch (err) {
    boton.disabled = false;
    res.textContent = `No se pudo guardar${hechos.length ? ` (quedaron cargados: ${hechos.join(', ')})` : ''}: ${err.message || err}`;
    return;
  }
  boton.disabled = false;
  const fin = ant.alGuardar;
  dlgAnt.close(); ant = null;
  toast(`Factura cargada en ${hechos.join(' y ')}`);
  if (fin) await fin();
  await cargarMes();
});

// ---------------------------------------------------------------- débitos adheridos a tarjetas
// Solo organización: qué servicios se debitan de cada tarjeta. No toca Cuentas, Mes ni Liquidez
// (lo que se paga es el resumen de la tarjeta). En Mes se muestra una línea informativa.
estado.tarjetas = [];
estado.adheridos = [];
async function cargarAdheridos() {
  const [t, a] = await Promise.all([
    sb.from('tarjetas').select('*').order('nombre'),
    sb.from('adheridos').select('*').order('nombre'),
  ]);
  if (t.error || a.error) return fallo(t.error || a.error, 'cargar los débitos adheridos');
  estado.tarjetas = t.data; estado.adheridos = a.data;
  renderAdheridos();
  if (estado.vencimientos) renderMes();
}
// Lo que se cobra en un mes dado (1-12): los mensuales y los anuales de ese mes
const cobraEnMes = (a, mes) => a.activo && (a.frecuencia === 'mensual' || a.mes_cobro === mes);
function totalAdheridos(lista) {
  const s = (m) => redondear(lista.filter((a) => a.moneda === m).reduce((x, a) => x + (Number(a.monto) || 0), 0));
  return { ars: s('ARS'), usd: s('USD'), n: lista.length };
}
const textoTotal = (t) => [t.ars ? pesos.format(t.ars) : '', t.usd ? fmtUSD(t.usd) : ''].filter(Boolean).join(' + ') || '$ 0';
// Línea para el vencimiento de la tarjeta en Mes
function incluyeEnMes(v) {
  if (!v.cuenta_id) return '';
  const tj = estado.tarjetas.filter((t) => t.cuenta_id === v.cuenta_id);
  if (!tj.length) return '';
  const mes = deISO(v.periodo).getMonth() + 1;
  const lista = estado.adheridos.filter((a) => tj.some((t) => t.id === a.tarjeta_id) && cobraEnMes(a, mes));
  if (!lista.length) return '';
  return `<div class="incluye">Incluye ${lista.length} débito${lista.length === 1 ? '' : 's'} automático${lista.length === 1 ? '' : 's'} ≈ ${textoTotal(totalAdheridos(lista))}</div>`;
}
// Vencimiento del plástico: 'vencida', 'pronto' (≤ 60 días) o ''
function estadoPlastico(t) {
  if (!t.vence_mes || !t.vence_anio) return '';
  const fin = new Date(t.vence_anio, t.vence_mes, 0), dias = Math.round((fin - hoy()) / 86400000);
  return dias < 0 ? 'vencida' : dias <= 60 ? 'pronto' : '';
}
const MES_CORTO_A = (m) => MES_CORTO[m - 1];
function textoCobro(a) {
  if (a.frecuencia === 'mensual') return 'mensual';
  return `anual · ${a.dia_cobro ? `${a.dia_cobro} de ` : ''}${MESES[(a.mes_cobro || 1) - 1].toLowerCase()}`;
}

function renderAdheridos() {
  const lista = $('#lista-adheridos');
  if (!lista) return;
  const activos = estado.adheridos.filter((a) => a.activo);
  const mesHoy = hoy().getMonth() + 1;
  const tMes = totalAdheridos(activos.filter((a) => a.frecuencia === 'mensual'));
  const tEste = totalAdheridos(activos.filter((a) => cobraEnMes(a, mesHoy)));
  $('#resumen-adheridos').innerHTML = estado.tarjetas.length
    ? datoHTML('Por mes (mensuales)', tMes.ars, tMes.usd, `${tMes.n} débito${tMes.n === 1 ? '' : 's'} · ${estado.tarjetas.length} tarjeta${estado.tarjetas.length === 1 ? '' : 's'}`)
      + datoHTML(`En ${MESES[mesHoy - 1].toLowerCase()} (con anuales)`, tEste.ars, tEste.usd, `${tEste.n} débito${tEste.n === 1 ? '' : 's'}`)
    : '';
  if (!estado.tarjetas.length) {
    lista.innerHTML = '<div class="vacio"><p>Agregá tus tarjetas de crédito y después anotá en cada una los servicios que tenés adheridos al débito automático.</p></div>'
      + '<button type="button" class="btn primario agregar-tarjeta" data-nueva-tarjeta>💳 + Agregar tarjeta</button>';
    return;
  }
  const q = estado.busqueda;
  const html = [...estado.tarjetas].sort((a, b) => a.nombre.localeCompare(b.nombre)).map((t) => {
    const suyos = estado.adheridos.filter((a) => a.tarjeta_id === t.id)
      .filter((a) => !q || coincide(a, q) || coincide({ nombre: t.nombre }, q))
      .sort((a, b) => (b.activo - a.activo) || a.nombre.localeCompare(b.nombre));
    if (q && !suyos.length && !coincide({ nombre: t.nombre }, q)) return '';
    const tot = totalAdheridos(suyos.filter((a) => a.activo && a.frecuencia === 'mensual'));
    const pl = estadoPlastico(t);
    const cuenta = estado.cuentas.find((c) => c.id === t.cuenta_id);
    return `<div class="tarjeta-bloque">
      <div class="tarjeta-cab" data-tarjeta="${t.id}">
        <div class="tarjeta-nom">💳 ${resaltar(t.nombre)}${t.ultimos4 ? ` <small>···· ${esc(t.ultimos4)}</small>` : ''}
          ${pl === 'vencida' ? '<span class="chip rojo">plástico vencido</span>' : pl === 'pronto' ? `<span class="chip ambar">vence ${MES_CORTO_A(t.vence_mes)} ${t.vence_anio}</span>` : ''}</div>
        <div class="sub">${[t.vence_mes ? `Vence ${String(t.vence_mes).padStart(2, '0')}/${t.vence_anio}` : '', cuenta ? `Se paga en “${esc(cuenta.nombre)}”` : '', `por mes ≈ ${textoTotal(tot)}`].filter(Boolean).join(' · ')}</div>
      </div>
      ${suyos.map((a) => `
        <div class="item adherido ${a.activo ? '' : 'inactiva'}" data-adherido="${a.id}">
          <div class="info">
            <div class="nombre">${resaltar(a.nombre)}${a.activo ? '' : '<span class="chip">de baja</span>'}${a.frecuencia === 'anual' ? '<span class="chip frec">anual</span>' : ''}</div>
            <div class="sub">${esc([a.categoria, textoCobro(a), a.notas].filter(Boolean).join(' · '))}</div>
          </div>
          <div class="monto">${a.monto != null ? (a.moneda === 'USD' ? fmtUSD(a.monto) : pesos.format(a.monto)) : '—'}</div>
        </div>`).join('') || '<p class="ayuda-dlg" style="padding:4px 12px">Sin débitos adheridos todavía.</p>'}
      <button type="button" class="btn chico agregar-adh" data-nuevo-adh="${t.id}">+ Agregar débito a ${esc(t.nombre)}</button>
    </div>`;
  }).join('');
  lista.innerHTML = (html || '<div class="vacio"><p>Ningún débito coincide con la búsqueda.</p></div>')
    + '<button type="button" class="btn agregar-tarjeta" data-nueva-tarjeta>💳 + Agregar otra tarjeta</button>';
}

$('#lista-adheridos').addEventListener('click', (e) => {
  if (e.target.closest('[data-nueva-tarjeta]')) return editarTarjeta(null);
  const n = e.target.closest('[data-nuevo-adh]');
  if (n) return editarAdherido(null, n.dataset.nuevoAdh);
  const t = e.target.closest('[data-tarjeta]');
  if (t) return editarTarjeta(estado.tarjetas.find((x) => x.id === t.dataset.tarjeta));
  const a = e.target.closest('[data-adherido]');
  if (a) return editarAdherido(estado.adheridos.find((x) => x.id === a.dataset.adherido));
});
$('#btn-nueva-tarjeta').addEventListener('click', () => editarTarjeta(null));
$('#btn-nuevo-adherido').addEventListener('click', () => editarAdherido(null));

async function editarTarjeta(t) {
  const dlg = $('#dlg-tarjeta'), f = $('#form-tarjeta');
  f.reset();
  $('#tarjeta-titulo').textContent = t ? 'Editar tarjeta' : 'Nueva tarjeta';
  $('#tarjeta-borrar').hidden = !t;
  f.cuenta_id.innerHTML = '<option value="">— Ninguna —</option>' + [...estado.cuentas].sort((a, b) => a.nombre.localeCompare(b.nombre))
    .map((c) => `<option value="${c.id}">${esc(c.nombre)}${c.activa ? '' : ' (inactiva)'}</option>`).join('');
  if (t) {
    f.nombre.value = t.nombre; f.ultimos4.value = t.ultimos4 ?? ''; f.notas.value = t.notas ?? '';
    f.cuenta_id.value = t.cuenta_id ?? '';
    f.vence.value = t.vence_anio ? `${t.vence_anio}-${String(t.vence_mes).padStart(2, '0')}` : '';
  }
  const r = await abrirDialogo(dlg);
  if (r === 'borrar') {
    const n = estado.adheridos.filter((a) => a.tarjeta_id === t.id).length;
    if (!confirm(`¿Eliminar la tarjeta "${t.nombre}"${n ? ` y sus ${n} débitos adheridos anotados` : ''}?`)) return;
    const { error } = await sb.from('tarjetas').delete().eq('id', t.id);
    if (error) return fallo(error, 'eliminar');
    return cargarAdheridos();
  }
  if (r !== 'ok') return;
  const [va, vm] = f.vence.value ? f.vence.value.split('-').map(Number) : [null, null];
  const datos = {
    nombre: f.nombre.value.trim(), ultimos4: f.ultimos4.value.trim() || null,
    cuenta_id: f.cuenta_id.value || null, vence_anio: va, vence_mes: vm, notas: f.notas.value.trim() || null,
  };
  // si cambia el vencimiento del plástico, se vuelve a avisar para el nuevo
  if (t && (t.vence_anio !== va || t.vence_mes !== vm)) datos.aviso_vto = null;
  const { error } = t ? await sb.from('tarjetas').update(datos).eq('id', t.id) : await sb.from('tarjetas').insert(datos);
  if (error) return fallo(error);
  toast(t ? 'Tarjeta actualizada' : 'Tarjeta agregada');
  await cargarAdheridos();
}

async function editarAdherido(a, tarjetaId = null) {
  if (!estado.tarjetas.length) { toast('Primero agregá una tarjeta'); return editarTarjeta(null); }
  const dlg = $('#dlg-adherido'), f = $('#form-adherido');
  f.reset();
  $('#adherido-titulo').textContent = a ? 'Editar débito adherido' : 'Nuevo débito adherido';
  $('#adherido-borrar').hidden = !a;
  f.tarjeta_id.innerHTML = [...estado.tarjetas].sort((x, y) => x.nombre.localeCompare(y.nombre))
    .map((t) => `<option value="${t.id}">${esc(t.nombre)}${t.ultimos4 ? ` ···· ${esc(t.ultimos4)}` : ''}</option>`).join('');
  f.mes_cobro.innerHTML = MESES.map((m, i) => `<option value="${i + 1}">${m.toLowerCase()}</option>`).join('');
  llenarSelect(f.categoria, 'categorias', a?.categoria ?? '');
  f.tarjeta_id.value = a?.tarjeta_id ?? tarjetaId ?? f.tarjeta_id.value;
  if (a) {
    f.nombre.value = a.nombre; f.monto.value = montoTexto(a.monto); f.moneda.value = a.moneda;
    f.frecuencia.value = a.frecuencia; f.mes_cobro.value = String(a.mes_cobro || 1); f.dia_cobro.value = a.dia_cobro ?? '';
    f.alta.value = a.alta ?? ''; f.notas.value = a.notas ?? ''; f.activo.checked = a.activo;
  } else f.mes_cobro.value = String(hoy().getMonth() + 1);
  const verCobro = () => { $('#adh-cobro-fila').hidden = f.frecuencia.value !== 'anual'; };
  f.frecuencia.onchange = verCobro; verCobro();
  const r = await abrirDialogo(dlg);
  if (r === 'borrar') {
    if (!confirm(`¿Eliminar "${a.nombre}"?\n(Si lo diste de baja y querés conservarlo anotado, mejor destildá "Activo".)`)) return;
    const { error } = await sb.from('adheridos').delete().eq('id', a.id);
    if (error) return fallo(error, 'eliminar');
    return cargarAdheridos();
  }
  if (r !== 'ok') return;
  const anual = f.frecuencia.value === 'anual';
  const datos = {
    tarjeta_id: f.tarjeta_id.value, nombre: f.nombre.value.trim(), categoria: f.categoria.value || null,
    monto: parseMonto(f.monto.value), moneda: f.moneda.value, frecuencia: f.frecuencia.value,
    mes_cobro: anual ? Number(f.mes_cobro.value) : null, dia_cobro: anual && f.dia_cobro.value ? Number(f.dia_cobro.value) : null,
    alta: f.alta.value || null, notas: f.notas.value.trim() || null, activo: f.activo.checked,
  };
  const { error } = a ? await sb.from('adheridos').update(datos).eq('id', a.id) : await sb.from('adheridos').insert(datos);
  if (error) return fallo(error);
  toast(a && a.tarjeta_id !== datos.tarjeta_id ? `Pasado a ${estado.tarjetas.find((t) => t.id === datos.tarjeta_id)?.nombre}` : a ? 'Débito actualizado' : 'Débito agregado');
  await cargarAdheridos();
}

function tablaAdheridos() {
  const tj = new Map(estado.tarjetas.map((t) => [t.id, t]));
  const vista = [...estado.adheridos].filter((a) => !estado.busqueda || coincide(a, estado.busqueda))
    .sort((a, b) => (tj.get(a.tarjeta_id)?.nombre ?? '').localeCompare(tj.get(b.tarjeta_id)?.nombre ?? '') || a.nombre.localeCompare(b.nombre));
  const act = vista.filter((a) => a.activo && a.frecuencia === 'mensual'), t = totalAdheridos(act);
  return {
    titulo: 'Débitos adheridos a tarjetas', subtitulo: `${vista.length} débitos · ${estado.tarjetas.length} tarjetas · al ${iso(hoy()).split('-').reverse().join('/')}`,
    archivo: `Vencimientos GLC - Debitos adheridos ${iso(hoy())}`, hoja: 'Adheridos', horizontal: false,
    resumenNum: [{ etiqueta: 'Por mes (mensuales activos)', ars: t.ars, usd: t.usd }],
    marcas: vista.map((a) => (a.activo ? null : 'hecho')),
    resumen: [['Por mes (mensuales activos)', totalesTexto(t.ars, t.usd)]],
    columnas: [
      { titulo: 'Tarjeta', tipo: 'texto', ancho: 22 }, { titulo: 'Servicio', tipo: 'texto', ancho: 26 },
      { titulo: 'Categoría', tipo: 'texto', ancho: 16 }, { titulo: 'Se cobra', tipo: 'texto', ancho: 18 },
      { titulo: 'Monto $', tipo: 'pesos', ancho: 16 }, { titulo: 'Monto US$', tipo: 'usd', ancho: 13 },
      { titulo: 'Activo', tipo: 'sino', ancho: 9 }, { titulo: 'Notas', tipo: 'texto', ancho: 24 },
    ],
    filas: vista.map((a) => [tj.get(a.tarjeta_id)?.nombre ?? '', a.nombre, a.categoria ?? '', textoCobro(a),
      a.moneda === 'ARS' ? num(a.monto) : null, a.moneda === 'USD' ? num(a.monto) : null, siNo(a.activo), a.notas ?? '']),
    totales: [['Por mes (mensuales activos)', null, null, null, t.ars, t.usd, null, null]],
  };
}

// ---------------------------------------------------------------- nota personal y recordatorios
// Una sola nota por usuario, guardada sola mientras se escribe (en Supabase: la misma en PC y celular).
// Los recordatorios los manda la función "avisos" con el reloj de cada hora.
const dlgNota = $('#dlg-nota'), notaTexto = $('#nota-texto'), notaEstado = $('#nota-estado');
estado.nota = ''; estado.recordatorios = [];
let esperaNota = null, notaGuardada = '';

async function cargarNota() {
  const [n, r] = await Promise.all([
    sb.from('notas').select('texto').maybeSingle(),
    sb.from('recordatorios').select('*').order('fecha').order('hora'),
  ]);
  if (!n.error) { estado.nota = n.data?.texto ?? ''; notaGuardada = estado.nota; }
  if (!r.error) estado.recordatorios = r.data;
  marcarPuntoNota();
}
const recPendiente = (r) => r.repetir === 'mensual' || !r.enviado_en;
function marcarPuntoNota() {
  $('#nota-punto').hidden = !(estado.nota.trim() || estado.recordatorios.some(recPendiente));
}
async function guardarNota() {
  clearTimeout(esperaNota); esperaNota = null;
  const texto = notaTexto.value;
  if (texto === notaGuardada) { notaEstado.textContent = 'Guardado'; return; }
  notaEstado.textContent = 'Guardando…';
  const { error } = await sb.from('notas').upsert({ user_id: estado.uid, texto, actualizado_en: new Date().toISOString() }, { onConflict: 'user_id' });
  if (error) { notaEstado.textContent = 'No se pudo guardar'; return fallo(error, 'guardar la nota'); }
  notaGuardada = estado.nota = texto;
  notaEstado.textContent = 'Guardado';
  marcarPuntoNota();
}
notaTexto.addEventListener('input', () => {
  notaEstado.textContent = 'Escribiendo…';
  clearTimeout(esperaNota);
  esperaNota = setTimeout(guardarNota, 800);
});
dlgNota.addEventListener('close', () => { if (esperaNota || notaTexto.value !== notaGuardada) guardarNota(); });

const fechaRec = (r) => {
  if (r.repetir === 'mensual') return `todos los meses el día ${Number(r.fecha.slice(8, 10))} · ${String(r.hora).padStart(2, '0')}:00`;
  const f = deISO(r.fecha);
  return `${DIAS[f.getDay()]} ${f.getDate()}/${f.getMonth() + 1}/${f.getFullYear()} · ${String(r.hora).padStart(2, '0')}:00`;
};
function pintarRecordatorios() {
  const lista = [...estado.recordatorios].sort((a, b) => (recPendiente(b) - recPendiente(a)) || (a.fecha + a.hora).localeCompare(b.fecha + b.hora));
  $('#rec-lista').innerHTML = lista.length ? lista.map((r) => `
    <div class="rec-item ${recPendiente(r) ? '' : 'hecho'}">
      <div class="rec-info"><div class="rec-txt">${esc(r.texto)}</div>
        <small>${r.repetir === 'mensual' ? '🔁 ' : '⏰ '}${fechaRec(r)}${recPendiente(r) ? '' : ' · enviado'}</small></div>
      <button type="button" class="adj-borrar" data-borrar-rec="${r.id}" aria-label="Borrar recordatorio">✕</button>
    </div>`).join('') : '<p class="ayuda-dlg">Todavía no hay recordatorios.</p>';
}
async function abrirNota() {
  cerrarMenu();
  if (!$('#rec-hora').options.length) $('#rec-hora').innerHTML = Array.from({ length: 24 }, (_, h) => `<option value="${h}">${String(h).padStart(2, '0')}:00</option>`).join('');
  notaTexto.value = estado.nota; notaEstado.textContent = '';
  $('#rec-fecha').value = iso(new Date(Date.now() + 86400000)); $('#rec-hora').value = '9'; $('#rec-texto').value = ''; $('#rec-mensual').checked = false;
  $('#nota-compartir').hidden = !navigator.share;
  pintarRecordatorios();
  dlgNota.showModal();
  await cargarNota();   // por si se cambió desde otro dispositivo
  if (!esperaNota && notaTexto.value === notaGuardada) notaTexto.value = estado.nota;
  pintarRecordatorios();
}
$('#btn-nota').addEventListener('click', abrirNota);

const archivoNota = () => new File([notaTexto.value], `Nota Vtos GLC ${iso(hoy())}.txt`, { type: 'text/plain' });
$('#nota-descargar').addEventListener('click', () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(archivoNota()); a.download = archivoNota().name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});
$('#nota-compartir').addEventListener('click', async () => {
  const f = archivoNota();
  try {
    if (navigator.canShare?.({ files: [f] })) await navigator.share({ files: [f], title: 'Nota Vtos GLC', text: notaTexto.value });
    else await navigator.share({ title: 'Nota Vtos GLC', text: notaTexto.value });
  } catch (err) { if (err?.name !== 'AbortError') toast('No se pudo compartir'); }
});
$('#nota-copiar').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(notaTexto.value); toast('Nota copiada'); }
  catch { notaTexto.select(); document.execCommand('copy'); toast('Nota copiada'); }
});

$('#rec-agregar').addEventListener('click', async () => {
  const texto = $('#rec-texto').value.trim(), fecha = $('#rec-fecha').value, hora = Number($('#rec-hora').value);
  const mensual = $('#rec-mensual').checked;
  if (!texto) { $('#rec-texto').focus(); return toast('Escribí qué querés que te recuerde'); }
  if (!fecha) return toast('Elegí la fecha');
  const ahora = new Date();
  if (!mensual && (fecha < iso(hoy()) || (fecha === iso(hoy()) && hora <= ahora.getHours()))) return toast('Esa fecha y hora ya pasaron');
  const { data, error } = await sb.from('recordatorios').insert({ texto, fecha, hora, repetir: mensual ? 'mensual' : 'no' }).select('*').single();
  if (error) return fallo(error, 'guardar el recordatorio');
  estado.recordatorios.push(data);
  $('#rec-texto').value = '';
  pintarRecordatorios(); marcarPuntoNota();
  toast(`Recordatorio: ${fechaRec(data)}`);
});
$('#rec-texto').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#rec-agregar').click(); } });
$('#rec-lista').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-borrar-rec]');
  if (!b) return;
  const { error } = await sb.from('recordatorios').delete().eq('id', b.dataset.borrarRec);
  if (error) return fallo(error, 'borrar el recordatorio');
  estado.recordatorios = estado.recordatorios.filter((r) => r.id !== b.dataset.borrarRec);
  pintarRecordatorios(); marcarPuntoNota();
});

// ---------------------------------------------------------------- cotizaciones
// dolarapi.com (gratuita, sin clave): dólar oficial, blue, tarjeta y cripto (venta y compra en $)
// y, de cl.dolarapi.com, cuántos pesos chilenos vale 1 dólar (para convertir los saldos en CLP).
const COTIZ_CASAS = [['oficial', 'Dólar Oficial'], ['blue', 'Dólar Blue'], ['tarjeta', 'Dólar Tarjeta'], ['cripto', 'Dólar Cripto']];
estado.cotiz = (() => { try { return JSON.parse(localStorage.getItem('vtos-cotiz') || 'null'); } catch { return null; } })();
let cotizCargando = false;
async function actualizarCotizaciones(forzar = false) {
  if (cotizCargando) return;
  if (!forzar && estado.cotiz?.cuando && Date.now() - estado.cotiz.cuando < 20 * 60000) return renderCotizaciones();
  cotizCargando = true; renderCotizaciones();
  try {
    const [ar, cl] = await Promise.all([
      fetch('https://dolarapi.com/v1/dolares', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : Promise.reject(r.status))),
      fetch('https://cl.dolarapi.com/v1/cotizaciones/usd', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : Promise.reject(r.status))),
    ]);
    const dolares = Object.fromEntries(ar.map((d) => [d.casa, { compra: d.compra, venta: d.venta, fecha: d.fechaActualizacion }]));
    estado.cotiz = { dolares, clp: { compra: cl.compra, venta: cl.venta, fecha: cl.fechaActualizacion }, cuando: Date.now() };
    try { localStorage.setItem('vtos-cotiz', JSON.stringify(estado.cotiz)); } catch { /* sin almacenamiento */ }
    cotizCargando = false;
    renderSaldos();   // los saldos en CLP cambian con la cotización (y Mes, por la liquidez)
  } catch {
    cotizCargando = false;
    if (forzar) toast('No se pudieron actualizar las cotizaciones');
  }
  renderCotizaciones();
}
function renderCotizaciones() {
  const cont = $('#cotizaciones');
  if (!cont) return;
  const c = estado.cotiz, f0 = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 });
  const hora = c?.cuando ? new Date(c.cuando).toLocaleString('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
  cont.innerHTML = `<div class="cotiz-cab"><span>Cotizaciones</span>
      <small>${cotizCargando ? 'actualizando…' : hora ? `act. ${hora}` : 'sin datos'}</small>
      <button type="button" class="icono-mini" data-cotiz-actualizar aria-label="Actualizar cotizaciones" title="Actualizar">↻</button></div>
    <div class="cotiz-lista">${c ? COTIZ_CASAS.map(([k, n]) => {
      const d = c.dolares?.[k];
      return d ? `<div class="cotiz"><span>${n}</span><b>$ ${f0.format(d.venta)}</b>${d.compra ? `<small>compra $ ${f0.format(d.compra)}</small>` : '<small>venta</small>'}</div>` : '';
    }).join('') + (c.clp ? `<div class="cotiz clp"><span>Peso chileno</span><b>1 US$ = ${f0.format(c.clp.venta)} CLP</b><small>1.000 CLP ≈ US$ ${f0.format(1000 / c.clp.venta)}</small></div>` : '')
      : '<div class="cotiz"><small>Tocá ↻ para traer las cotizaciones.</small></div>'}</div>`;
}
$('#cotizaciones').addEventListener('click', (e) => { if (e.target.closest('[data-cotiz-actualizar]')) actualizarCotizaciones(true); });
// cada 30 minutos mientras la app está abierta, y al volver a ella
setInterval(() => { if (!document.hidden) actualizarCotizaciones(); }, 30 * 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) actualizarCotizaciones(); });

// ---------------------------------------------------------------- tema
const consultaOscuro = window.matchMedia('(prefers-color-scheme: dark)');
function aplicarTema() {
  const pref = leerPref('tema', 'auto');
  const oscuro = pref === 'oscuro' || (pref === 'auto' && consultaOscuro.matches);
  document.documentElement.dataset.tema = oscuro ? 'oscuro' : 'claro';
  document.querySelector('meta[name="theme-color"]').setAttribute('content', oscuro ? '#1d2a3a' : '#1f3a5f');
}
consultaOscuro.addEventListener('change', aplicarTema); // en "Automático", sigue al sistema
aplicarTema();

// ---------------------------------------------------------------- PWA
if ('serviceWorker' in navigator) {
  // Actualización automática: cuando se instala una versión nueva, la app se recarga sola
  // (si hay un formulario abierto, avisa en lugar de recargar para no perder lo que se está cargando)
  let controlador = navigator.serviceWorker.controller, recargando = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!controlador) { controlador = navigator.serviceWorker.controller; return; } // primera instalación: nada que recargar
    if (recargando) return;
    if (document.querySelector('dialog[open]')) { toast('Hay una versión nueva: cerrá y volvé a abrir la app'); return; }
    recargando = true;
    location.reload();
  });
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    // buscar versión nueva cada vez que se vuelve a la app
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch((e) => console.warn('Service worker:', e));
}
