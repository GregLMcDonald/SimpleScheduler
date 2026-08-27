// Utilitaires de dates — tout en heure locale, dates au format YYYY-MM-DD.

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

/** Lundi de la semaine contenant la date donnée. */
export function mondayOf(d: Date): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = copy.getDay(); // 0 = dimanche
  const diff = dow === 0 ? -6 : 1 - dow;
  copy.setDate(copy.getDate() + diff);
  return copy;
}

/** Prochain lundi strictement après aujourd'hui (ou aujourd'hui si lundi... non: le suivant). */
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

/** Les 5 jours ouvrables (lundi à vendredi) à partir d'un lundi. */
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

/** « lundi 31 août 2026 » */
export function formatLongDate(d: Date | string): string {
  return longFmt.format(typeof d === 'string' ? parseIsoDate(d) : d);
}

/** « lundi 31 août » */
export function formatDayMonth(d: Date | string): string {
  return dayMonthFmt.format(typeof d === 'string' ? parseIsoDate(d) : d);
}

const shortWeekdayFmt = new Intl.DateTimeFormat('fr-CA', { weekday: 'short' });

/** « lun. 31/08 » — entête compact de colonne */
export function formatShortDayMonth(d: Date | string): string {
  const date = typeof d === 'string' ? parseIsoDate(d) : d;
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  return `${shortWeekdayFmt.format(date)} ${dd}/${mm}`;
}

/** « 31/08 » — jour/mois numérique compact (à partir d'un YYYY-MM-DD ou d'une Date) */
export function formatDdMm(d: Date | string): string {
  const date = typeof d === 'string' ? parseIsoDate(d) : d;
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}`;
}

/** « 31 août 2026 » */
export function formatShortDate(d: Date | string): string {
  return shortDateFmt.format(typeof d === 'string' ? parseIsoDate(d) : d);
}

/** « 31 août 2026, 14 h 05 » (à partir d'un ISO 8601 complet) */
export function formatDateTime(iso: string): string {
  return dateTimeFmt.format(new Date(iso));
}

const timeFmt = new Intl.DateTimeFormat('fr-CA', {
  hour: 'numeric',
  minute: '2-digit',
});

/** « 18 h 21 » (à partir d'un ISO 8601 complet, sans secondes) */
export function formatTime(iso: string): string {
  return timeFmt.format(new Date(iso));
}

/** « Semaine du 31 août 2026 » */
export function weekLabel(monday: Date): string {
  return `Semaine du ${shortDateFmt.format(monday)}`;
}
