# PapiKopi — Project Memory (L1)

> Persistent, verified knowledge for this repository and its companion app.
> Last updated: 2026-12-14
> Sources: actual code, actual database (REST probes), actual commits. Anything not
> verified is marked **OPEN** or **INFERRED**. Never store credentials or secrets here.

## 1. System shape

- `papikopi-web` — Next.js App Router dashboard and API routes; Supabase Postgres via
  `@supabase/supabase-js` (server routes use the service-role key from env, never
  committed).
- `papikopi-mobile` — Flutter app (`com.papikopi.papikopi_mobile`) used by baristas,
  managers and admin on Android.
- Supabase project ref `hmihxkmrsmztuyvtykrj`. Migrations live in
  `supabase/migrations/0001…0018`; the owner runs every production DDL statement.

## 2. Non-negotiable invariants

### Business day
- A business day starts at `outlets.business_day_start_hour` (all 19 outlets = 4).
- Sales from 00:00–03:59 WIB belong to the previous business date.
- `public.sale_business_date(outlet_id, created_at_naive_utc)` implements this
  (added by 0018).

### Timestamps
- `sales.created_at`, `showcase_allocations.created_at`, `stock_transfers.created_at`
  are `timestamp without time zone` holding **UTC**.
- `product_returns.return_date` is `timestamptz`.
- Convert explicitly: `(col at time zone 'UTC')` in SQL, `DateTime.utc(...)` in Dart.
  A `DateTime(...).toUtc()` on a WIB device double-converts (historical 7-hour bug).

### Stock (single source of truth)
```
remaining = allocated − sold − returned − sent + received
```
scoped to one outlet and one business day:
- allocated: `showcase_allocations` (⋈ `showcase_products`) created in the window
- sold: `sale_items` of sales created in the window
- returned: `product_returns` rows (one row per unit) in the window
- sent/received: `stock_transfers` `quantity_int` out of / into the outlet in the window

Enforced on three layers since 2026-12-14:
1. `public.outlet_remaining_stock(outlet, business_date)` — the formula above.
2. `enforce_sale_item_stock` — **deferred** constraint trigger on `sale_items`
   (after insert/update of quantity, product_id, sale_id), checks at commit,
   takes `pg_advisory_xact_lock` per outlet+business day. Emergency disable:
   `ALTER TABLE public.sale_items DISABLE TRIGGER enforce_sale_item_stock;`
3. `public.create_sale(...)` — aggregate pre-check before writing items, same
   10-argument signature as 0014, `ON CONFLICT DO NOTHING` idempotency.
- Helper functions are revoked from `PUBLIC`; `outlet_remaining_stock` is granted to
  `service_role` only. A 404 from anon is expected (not a missing function).
- App builds older than commit `1d21bda` will surface `check_violation` at checkout
  when they oversell — the server guard working as intended.
- `showcase_products.total_quantity` / `allocated_quantity` / `available_quantity`
  are stale denormalised columns. Do not read them as stock.

### Money
- Sale `profit`:
  - web POST `/api/sales` and web edit route: `total − hpp − bonus` (bonus from tiers).
  - mobile Edit Order: `total − hpp − stored bonus` (fixed 2026-12-14, commit `a958ef2`).
  - mobile checkout: `total − hpp` — **OPEN**, omits bonus on purpose until the owner
    decides (changing it shifts investor totals).
- Mobile records `bonus_amount` as a flat 5 % of sales; web uses tiered bonus.
- Meal allowance (uang makan): shared `calculateMealAllowance(omset)` in
  `lib/utils/bonus_calculator.dart` — Rp 0 at omset 0, Rp 25.000 below Rp 300.000,
  Rp 34.000 at or above. All screens must use it; do not hand-roll the ternary.
- Investor share: `(omset − HPP − outlet bonus − outlet meal) × margin`; GRATIS sales
  are excluded. The day card in admin sums all gerobak.

### Identity / roles
- Roles come from `public.users` (id → email) plus `app_metadata`. The profile id is
  **not** the auth id; resolve by id → email everywhere.
- 12 historical barista ids have no profile and own 14,322 legacy sales; do not merge
  or invent names without owner confirmation.

### Data access
- PostgREST caps a response at 1,000 rows. Any aggregate over `sales` or
  `showcase_assignments` must page with `.range()` on a stable `order('id')`.
- `pg_proc` showing a function while the API returns 404 usually means a stale schema
  cache: run `notify pgrst, 'reload schema';` after DDL.
- Naive-UTC vs timestamptz mismatches and the 1,000-row cap are the two most common
  causes of "missing" numbers.

## 3. Bug report 2026-11-27 — status 2026-12-14

| ID | Issue | Fix | State |
|---|---|---|---|
| BUG-01 | Checkout button label clipped | `fb2f680` — fixed 44 px height, explicit 16/12 padding, layout test | Pushed |
| BUG-02 | Cart / Edit Order can oversell | `1d21bda` client guard (`lib/utils/stock_guard.dart`, POS, cart, checkout, Edit Order); `0018` server guard (`c18b4f0`); `aab807d` surfaces server rejections | Client pushed; server **LIVE and verified 2026-12-14** |
| BUG-03 | Deleted product reappears in Edit Order | `226caf3` — `saleItemIdsForRemovedRows()` deletes every underlying `sale_items.id` | Pushed |

Migration 0018 verification (owner ran it in the SQL Editor):
- trigger `enforce_sale_item_stock`: `tgdeferrable = t`, `tginitdeferred = t`,
  `tgenabled = O`.
- 19 outlets queried for business day 2026-12-14 → 65 product rows, 0 negative,
  arithmetic consistent; total remaining 450 units.
- Guaranteed-fail `create_sale` probe (unknown product, qty 1) → HTTP 400
  `23514 "Stok tidak cukup … sisa 0, diminta 1"`, no `sales`/`sale_items` rows written.

## 4. Follow-up fixes 2026-12-14 (mobile, committed locally, not pushed)

- `a958ef2` Edit Order profit subtracts stored bonus (`editedSaleProfit()`).
- `39654eb` Meal allowance aligned to the shared calculator in
  `barista_payment_screen`, `finance_screen`, `bonus_calculator_widget`.
- `9c81dbe` Removed the dead `public.settings` fetch (table never existed; the
  sheet logged PGRST205 on every open). Allocation screen fallback start hour is 4;
  the outlet row still overrides it.

## 5. Deployment and operations

- Push target is GitHub only (`pikopiapp` account). Never probe `vercel.app`.
- The owner runs production DDL; the agent prepares SQL and verifies via REST probes
  (service-role RPC reads, never writes) afterwards.
- Mobile release APK: `flutter build apk --release --no-pub` after
  `gradlew --stop`; named `papiApps_<dd-mm>.apk`; signed with the debug cert
  (`CN=Android Debug`) because no release keystore exists — a real keystore needs the
  owner to hold the `.jks`, plus one uninstall per phone on the debug cert.
- Newest artifact: `papiApps_14-12.apk` (80,952,393 B,
  SHA-256 `56bf0b27…e4344`), built from the tree containing all fixes above.
  Reinstall can force a fresh login; install only when the owner says so.

## 6. Open items

- Mobile checkout profit still omits the 5 % bonus — owner decision, affects investor numbers.
- Web admin vs mobile investor totals are explained but not aligned.
- Production stock intake gap: `showcase_batch_logs` last batch 2026-08-12 while
  allocations continued; 10 products held. Never treat `total_quantity` as stock.
- Legacy RPC `public.daily_summary` is broken (ambiguous `profit`, missing
  `meal_amount`) and unused — do not reuse.
- The 27 Nov report's follow-ups (release keystore, full §4 on-device regression run)
  are still pending the owner.

## 7. Environment key names (values only in env / secret store)

`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
`SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_URL`, `ADMIN_API_SECRET`.
Never print, commit or paste their values. The service-role key bypasses RLS — keep it
server-side only. `public.users` currently exposes email/phone to anon, pending
owner-run RLS.
