-- =====================================================================
--  Vencimientos — esquema de base de datos (v1)
--  Pegar completo en Supabase → SQL Editor → Run.
--  Se puede volver a ejecutar sin romper nada (usa "if not exists").
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) CUENTAS: cada obligación se carga una sola vez
--    (tarjeta, servicio, impuesto, prepaga, expensas...)
-- ---------------------------------------------------------------------
create table if not exists public.cuentas (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null default auth.uid() references auth.users(id) on delete cascade,
  nombre             text not null,
  categoria          text not null default 'Servicio',
  dia_vencimiento    smallint not null check (dia_vencimiento between 1 and 31),
  monto_estimado     numeric(14,2),
  medio_pago         text,
  debito_automatico  boolean not null default false,
  alias_email        text,          -- ej: vencimientos+visa@gmail.com (para la etapa de lectura de mails)
  activa             boolean not null default true,
  notas              text,
  creado_en          timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 2) VENCIMIENTOS: una fila por cuenta y por mes (se generan solos)
-- ---------------------------------------------------------------------
create table if not exists public.vencimientos (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null default auth.uid() references auth.users(id) on delete cascade,
  cuenta_id          uuid not null references public.cuentas(id) on delete cascade,
  periodo            date not null check (extract(day from periodo) = 1),   -- siempre el día 1 del mes
  fecha_vencimiento  date not null,
  monto              numeric(14,2),
  estado             text not null default 'pendiente'
                       check (estado in ('pendiente','pagado','debitado','a_revisar')),
  fecha_pago         date,
  origen             text not null default 'auto'
                       check (origen in ('auto','manual','email','drive','compartido')),
  comprobante_path   text,          -- para la etapa de comprobantes
  notas              text,
  creado_en          timestamptz not null default now(),
  unique (cuenta_id, periodo)
);

create index if not exists vencimientos_user_periodo_idx
  on public.vencimientos (user_id, periodo, fecha_vencimiento);

-- ---------------------------------------------------------------------
-- 3) SALDOS: liquidez (bancos, efectivo, billeteras virtuales)
-- ---------------------------------------------------------------------
create table if not exists public.saldos (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null default auth.uid() references auth.users(id) on delete cascade,
  nombre               text not null,
  tipo                 text not null default 'banco'
                         check (tipo in ('banco','efectivo','billetera','otro')),
  saldo                numeric(14,2) not null default 0,
  incluir_en_liquidez  boolean not null default true,
  actualizado_en       timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 3b) DÓLARES (agregado en v1.1 — se puede ejecutar sobre una base ya creada)
-- ---------------------------------------------------------------------
alter table public.cuentas      add column if not exists monto_estimado_usd numeric(14,2);
alter table public.vencimientos add column if not exists monto_usd          numeric(14,2);
alter table public.saldos       add column if not exists moneda text not null default 'ARS'
  check (moneda in ('ARS','USD'));

-- ---------------------------------------------------------------------
-- 4) SEGURIDAD: cada usuario ve y modifica solo lo suyo (RLS)
-- ---------------------------------------------------------------------
alter table public.cuentas      enable row level security;
alter table public.vencimientos enable row level security;
alter table public.saldos       enable row level security;

drop policy if exists solo_propios on public.cuentas;
create policy solo_propios on public.cuentas
  for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists solo_propios on public.vencimientos;
create policy solo_propios on public.vencimientos
  for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists solo_propios on public.saldos;
create policy solo_propios on public.saldos
  for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

grant select, insert, update, delete on public.cuentas, public.vencimientos, public.saldos to authenticated;
revoke all on public.cuentas, public.vencimientos, public.saldos from anon;

-- ---------------------------------------------------------------------
-- 5) FUNCIONES
-- ---------------------------------------------------------------------

-- Fecha de hoy en Argentina (el servidor de Supabase trabaja en UTC)
create or replace function public.hoy_ar()
returns date
language sql stable
set search_path = public
as $$ select (now() at time zone 'America/Argentina/Mendoza')::date $$;

-- Genera los vencimientos del mes para todas las cuentas activas.
-- Montos por defecto = los del mes anterior; si no hay, los estimados.
-- Si ya existen, no los toca. Devuelve cuántos creó.
create or replace function public.generar_mes(p_periodo date default null)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_periodo date := date_trunc('month', coalesce(p_periodo, public.hoy_ar()))::date;
  v_ultimo  int  := extract(day from (v_periodo + interval '1 month' - interval '1 day'))::int;
  v_creados int;
begin
  insert into public.vencimientos (user_id, cuenta_id, periodo, fecha_vencimiento, monto, monto_usd, origen)
  select c.user_id,
         c.id,
         v_periodo,
         v_periodo + (least(c.dia_vencimiento, v_ultimo) - 1),
         -- pesos: último monto cargado; si nunca hubo, el estimado
         coalesce(
           (select v.monto
              from public.vencimientos v
             where v.cuenta_id = c.id
               and v.periodo < v_periodo
               and v.monto is not null
             order by v.periodo desc
             limit 1),
           c.monto_estimado),
         -- dólares: lo del mes anterior (aunque esté vacío); si no hay mes anterior, el estimado
         case when ant.id is not null then ant.monto_usd else c.monto_estimado_usd end,
         'auto'
    from public.cuentas c
    left join lateral (
          select v.id, v.monto_usd
            from public.vencimientos v
           where v.cuenta_id = c.id
             and v.periodo < v_periodo
           order by v.periodo desc
           limit 1) ant on true
   where c.activa
     and c.user_id = auth.uid()
     and c.creado_en::date <= (v_periodo + interval '1 month' - interval '1 day')::date
  on conflict (cuenta_id, periodo) do nothing;

  get diagnostics v_creados = row_count;
  return v_creados;
end;
$$;

-- Marca como "debitado" lo que tiene débito automático y ya pasó su fecha.
create or replace function public.actualizar_debitos()
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_n int;
begin
  update public.vencimientos v
     set estado = 'debitado',
         fecha_pago = v.fecha_vencimiento
    from public.cuentas c
   where c.id = v.cuenta_id
     and c.debito_automatico
     and v.estado = 'pendiente'
     and v.fecha_vencimiento <= public.hoy_ar()
     and v.user_id = auth.uid();

  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

revoke execute on function public.generar_mes(date)    from public, anon;
revoke execute on function public.actualizar_debitos() from public, anon;
grant  execute on function public.generar_mes(date)    to authenticated;
grant  execute on function public.actualizar_debitos() to authenticated;
grant  execute on function public.hoy_ar()             to authenticated;

-- ---------------------------------------------------------------------
-- 6) ORDEN PERSONALIZADO Y FECHA DE MODIFICACIÓN (v1.2)
-- ---------------------------------------------------------------------

alter table public.cuentas      add column if not exists orden          integer;
alter table public.cuentas      add column if not exists actualizado_en timestamptz not null default now();
alter table public.vencimientos add column if not exists actualizado_en timestamptz not null default now();
alter table public.saldos       add column if not exists orden          integer;

-- Fecha de modificación automática
create or replace function public.tocar_actualizado()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- reordenar no cuenta como modificación
  if (to_jsonb(new) - 'orden' - 'actualizado_en') is distinct from (to_jsonb(old) - 'orden' - 'actualizado_en') then
    new.actualizado_en := now();
  end if;
  return new;
end;
$$;

drop trigger if exists tocar_actualizado on public.cuentas;
create trigger tocar_actualizado before update on public.cuentas
  for each row execute function public.tocar_actualizado();

drop trigger if exists tocar_actualizado on public.vencimientos;
create trigger tocar_actualizado before update on public.vencimientos
  for each row execute function public.tocar_actualizado();

-- Lo nuevo se agrega al final del orden personalizado
create or replace function public.orden_al_final()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.orden is null then
    execute format('select coalesce(max(orden), 0) + 1 from %I.%I where user_id = $1',
                   tg_table_schema, tg_table_name)
      into new.orden using new.user_id;
  end if;
  return new;
end;
$$;

drop trigger if exists orden_al_final on public.cuentas;
create trigger orden_al_final before insert on public.cuentas
  for each row execute function public.orden_al_final();

drop trigger if exists orden_al_final on public.saldos;
create trigger orden_al_final before insert on public.saldos
  for each row execute function public.orden_al_final();

-- Orden inicial para lo que ya estaba cargado (respeta el orden que se veía)
update public.cuentas c set orden = x.n
  from (select id, row_number() over (partition by user_id order by dia_vencimiento, nombre) n
          from public.cuentas) x
 where x.id = c.id and c.orden is null;

update public.saldos s set orden = x.n
  from (select id, row_number() over (partition by user_id order by moneda, nombre) n
          from public.saldos) x
 where x.id = s.id and s.orden is null;

-- Guardar un orden personalizado: recibe la lista de ids en el orden deseado
create or replace function public.reordenar_cuentas(p_ids uuid[])
returns void
language sql
security invoker
set search_path = public
as $$
  update public.cuentas set orden = array_position(p_ids, id)
   where id = any(p_ids) and user_id = auth.uid();
$$;

create or replace function public.reordenar_saldos(p_ids uuid[])
returns void
language sql
security invoker
set search_path = public
as $$
  update public.saldos set orden = array_position(p_ids, id)
   where id = any(p_ids) and user_id = auth.uid();
$$;

revoke execute on function public.reordenar_cuentas(uuid[]) from public, anon;
revoke execute on function public.reordenar_saldos(uuid[])  from public, anon;
grant  execute on function public.reordenar_cuentas(uuid[]) to authenticated;
grant  execute on function public.reordenar_saldos(uuid[])  to authenticated;
revoke execute on function public.tocar_actualizado() from public, anon, authenticated;
revoke execute on function public.orden_al_final()    from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 7) ORDEN PERSONALIZADO PROPIO DE LA VISTA MES (v1.3)
-- ---------------------------------------------------------------------
alter table public.cuentas add column if not exists orden_mes integer;

update public.cuentas set orden_mes = orden where orden_mes is null;

create or replace function public.orden_al_final()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.orden is null then
    execute format('select coalesce(max(orden), 0) + 1 from %I.%I where user_id = $1',
                   tg_table_schema, tg_table_name)
      into new.orden using new.user_id;
  end if;
  if tg_table_name = 'cuentas' then  -- anidado: en saldos no existe orden_mes
    if new.orden_mes is null then
      select coalesce(max(orden_mes), 0) + 1 into new.orden_mes
        from public.cuentas where user_id = new.user_id;
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.tocar_actualizado()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if (to_jsonb(new) - 'orden' - 'orden_mes' - 'actualizado_en') is distinct from (to_jsonb(old) - 'orden' - 'orden_mes' - 'actualizado_en') then
    new.actualizado_en := now();
  end if;
  return new;
end;
$$;

create or replace function public.reordenar_mes(p_ids uuid[])
returns void
language sql
security invoker
set search_path = public
as $$
  update public.cuentas set orden_mes = array_position(p_ids, id)
   where id = any(p_ids) and user_id = auth.uid();
$$;

revoke execute on function public.reordenar_mes(uuid[]) from public, anon;
grant  execute on function public.reordenar_mes(uuid[]) to authenticated;
revoke execute on function public.orden_al_final()    from public, anon, authenticated;
revoke execute on function public.tocar_actualizado() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 8) PAGOS SUELTOS (v1.4): vencimientos sin cuenta, con nombre propio
-- ---------------------------------------------------------------------
-- Pagos sueltos: un vencimiento sin cuenta, con su propio nombre
alter table public.vencimientos alter column cuenta_id drop not null;
alter table public.vencimientos add column if not exists nombre     text;
alter table public.vencimientos add column if not exists categoria  text;
alter table public.vencimientos add column if not exists medio_pago text;
alter table public.vencimientos drop constraint if exists vencimientos_cuenta_o_nombre;
alter table public.vencimientos add constraint vencimientos_cuenta_o_nombre
  check (cuenta_id is not null or nullif(btrim(nombre), '') is not null);

-- ---------------------------------------------------------------------
-- 9) LISTAS CONFIGURABLES: CATEGORÍAS Y MEDIOS DE PAGO (v1.5)
-- ---------------------------------------------------------------------
-- Listas configurables: categorías y medios de pago (los textos en cuentas/vencimientos siguen siendo la referencia)
create table if not exists public.categorias (
  id        uuid primary key default gen_random_uuid(),
  user_id   uuid not null default auth.uid() references auth.users(id) on delete cascade,
  nombre    text not null check (btrim(nombre) <> ''),
  creado_en timestamptz not null default now(),
  unique (user_id, nombre)
);
create table if not exists public.medios_pago (
  id        uuid primary key default gen_random_uuid(),
  user_id   uuid not null default auth.uid() references auth.users(id) on delete cascade,
  nombre    text not null check (btrim(nombre) <> ''),
  saldo_id  uuid references public.saldos(id) on delete set null,   -- cuenta de Liquidez vinculada (opcional)
  creado_en timestamptz not null default now(),
  unique (user_id, nombre)
);
alter table public.categorias  enable row level security;
alter table public.medios_pago enable row level security;
drop policy if exists solo_propios on public.categorias;
create policy solo_propios on public.categorias for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists solo_propios on public.medios_pago;
create policy solo_propios on public.medios_pago for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.categorias, public.medios_pago to authenticated;
revoke all on public.categorias, public.medios_pago from anon;

-- Carga inicial: categorías habituales + las que ya se usan; medios = los textos que ya se usan, tal cual
insert into public.categorias (user_id, nombre)
select u.id, c.nombre
  from auth.users u
 cross join (values ('Tarjeta'),('Servicio'),('Impuesto'),('Prepaga'),('Expensas'),('Alquiler'),('Seguro'),
                    ('Préstamo'),('Suscripción'),('Hogar'),('Salud'),('Auto'),('Educación'),('Regalo'),('Viaje'),('Trabajo'),('Otro')) c(nombre)
on conflict (user_id, nombre) do nothing;
insert into public.categorias (user_id, nombre)
select distinct user_id, btrim(categoria) from public.cuentas where nullif(btrim(categoria), '') is not null
union select distinct user_id, btrim(categoria) from public.vencimientos where nullif(btrim(categoria), '') is not null
on conflict (user_id, nombre) do nothing;
insert into public.medios_pago (user_id, nombre)
select distinct user_id, btrim(medio_pago) from public.cuentas where nullif(btrim(medio_pago), '') is not null
union select distinct user_id, btrim(medio_pago) from public.vencimientos where nullif(btrim(medio_pago), '') is not null
on conflict (user_id, nombre) do nothing;

-- Renombrar en cascada. Si el nombre nuevo ya existe, los une (todo pasa al existente y se borra el viejo).
create or replace function public.renombrar_categoria(p_id uuid, p_nombre text)
returns void language plpgsql security invoker set search_path = public as $$
declare v_viejo text; v_nuevo text := btrim(p_nombre);
begin
  if v_nuevo = '' then raise exception 'El nombre no puede quedar vacío'; end if;
  select nombre into v_viejo from public.categorias where id = p_id and user_id = auth.uid();
  if v_viejo is null or v_viejo = v_nuevo then return; end if;
  update public.cuentas      set categoria = v_nuevo where categoria = v_viejo and user_id = auth.uid();
  update public.vencimientos set categoria = v_nuevo where categoria = v_viejo and user_id = auth.uid();
  if exists (select 1 from public.categorias where nombre = v_nuevo and user_id = auth.uid()) then
    delete from public.categorias where id = p_id;
  else
    update public.categorias set nombre = v_nuevo where id = p_id;
  end if;
end $$;

create or replace function public.renombrar_medio(p_id uuid, p_nombre text)
returns void language plpgsql security invoker set search_path = public as $$
declare v_viejo text; v_saldo uuid; v_nuevo text := btrim(p_nombre);
begin
  if v_nuevo = '' then raise exception 'El nombre no puede quedar vacío'; end if;
  select nombre, saldo_id into v_viejo, v_saldo from public.medios_pago where id = p_id and user_id = auth.uid();
  if v_viejo is null or v_viejo = v_nuevo then return; end if;
  update public.cuentas      set medio_pago = v_nuevo where medio_pago = v_viejo and user_id = auth.uid();
  update public.vencimientos set medio_pago = v_nuevo where medio_pago = v_viejo and user_id = auth.uid();
  if exists (select 1 from public.medios_pago where nombre = v_nuevo and user_id = auth.uid()) then
    update public.medios_pago set saldo_id = coalesce(saldo_id, v_saldo) where nombre = v_nuevo and user_id = auth.uid();
    delete from public.medios_pago where id = p_id;
  else
    update public.medios_pago set nombre = v_nuevo where id = p_id;
  end if;
end $$;

-- Borrar: lo que lo usaba queda sin categoría / sin medio
create or replace function public.borrar_categoria(p_id uuid)
returns void language plpgsql security invoker set search_path = public as $$
declare v_nombre text;
begin
  select nombre into v_nombre from public.categorias where id = p_id and user_id = auth.uid();
  if v_nombre is null then return; end if;
  update public.cuentas      set categoria = 'Otro' where categoria = v_nombre and user_id = auth.uid();
  update public.vencimientos set categoria = null   where categoria = v_nombre and user_id = auth.uid();
  delete from public.categorias where id = p_id;
end $$;

create or replace function public.borrar_medio(p_id uuid)
returns void language plpgsql security invoker set search_path = public as $$
declare v_nombre text;
begin
  select nombre into v_nombre from public.medios_pago where id = p_id and user_id = auth.uid();
  if v_nombre is null then return; end if;
  update public.cuentas      set medio_pago = null where medio_pago = v_nombre and user_id = auth.uid();
  update public.vencimientos set medio_pago = null where medio_pago = v_nombre and user_id = auth.uid();
  delete from public.medios_pago where id = p_id;
end $$;

revoke execute on function public.renombrar_categoria(uuid, text), public.renombrar_medio(uuid, text),
                           public.borrar_categoria(uuid), public.borrar_medio(uuid) from public, anon;
grant  execute on function public.renombrar_categoria(uuid, text), public.renombrar_medio(uuid, text),
                           public.borrar_categoria(uuid), public.borrar_medio(uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 10) FRECUENCIA DE LAS CUENTAS (v1.6)
-- ---------------------------------------------------------------------
-- Frecuencia de las cuentas: mensual, bimestral, trimestral, cuatrimestral, semestral o anual
alter table public.cuentas add column if not exists frecuencia text not null default 'mensual';
alter table public.cuentas drop constraint if exists cuentas_frecuencia_valida;
alter table public.cuentas add constraint cuentas_frecuencia_valida
  check (frecuencia in ('mensual','bimestral','trimestral','cuatrimestral','semestral','anual'));
alter table public.cuentas add column if not exists mes_inicio smallint check (mes_inicio between 1 and 12);

-- ¿Le toca vencer en el mes p a una cuenta con esta frecuencia y mes de referencia?
create or replace function public.toca_en_mes(p_frecuencia text, p_mes_inicio smallint, p_periodo date)
returns boolean language sql immutable set search_path = public as $$
  select mod(extract(month from p_periodo)::int - coalesce(p_mes_inicio, 1) + 12,
             case p_frecuencia when 'bimestral' then 2 when 'trimestral' then 3 when 'cuatrimestral' then 4
                               when 'semestral' then 6 when 'anual' then 12 else 1 end) = 0
$$;

create or replace function public.generar_mes(p_periodo date default null)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_periodo date := date_trunc('month', coalesce(p_periodo, public.hoy_ar()))::date;
  v_ultimo  int  := extract(day from (v_periodo + interval '1 month' - interval '1 day'))::int;
  v_creados int;
begin
  insert into public.vencimientos (user_id, cuenta_id, periodo, fecha_vencimiento, monto, monto_usd, origen)
  select c.user_id,
         c.id,
         v_periodo,
         v_periodo + (least(c.dia_vencimiento, v_ultimo) - 1),
         coalesce(
           (select v.monto
              from public.vencimientos v
             where v.cuenta_id = c.id
               and v.periodo < v_periodo
               and v.monto is not null
             order by v.periodo desc
             limit 1),
           c.monto_estimado),
         case when ant.id is not null then ant.monto_usd else c.monto_estimado_usd end,
         'auto'
    from public.cuentas c
    left join lateral (
          select v.id, v.monto_usd
            from public.vencimientos v
           where v.cuenta_id = c.id
             and v.periodo < v_periodo
           order by v.periodo desc
           limit 1) ant on true
   where c.activa
     and c.user_id = auth.uid()
     and c.creado_en::date <= (v_periodo + interval '1 month' - interval '1 day')::date
     and public.toca_en_mes(c.frecuencia, c.mes_inicio, v_periodo)
  on conflict (cuenta_id, periodo) do nothing;

  get diagnostics v_creados = row_count;
  return v_creados;
end;
$$;

-- Al cambiar la frecuencia: quita los vencimientos automáticos pendientes (de este mes en adelante) que ya no corresponden
create or replace function public.ajustar_frecuencia(p_cuenta uuid)
returns integer language plpgsql security invoker set search_path = public as $$
declare v_n int;
begin
  delete from public.vencimientos v
   using public.cuentas c
   where c.id = p_cuenta and c.user_id = auth.uid()
     and v.cuenta_id = c.id
     and v.periodo >= date_trunc('month', public.hoy_ar())::date
     and v.estado = 'pendiente' and v.origen = 'auto'
     and not public.toca_en_mes(c.frecuencia, c.mes_inicio, v.periodo);
  get diagnostics v_n = row_count;
  return v_n;
end $$;

revoke execute on function public.ajustar_frecuencia(uuid) from public, anon;
grant  execute on function public.ajustar_frecuencia(uuid), public.toca_en_mes(text, smallint, date) to authenticated;

-- ---------------------------------------------------------------------
-- 11) AVISOS: suscripciones, preferencias, configuración privada (v1.7)
-- ---------------------------------------------------------------------
-- Dispositivos suscriptos a notificaciones (uno por navegador/celular)
create table if not exists public.push_suscripciones (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  endpoint     text not null unique,
  p256dh       text not null,
  auth         text not null,
  dispositivo  text,
  creado_en    timestamptz not null default now(),
  ultimo_ok    timestamptz,
  ultimo_error text
);
alter table public.push_suscripciones enable row level security;
drop policy if exists solo_propios on public.push_suscripciones;
create policy solo_propios on public.push_suscripciones for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.push_suscripciones to authenticated;
revoke all on public.push_suscripciones from anon;

-- Preferencias de aviso (una fila por usuario)
create table if not exists public.avisos_preferencias (
  user_id          uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  activos          boolean  not null default true,
  hora             smallint not null default 8 check (hora between 0 and 23),
  dias_antes       smallint not null default 3 check (dias_antes between 1 and 10),
  avisar_debitos   boolean  not null default false,
  resumen_semanal  boolean  not null default true,
  alerta_liquidez  boolean  not null default true,
  ultimo_envio     date,
  ultimo_resumen   date,
  liquidez_ok      boolean  not null default true,
  actualizado_en   timestamptz not null default now()
);
alter table public.avisos_preferencias enable row level security;
drop policy if exists solo_propios on public.avisos_preferencias;
create policy solo_propios on public.avisos_preferencias for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update on public.avisos_preferencias to authenticated;
revoke all on public.avisos_preferencias from anon;

-- Configuración privada del servidor (claves de envío, secreto del reloj). Nadie la ve desde la app.
create table if not exists public.config_privada (
  clave text primary key,
  valor text not null
);
alter table public.config_privada enable row level security;   -- sin políticas: inaccesible para usuarios
revoke all on public.config_privada from anon, authenticated;
grant select, insert, update on public.config_privada to service_role;
insert into public.config_privada (clave, valor)
values ('cron', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (clave) do nothing;
grant select, insert, update, delete on public.push_suscripciones, public.avisos_preferencias to service_role;

-- Versiones para el servidor (sin sesión de usuario): solo las puede llamar la función de avisos
create or replace function public.generar_mes_para(p_user uuid, p_periodo date)
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_periodo date := date_trunc('month', p_periodo)::date;
  v_ultimo  int  := extract(day from (v_periodo + interval '1 month' - interval '1 day'))::int;
  v_creados int;
begin
  insert into public.vencimientos (user_id, cuenta_id, periodo, fecha_vencimiento, monto, monto_usd, origen)
  select c.user_id, c.id, v_periodo,
         v_periodo + (least(c.dia_vencimiento, v_ultimo) - 1),
         coalesce((select v.monto from public.vencimientos v
                    where v.cuenta_id = c.id and v.periodo < v_periodo and v.monto is not null
                    order by v.periodo desc limit 1), c.monto_estimado),
         case when ant.id is not null then ant.monto_usd else c.monto_estimado_usd end,
         'auto'
    from public.cuentas c
    left join lateral (select v.id, v.monto_usd from public.vencimientos v
                        where v.cuenta_id = c.id and v.periodo < v_periodo
                        order by v.periodo desc limit 1) ant on true
   where c.activa and c.user_id = p_user
     and c.creado_en::date <= (v_periodo + interval '1 month' - interval '1 day')::date
     and public.toca_en_mes(c.frecuencia, c.mes_inicio, v_periodo)
  on conflict (cuenta_id, periodo) do nothing;
  get diagnostics v_creados = row_count;
  return v_creados;
end $$;

create or replace function public.actualizar_debitos_para(p_user uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  update public.vencimientos v set estado = 'debitado', fecha_pago = v.fecha_vencimiento
    from public.cuentas c
   where c.id = v.cuenta_id and c.debito_automatico and v.estado = 'pendiente'
     and v.fecha_vencimiento < public.hoy_ar() and v.user_id = p_user;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

revoke execute on function public.generar_mes_para(uuid, date), public.actualizar_debitos_para(uuid) from public, anon, authenticated;
grant  execute on function public.generar_mes_para(uuid, date), public.actualizar_debitos_para(uuid) to service_role;

-- 11b. Reloj de avisos: cada hora (minuto 5) llama a la Edge Function "avisos",
--      que decide a quién le toca según la hora elegida en sus preferencias.
create extension if not exists pg_net with schema extensions;  -- fuera de public (pedido por la revisión de seguridad)
create extension if not exists pg_cron;
select cron.unschedule('avisos-vencimientos') where exists (select 1 from cron.job where jobname = 'avisos-vencimientos');
select cron.schedule('avisos-vencimientos', '5 * * * *', $$
  select net.http_post(
    url := 'https://peejmsqsfyitivfobmda.supabase.co/functions/v1/avisos',
    headers := jsonb_build_object('Content-Type','application/json','x-cron',(select valor from public.config_privada where clave='cron')),
    body := '{"accion":"cron"}'::jsonb,
    timeout_milliseconds := 20000)
$$);

-- 12. Monto exacto vs. estimado: los meses nuevos arrancan con el monto estimado de la cuenta
--     y quedan marcados "estimado" (monto_exacto = false) hasta que se carga el exacto.
alter table public.vencimientos add column if not exists monto_exacto boolean not null default false;

-- Marcar como exacto lo existente que claramente lo es
update public.vencimientos v set monto_exacto = true
  where not v.monto_exacto and (
        v.cuenta_id is null
     or v.estado = 'pagado'
     or exists (select 1 from public.cuentas c where c.id = v.cuenta_id
                 and (v.monto is distinct from c.monto_estimado or v.monto_usd is distinct from c.monto_estimado_usd)));

create or replace function public.generar_mes(p_periodo date default null)
returns integer language plpgsql security invoker set search_path = public as $$
declare
  v_periodo date := date_trunc('month', coalesce(p_periodo, public.hoy_ar()))::date;
  v_ultimo  int  := extract(day from (v_periodo + interval '1 month' - interval '1 day'))::int;
  v_creados int;
begin
  insert into public.vencimientos (user_id, cuenta_id, periodo, fecha_vencimiento, monto, monto_usd, monto_exacto, origen)
  select c.user_id, c.id, v_periodo,
         v_periodo + (least(c.dia_vencimiento, v_ultimo) - 1),
         c.monto_estimado, c.monto_estimado_usd, false, 'auto'
    from public.cuentas c
   where c.activa and c.user_id = auth.uid()
     and c.creado_en::date <= (v_periodo + interval '1 month' - interval '1 day')::date
     and public.toca_en_mes(c.frecuencia, c.mes_inicio, v_periodo)
  on conflict (cuenta_id, periodo) do nothing;
  get diagnostics v_creados = row_count;
  return v_creados;
end $$;

create or replace function public.generar_mes_para(p_user uuid, p_periodo date)
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_periodo date := date_trunc('month', p_periodo)::date;
  v_ultimo  int  := extract(day from (v_periodo + interval '1 month' - interval '1 day'))::int;
  v_creados int;
begin
  insert into public.vencimientos (user_id, cuenta_id, periodo, fecha_vencimiento, monto, monto_usd, monto_exacto, origen)
  select c.user_id, c.id, v_periodo,
         v_periodo + (least(c.dia_vencimiento, v_ultimo) - 1),
         c.monto_estimado, c.monto_estimado_usd, false, 'auto'
    from public.cuentas c
   where c.activa and c.user_id = p_user
     and c.creado_en::date <= (v_periodo + interval '1 month' - interval '1 day')::date
     and public.toca_en_mes(c.frecuencia, c.mes_inicio, v_periodo)
  on conflict (cuenta_id, periodo) do nothing;
  get diagnostics v_creados = row_count;
  return v_creados;
end $$;

-- 13. Débitos automáticos: marca de "saldo verificado" por vencimiento (se tilda a mano en Mes)
alter table public.vencimientos add column if not exists saldo_ok boolean not null default false;

-- 14. Adjuntos (facturas y comprobantes): bucket privado "adjuntos" con carpeta por usuario
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('adjuntos', 'adjuntos', false, 10485760, array['application/pdf','image/jpeg','image/png','text/plain','text/plain;charset=utf-8'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists "adjuntos_ver_propios" on storage.objects;
drop policy if exists "adjuntos_subir_propios" on storage.objects;
drop policy if exists "adjuntos_borrar_propios" on storage.objects;
create policy "adjuntos_ver_propios" on storage.objects for select to authenticated
  using (bucket_id = 'adjuntos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "adjuntos_subir_propios" on storage.objects for insert to authenticated
  with check (bucket_id = 'adjuntos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "adjuntos_borrar_propios" on storage.objects for delete to authenticated
  using (bucket_id = 'adjuntos' and (storage.foldername(name))[1] = auth.uid()::text);
create table if not exists public.adjuntos (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null default auth.uid() references auth.users(id) on delete cascade,
  vencimiento_id  uuid not null references public.vencimientos(id) on delete cascade,
  tipo            text not null check (tipo in ('factura','comprobante')),
  nombre          text not null,
  ruta            text not null unique,
  mime            text not null,
  tamano          bigint not null default 0,
  creado_en       timestamptz not null default now()
);
create index if not exists adjuntos_venc_idx on public.adjuntos (vencimiento_id);
alter table public.adjuntos enable row level security;
drop policy if exists "adjuntos_propios" on public.adjuntos;
create policy "adjuntos_propios" on public.adjuntos for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.adjuntos to authenticated;

-- 15. Adjuntos como enlace (archivos en Google Drive): ruta opcional + url
alter table public.adjuntos alter column ruta drop not null;
alter table public.adjuntos add column if not exists url text;
alter table public.adjuntos drop constraint if exists adjuntos_ruta_o_url;
alter table public.adjuntos add constraint adjuntos_ruta_o_url check (ruta is not null or url is not null);
alter table public.adjuntos drop constraint if exists adjuntos_url_http;
alter table public.adjuntos add constraint adjuntos_url_http check (url is null or url ~* '^https?://');

-- 16. Cuotas y saldo descontado al pagar (v41)
-- Cuotas: una cuenta con "cuotas" genera su vencimiento solo desde cuota_desde (primer mes) y
-- durante esa cantidad de meses; cada vencimiento sabe qué número de cuota es. Al pasar la última,
-- la cuenta se desactiva sola.
alter table public.cuentas add column if not exists cuotas smallint check (cuotas is null or cuotas between 1 and 120);
alter table public.cuentas add column if not exists cuota_desde date;
alter table public.vencimientos add column if not exists cuota_numero smallint;

-- Saldo descontado: al pagar (o debitarse) se puede descontar el monto de una cuenta de Liquidez.
-- Se guarda de cuál y cuánto, así al volver a "pendiente", cambiar el monto o borrar el
-- vencimiento, el saldo se corrige solo (lo hace el trigger, no la app).
alter table public.vencimientos add column if not exists saldo_descontado_id uuid references public.saldos(id) on delete set null;
alter table public.vencimientos add column if not exists monto_descontado numeric(14,2);

create or replace function public.meses_entre(p_desde date, p_hasta date)
returns int language sql immutable set search_path = public as $$
  select ((extract(year from p_hasta) - extract(year from p_desde)) * 12
        + extract(month from p_hasta) - extract(month from p_desde))::int
$$;

create or replace function public.saldo_al_pagar()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  pagado_viejo boolean := tg_op = 'UPDATE' and old.estado in ('pagado', 'debitado');
  pagado_nuevo boolean := new.estado in ('pagado', 'debitado');
  v_moneda text;
  v_importe numeric;
begin
  if not pagado_nuevo then
    new.saldo_descontado_id := null;
  end if;
  -- importe que corresponde descontar ahora (según la moneda de la cuenta elegida)
  if pagado_nuevo and new.saldo_descontado_id is not null then
    select moneda into v_moneda from public.saldos where id = new.saldo_descontado_id and user_id = new.user_id;
    if v_moneda is null then
      new.saldo_descontado_id := null;      -- cuenta ajena o inexistente: no se descuenta
    else
      v_importe := case when v_moneda = 'USD' then coalesce(new.monto_usd, 0) else coalesce(new.monto, 0) end;
    end if;
  end if;
  -- sin cambios en lo descontado: nada que hacer
  if pagado_viejo and old.monto_descontado is not null
     and new.saldo_descontado_id is not distinct from old.saldo_descontado_id
     and v_importe is not distinct from old.monto_descontado then
    new.monto_descontado := old.monto_descontado;
    return new;
  end if;
  -- devolver lo que se había descontado antes
  if pagado_viejo and old.saldo_descontado_id is not null and old.monto_descontado is not null then
    update public.saldos set saldo = saldo + old.monto_descontado
     where id = old.saldo_descontado_id and user_id = old.user_id;
  end if;
  new.monto_descontado := null;
  -- descontar lo nuevo
  if pagado_nuevo and new.saldo_descontado_id is not null and v_importe is not null then
    update public.saldos set saldo = saldo - v_importe where id = new.saldo_descontado_id and user_id = new.user_id;
    new.monto_descontado := v_importe;
  end if;
  return new;
end $$;
drop trigger if exists saldo_al_pagar on public.vencimientos;
create trigger saldo_al_pagar before insert or update on public.vencimientos
  for each row execute function public.saldo_al_pagar();

-- borrar un vencimiento pagado devuelve lo descontado
create or replace function public.saldo_al_borrar()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.saldo_descontado_id is not null and old.monto_descontado is not null then
    update public.saldos set saldo = saldo + old.monto_descontado where id = old.saldo_descontado_id and user_id = old.user_id;
  end if;
  return old;
end $$;
drop trigger if exists saldo_al_borrar on public.vencimientos;
create trigger saldo_al_borrar after delete on public.vencimientos
  for each row execute function public.saldo_al_borrar();
revoke execute on function public.saldo_al_pagar(), public.saldo_al_borrar() from public, anon, authenticated;

create or replace function public.generar_mes(p_periodo date default null)
returns integer language plpgsql security invoker set search_path = public as $$
declare
  v_periodo date := date_trunc('month', coalesce(p_periodo, public.hoy_ar()))::date;
  v_ultimo  int  := extract(day from (v_periodo + interval '1 month' - interval '1 day'))::int;
  v_creados int;
begin
  insert into public.vencimientos (user_id, cuenta_id, periodo, fecha_vencimiento, monto, monto_usd, monto_exacto, origen, cuota_numero)
  select c.user_id, c.id, v_periodo,
         v_periodo + (least(c.dia_vencimiento, v_ultimo) - 1),
         c.monto_estimado, c.monto_estimado_usd, false, 'auto',
         case when c.cuotas is not null then public.meses_entre(c.cuota_desde, v_periodo) + 1 end
    from public.cuentas c
   where c.activa and c.user_id = auth.uid()
     and c.creado_en::date <= (v_periodo + interval '1 month' - interval '1 day')::date
     and public.toca_en_mes(c.frecuencia, c.mes_inicio, v_periodo)
     and (c.cuotas is null or (c.cuota_desde is not null
          and public.meses_entre(c.cuota_desde, v_periodo) between 0 and c.cuotas - 1))
  on conflict (cuenta_id, periodo) do nothing;
  get diagnostics v_creados = row_count;
  -- cuotas terminadas: la cuenta se apaga sola
  update public.cuentas c set activa = false
   where c.user_id = auth.uid() and c.activa and c.cuotas is not null and c.cuota_desde is not null
     and public.meses_entre(c.cuota_desde, date_trunc('month', public.hoy_ar())::date) >= c.cuotas;
  return v_creados;
end $$;

create or replace function public.generar_mes_para(p_user uuid, p_periodo date)
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_periodo date := date_trunc('month', p_periodo)::date;
  v_ultimo  int  := extract(day from (v_periodo + interval '1 month' - interval '1 day'))::int;
  v_creados int;
begin
  insert into public.vencimientos (user_id, cuenta_id, periodo, fecha_vencimiento, monto, monto_usd, monto_exacto, origen, cuota_numero)
  select c.user_id, c.id, v_periodo,
         v_periodo + (least(c.dia_vencimiento, v_ultimo) - 1),
         c.monto_estimado, c.monto_estimado_usd, false, 'auto',
         case when c.cuotas is not null then public.meses_entre(c.cuota_desde, v_periodo) + 1 end
    from public.cuentas c
   where c.activa and c.user_id = p_user
     and c.creado_en::date <= (v_periodo + interval '1 month' - interval '1 day')::date
     and public.toca_en_mes(c.frecuencia, c.mes_inicio, v_periodo)
     and (c.cuotas is null or (c.cuota_desde is not null
          and public.meses_entre(c.cuota_desde, v_periodo) between 0 and c.cuotas - 1))
  on conflict (cuenta_id, periodo) do nothing;
  get diagnostics v_creados = row_count;
  return v_creados;
end $$;

-- Al cambiar frecuencia o cuotas: quitar los meses ya generados que ya no corresponden
create or replace function public.ajustar_frecuencia(p_cuenta uuid)
returns integer language plpgsql set search_path = public as $$
declare v_n int;
begin
  delete from public.vencimientos v
   using public.cuentas c
   where c.id = p_cuenta and c.user_id = auth.uid()
     and v.cuenta_id = c.id
     and v.periodo >= date_trunc('month', public.hoy_ar())::date
     and v.estado = 'pendiente' and v.origen = 'auto'
     and (not public.toca_en_mes(c.frecuencia, c.mes_inicio, v.periodo)
          or (c.cuotas is not null and (c.cuota_desde is null
              or public.meses_entre(c.cuota_desde, v.periodo) not between 0 and c.cuotas - 1)));
  get diagnostics v_n = row_count;
  -- y numerar las cuotas de los que quedan (por si cambió el primer mes)
  update public.vencimientos v
     set cuota_numero = case when c.cuotas is not null and public.meses_entre(c.cuota_desde, v.periodo) between 0 and c.cuotas - 1
                            then public.meses_entre(c.cuota_desde, v.periodo) + 1 end
    from public.cuentas c
   where c.id = p_cuenta and c.user_id = auth.uid() and v.cuenta_id = c.id
     and v.cuota_numero is distinct from (case when c.cuotas is not null and public.meses_entre(c.cuota_desde, v.periodo) between 0 and c.cuotas - 1
                            then public.meses_entre(c.cuota_desde, v.periodo) + 1 end);
  return v_n;
end $$;

-- Débitos automáticos: al pasar a "debitado" se descuentan de la cuenta vinculada a su medio de pago
create or replace function public.actualizar_debitos()
returns integer language plpgsql set search_path = public as $$
declare v_n int;
begin
  update public.vencimientos v
     set estado = 'debitado', fecha_pago = v.fecha_vencimiento,
         saldo_descontado_id = (select m.saldo_id from public.medios_pago m
                                 where m.user_id = v.user_id and m.nombre = c.medio_pago and m.saldo_id is not null limit 1)
    from public.cuentas c
   where c.id = v.cuenta_id and c.debito_automatico and v.estado = 'pendiente'
     and v.fecha_vencimiento <= public.hoy_ar() and v.user_id = auth.uid();
  get diagnostics v_n = row_count;
  return v_n;
end $$;

create or replace function public.actualizar_debitos_para(p_user uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  update public.vencimientos v
     set estado = 'debitado', fecha_pago = v.fecha_vencimiento,
         saldo_descontado_id = (select m.saldo_id from public.medios_pago m
                                 where m.user_id = v.user_id and m.nombre = c.medio_pago and m.saldo_id is not null limit 1)
    from public.cuentas c
   where c.id = v.cuenta_id and c.debito_automatico and v.estado = 'pendiente'
     and v.fecha_vencimiento < public.hoy_ar() and v.user_id = p_user;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- 17. Factura anticipada: vencimientos creados antes de que se genere su mes (origen 'adelantado').
--     ajustar_frecuencia solo borra origen 'auto', así que estos no se pierden al cambiar la frecuencia.
alter table public.vencimientos drop constraint if exists vencimientos_origen_check;
alter table public.vencimientos add constraint vencimientos_origen_check
  check (origen = any (array['auto','manual','email','drive','compartido','adelantado']));

-- 18. Pestaña "Deb. adheridos": tarjetas y servicios adheridos a su débito automático (solo organización).
--     De la tarjeta se guardan solo los últimos 4 dígitos.
create table if not exists public.tarjetas (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  nombre      text not null check (btrim(nombre) <> ''),
  ultimos4    text check (ultimos4 is null or ultimos4 ~ '^[0-9]{4}$'),
  cuenta_id   uuid references public.cuentas(id) on delete set null,
  vence_mes   smallint check (vence_mes between 1 and 12),
  vence_anio  smallint check (vence_anio between 2000 and 2100),
  aviso_vto   text,
  notas       text,
  orden       integer,
  creado_en   timestamptz not null default now()
);
create table if not exists public.adheridos (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  tarjeta_id  uuid not null references public.tarjetas(id) on delete cascade,
  nombre      text not null check (btrim(nombre) <> ''),
  categoria   text,
  monto       numeric(14,2),
  moneda      text not null default 'ARS' check (moneda in ('ARS','USD')),
  frecuencia  text not null default 'mensual' check (frecuencia in ('mensual','anual')),
  mes_cobro   smallint check (mes_cobro between 1 and 12),
  dia_cobro   smallint check (dia_cobro between 1 and 31),
  alta        date,
  activo      boolean not null default true,
  notas       text,
  creado_en   timestamptz not null default now()
);
create index if not exists adheridos_tarjeta_idx on public.adheridos (tarjeta_id);
alter table public.tarjetas enable row level security;
alter table public.adheridos enable row level security;
drop policy if exists "tarjetas_propias" on public.tarjetas;
create policy "tarjetas_propias" on public.tarjetas for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "adheridos_propios" on public.adheridos;
create policy "adheridos_propios" on public.adheridos for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.tarjetas, public.adheridos to authenticated;
grant select, update on public.tarjetas, public.adheridos to service_role;

-- 19. Nota personal (una por usuario) y recordatorios (una vez o todos los meses) enviados por push
create table if not exists public.notas (
  user_id        uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  texto          text not null default '',
  actualizado_en timestamptz not null default now()
);
create table if not exists public.recordatorios (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  texto        text not null check (btrim(texto) <> ''),
  fecha        date not null,
  hora         smallint not null default 9 check (hora between 0 and 23),
  repetir      text not null default 'no' check (repetir in ('no','mensual')),
  enviado_en   timestamptz,
  ultimo_envio date,
  creado_en    timestamptz not null default now()
);
create index if not exists recordatorios_user_idx on public.recordatorios (user_id);
alter table public.notas enable row level security;
alter table public.recordatorios enable row level security;
drop policy if exists "notas_propias" on public.notas;
create policy "notas_propias" on public.notas for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "recordatorios_propios" on public.recordatorios;
create policy "recordatorios_propios" on public.recordatorios for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.notas, public.recordatorios to authenticated;
grant select, update on public.recordatorios to service_role;

-- 20. Saldos en pesos chilenos (CLP): la app los muestra y suma convertidos a US$ con la cotización del día.
--     saldo_al_pagar no descuenta de cuentas en CLP.
alter table public.saldos drop constraint if exists saldos_moneda_check;
alter table public.saldos add constraint saldos_moneda_check check (moneda = any (array['ARS','USD','CLP']));
