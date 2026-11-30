import { NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabaseServer';
import { BUSINESS_START_HOUR, PROJECTION_DAYS, defaultBusinessDay, defaultMonth } from '@/lib/reports/network-performance';

// Network-wide gerobak performance for the Toko & Penjualan report.
// One place computes the numbers so the daily and monthly views agree with each
// other and with the RPCs the rest of the reports already use.

type Mode = 'harian' | 'bulanan';

interface Outlet {
  id: string;
  name: string;
  type: string | null;
}

interface DailyRow {
  business_date: string;
  outlet_id: string;
  revenue: number | string;
  orders: number | string;
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const YM = /^\d{4}-\d{2}$/;

function isValidYmd(value: string): boolean {
  if (!YMD.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function isValidYm(value: string): boolean {
  if (!YM.test(value)) return false;
  const [y, m] = value.split('-').map(Number);
  return m >= 1 && m <= 12 && y >= 2000 && y <= 2100;
}

// Business day D runs 04:00 Jakarta (D) until 04:00 Jakarta (D+1).
function businessDayWindow(ymd: string) {
  const [y, m, d] = ymd.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1, d, BUSINESS_START_HOUR - 7, 0, 0, 0));
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000 - 1);
  return { startIso: start.toISOString(), endIso: end.toISOString() };
}

function monthWindow(ym: string) {
  const [y, m] = ym.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1, 1, BUSINESS_START_HOUR - 7, 0, 0, 0));
  const end = new Date(Date.UTC(y, m, 1, BUSINESS_START_HOUR - 7, 0, 0, 0) - 1);
  return { startIso: start.toISOString(), endIso: end.toISOString() };
}

function gradeForProjection(projection: number): 'VIBE' | 'A' | 'B' | 'C' {
  if (projection > 12_000_000) return 'VIBE';
  if (projection >= 10_000_000) return 'A';
  if (projection >= 7_000_000) return 'B';
  return 'C';
}

async function loadOutlets(): Promise<Outlet[]> {
  const { data, error } = await supabaseServer.from('outlets').select('id, name, type');
  if (error) throw new Error(error.message);
  return (data ?? []).map((o) => ({
    id: String(o.id),
    name: String(o.name ?? o.id),
    type: o.type,
  }));
}

function isGerobak(outlet: Outlet): boolean {
  return String(outlet.type ?? '').toLowerCase() === 'gerobak';
}

async function loadDailyRows(startIso: string, endIso: string): Promise<DailyRow[]> {
  const { data, error } = await supabaseServer.rpc('get_sales_daily_summary', {
    p_start: startIso,
    p_end: endIso,
    p_outlet: null,
  });
  if (error) throw new Error(error.message);
  return Array.isArray(data) ? (data as DailyRow[]) : [];
}

async function loadTotals(startIso: string, endIso: string) {
  const { data, error } = await supabaseServer.rpc('get_sales_totals', {
    p_start: startIso,
    p_end: endIso,
    p_outlet: null,
  });
  if (error) throw new Error(error.message);
  const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
  return {
    revenue: Number(row?.revenue ?? 0),
    orders: Number(row?.orders ?? 0),
    cups: Number(row?.cups ?? 0),
  };
}

export async function buildNetworkReport(params: { mode: Mode; date?: string | null; month?: string | null }) {
  const { mode } = params;
  const allOutlets = await loadOutlets();
  const outlets = allOutlets.filter(isGerobak);
  const gerobakIds = new Set(outlets.map((o) => o.id));

  if (mode === 'harian') {
    const requested = params.date ?? '';
    const date = isValidYmd(requested) ? requested : defaultBusinessDay();
    const { startIso, endIso } = businessDayWindow(date);
    const [rows, totals] = await Promise.all([
      loadDailyRows(startIso, endIso),
      loadTotals(startIso, endIso),
    ]);

    const omzetByOutlet = new Map<string, number>();
    const activeOutlets = new Set<string>();
    for (const row of rows) {
      const id = String(row.outlet_id ?? '');
      const orders = Number(row.orders ?? 0);
      if (gerobakIds.has(id)) {
        omzetByOutlet.set(id, (omzetByOutlet.get(id) ?? 0) + Number(row.revenue ?? 0));
      }
      if (orders > 0) activeOutlets.add(id);
    }

    const ranking = outlets
      .map((o) => ({ name: o.name, omzet: Math.round(omzetByOutlet.get(o.id) ?? 0) }))
      .sort((a, b) => b.omzet - a.omzet || a.name.localeCompare(b.name));

    return {
      mode,
      date,
      summary: {
        omzet: Math.round(totals.revenue),
        cups: Math.round(totals.cups),
        orders: Math.round(totals.orders),
        activeOutlets: activeOutlets.size,
        totalOutlets: allOutlets.length,
      },
      ranking,
    };
  }

  const requestedMonth = params.month ?? '';
  const month = isValidYm(requestedMonth) ? requestedMonth : defaultMonth();
  const { startIso, endIso } = monthWindow(month);
  const [rows, totals] = await Promise.all([
    loadDailyRows(startIso, endIso),
    loadTotals(startIso, endIso),
  ]);

  const omzetByOutlet = new Map<string, number>();
  const daysByOutlet = new Map<string, Set<string>>();
  const networkDays = new Set<string>();
  for (const row of rows) {
    const id = String(row.outlet_id ?? '');
    const day = String(row.business_date ?? '').slice(0, 10);
    const revenue = Number(row.revenue ?? 0);
    const orders = Number(row.orders ?? 0);
    if (!day) continue;
    if (gerobakIds.has(id)) {
      omzetByOutlet.set(id, (omzetByOutlet.get(id) ?? 0) + revenue);
      if (orders > 0) {
        if (!daysByOutlet.has(id)) daysByOutlet.set(id, new Set());
        daysByOutlet.get(id)!.add(day);
      }
    }
    if (orders > 0) networkDays.add(day);
  }

  const omzetRanking = outlets
    .map((o) => ({ name: o.name, omzet: Math.round(omzetByOutlet.get(o.id) ?? 0) }))
    .sort((a, b) => b.omzet - a.omzet || a.name.localeCompare(b.name));

  // Working days are the days a gerobak actually sold, not calendar days.
  const productivityRanking = outlets
    .map((o) => {
      const omzet = Math.round(omzetByOutlet.get(o.id) ?? 0);
      const workingDays = daysByOutlet.get(o.id)?.size ?? 0;
      const avgPerDay = workingDays > 0 ? omzet / workingDays : 0;
      const projection = Math.round(avgPerDay * PROJECTION_DAYS);
      return {
        name: o.name,
        omzet,
        workingDays,
        avgPerDay: Math.round(avgPerDay),
        projection,
        grade: workingDays > 0 ? gradeForProjection(projection) : 'C',
      };
    })
    .sort((a, b) => b.projection - a.projection || b.omzet - a.omzet || a.name.localeCompare(b.name));

  return {
    mode,
    month,
    summary: {
      omzet: Math.round(totals.revenue),
      cups: Math.round(totals.cups),
      workingDays: networkDays.size,
    },
    omzetRanking,
    productivityRanking,
  };
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const modeParam = (url.searchParams.get('mode') ?? 'harian').toLowerCase();
    const report = await buildNetworkReport({
      mode: modeParam === 'bulanan' ? 'bulanan' : 'harian',
      date: url.searchParams.get('date'),
      month: url.searchParams.get('month'),
    });
    return NextResponse.json(report);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
