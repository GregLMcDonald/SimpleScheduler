// Date utilities — everything in local time, dates in YYYY-MM-DD format.

export function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseIsoDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** Monday of the week containing the given date. */
export function mondayOf(d: Date): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = copy.getDay(); // 0 = Sunday
  const diff = dow === 0 ? -6 : 1 - dow;
  copy.setDate(copy.getDate() + diff);
  return copy;
}

/** Next Monday strictly after today (even when today is a Monday: the following one). */
export function nextMonday(from: Date = new Date()): Date {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const dow = d.getDay();
  const add = dow === 0 ? 1 : 8 - dow;
  d.setDate(d.getDate() + add);
  return d;
}

export function addDays(d: Date, n: number): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  copy.setDate(copy.getDate() + n);
  return copy;
}

/** The 5 weekdays (Monday to Friday) starting from a Monday. */
export function weekdaysOf(monday: Date): Date[] {
  return [0, 1, 2, 3, 4].map((i) => addDays(monday, i));
}

const longFmt = new Intl.DateTimeFormat('fr-CA', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

const dayMonthFmt = new Intl.DateTimeFormat('fr-CA', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});

const shortDateFmt = new Intl.DateTimeFormat('fr-CA', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

const dateTimeFmt = new Intl.DateTimeFormat('fr-CA', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

/** "lundi 31 août 2026" */
export function formatLongDate(d: Date | string): string {
  return longFmt.format(typeof d === 'string' ? parseIsoDate(d) : d);
}

/** "lundi 31 août" */
export function formatDayMonth(d: Date | string): string {
  return dayMonthFmt.format(typeof d === 'string' ? parseIsoDate(d) : d);
}

const shortWeekdayFmt = new Intl.DateTimeFormat('fr-CA', { weekday: 'short' });

const shortDayMonthNameFmt = new Intl.DateTimeFormat('fr-CA', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});

/** "lun. 14 sept." — abbreviated column header (print) */
export function formatShortDayMonthName(d: Date | string): string {
  return shortDayMonthNameFmt.format(typeof d === 'string' ? parseIsoDate(d) : d);
}

/** "lun. 31/08" — compact column header */
export function formatShortDayMonth(d: Date | string): string {
  const date = typeof d === 'string' ? parseIsoDate(d) : d;
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  return `${shortWeekdayFmt.format(date)} ${dd}/${mm}`;
}

/** "31/08" — compact numeric day/month (from a YYYY-MM-DD string or a Date) */
export function formatDdMm(d: Date | string): string {
  const date = typeof d === 'string' ? parseIsoDate(d) : d;
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}`;
}

/** "31 août 2026" */
export function formatShortDate(d: Date | string): string {
  return shortDateFmt.format(typeof d === 'string' ? parseIsoDate(d) : d);
}

/** "31 août 2026, 14 h 05" (from a full ISO 8601 timestamp) */
export function formatDateTime(iso: string): string {
  return dateTimeFmt.format(new Date(iso));
}

const timeFmt = new Intl.DateTimeFormat('fr-CA', {
  hour: 'numeric',
  minute: '2-digit',
});

/** "18 h 21" (from a full ISO 8601 timestamp, no seconds) */
export function formatTime(iso: string): string {
  return timeFmt.format(new Date(iso));
}

/** "Semaine du 31 août 2026" */
export function weekLabel(monday: Date): string {
  return `Semaine du ${shortDateFmt.format(monday)}`;
}
