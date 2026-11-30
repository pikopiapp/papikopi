'use client';

import { useEffect, useState } from 'react';
import NetworkPerformanceView, {
  type Mode,
  type MonthlyRank,
  type ReportResponse,
} from './network-performance-view';

interface Props {
  defaultDate: string;
  defaultMonth: string;
}

export default function NetworkPerformanceClient({ defaultDate, defaultMonth }: Props) {
  const [mode, setMode] = useState<Mode>('harian');
  const [monthlyRank, setMonthlyRank] = useState<MonthlyRank>('omzet');
  const [date, setDate] = useState(defaultDate);
  const [month, setMonth] = useState(defaultMonth);
  const [data, setData] = useState<ReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const beginLoading = () => {
    setLoading(true);
    setError(null);
  };

  useEffect(() => {
    const periodParam = mode === 'harian' ? `date=${date}` : `month=${month}`;
    const controller = new AbortController();

    fetch(`/api/reports/network-performance?mode=${mode}&${periodParam}`, {
      signal: controller.signal,
      credentials: 'same-origin',
    })
      .then(async (response) => {
        const json = await response.json().catch(() => null);
        if (!response.ok) {
          throw new Error(json?.error ?? 'Gagal memuat data performa');
        }
        return json as ReportResponse;
      })
      .then((json) => {
        if (!controller.signal.aborted) setData(json);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Gagal memuat data performa');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [mode, date, month]);

  return (
    <NetworkPerformanceView
      mode={mode}
      onModeChange={(next) => {
        beginLoading();
        setMode(next);
      }}
      date={date}
      month={month}
      onDateChange={(next) => {
        beginLoading();
        setDate(next);
      }}
      onMonthChange={(next) => {
        beginLoading();
        setMonth(next);
      }}
      monthlyRank={monthlyRank}
      onMonthlyRankChange={setMonthlyRank}
      data={data}
      loading={loading}
      error={error}
    />
  );
}
