-- Server-side stock validation for every sale_items write.
--
-- Why: BUG-02 in the 27 Nov 2026 report showed a cart/edit can exceed the units
-- allocated to the outlet for the business day, because the guard lived only in the
-- mobile client. This migration moves the same formula to the database so checkout,
-- the mobile Edit Order dialog, and the web Sales edit routes are all covered:
--
--   remaining = allocated - sold - returned - sent + received
--
-- scoped to one outlet and one business day, exactly like the POS "Tersedia" tile
-- (product_provider.dart and supabase_service.getRemainingStockByProduct):
--   allocated  showcase_allocations created inside the business-day window
--   sold       sale_items of sales created inside the window
--   returned   product_returns rows inside the window (one row per unit)
--   sent       stock_transfers from the outlet inside the window
--   received   stock_transfers to the outlet inside the window
--
-- Concurrency: every write takes an advisory transaction lock on
-- (outlet, business date) before counting, so two simultaneous checkouts at the same
-- outlet cannot both pass the last unit. The lock is held until commit.
--
-- The check itself is a DEFERRED constraint trigger: it runs at commit, when every
-- row written by the transaction (including a multi-row INSERT) is visible. An
-- immediate per-row BEFORE trigger could not see rows inserted earlier by the same
-- statement, so a 3+3 cart against 5 remaining would pass row by row.
--
-- Enforcement is strict: a product with no allocation/activity that day counts as 0
-- remaining, mirroring the client. The trigger can be disabled by the owner in an
-- emergency with:
--   ALTER TABLE public.sale_items DISABLE TRIGGER enforce_sale_item_stock;
--
-- Timestamp note: sales.created_at, showcase_allocations.created_at and
-- stock_transfers.created_at are `timestamp without time zone` holding UTC
-- (see 0011/0008); product_returns.return_date is timestamptz. Both are handled
-- explicitly below.
--
-- Migration owner: run as the database owner (Supabase SQL editor / postgres).

-- ---------------------------------------------------------------------------
-- 1) Business date of a sale, using the outlet's business_day_start_hour.
-- ---------------------------------------------------------------------------
create or replace function public.sale_business_date(
  p_outlet_id uuid,
  p_created_at timestamp
)
returns date
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_start_hour int;
  v_local      timestamp;
begin
  select coalesce(business_day_start_hour, 4)
    into v_start_hour
  from public.outlets
  where id = p_outlet_id;

  if not found then
    return null;
  end if;

  v_local := (coalesce(p_created_at, (now() at time zone 'UTC'))
              at time zone 'UTC')
             at time zone 'Asia/Jakarta';

  if extract(hour from v_local) < v_start_hour then
    return (v_local::date - 1);
  end if;

  return v_local::date;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2) Remaining stock per product for one outlet x business day.
-- ---------------------------------------------------------------------------
create or replace function public.outlet_remaining_stock(
  p_outlet_id uuid,
  p_business_date date
)
returns table (
  product_id uuid,
  allocated bigint,
  sold bigint,
  returned bigint,
  sent bigint,
  received bigint,
  remaining bigint
)
language sql
stable
security definer
set search_path = public
as $$
  with params as (
    select (p_business_date + make_interval(hours => coalesce(o.business_day_start_hour, 4)))
             at time zone 'Asia/Jakarta' as win_start,
           ((p_business_date + 1) + make_interval(hours => coalesce(o.business_day_start_hour, 4)))
             at time zone 'Asia/Jakarta' as win_end
    from public.outlets o
    where o.id = p_outlet_id
  ),
  alloc as (
    select sp.product_id, sum(a.quantity)::bigint as qty
    from public.showcase_allocations a
    join public.showcase_products sp on sp.id = a.showcase_product_id
    cross join params
    where a.outlet_id = p_outlet_id
      and (a.created_at at time zone 'UTC') >= params.win_start
      and (a.created_at at time zone 'UTC') <  params.win_end
    group by sp.product_id
  ),
  sold as (
    select si.product_id, sum(si.quantity)::bigint as qty
    from public.sale_items si
    join public.sales s on s.id = si.sale_id
    cross join params
    where s.outlet_id = p_outlet_id
      and (s.created_at at time zone 'UTC') >= params.win_start
      and (s.created_at at time zone 'UTC') <  params.win_end
    group by si.product_id
  ),
  ret as (
    select r.product_id, count(*)::bigint as qty
    from public.product_returns r
    cross join params
    where r.outlet_id = p_outlet_id
      and r.return_date >= params.win_start
      and r.return_date <  params.win_end
    group by r.product_id
  ),
  sent as (
    select sti.product_id, sum(sti.quantity_int)::bigint as qty
    from public.stock_transfers st
    join public.stock_transfer_items sti on sti.transfer_id = st.id
    cross join params
    where st.from_outlet_id = p_outlet_id
      and (st.created_at at time zone 'UTC') >= params.win_start
      and (st.created_at at time zone 'UTC') <  params.win_end
    group by sti.product_id
  ),
  received as (
    select sti.product_id, sum(sti.quantity_int)::bigint as qty
    from public.stock_transfers st
    join public.stock_transfer_items sti on sti.transfer_id = st.id
    cross join params
    where st.to_outlet_id = p_outlet_id
      and (st.created_at at time zone 'UTC') >= params.win_start
      and (st.created_at at time zone 'UTC') <  params.win_end
    group by sti.product_id
  ),
  keys as (
    select product_id from alloc
    union select product_id from sold
    union select product_id from ret
    union select product_id from sent
    union select product_id from received
  )
  select k.product_id,
         coalesce(a.qty,  0)::bigint,
         coalesce(s.qty,  0)::bigint,
         coalesce(r.qty,  0)::bigint,
         coalesce(se.qty, 0)::bigint,
         coalesce(re.qty, 0)::bigint,
         (coalesce(a.qty,  0)
          - coalesce(s.qty,  0)
          - coalesce(r.qty,  0)
          - coalesce(se.qty, 0)
          + coalesce(re.qty, 0))::bigint as remaining
  from keys k
  left join alloc    a  on a.product_id  = k.product_id
  left join sold     s  on s.product_id  = k.product_id
  left join ret      r  on r.product_id  = k.product_id
  left join sent     se on se.product_id = k.product_id
  left join received re on re.product_id = k.product_id;
$$;

-- ---------------------------------------------------------------------------
-- 3) Deferred row trigger: after the transaction's rows are in place, reject the
--    product if its day is oversold (remaining < 0). Decreasing quantities and
--    deleting items only raise the remaining count, so edits that fix an order
--    always succeed.
-- ---------------------------------------------------------------------------
create or replace function public.enforce_sale_item_stock()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_outlet_id     uuid;
  v_created_at    timestamp;
  v_business_date date;
  v_remaining     bigint;
  v_sold          bigint;
  v_available     bigint;
  v_name          text;
begin
  select s.outlet_id, s.created_at
    into v_outlet_id, v_created_at
  from public.sales s
  where s.id = new.sale_id;

  if v_outlet_id is null then
    -- The whole sale was removed in this transaction; nothing to validate.
    return null;
  end if;

  v_business_date := public.sale_business_date(v_outlet_id, v_created_at);

  -- One writer per outlet + business day: concurrent carts serialize here, so the
  -- count below always sees the other transaction once it commits.
  perform pg_advisory_xact_lock(
    hashtextextended(v_outlet_id::text || '|' || coalesce(v_business_date::text, ''), 0)
  );

  select max(r.remaining), max(r.sold), max(r.allocated - r.returned - r.sent + r.received)
    into v_remaining, v_sold, v_available
  from public.outlet_remaining_stock(v_outlet_id, v_business_date) r
  where r.product_id = new.product_id;

  if coalesce(v_remaining, 0) >= 0 then
    return null;
  end if;

  select p.name into v_name
  from public.products p
  where p.id = new.product_id;

  raise exception 'Stok tidak cukup untuk %: terjual % dari % yang tersedia (sisa %)',
    coalesce(v_name, new.product_id::text),
    coalesce(v_sold, 0),
    coalesce(v_available, 0),
    coalesce(v_remaining, 0)
    using errcode = 'check_violation',
          hint = 'Turunkan jumlah di keranjang atau tambah stok outlet terlebih dahulu.';

  return null;
end;
$$;

drop trigger if exists enforce_sale_item_stock on public.sale_items;
create constraint trigger enforce_sale_item_stock
  after insert or update of quantity, product_id, sale_id
  on public.sale_items
  deferrable initially deferred
  for each row
  execute function public.enforce_sale_item_stock();

-- ---------------------------------------------------------------------------
-- 4) create_sale: reject the whole cart before writing rows.
--    The row trigger cannot see items inserted earlier in the SAME multi-row
--    INSERT, so a 3+3 cart against 5 remaining would pass row by row; this
--    aggregate pre-check closes that gap. Replaces the body from 0014, same
--    signature, idempotency and grants.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_sale(
  p_sale_id        uuid,
  p_outlet_id      uuid,
  p_barista_id     uuid,
  p_payment_method text,
  p_total_amount   numeric,
  p_hpp_total      numeric,
  p_bonus_amount   numeric,
  p_profit         numeric,
  p_created_at     timestamptz,
  p_items          jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_inserted      uuid;
  v_item_count    integer;
  v_business_date date;
  v_req           record;
  v_remaining     bigint;
  v_name          text;
BEGIN
  IF p_items IS NULL
     OR jsonb_typeof(p_items) <> 'array'
     OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Transaksi harus memiliki minimal satu item';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_items) AS e
    WHERE COALESCE((e->>'quantity')::int, 0) <= 0
  ) THEN
    RAISE EXCEPTION 'Jumlah item harus lebih dari 0';
  END IF;

  INSERT INTO public.sales (
    id, outlet_id, barista_id, payment_method,
    total_amount, hpp_total, bonus_amount, profit, created_at
  )
  VALUES (
    p_sale_id,
    p_outlet_id,
    p_barista_id,
    upper(p_payment_method),
    p_total_amount,
    p_hpp_total,
    p_bonus_amount,
    p_profit,
    p_created_at AT TIME ZONE 'UTC'
  )
  ON CONFLICT (id) DO NOTHING
  RETURNING id INTO v_inserted;

  IF v_inserted IS NULL THEN
    RETURN jsonb_build_object('status', 'exists', 'sale_id', p_sale_id);
  END IF;

  -- Same advisory lock the row trigger takes; reentrant inside this transaction.
  v_business_date := public.sale_business_date(
    p_outlet_id,
    p_created_at AT TIME ZONE 'UTC'
  );

  PERFORM pg_advisory_xact_lock(
    hashtextextended(p_outlet_id::text || '|' || coalesce(v_business_date::text, ''), 0)
  );

  FOR v_req IN
    SELECT (e->>'product_id')::uuid AS pid,
           sum((e->>'quantity')::int)::bigint AS qty
    FROM jsonb_array_elements(p_items) AS e
    GROUP BY 1
  LOOP
    SELECT coalesce(r.remaining, 0)
      INTO v_remaining
    FROM public.outlet_remaining_stock(p_outlet_id, v_business_date) r
    WHERE r.product_id = v_req.pid;

    v_remaining := coalesce(v_remaining, 0);

    IF v_req.qty > v_remaining THEN
      SELECT p.name INTO v_name
      FROM public.products p
      WHERE p.id = v_req.pid;

      RAISE EXCEPTION 'Stok tidak cukup untuk %: sisa %, diminta %',
        coalesce(v_name, v_req.pid::text),
        v_remaining,
        v_req.qty
        USING errcode = 'check_violation',
              hint = 'Turunkan jumlah di keranjang atau tambah stok outlet terlebih dahulu.';
    END IF;
  END LOOP;

  INSERT INTO public.sale_items (sale_id, product_id, quantity, price, hpp)
  SELECT p_sale_id,
         (e->>'product_id')::uuid,
         (e->>'quantity')::int,
         COALESCE((e->>'price')::numeric, 0),
         COALESCE((e->>'hpp')::numeric, 0)
  FROM jsonb_array_elements(p_items) AS e;

  GET DIAGNOSTICS v_item_count = ROW_COUNT;

  RETURN jsonb_build_object(
    'status', 'created',
    'sale_id', p_sale_id,
    'items', v_item_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_sale(
  uuid, uuid, uuid, text, numeric, numeric, numeric, numeric, timestamptz, jsonb
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.create_sale(
  uuid, uuid, uuid, text, numeric, numeric, numeric, numeric, timestamptz, jsonb
) TO anon, authenticated, service_role;

-- Helper functions are internal: only the trigger (SECURITY DEFINER) needs them.
REVOKE ALL ON FUNCTION public.sale_business_date(uuid, timestamp) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.outlet_remaining_stock(uuid, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.enforce_sale_item_stock() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.outlet_remaining_stock(uuid, date) TO service_role;

-- Rollback (owner):
--   drop trigger if exists enforce_sale_item_stock on public.sale_items;
--   drop function if exists public.enforce_sale_item_stock();
--   drop function if exists public.outlet_remaining_stock(uuid, date);
--   drop function if exists public.sale_business_date(uuid, timestamp);
--   -- then re-run 0014_create_sale_atomic.sql to restore the original create_sale body
