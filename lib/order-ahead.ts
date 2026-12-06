// Order ahead for restaurant carts: the times a shopper can choose, worked out from the
// restaurant's own hours, time zone and prep time. These rules mirror the restaurant's, which
// checks the chosen time again when it is saved.

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const SLOT_MINUTES = 15;

export type OrderAheadSlot = { value: string; label: string; day: string };

function clockMinutes(value: unknown): number | null {
  const m = String(value || '').trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!m) return null;
  let h = Number(m[1]);
  const minute = Number(m[2]);
  if (minute > 59 || (m[3] ? h < 1 || h > 12 : h > 23)) return null;
  if (m[3]) h = (h % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0);
  return h * 60 + minute;
}

function dayRanges(value: any): { open: number; close: number }[] {
  if (!value || value.enabled === false) return [];
  const ranges = typeof value === 'string'
    ? [(() => { const [open, close] = value.split(/\s*[-–]\s*/); return { open, close }; })()]
    : value.ranges || (value.open ? [value] : []);
  if (!Array.isArray(ranges)) return [];
  const parsed: { open: number; close: number }[] = [];
  for (const range of ranges) {
    const open = clockMinutes(range?.open);
    const close = clockMinutes(range?.close);
    if (open !== null && close !== null && open !== close) parsed.push({ open, close });
  }
  return parsed;
}

function safeZone(timeZone?: string | null): string {
  try {
    if (timeZone) {
      new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date());
      return timeZone;
    }
  } catch {
    // An invalid saved zone falls back to UTC, as the restaurant does.
  }
  return 'UTC';
}

function venueClock(now: Date, zone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(now).map(p => [p.type, p.value]),
  );
  return { day: String(parts.weekday).toLowerCase(), minute: Number(parts.hour) * 60 + Number(parts.minute) };
}

/** Whether the kitchen can take an order at `now` and still finish `leadMinutes` later before closing. */
export function orderingWindow(hours: any, timeZone: string | null | undefined, now = new Date(), leadMinutes = 0): boolean {
  const { day, minute } = venueClock(now, safeZone(timeZone));
  const previous = DAYS[(DAYS.indexOf(day) + 6) % 7];
  const today = dayRanges(hours?.[day]).some(r => minute >= r.open && minute + leadMinutes < (r.close > r.open ? r.close : r.close + 1440));
  const overnight = dayRanges(hours?.[previous]).some(r => r.close < r.open && minute + leadMinutes < r.close);
  return today || overnight;
}

/** "15-20 min" gives 20, "45 min" gives 45, "1 hr" gives 60. */
export function prepLeadMinutes(estimate: unknown, fallback: number): number {
  const text = String(estimate || '').toLowerCase();
  const numbers = (text.match(/\d+/g) || []).map(Number).filter(value => Number.isFinite(value) && value > 0);
  if (!numbers.length) return fallback;
  const value = Math.max(...numbers);
  const minutes = /h(ou)?r/.test(text) ? value * 60 : value;
  return Math.min(240, Math.max(5, minutes));
}

function dayKey(at: Date, zone: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** Every time a shopper can choose from now through the end of tomorrow (restaurant time), earliest first. */
export function orderAheadTimes(hours: any, timeZone: string | null | undefined, leadMinutes: number, now = new Date()): Date[] {
  if (!hours || typeof hours !== 'object') return [];
  const zone = safeZone(timeZone);
  const step = SLOT_MINUTES * 60_000;
  const lastDay = dayKey(new Date(now.getTime() + 86_400_000), zone);
  const earliest = now.getTime() + leadMinutes * 60_000;
  const times: Date[] = [];
  for (let at = Math.ceil(earliest / step) * step; at - now.getTime() <= 50 * 3_600_000; at += step) {
    const candidate = new Date(at);
    if (dayKey(candidate, zone) > lastDay) break;
    if (orderingWindow(hours, zone, new Date(at - leadMinutes * 60_000), leadMinutes)) times.push(candidate);
  }
  return times;
}

function dayLabel(at: Date, zone: string, now: Date) {
  const key = dayKey(at, zone);
  if (key === dayKey(now, zone)) return 'Today';
  if (key === dayKey(new Date(now.getTime() + 86_400_000), zone)) return 'Tomorrow';
  return new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short', month: 'short', day: 'numeric' }).format(at);
}

/** "Today 6:30 PM" or "Tomorrow 11:45 AM", in restaurant time. */
export function scheduledLabel(at: Date | string, timeZone: string | null | undefined, now = new Date()): string {
  const zone = safeZone(timeZone);
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  const time = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).format(date);
  return `${dayLabel(date, zone, now)} ${time}`;
}

/** What the cart needs to offer order-ahead for one restaurant and order type. */
export function orderAheadFor(
  settings: { hours?: any; timezone?: string | null; estimatedPickup?: unknown; estimatedDelivery?: unknown } | null | undefined,
  orderType: 'pickup' | 'delivery',
  now = new Date(),
): { known: boolean; openNow: boolean; slots: OrderAheadSlot[]; zoneLabel: string } {
  const hours = settings?.hours;
  if (!hours || typeof hours !== 'object' || !settings?.timezone) return { known: false, openNow: true, slots: [], zoneLabel: '' };
  const zone = safeZone(settings.timezone);
  const cutoff = Number(hours._ordering?.cutoffMinutes || 0);
  const lead = orderType === 'delivery' ? prepLeadMinutes(settings.estimatedDelivery, 45) : prepLeadMinutes(settings.estimatedPickup, 20);
  const time = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' });
  const zoneLabel = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' })
    .formatToParts(now).find(part => part.type === 'timeZoneName')?.value || '';
  return {
    known: true,
    openNow: orderingWindow(hours, zone, now, Number.isInteger(cutoff) && cutoff >= 0 && cutoff <= 240 ? cutoff : 0),
    slots: orderAheadTimes(hours, zone, lead, now).map(at => ({ value: at.toISOString(), label: time.format(at), day: dayLabel(at, zone, now) })),
    zoneLabel,
  };
}
