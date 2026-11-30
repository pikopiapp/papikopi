// Shared period helpers for the network performance report. Kept dependency-free
// so the route and the server page compute the same default period.

export const BUSINESS_START_HOUR = 4; // all outlets currently run a 04:00 WIB business day
export const PROJECTION_DAYS = 26;

function currentJakartaParts() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')),
  };
}

export function defaultBusinessDay(): string {
  const { year, month, day, hour } = currentJakartaParts();
  // Before 04:00 WIB the books still belong to the previous calendar day.
  const local = new Date(Date.UTC(year, month - 1, day) - (hour < BUSINESS_START_HOUR ? 24 * 60 * 60 * 1000 : 0));
  return local.toISOString().slice(0, 10);
}

export function defaultMonth(): string {
  return defaultBusinessDay().slice(0, 7);
}
