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
