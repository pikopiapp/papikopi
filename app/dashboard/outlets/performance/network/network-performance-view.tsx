'use client';

import { useMemo, useRef } from 'react';
import { Calendar, ChevronDown } from 'lucide-react';

export type Mode = 'harian' | 'bulanan';
export type MonthlyRank = 'omzet' | 'produktivitas';
type Grade = 'VIBE' | 'A' | 'B' | 'C';

export interface BarRowData {
  name: string;
  omzet: number;
}

export interface ProductivityRowData {
  name: string;
  omzet: number;
  workingDays: number;
  avgPerDay: number;
  projection: number;
  grade: Grade;
}

export interface DailyResponse {
  mode: 'harian';
  date: string;
  summary: { omzet: number; cups: number; orders: number; activeOutlets: number; totalOutlets: number };
  ranking: BarRowData[];
}

export interface MonthlyResponse {
  mode: 'bulanan';
  month: string;
  summary: { omzet: number; cups: number; workingDays: number };
  omzetRanking: BarRowData[];
  productivityRanking: ProductivityRowData[];
}

export type ReportResponse = DailyResponse | MonthlyResponse;

export interface NetworkPerformanceViewProps {
  mode: Mode;
  onModeChange?: (mode: Mode) => void;
  date: string;
  month: string;
  onDateChange?: (date: string) => void;
  onMonthChange?: (month: string) => void;
  monthlyRank: MonthlyRank;
  onMonthlyRankChange?: (rank: MonthlyRank) => void;
  data: ReportResponse | null;
  loading: boolean;
  error: string | null;
}

const GRADE_COLORS: Record<Grade, string> = {
  VIBE: '#9333EA',
  A: '#3B82F6',
  B: '#16A34A',
  C: '#EF4444',
};

const PANEL_BG = '#0a0a0b';
const TRACK_BG = '#1d1d21';
const BAR_LEAD = '#22d3ee';
const BAR_REST = '#64748b';
const DIVIDER = 'rgba(255,255,255,0.12)';

function compactCurrency(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) {
    return `Rp${(value / 1_000_000_000).toLocaleString('id-ID', { maximumFractionDigits: 2 })} M`;
  }
  if (abs >= 1_000_000) {
    return `Rp${(value / 1_000_000).toLocaleString('id-ID', { maximumFractionDigits: 2 })} Jt`;
  }
  if (abs >= 1_000) {
    return `Rp${(value / 1_000).toLocaleString('id-ID', { maximumFractionDigits: 1 })}rb`;
  }
  return `Rp${value.toLocaleString('id-ID')}`;
}

function formatDateLabel(ymd: string): string {
  if (!ymd) return '';
  return new Date(`${ymd}T12:00:00+07:00`).toLocaleDateString('id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  });
}

function formatMonthLabel(ym: string): string {
  if (!ym) return '';
  return new Date(`${ym}-15T12:00:00+07:00`).toLocaleDateString('id-ID', {
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  });
}

function ModeToggle({ mode, onChange }: { mode: Mode; onChange?: (mode: Mode) => void }) {
  return (
    <div
      className="flex items-center gap-1 rounded-full p-1"
      style={{ background: '#17171a', border: '1px solid #2a2a2e' }}
    >
      {(['harian', 'bulanan'] as const).map((option) => {
        const active = mode === option;
        return (
          <button
            key={option}
            type="button"
            onClick={() => onChange?.(option)}
            className="rounded-full px-3.5 py-1.5 text-[13px] font-semibold capitalize transition-colors"
            style={{
              background: active ? '#2563eb' : 'transparent',
              color: active ? '#ffffff' : '#cbd5e1',
            }}
          >
            {option}
          </button>
        );
      })}
    </div>
  );
}

function PeriodPicker({
  kind,
  value,
  label,
  onChange,
}: {
  kind: 'date' | 'month';
  value: string;
  label: string;
  onChange?: (value: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <label
      className="relative inline-flex cursor-pointer items-center gap-2 rounded-[8px] px-3 py-1.5 transition-colors focus-within:border-cyan-400/70 hover:border-white/25"
      style={{ background: '#17171a', border: '1px solid #2a2a2e' }}
      title={kind === 'date' ? 'Pilih tanggal laporan' : 'Pilih bulan laporan'}
      onClick={() => {
        const input = inputRef.current as (HTMLInputElement & { showPicker?: () => void }) | null;
        if (!input) return;
        try {
          input.showPicker?.();
        } catch {
          input.focus();
        }
      }}
    >
      <Calendar size={15} className="shrink-0 text-slate-400" />
      <span className="text-[10px] font-bold uppercase tracking-[0.08em] text-slate-500">
        {kind === 'date' ? 'Tanggal' : 'Bulan'}
      </span>
      <span className="whitespace-nowrap text-[13px] font-semibold text-white">
        {label || (kind === 'date' ? 'Pilih tanggal' : 'Pilih bulan')}
      </span>
      <ChevronDown size={14} className="shrink-0 text-slate-500" />
      <input
        ref={inputRef}
        type={kind}
        value={value}
        onChange={(event) => onChange?.(event.target.value)}
        aria-label={kind === 'date' ? 'Tanggal laporan' : 'Bulan laporan'}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
      />
    </label>
  );
}

function StatBlock({ label, value, color }: { label: string; value: string; color: string }) {
  return (
    <div>
      <p className="text-[12px] text-slate-400">{label}</p>
      <p className="mt-1 text-[24px] font-bold leading-tight sm:text-[27px]" style={{ color }}>
        {value}
      </p>
    </div>
  );
}

function OmzetBar({ name, value, max, lead }: { name: string; value: number; max: number; lead: boolean }) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return (
    <div className="flex items-center gap-3">
      <span className="w-[84px] shrink-0 truncate text-[13px] font-medium text-white">{name}</span>
      <div className="h-[9px] flex-1 overflow-hidden rounded-full" style={{ background: TRACK_BG }}>
        <div
          className="h-full rounded-full"
          style={{
            width: `${pct}%`,
            background: lead ? BAR_LEAD : BAR_REST,
            transition: 'width 400ms ease',
          }}
        />
      </div>
      <span className="w-[88px] shrink-0 text-right text-[13px] text-slate-300">{compactCurrency(value)}</span>
    </div>
  );
}

function ProductivityRow({ index, row, maxProjection }: { index: number; row: ProductivityRowData; maxProjection: number }) {
  const pct = maxProjection > 0 ? Math.max(0, Math.min(100, (row.projection / maxProjection) * 100)) : 0;
  return (
    <div>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="truncate text-[15px] font-bold text-white">
            {index + 1}. {row.name}
          </p>
          <p className="mt-1 text-[12px] text-slate-400">
            {row.workingDays} hari kerja · {compactCurrency(row.avgPerDay)}/hari
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-[22px] font-extrabold leading-none" style={{ color: GRADE_COLORS[row.grade] }}>
            {row.grade}
          </p>
          <p className="mt-1.5 text-[15px] font-bold text-white">{compactCurrency(row.projection)}</p>
        </div>
      </div>
      <div className="mt-3 h-[9px] w-full overflow-hidden rounded-full" style={{ background: TRACK_BG }}>
        <div
          className="h-full rounded-full"
          style={{ width: `${pct}%`, background: GRADE_COLORS[row.grade], transition: 'width 400ms ease' }}
        />
      </div>
      <p className="mt-2 text-[12px] text-slate-400">
        Aktual {compactCurrency(row.omzet)} · Proyeksi 26 hari
      </p>
    </div>
  );
}

export default function NetworkPerformanceView({
  mode,
  onModeChange,
  date,
  month,
  onDateChange,
  onMonthChange,
  monthlyRank,
  onMonthlyRankChange,
  data,
  loading,
  error,
}: NetworkPerformanceViewProps) {
  const daily = data?.mode === 'harian' ? data : null;
  const monthly = data?.mode === 'bulanan' ? data : null;

  const dailyMax = useMemo(() => (daily ? Math.max(0, ...daily.ranking.map((row) => row.omzet)) : 0), [daily]);
  const monthlyMax = useMemo(
    () => (monthly ? Math.max(0, ...monthly.omzetRanking.map((row) => row.omzet)) : 0),
    [monthly],
  );
  const projectionMax = useMemo(
    () => (monthly ? Math.max(0, ...monthly.productivityRanking.map((row) => row.projection)) : 0),
    [monthly],
  );

  const periodLabel =
    mode === 'harian' ? `Omzet harian ${formatDateLabel(date)}.` : `Omzet kumulatif ${formatMonthLabel(month)}.`;

  return (
    <div className="mx-auto w-full max-w-[1000px]">
      <section
        className="overflow-hidden"
        style={{ background: PANEL_BG, border: '1px solid rgba(255,255,255,0.07)', borderRadius: 16 }}
      >
        <div className="p-5 sm:p-8">
          <div className="flex items-start justify-between gap-4">
            <h1 className="text-[16px] font-extrabold uppercase leading-snug tracking-[0.08em] text-white sm:text-[20px]">
              {mode === 'harian' ? 'Papikopi Network Performance' : 'Papikopi Performance'}
            </h1>
            {mode === 'harian' ? (
              <span
                className="shrink-0 rounded-[6px] px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.12em]"
                style={{
                  background: 'rgba(16,185,129,0.12)',
                  border: '1px solid rgba(16,185,129,0.35)',
                  color: '#34d399',
                }}
              >
                Live Data
              </span>
            ) : (
              <span
                className="shrink-0 rounded-[6px] px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.12em] text-white"
                style={{ background: '#2563eb' }}
              >
                Bulanan
              </span>
            )}
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
            {mode === 'harian' ? (
              <PeriodPicker key="date-picker" kind="date" value={date} label={formatDateLabel(date)} onChange={onDateChange} />
            ) : (
              <PeriodPicker key="month-picker" kind="month" value={month} label={formatMonthLabel(month)} onChange={onMonthChange} />
            )}
            <ModeToggle mode={mode} onChange={onModeChange} />
          </div>

          {error && (
            <div
              className="mt-6 rounded-[10px] p-4 text-[13px]"
              style={{ background: 'rgba(239,68,68,0.10)', border: '1px solid rgba(239,68,68,0.3)', color: '#fca5a5' }}
            >
              {error}
            </div>
          )}

          {!data && loading && !error && (
            <div className="mt-8 space-y-3">
              <div className="h-[52px] w-full animate-pulse rounded-[10px]" style={{ background: '#17171a' }} />
              <div className="h-[220px] w-full animate-pulse rounded-[10px]" style={{ background: '#141417' }} />
            </div>
          )}

          {daily && (
            <div style={{ opacity: loading ? 0.55 : 1, transition: 'opacity 150ms ease' }}>
              <div className="mt-7 grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-4">
                <StatBlock label="Total Omzet" value={compactCurrency(daily.summary.omzet)} color="#4ade80" />
                <StatBlock label="Total Cup" value={daily.summary.cups.toLocaleString('id-ID')} color="#ffffff" />
                <StatBlock label="Transaksi" value={daily.summary.orders.toLocaleString('id-ID')} color="#ffffff" />
                <StatBlock
                  label="Outlet Aktif Jualan"
                  value={`${daily.summary.activeOutlets}/${daily.summary.totalOutlets}`}
                  color="#ffffff"
                />
              </div>

              <div className="my-7 h-px w-full" style={{ background: DIVIDER }} />

              <h2 className="text-[14px] font-extrabold uppercase tracking-[0.06em] text-white sm:text-[15px]">
                Peringkat Omzet Seluruh Gerobak
              </h2>
              <p className="mt-2 text-[12px] text-slate-400">{periodLabel} Gerobak tanpa penjualan tetap ditampilkan.</p>

              <div className="mt-6 space-y-[13px]">
                {daily.ranking.map((row, index) => (
                  <OmzetBar
                    key={row.name}
                    name={row.name}
                    value={row.omzet}
                    max={dailyMax}
                    lead={index === 0 && row.omzet > 0}
                  />
                ))}
              </div>
            </div>
          )}

          {monthly && (
            <div style={{ opacity: loading ? 0.55 : 1, transition: 'opacity 150ms ease' }}>
              <div className="mt-7 grid grid-cols-3 gap-4">
                <StatBlock label="Total Omzet" value={compactCurrency(monthly.summary.omzet)} color="#ffffff" />
                <StatBlock label="Total Cup" value={monthly.summary.cups.toLocaleString('id-ID')} color="#ffffff" />
                <StatBlock label="Hari Kerja" value={monthly.summary.workingDays.toLocaleString('id-ID')} color="#ffffff" />
              </div>

              <div className="my-7 h-px w-full" style={{ background: DIVIDER }} />

              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-[13px] font-medium text-slate-300">Urutkan berdasarkan</span>
                <div className="flex items-center gap-1.5">
                  {(['omzet', 'produktivitas'] as const).map((option) => {
                    const active = monthlyRank === option;
                    return (
                      <button
                        key={option}
                        type="button"
                        onClick={() => onMonthlyRankChange?.(option)}
                        className="rounded-[10px] px-4 py-2 text-[13px] font-semibold transition-colors"
                        style={{
                          background: active ? '#232327' : 'transparent',
                          color: active ? '#ffffff' : '#94a3b8',
                        }}
                      >
                        {option === 'omzet' ? 'Omzet Total' : 'Produktivitas'}
                      </button>
                    );
                  })}
                </div>
              </div>

              {monthlyRank === 'omzet' ? (
                <>
                  <h2 className="mt-6 text-[14px] font-extrabold uppercase tracking-[0.06em] text-white sm:text-[15px]">
                    Peringkat Omzet Seluruh Gerobak
                  </h2>
                  <p className="mt-2 text-[12px] text-slate-400">
                    {periodLabel} Gerobak tanpa penjualan tetap ditampilkan.
                  </p>
                  <div className="mt-6 space-y-[13px]">
                    {monthly.omzetRanking.map((row, index) => (
                      <OmzetBar
                        key={row.name}
                        name={row.name}
                        value={row.omzet}
                        max={monthlyMax}
                        lead={index === 0 && row.omzet > 0}
                      />
                    ))}
                  </div>
                </>
              ) : (
                <>
                  <h2 className="mt-6 text-[14px] font-extrabold uppercase tracking-[0.06em] text-white sm:text-[15px]">
                    Peringkat Produktivitas
                  </h2>
                  <p className="mt-2 text-[12px] font-semibold" style={{ color: '#4ade80' }}>
                    Ranking berdasarkan omzet / hari kerja
                  </p>
                  <div className="mt-6 space-y-7">
                    {monthly.productivityRanking.map((row, index) => (
                      <ProductivityRow key={row.name} index={index} row={row} maxProjection={projectionMax} />
                    ))}
                  </div>
                  <p className="mt-7 text-[11px] text-slate-500">
                    Proyeksi dihitung dari omzet aktual ÷ hari kerja × 26. VIBE &gt; Rp12 jt · A Rp10–12 jt · B
                    Rp7–&lt;Rp10 jt · C &lt; Rp7 jt.
                  </p>
                </>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
