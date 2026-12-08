// Lógica pura de los avisos: decide QUÉ avisar. No toca la base ni la red (se prueba sola).

export type Venc = {
  id: string;
  fecha_vencimiento: string; // YYYY-MM-DD
  monto: number | null;
  monto_usd: number | null;
  monto_exacto?: boolean;
  estado: string;
  nombre: string | null;      // pagos únicos
  medio_pago: string | null;  // pagos únicos
  cuenta_id: string | null;
  cuentas: { nombre: string; debito_automatico: boolean; medio_pago: string | null } | null;
};
export type Saldo = { id: string; saldo: number; moneda: string; incluir_en_liquidez: boolean; nombre: string };
export type Medio = { nombre: string; saldo_id: string | null };
export type Prefs = {
  dias_antes: number;
  avisar_debitos: boolean;
  resumen_semanal: boolean;
  alerta_liquidez: boolean;
  ultimo_resumen: string | null;
  liquidez_ok: boolean;
};
export type Aviso = { title: string; body: string; tag: string };

const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const pesos = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 0, maximumFractionDigits: 2 });
const dolares = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 2 });
const $ = (n: number) => pesos.format(n).replace(/ /g, ' ');
const us = (n: number) => dolares.format(n).replace(/^US\$\s?/, 'US$ ').replace(/ /g, ' ');
const redondear = (n: number) => Math.round(n * 100) / 100;

export function sumarDias(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export const diaSemana = (iso: string) => new Date(iso + 'T12:00:00Z').getUTCDay();
const etiquetaDia = (iso: string) => `${DIAS[diaSemana(iso)]} ${Number(iso.slice(8, 10))}`;

const nombre = (v: Venc) => v.cuentas?.nombre ?? v.nombre ?? 'Pago';
const medio = (v: Venc) => v.cuentas?.medio_pago ?? v.medio_pago ?? '';
const esDebito = (v: Venc) => !!v.cuentas?.debito_automatico;
const pendiente = (v: Venc) => v.estado === 'pendiente' || v.estado === 'a_revisar';

function montoTexto(v: Venc): string {
  const partes: string[] = [];
  if (v.monto != null) partes.push($(Number(v.monto)));
  if (v.monto_usd != null && Number(v.monto_usd) !== 0) partes.push(us(Number(v.monto_usd)));
  if (!partes.length) return 'sin monto cargado';
  return (v.cuenta_id && !v.monto_exacto ? '≈ ' : '') + partes.join(' + ');
}
function totalTexto(vs: Venc[]): string {
  const a = redondear(vs.reduce((s, v) => s + (Number(v.monto) || 0), 0));
  const u = redondear(vs.reduce((s, v) => s + (Number(v.monto_usd) || 0), 0));
  return u ? `${$(a)} + ${us(u)}` : $(a);
}
function lista(vs: Venc[], conDia = false, notas: Map<string, string> = new Map()): string {
  const max = 6;
  const lineas = vs.slice(0, max).map((v) =>
    `• ${conDia ? etiquetaDia(v.fecha_vencimiento) + ' · ' : ''}${nombre(v)}: ${montoTexto(v)}${notas.get(v.id) ?? ''}`);
  if (vs.length > max) lineas.push(`y ${vs.length - max} más`);
  return lineas.join('\n');
}

/** Arma los avisos del día. hoy = fecha en Argentina (YYYY-MM-DD). */
export function armarAvisos(vencs: Venc[], saldos: Saldo[], medios: Medio[], prefs: Prefs, hoy: string,
  opciones: { forzarResumen?: boolean } = {}) {
  const mesActual = hoy.slice(0, 7);
  const pend = vencs.filter(pendiente);

  // ¿Alcanza la plata? Por cuenta vinculada (si el medio de pago está vinculado a un saldo) y en total.
  const saldoPorId = new Map(saldos.map((s) => [s.id, s]));
  const vinculo = new Map(medios.filter((m) => m.saldo_id).map((m) => [m.nombre, m.saldo_id as string]));
  const pendMes = pend.filter((v) => v.fecha_vencimiento.slice(0, 7) === mesActual && v.fecha_vencimiento >= hoy);
  const faltaPorSaldo = new Map<string, number>();
  for (const v of pendMes) {
    const sid = vinculo.get(medio(v));
    if (sid) faltaPorSaldo.set(sid, (faltaPorSaldo.get(sid) ?? 0) + (Number(v.monto) || 0));
  }
  const noAlcanza = new Set<string>(); // ids de saldos que no cubren lo que falta pagar con ellos
  for (const [sid, falta] of faltaPorSaldo) {
    const s = saldoPorId.get(sid);
    if (s && s.moneda === 'ARS' && Number(s.saldo) < falta) noAlcanza.add(sid);
  }
  const liquidez = redondear(saldos.filter((s) => s.incluir_en_liquidez && s.moneda === 'ARS').reduce((a, s) => a + Number(s.saldo), 0));
  const faltaMes = redondear(pendMes.reduce((a, v) => a + (Number(v.monto) || 0), 0));
  const faltante = redondear(faltaMes - liquidez);

  // Débitos automáticos: solo si se pidió, o si la cuenta (o la liquidez total) no alcanza
  const notas = new Map<string, string>();
  const avisable = (v: Venc) => {
    if (!esDebito(v) || prefs.avisar_debitos) return true;
    const sid = vinculo.get(medio(v));
    const corto = sid ? noAlcanza.has(sid) : faltante > 0;
    if (corto) notas.set(v.id, sid ? ` (débito automático: ${saldoPorId.get(sid)?.nombre ?? 'la cuenta'} no alcanza)` : ' (débito automático: la liquidez no alcanza)');
    return corto;
  };
  const candidatos = pend.filter(avisable);

  const avisos: Aviso[] = [];
  const manana = sumarDias(hoy, 1), enN = sumarDias(hoy, prefs.dias_antes);
  const delDia = (iso: string) => candidatos.filter((v) => v.fecha_vencimiento === iso);
  const avisoDia = (vs: Venc[], cuando: string, tag: string) => {
    if (!vs.length) return;
    if (vs.length === 1) {
      avisos.push({ title: `${cuando} vence ${nombre(vs[0])} — ${montoTexto(vs[0])}`, body: `${medio(vs[0]) || 'Sin medio de pago'}${notas.get(vs[0].id) ?? ''}`, tag });
    } else {
      avisos.push({ title: `${cuando} vencen ${vs.length} pagos — ${totalTexto(vs)}`, body: lista(vs, false, notas), tag });
    }
  };
  avisoDia(delDia(hoy), 'Hoy', 'hoy');
  avisoDia(delDia(manana), 'Mañana', 'manana');
  if (prefs.dias_antes > 1) avisoDia(delDia(enN), `El ${etiquetaDia(enN)} (en ${prefs.dias_antes} días)`, 'proximos');

  const vencidos = candidatos.filter((v) => v.fecha_vencimiento < hoy);
  if (vencidos.length) {
    avisos.push({
      title: vencidos.length === 1 ? `Quedó vencido sin marcar: ${nombre(vencidos[0])} — ${montoTexto(vencidos[0])}`
        : `Tenés ${vencidos.length} pagos vencidos sin marcar — ${totalTexto(vencidos)}`,
      body: vencidos.length === 1 ? 'Si ya lo pagaste, marcalo como pagado en la app.' : lista(vencidos, true, notas),
      tag: 'vencidos',
    });
  }

  // Resumen de los lunes: lo que vence en la semana (de hoy al domingo)
  let resumen = false;
  if (prefs.resumen_semanal && (opciones.forzarResumen || (diaSemana(hoy) === 1 && prefs.ultimo_resumen !== hoy))) {
    const finSemana = sumarDias(hoy, 6);
    const semana = pend.filter((v) => v.fecha_vencimiento >= hoy && v.fecha_vencimiento <= finSemana)
      .sort((a, b) => a.fecha_vencimiento.localeCompare(b.fecha_vencimiento));
    if (semana.length) {
      avisos.push({ title: `Esta semana vencen ${semana.length} pago${semana.length === 1 ? '' : 's'} — ${totalTexto(semana)}`, body: lista(semana, true, notas), tag: 'semana' });
      resumen = true;
    }
  }

  // Alerta de liquidez: cuando pasa de alcanzar a no alcanzar, y los lunes mientras siga sin alcanzar
  let liquidezOk = faltante <= 0;
  if (prefs.alerta_liquidez && !liquidezOk && (prefs.liquidez_ok || diaSemana(hoy) === 1 || opciones.forzarResumen)) {
    avisos.push({ title: `La liquidez no alcanza este mes: faltan ${$(faltante)}`, body: `Falta pagar ${$(faltaMes)} y tenés ${$(liquidez)} disponibles.`, tag: 'liquidez' });
  }
  return { avisos, resumen, liquidezOk };
}

// ---- Débitos adheridos a tarjetas (pestaña "Deb. adheridos")
export type Tarjeta = { id: string; nombre: string; vence_mes: number | null; vence_anio: number | null; aviso_vto: string | null };
export type Adherido = { tarjeta_id: string; nombre: string; monto: number | null; moneda: string; frecuencia: string;
  mes_cobro: number | null; dia_cobro: number | null; activo: boolean };
const NOMBRE_MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/** Avisos por tarjetas: el plástico que vence en ≤ 30 días (una sola vez por vencimiento) y los
 *  cobros anuales que caen dentro de prefs.dias_antes. Devuelve también qué tarjetas marcar como avisadas. */
export function armarAvisosTarjetas(tarjetas: Tarjeta[], adheridos: Adherido[], prefs: { dias_antes: number }, hoy: string) {
  const avisos: Aviso[] = [];
  const marcar: { id: string; aviso_vto: string }[] = [];
  for (const t of tarjetas) {
    if (!t.vence_mes || !t.vence_anio) continue;
    const clave = `${t.vence_anio}-${String(t.vence_mes).padStart(2, '0')}`;
    if (t.aviso_vto === clave) continue;
    const primero = `${clave}-01`;
    const dias = Math.round((Date.parse(primero) - Date.parse(hoy)) / 86400000);
    if (dias > 30) continue;
    const suyos = adheridos.filter((a) => a.tarjeta_id === t.id && a.activo);
    const n = suyos.length;
    avisos.push({
      title: dias >= 0
        ? `Tu ${t.nombre} vence en ${NOMBRE_MES[t.vence_mes - 1]}: revisá ${n === 1 ? 'el servicio adherido' : `estos ${n} servicios adheridos`}`
        : `Tu ${t.nombre} venció (${NOMBRE_MES[t.vence_mes - 1]} ${t.vence_anio}): revisá ${n === 1 ? 'el servicio adherido' : `los ${n} servicios adheridos`}`,
      body: n ? suyos.slice(0, 8).map((a) => `• ${a.nombre}`).join('\n') + (n > 8 ? `\ny ${n - 8} más` : '')
        : 'Cuando llegue la tarjeta nueva, cargá el nuevo vencimiento en la app.',
      tag: `plastico-${t.id}`,
    });
    marcar.push({ id: t.id, aviso_vto: clave });
  }
  const objetivo = sumarDias(hoy, prefs.dias_antes);
  const [oa, om, od] = objetivo.split('-').map(Number);
  for (const a of adheridos) {
    if (!a.activo || a.frecuencia !== 'anual' || a.mes_cobro !== om) continue;
    const ultimo = new Date(Date.UTC(oa, om, 0)).getUTCDate();
    if (Math.min(a.dia_cobro || 1, ultimo) !== od) continue;
    const t = tarjetas.find((x) => x.id === a.tarjeta_id);
    const monto = a.monto != null ? ` — ${a.moneda === 'USD' ? us(Number(a.monto)) : $(Number(a.monto))}` : '';
    avisos.push({
      title: `El ${od} de ${NOMBRE_MES[om - 1]} te cobran ${a.nombre}${monto}${t ? ` en ${t.nombre}` : ''}`,
      body: 'Débito anual adherido a la tarjeta: va a figurar en el resumen.',
      tag: `anual-${a.nombre}`,
    });
  }
  return { avisos, marcar };
}

// ---- Recordatorios de la nota personal
export type Recordatorio = { id: string; texto: string; fecha: string; hora: number; repetir: string; enviado_en: string | null; ultimo_envio: string | null };
/** Recordatorios que hay que mandar ahora (hoy y hora en Argentina). Los de una vez que quedaron
 *  atrasados (p. ej. el servidor no corrió) también salen; los mensuales, solo el día que toca. */
export function recordatoriosAEnviar(recs: Recordatorio[], hoy: string, hora: number) {
  const [y, m, d] = hoy.split('-').map(Number);
  const ultimo = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return recs.filter((r) => {
    if (r.repetir === 'mensual') {
      const dia = Math.min(Number(r.fecha.slice(8, 10)), ultimo);
      return r.fecha <= hoy && d === dia && hora >= r.hora && r.ultimo_envio !== hoy;
    }
    return !r.enviado_en && (r.fecha < hoy || (r.fecha === hoy && hora >= r.hora));
  });
}
