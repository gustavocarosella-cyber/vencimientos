// Vencimientos — PWA v1
const VERSION = '21'; // subir junto con ?v= de index.html y CACHE de sw.js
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
estado.agruparMes = leerPref('mes.agrupar', '1') === '1';

const cmpTexto = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'es', { sensitivity: 'base', numeric: true });
const cmpNum = (a, b) => (a ?? Infinity) - (b ?? Infinity);
const fechaMs = (x) => (x ? new Date(x).getTime() : 0);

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
  else if (modo === 'moneda') cmp = (a, b) => cmpTexto(a.moneda, b.moneda) || porNombre(a, b);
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
  // Al abrir: generar el mes actual si falta y marcar débitos automáticos vencidos
  const r1 = await sb.rpc('generar_mes', { p_periodo: iso(primerDia(hoy())) });
  if (r1.error) fallo(r1.error, 'generar el mes');
  const r2 = await sb.rpc('actualizar_debitos');
  if (r2.error) fallo(r2.error, 'actualizar débitos');
  await Promise.all([cargarCuentas(), cargarSaldos()]);
  await cargarMes();
}

// ---------------------------------------------------------------- carga de datos
async function cargarMes() {
  actualizarTitulo();
  const { data, error } = await sb.from('vencimientos')
    .select('*, cuentas(nombre, categoria, medio_pago, debito_automatico, orden, orden_mes)')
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

function itemVenc(v, flechas = '') {
  const f = deISO(v.fecha_vencimiento);
  const c = v.cuentas || { nombre: v.nombre, categoria: v.categoria, medio_pago: v.medio_pago };
  const hecho = v.estado === 'pagado' || v.estado === 'debitado';
  const clase = claseVenc(v);
  const chips = [];
  if (v.estado === 'a_revisar') chips.push('<span class="chip ambar">a revisar</span>');
  if (v.estado === 'debitado') chips.push('<span class="chip verde">debitado</span>');
  else if (c.debito_automatico && !hecho) chips.push('<span class="chip">débito auto</span>');
  if (clase === 'vencido') chips.push('<span class="chip rojo">vencido</span>');
  if (!v.cuenta_id) chips.push('<span class="chip suelto">aislado</span>');
  const sub = [c.categoria, c.medio_pago, v.notas].filter(Boolean).join(' · ');
  const m = montoHTML(v.monto, v.monto_usd);
  return `
    <div class="item ${clase}" data-venc="${v.id}">
      <div class="dia"><b>${f.getDate()}</b><small>${DIAS[f.getDay()]}</small></div>
      <div class="info">
        <div class="nombre">${esc(c.nombre)}${chips.join('')}</div>
        <div class="sub">${esc(sub)}</div>
      </div>
      <div class="monto ${m.clase}">${m.html}</div>
      ${flechas || `<button class="pagar ${hecho ? 'hecho' : ''}" data-pagar="${v.id}" aria-label="${hecho ? 'Deshacer pago' : 'Marcar pagado'}">${hecho ? '✓' : 'Pagar'}</button>`}
    </div>`;
}

function renderMes() {
  const vs = estado.vencimientos;
  const ord = ordenar('mes', vs);
  const pendientes = ord.filter((v) => v.estado === 'pendiente' || v.estado === 'a_revisar');
  const hechos = ord.filter((v) => v.estado === 'pagado' || v.estado === 'debitado');
  const suma = (arr, campo = 'monto') => arr.reduce((a, v) => a + (Number(v[campo]) || 0), 0);
  const enLiq = estado.saldos.filter((s) => s.incluir_en_liquidez);
  const liqARS = enLiq.filter((s) => (s.moneda ?? 'ARS') === 'ARS').reduce((a, s) => a + Number(s.saldo), 0);
  const liqUSD = enLiq.filter((s) => s.moneda === 'USD').reduce((a, s) => a + Number(s.saldo), 0);
  const faltaARS = suma(pendientes), faltaUSD = suma(pendientes, 'monto_usd');
  const pagoARS = suma(hechos), pagoUSD = suma(hechos, 'monto_usd');
  const hayUSD = [faltaUSD, pagoUSD, liqUSD].some((n) => n !== 0);

  const poner = (id, ars, usd) => {
    const el = $(`#r-${id}`), sm = $(`#r-${id}-usd`);
    el.textContent = pesos.format(ars);
    el.classList.toggle('negativo', ars < 0);
    sm.textContent = hayUSD ? fmtUSD(usd) : '';
    sm.classList.toggle('negativo', usd < 0);
  };
  poner('pendiente', faltaARS, faltaUSD);
  poner('pagado', pagoARS, pagoUSD);
  poner('liquidez', liqARS, liqUSD);
  poner('queda', liqARS - faltaARS, liqUSD - faltaUSD);

  const sinMonto = pendientes.filter((v) => v.monto == null && v.monto_usd == null).length;
  let html = '';
  const re = estado.reordenando === 'mes';
  $('#lista-mes').classList.toggle('reordenando', re);
  if (re) {
    html += `<div class="grupo">Mové con ▲▼ y tocá ✓ Listo</div>`;
    html += ord.map((v, i) => itemVenc(v, v.cuenta_id ? flechasHTML('mes', v, i, ord.length) : '<div class="flechas vacia"></div>')).join('');
  } else if (!estado.agruparMes) {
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
  $('#lista-mes').innerHTML = html;
  actualizarCompactos();
  $('#mes-vacio').hidden = vs.length > 0;
}

$('#lista-mes').addEventListener('click', async (e) => {
  const mv = e.target.closest('[data-mover]');
  if (mv) return mover('mes', mv.dataset.id, Number(mv.dataset.mover));
  if (estado.reordenando === 'mes') return;
  const btn = e.target.closest('[data-pagar]');
  if (btn) { e.stopPropagation(); return alternarPago(btn.dataset.pagar); }
  const item = e.target.closest('[data-venc]');
  if (item) editarVenc(item.dataset.venc);
});

async function alternarPago(id) {
  const v = estado.vencimientos.find((x) => x.id === id);
  const hecho = v.estado === 'pagado' || v.estado === 'debitado';
  const cambios = hecho ? { estado: 'pendiente', fecha_pago: null } : { estado: 'pagado', fecha_pago: iso(hoy()) };
  Object.assign(v, cambios); renderMes();                 // respuesta inmediata
  const { error } = await sb.from('vencimientos').update(cambios).eq('id', id);
  if (error) { fallo(error); return cargarMes(); }
  if (!hecho) toast(`${v.cuentas?.nombre ?? v.nombre ?? 'Vencimiento'}: pagado`);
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
  setTimeout(() => { f.monto.focus(); f.monto.select(); }, 50);

  const r = await abrirDialogo(dlg);
  if (r === 'borrar') {
    if (!confirm(`¿Quitar "${v.cuentas?.nombre}" de este mes?\n(La cuenta sigue activa para los próximos meses.)`)) return;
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
  };
  if ((cambios.estado === 'pagado' || cambios.estado === 'debitado') && !cambios.fecha_pago) cambios.fecha_pago = iso(hoy());
  if (cambios.estado === 'pendiente' || cambios.estado === 'a_revisar') cambios.fecha_pago = null;
  const { error } = await sb.from('vencimientos').update(cambios).eq('id', id);
  if (error) return fallo(error);
  await cargarMes();
}

// ---------------------------------------------------------------- pagos sueltos
async function editarSuelto(v) {
  const dlg = $('#dlg-suelto'), f = $('#form-suelto');
  f.reset();
  $('#suelto-titulo').textContent = v ? 'Pago aislado' : 'Nuevo pago aislado';
  $('#suelto-borrar').hidden = !v;
  const hoyIso = iso(hoy());
  const enEsteMes = iso(primerDia(hoy())) === iso(estado.periodo);
  if (v) {
    f.nombre.value = v.nombre ?? ''; f.categoria.value = v.categoria || 'Otro';
    f.fecha_vencimiento.value = v.fecha_vencimiento; f.monto.value = montoTexto(v.monto); f.monto_usd.value = montoTexto(v.monto_usd);
    f.medio_pago.value = v.medio_pago ?? ''; f.notas.value = v.notas ?? '';
    f.pagado.checked = v.estado === 'pagado' || v.estado === 'debitado';
  } else {
    f.fecha_vencimiento.value = enEsteMes ? hoyIso : iso(estado.periodo);
  }
  setTimeout(() => f.nombre.focus(), 50);
  const r = await abrirDialogo(dlg);
  if (r === 'borrar') {
    if (!confirm(`¿Eliminar el pago aislado "${v.nombre}"?`)) return;
    const { error } = await sb.from('vencimientos').delete().eq('id', v.id);
    if (error) return fallo(error, 'eliminar');
    return cargarMes();
  }
  if (r !== 'ok') return;
  const fecha = f.fecha_vencimiento.value;
  const pagado = f.pagado.checked;
  const datos = {
    nombre: f.nombre.value.trim(),
    categoria: f.categoria.value,
    medio_pago: f.medio_pago.value.trim() || null,
    fecha_vencimiento: fecha,
    periodo: `${fecha.slice(0, 7)}-01`,
    monto: parseMonto(f.monto.value),
    monto_usd: parseMonto(f.monto_usd.value),
    notas: f.notas.value.trim() || null,
    estado: pagado ? (v?.estado === 'debitado' ? 'debitado' : 'pagado') : 'pendiente',
    fecha_pago: pagado ? (v?.fecha_pago || hoyIso) : null,
  };
  const { error } = v
    ? await sb.from('vencimientos').update(datos).eq('id', v.id)
    : await sb.from('vencimientos').insert({ ...datos, origen: 'manual' });
  if (error) return fallo(error);
  if (datos.periodo !== iso(estado.periodo)) toast(`Guardado en ${MESES[Number(fecha.slice(5, 7)) - 1]} ${fecha.slice(0, 4)}`);
  else toast(v ? 'Pago aislado actualizado' : 'Pago aislado agregado');
  await cargarMes();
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
    if (e.touches.length !== 1 || estado.tab !== 'mes') { x0 = null; return; }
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
    if (!dx || estado.tab !== 'mes') return;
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

// ---------------------------------------------------------------- vista CUENTAS
function renderCuentas() {
  queueMicrotask(actualizarCompactos);
  const lista = $('#lista-cuentas');
  const act = estado.cuentas.filter((c) => c.activa);
  const inactivas = estado.cuentas.length - act.length;
  $('#resumen-cuentas').innerHTML = estado.cuentas.length
    ? datoHTML('Total estimado por mes', sumar(act, 'monto_estimado'), sumar(act, 'monto_estimado_usd'),
        `${act.length} activa${act.length === 1 ? '' : 's'}${inactivas ? ` · ${inactivas} inactiva${inactivas === 1 ? '' : 's'} no suma${inactivas === 1 ? '' : 'n'}` : ''}`) +
      datoHTML('Real de este mes', sumar(estado.vencimientos, 'monto'), sumar(estado.vencimientos, 'monto_usd'),
        `${MESES[estado.periodo.getMonth()]} ${estado.periodo.getFullYear()}`)
    : '';
  if (!estado.cuentas.length) {
    lista.innerHTML = '<div class="vacio"><p>Cargá tus tarjetas, servicios e impuestos una sola vez.<br>Después cada mes se generan solos.</p></div>';
    return;
  }
  const re = estado.reordenando === 'cuentas';
  lista.classList.toggle('reordenando', re);
  const vista = ordenar('cuentas', estado.cuentas);
  const activas = vista.filter((c) => c.activa).length;
  lista.innerHTML = vista.map((c, i) => `
    <div class="item ${c.activa ? '' : 'inactiva'}" data-cuenta="${c.id}">
      <div class="dia"><b>${c.dia_vencimiento}</b><small>día</small></div>
      <div class="info">
        <div class="nombre">${esc(c.nombre)}${c.debito_automatico ? '<span class="chip">débito auto</span>' : ''}${c.activa ? '' : '<span class="chip">inactiva</span>'}</div>
        <div class="sub">${esc([c.categoria, c.medio_pago].filter(Boolean).join(' · '))}</div>
      </div>
      <div class="monto">${c.monto_estimado == null && c.monto_estimado_usd == null ? '—' : montoHTML(c.monto_estimado, c.monto_estimado_usd).html}</div>
      ${re ? (c.activa ? flechasHTML('cuentas', c, i, activas) : flechasHTML('cuentas', c, i - activas, vista.length - activas)) : ''}
    </div>`).join('');
}

$('#lista-cuentas').addEventListener('click', (e) => {
  const mv = e.target.closest('[data-mover]');
  if (mv) return mover('cuentas', mv.dataset.id, Number(mv.dataset.mover));
  if (estado.reordenando === 'cuentas') return;
  const it = e.target.closest('[data-cuenta]');
  if (it) editarCuenta(estado.cuentas.find((c) => c.id === it.dataset.cuenta));
});
$('#btn-nueva-cuenta').addEventListener('click', () => editarCuenta(null));

async function editarCuenta(c) {
  const dlg = $('#dlg-cuenta'); const f = $('#form-cuenta');
  f.reset();
  $('#cuenta-titulo').textContent = c ? 'Editar cuenta' : 'Nueva cuenta';
  $('#cuenta-borrar').hidden = !c;
  if (c) {
    f.nombre.value = c.nombre; f.categoria.value = c.categoria;
    f.dia_vencimiento.value = c.dia_vencimiento; f.monto_estimado.value = montoTexto(c.monto_estimado); f.monto_estimado_usd.value = montoTexto(c.monto_estimado_usd);
    f.medio_pago.value = c.medio_pago ?? ''; f.debito_automatico.checked = c.debito_automatico;
    f.alias_email.value = c.alias_email ?? ''; f.notas.value = c.notas ?? ''; f.activa.checked = c.activa;
  }
  const r = await abrirDialogo(dlg);
  if (r === 'borrar') {
    if (!confirm(`¿Eliminar "${c.nombre}" y TODO su historial de vencimientos?\n\nSi solo dejaste de pagarla, mejor destildá "Activa".`)) return;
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
    medio_pago: f.medio_pago.value.trim() || null,
    debito_automatico: f.debito_automatico.checked,
    alias_email: f.alias_email.value.trim() || null,
    notas: f.notas.value.trim() || null,
    activa: f.activa.checked,
  };
  const { error } = c
    ? await sb.from('cuentas').update(datos).eq('id', c.id)
    : await sb.from('cuentas').insert(datos);
  if (error) return fallo(error);
  // Una cuenta nueva (o reactivada) se suma al mes en curso
  await sb.rpc('generar_mes', { p_periodo: iso(primerDia(hoy())) });
  await sb.rpc('actualizar_debitos');
  toast(c ? 'Cuenta actualizada' : 'Cuenta creada y agregada a este mes');
  await Promise.all([cargarCuentas(), cargarMes()]);
}

// ---------------------------------------------------------------- vista LIQUIDEZ
function renderSaldos() {
  queueMicrotask(actualizarCompactos);
  const lista = $('#lista-saldos');
  const suman = estado.saldos.filter((s) => s.incluir_en_liquidez), noSuman = estado.saldos.filter((s) => !s.incluir_en_liquidez);
  const porMoneda = (arr, m) => arr.filter((s) => (s.moneda ?? 'ARS') === m).reduce((a, s) => a + Number(s.saldo), 0);
  $('#resumen-saldos').innerHTML = estado.saldos.length
    ? datoHTML('Disponible', porMoneda(suman, 'ARS'), porMoneda(suman, 'USD'), `${suman.length} suman a la liquidez`) +
      (noSuman.length
        ? datoHTML('No suman', porMoneda(noSuman, 'ARS'), porMoneda(noSuman, 'USD'), `${noSuman.length} reservado${noSuman.length === 1 ? '' : 's'}`)
        : datoHTML('Total general', porMoneda(estado.saldos, 'ARS'), porMoneda(estado.saldos, 'USD'), 'todos los saldos'))
    : '';
  if (!estado.saldos.length) {
    lista.innerHTML = '<div class="vacio"><p>Agregá tus cuentas bancarias, efectivo y billeteras para ver cuánto te queda después de pagar.</p></div>';
  } else {
    const iconos = { banco: '🏦', efectivo: '💵', billetera: '📱', otro: '•' };
    const re = estado.reordenando === 'saldos';
    lista.classList.toggle('reordenando', re);
    const vista = ordenar('saldos', estado.saldos);
    lista.innerHTML = vista.map((s, i) => {
      const fecha = new Date(s.actualizado_en);
      return `
      <div class="item ${s.incluir_en_liquidez ? '' : 'inactiva'}" data-saldo="${s.id}">
        <div class="dia"><b>${iconos[s.tipo] ?? '•'}</b></div>
        <div class="info">
          <div class="nombre">${esc(s.nombre)}</div>
          <div class="sub">Actualizado ${fecha.toLocaleDateString('es-AR', { day: 'numeric', month: 'short' })}</div>
        </div>
        <div class="monto">${s.moneda === 'USD' ? fmtUSD(s.saldo) : pesos.format(s.saldo)}</div>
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
    : { cuentas: 'Cuentas', liquidez: 'Liquidez' }[t];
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
$('#agrupar-mes').checked = estado.agruparMes;
$('#agrupar-mes').addEventListener('change', (e) => {
  estado.agruparMes = e.target.checked;
  guardarPref('mes.agrupar', e.target.checked ? '1' : '0');
  renderMes();
});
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
  const ord = ordenar('mes', estado.vencimientos);
  const esHecho = (v) => v.estado === 'pagado' || v.estado === 'debitado';
  const vs = estado.agruparMes ? [...ord.filter((v) => !esHecho(v)), ...ord.filter(esHecho)] : ord;
  const pend = vs.filter((v) => !esHecho(v)), hechos = vs.filter(esHecho);
  const suman = estado.saldos.filter((s) => s.incluir_en_liquidez);
  const liq = (m) => redondear(suman.filter((s) => (s.moneda ?? 'ARS') === m).reduce((a, s) => a + Number(s.saldo), 0));
  const fA = sumar(pend, 'monto'), fU = sumar(pend, 'monto_usd');
  return {
    titulo: `Vencimientos — ${nombreMes()}`,
    subtitulo: `${vs.length} vencimientos · ${pend.length} por pagar · ${hechos.length} pagados`,
    archivo: `Vencimientos GLC - Mes ${iso(estado.periodo).slice(0, 7)}`,
    hoja: nombreMes(), horizontal: true,
    resumenNum: [
      { etiqueta: 'Falta pagar', ars: fA, usd: fU },
      { etiqueta: 'Pagado', ars: sumar(hechos, 'monto'), usd: sumar(hechos, 'monto_usd') },
      { etiqueta: 'Liquidez', ars: liq('ARS'), usd: liq('USD') },
      { etiqueta: 'Queda', ars: redondear(liq('ARS') - fA), usd: redondear(liq('USD') - fU) },
    ],
    marcas: vs.map((v) => (esHecho(v) ? 'hecho' : claseVenc(v) === 'vencido' ? 'vencido' : claseVenc(v) === 'proximo' ? 'pronto' : null)),
    resumen: [
      ['Falta pagar', totalesTexto(fA, fU)],
      ['Pagado', totalesTexto(sumar(hechos, 'monto'), sumar(hechos, 'monto_usd'))],
      ['Liquidez', totalesTexto(liq('ARS'), liq('USD'))],
      ['Queda', totalesTexto(liq('ARS') - fA, liq('USD') - fU)],
    ],
    columnas: [
      { titulo: 'Vence', tipo: 'fecha', ancho: 13 }, { titulo: 'Cuenta', tipo: 'texto', ancho: 28 },
      { titulo: 'Categoría', tipo: 'texto', ancho: 14 }, { titulo: 'Medio de pago', tipo: 'texto', ancho: 36 },
      { titulo: 'Monto $', tipo: 'pesos', ancho: 18 }, { titulo: 'Monto US$', tipo: 'usd', ancho: 14 },
      { titulo: 'Estado', tipo: 'estado', ancho: 13 }, { titulo: 'Pagado el', tipo: 'fecha', ancho: 13 },
      { titulo: 'Notas', tipo: 'texto', ancho: 24 },
    ],
    filas: vs.map((v) => [v.fecha_vencimiento, (v.cuentas?.nombre ?? v.nombre ?? '') + (v.cuenta_id ? '' : ' (aislado)'), v.cuentas?.categoria ?? v.categoria ?? '', v.cuentas?.medio_pago ?? v.medio_pago ?? '',
      num(v.monto), num(v.monto_usd), claseVenc(v) === 'vencido' ? 'Vencido' : ESTADOS[v.estado] ?? v.estado, v.fecha_pago, v.notas ?? '']),
    totales: [
      [null, 'Por pagar', null, null, fA, fU, null, null, null],
      [null, 'Pagado', null, null, sumar(hechos, 'monto'), sumar(hechos, 'monto_usd'), null, null, null],
      [null, 'Total del mes', null, null, sumar(vs, 'monto'), sumar(vs, 'monto_usd'), null, null, null],
    ],
  };
}

function tablaCuentas() {
  const vista = ordenar('cuentas', estado.cuentas), act = vista.filter((c) => c.activa);
  return {
    titulo: 'Cuentas',
    subtitulo: `${vista.length} cuentas · ${act.length} activas · al ${iso(hoy()).split('-').reverse().join('/')}`,
    archivo: `Vencimientos GLC - Cuentas ${iso(hoy())}`, hoja: 'Cuentas', horizontal: true,
    resumenNum: [
      { etiqueta: 'Estimado por mes (activas)', ars: sumar(act, 'monto_estimado'), usd: sumar(act, 'monto_estimado_usd') },
      { etiqueta: 'Real de ' + nombreMes(), ars: sumar(estado.vencimientos, 'monto'), usd: sumar(estado.vencimientos, 'monto_usd') },
    ],
    marcas: vista.map((c) => (c.activa ? null : 'hecho')),
    resumen: [['Total estimado por mes (activas)', totalesTexto(sumar(act, 'monto_estimado'), sumar(act, 'monto_estimado_usd'))]],
    columnas: [
      { titulo: 'Cuenta', tipo: 'texto', ancho: 28 }, { titulo: 'Categoría', tipo: 'texto', ancho: 14 },
      { titulo: 'Día de vto.', tipo: 'numero', ancho: 10 }, { titulo: 'Monto est. $', tipo: 'pesos', ancho: 18 },
      { titulo: 'Monto est. US$', tipo: 'usd', ancho: 14 }, { titulo: 'Medio de pago', tipo: 'texto', ancho: 36 },
      { titulo: 'Débito aut.', tipo: 'sino', ancho: 12 }, { titulo: 'Activa', tipo: 'sino', ancho: 10 },
      { titulo: 'Notas', tipo: 'texto', ancho: 24 },
    ],
    filas: vista.map((c) => [c.nombre, c.categoria, c.dia_vencimiento, num(c.monto_estimado), num(c.monto_estimado_usd),
      c.medio_pago ?? '', siNo(c.debito_automatico), siNo(c.activa), c.notas ?? '']),
    totales: [[ 'Total activas', null, null, sumar(act, 'monto_estimado'), sumar(act, 'monto_estimado_usd'), null, null, null, null ]],
  };
}

function tablaSaldos() {
  const vista = ordenar('saldos', estado.saldos);
  const tot = (arr, m) => redondear(arr.filter((s) => (s.moneda ?? 'ARS') === m).reduce((a, s) => a + Number(s.saldo), 0));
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
      const usd = s.moneda === 'USD';
      return [s.nombre, TIPOS_SALDO[s.tipo] ?? s.tipo, usd ? 'US$' : '$', usd ? null : num(s.saldo), usd ? num(s.saldo) : null,
        siNo(s.incluir_en_liquidez), s.actualizado_en ? iso(new Date(s.actualizado_en)) : null];
    }),
    totales,
  };
}

document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-exportar]');
  if (!b) return;
  cerrarMenu();
  const lista = b.dataset.exportar === 'actual' ? { mes: 'mes', cuentas: 'cuentas', liquidez: 'saldos' }[estado.tab] : b.dataset.exportar;
  const tabla = { mes: tablaMes, cuentas: tablaCuentas, saldos: tablaSaldos }[lista]();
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
const NOMBRE_TAB = { mes: 'este mes', cuentas: 'las cuentas', liquidez: 'la liquidez' };
const listaActual = () => ({ mes: 'mes', cuentas: 'cuentas', liquidez: 'saldos' }[estado.tab]);

function letraActual() { const z = parseFloat(leerPref('letra', '1')) || 1; return NIVELES_LETRA.includes(z) ? z : 1; }
function ponerLetra(z) {
  guardarPref('letra', String(z));
  document.documentElement.style.zoom = z === 1 ? '' : String(z);
  medirBarra();
  const o = $('#letra-actual'); if (o) o.textContent = `${Math.round(z * 100)}%`;
}

function abrirMenu() {
  const lista = listaActual(), actual = estado.orden[lista];
  let html = '<div class="titulo-sec">Ordenar</div>' + OPCIONES_ORDEN[lista].map(([v, t]) =>
    `<button class="opcion ${actual === v ? 'elegida' : ''}" role="menuitemradio" aria-checked="${actual === v}" data-menu-orden="${v}"><span class="marca">${actual === v ? '✓' : ''}</span>${t}</button>`).join('');
  if (lista === 'mes') html += `<button class="opcion" role="menuitemcheckbox" aria-checked="${estado.agruparMes}" data-menu-agrupar><span class="marca">${estado.agruparMes ? '☑' : '☐'}</span>Pendientes arriba</button>`;
  if (actual === 'personal') html += '<button class="opcion" role="menuitem" data-menu-reordenar><span class="marca">↕</span>Reordenar…</button>';
  html += `<hr><div class="titulo-sec">Descargar ${NOMBRE_TAB[estado.tab]}</div>
    <button class="opcion" role="menuitem" data-exportar="actual" data-formato="xlsx"><span class="marca">⬇</span>Excel</button>
    <button class="opcion" role="menuitem" data-exportar="actual" data-formato="pdf"><span class="marca">⬇</span>PDF</button>
    <hr><div class="titulo-sec">Configuración</div>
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
  if (e.target.closest('[data-menu-agrupar]')) {
    const cb = $('#agrupar-mes');
    cb.checked = !cb.checked;
    cb.dispatchEvent(new Event('change'));
    return abrirMenu();
  }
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

// ---------------------------------------------------------------- botón flotante + (celular)
const fab = $('#fab');
const modoFab = () => (leerPref('fab', 'ocultar') === 'achicar' ? 'achicar' : 'ocultar');
const ACCIONES_FAB = {
  mes: ['Pago aislado', () => editarSuelto(null)],
  cuentas: ['Nueva cuenta', () => editarCuenta(null)],
  liquidez: ['Nuevo saldo', () => editarSaldo(null)],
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
