import NetworkPerformanceClient from './network-performance-client';
import { defaultBusinessDay, defaultMonth } from '@/lib/reports/network-performance';

export const dynamic = 'force-dynamic';

export default function NetworkPerformancePage() {
  const today = defaultBusinessDay();
  return <NetworkPerformanceClient defaultDate={today} defaultMonth={defaultMonth()} />;
}
