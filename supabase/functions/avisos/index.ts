// Edge Function "avisos": envía notificaciones push de vencimientos.
// Llamadas: desde el cron (header x-cron) o desde la app (Authorization: Bearer <jwt>).
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';
import { armarAvisos, armarAvisosTarjetas, recordatoriosAEnviar, sumarDias, type Prefs, type Aviso } from './logica.ts';

const APP = 'https://gustavocarosella-cyber.github.io/vencimientos/';
const TZ = 'America/Argentina/Mendoza';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const PREFS_DEF: Prefs & { activos: boolean; hora: number; ultimo_envio: string | null } = {
  activos: true, hora: 8, dias_antes: 3, avisar_debitos: false, resumen_semanal: true, alerta_liquidez: true,
  ultimo_envio: null, ultimo_resumen: null, liquidez_ok: true,
};

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

function ahoraAR() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { hoy: `${p.year}-${p.month}-${p.day}`, hora: Number(p.hour) };
}

async function config(clave: string): Promise<string | null> {
  const { data } = await db.from('config_privada').select('valor').eq('clave', clave).maybeSingle();
  return data?.valor ?? null;
}
let vapidListo = false;
async function vapid(): Promise<string> {
  let pub = await config('vapid_publica'), priv = await config('vapid_privada');
  if (!pub || !priv) {
    const k = webpush.generateVAPIDKeys();
    // insert sin pisar: si otra llamada se adelantó, se usan las que quedaron guardadas
    await db.from('config_privada').upsert([{ clave: 'vapid_publica', valor: k.publicKey }, { clave: 'vapid_privada', valor: k.privateKey }], { onConflict: 'clave', ignoreDuplicates: true });
    pub = await config('vapid_publica'); priv = await config('vapid_privada');
  }
  if (!vapidListo) { webpush.setVapidDetails(APP, pub!, priv!); vapidListo = true; }
  return pub!;
}

async function enviar(userId: string, avisos: Aviso[]) {
  if (!avisos.length) return { enviados: 0, dispositivos: 0 };
  await vapid();
  const { data: subs } = await db.from('push_suscripciones').select('*').eq('user_id', userId);
  let enviados = 0;
  for (const s of subs ?? []) {
    let ok = true, error: string | null = null;
    for (const a of avisos) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify({ ...a, url: APP }), { TTL: 12 * 3600, urgency: 'high' });
        enviados++;
      } catch (e) {
        const st = (e as { statusCode?: number }).statusCode;
        if (st === 404 || st === 410) { await db.from('push_suscripciones').delete().eq('id', s.id); ok = false; error = null; break; }
        ok = false; error = `${st ?? ''} ${(e as Error).message}`.slice(0, 300);
      }
    }
    if (ok) await db.from('push_suscripciones').update({ ultimo_ok: new Date().toISOString(), ultimo_error: null }).eq('id', s.id);
    else if (error) await db.from('push_suscripciones').update({ ultimo_error: error }).eq('id', s.id);
  }
  return { enviados, dispositivos: subs?.length ?? 0 };
}

async function prefsDe(userId: string) {
  const { data } = await db.from('avisos_preferencias').select('*').eq('user_id', userId).maybeSingle();
  return { ...PREFS_DEF, ...(data ?? {}) };
}

/** Revisión diaria de un usuario. registrar=false: no marca el día como enviado (botón "Revisar ahora"). */
async function revisar(userId: string, hoy: string, registrar: boolean) {
  const p = await prefsDe(userId);
  const hasta = sumarDias(hoy, p.dias_antes);
  const mes = hoy.slice(0, 7) + '-01';
  await db.rpc('generar_mes_para', { p_user: userId, p_periodo: mes });
  if (hasta.slice(0, 7) !== hoy.slice(0, 7)) await db.rpc('generar_mes_para', { p_user: userId, p_periodo: hasta.slice(0, 7) + '-01' });
  await db.rpc('actualizar_debitos_para', { p_user: userId });

  const [v, s, m, tj, ad] = await Promise.all([
    db.from('vencimientos').select('id,fecha_vencimiento,monto,monto_usd,monto_exacto,estado,nombre,medio_pago,cuenta_id,cuentas(nombre,debito_automatico,medio_pago)')
      .eq('user_id', userId).in('estado', ['pendiente', 'a_revisar'])
      .gte('fecha_vencimiento', sumarDias(hoy, -90)).lte('fecha_vencimiento', sumarDias(hoy, Math.max(p.dias_antes, 6)))
      .order('fecha_vencimiento'),
    db.from('saldos').select('id,saldo,moneda,incluir_en_liquidez,nombre').eq('user_id', userId),
    db.from('medios_pago').select('nombre,saldo_id').eq('user_id', userId),
    db.from('tarjetas').select('id,nombre,vence_mes,vence_anio,aviso_vto').eq('user_id', userId),
    db.from('adheridos').select('tarjeta_id,nombre,monto,moneda,frecuencia,mes_cobro,dia_cobro,activo').eq('user_id', userId),
  ]);
  if (v.error) throw v.error;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const r = armarAvisos((v.data ?? []) as any, (s.data ?? []) as any, (m.data ?? []) as any, p, hoy, { forzarResumen: !registrar });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rt = armarAvisosTarjetas((tj.data ?? []) as any, (ad.data ?? []) as any, p, hoy);
  const todos = [...r.avisos, ...rt.avisos];
  const env = await enviar(userId, todos);
  // el aviso del plástico se manda una sola vez (solo en la revisión diaria, no en "Revisar ahora")
  if (registrar && env.enviados) for (const x of rt.marcar) await db.from('tarjetas').update({ aviso_vto: x.aviso_vto }).eq('id', x.id);
  const cambios: Record<string, unknown> = { user_id: userId, liquidez_ok: r.liquidezOk };
  if (registrar) { cambios.ultimo_envio = hoy; if (r.resumen) cambios.ultimo_resumen = hoy; }
  await db.from('avisos_preferencias').upsert(cambios, { onConflict: 'user_id' });
  return { avisos: todos.length, ...env, titulos: todos.map((a) => a.title) };
}

async function mandarRecordatorios(userId: string, hoy: string, hora: number) {
  const { data } = await db.from('recordatorios').select('id,texto,fecha,hora,repetir,enviado_en,ultimo_envio').eq('user_id', userId);
  const toca = recordatoriosAEnviar(data ?? [], hoy, hora);
  if (!toca.length) return 0;
  const env = await enviar(userId, toca.map((r) => ({ title: '⏰ Recordatorio', body: r.texto, tag: `rec-${r.id}` })));
  if (!env.enviados) return 0;
  for (const r of toca) {
    await db.from('recordatorios').update(r.repetir === 'mensual' ? { ultimo_envio: hoy } : { enviado_en: new Date().toISOString() }).eq('id', r.id);
  }
  return toca.length;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const body = await req.json().catch(() => ({}));
    const accion = String(body.accion ?? '');
    const { hoy, hora } = ahoraAR();

    // Cron: header secreto
    const xcron = req.headers.get('x-cron');
    if (xcron) {
      if (xcron !== (await config('cron'))) return json({ error: 'no autorizado' }, 401);
      const { data: subs } = await db.from('push_suscripciones').select('user_id');
      const usuarios = [...new Set((subs ?? []).map((x) => x.user_id as string))];
      const res: unknown[] = [];
      for (const u of usuarios) {
        const p = await prefsDe(u);
        if (!p.activos) continue;
        // Recordatorios de la nota: se revisan todas las horas (no solo a la hora del aviso diario)
        try { const n = await mandarRecordatorios(u, hoy, hora); if (n) res.push({ recordatorios: n }); }
        catch (e) { res.push({ error: (e as Error).message }); }
        if (p.hora !== hora || p.ultimo_envio === hoy) continue;
        try { res.push(await revisar(u, hoy, true)); } catch (e) { res.push({ error: (e as Error).message }); }
      }
      return json({ hoy, hora, usuarios: usuarios.length, res });
    }

    // App: usuario logueado
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: u } = token ? await db.auth.getUser(token) : { data: { user: null } };
    if (!u?.user) return json({ error: 'no autorizado' }, 401);
    const uid = u.user.id;

    if (accion === 'clave') return json({ clave: await vapid() });
    if (accion === 'prueba') {
      const r = await enviar(uid, [{ title: 'Aviso de prueba — Vtos GLC', body: 'Si ves esto, los avisos funcionan en este dispositivo.', tag: 'prueba' }]);
      return json(r);
    }
    if (accion === 'revisar') return json(await revisar(uid, hoy, false));
    return json({ error: 'acción desconocida' }, 400);
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});
