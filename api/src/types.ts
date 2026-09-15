export type Frequency = { times: number; perWeeks: number };
export type PatientStatus = 'actif' | 'archive' | 'supprime';
export type ArchiveReasonCode = 'abandon_tx' | 'cessation_md' | 'autre';

export interface Patient {
  id: string;
  status: PatientStatus;
  firstName: string | null;
  lastName: string | null;
  fileNumber: string | null;
  /** "Médecin traitant" — free text, encrypted at rest; "" = unset, null iff purged. */
  attendingPhysician: string | null;
  /** Free-text scheduling preferences (PII, encrypted at rest); "" = unset, null iff purged. */
  preferences: string | null;
  /** French rendering of the archive motif(s); non-null only while status === 'archive'. */
  archiveReason: string | null;
  frequency: Frequency;
  note: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  /** Response-only, computed: date (YYYY-MM-DD) of the most recent slot assignment <= today. */
  lastTreatment: string | null;
  nextTreatment: string | null;
}

export type SlotId = 'R1' | 'R2' | 'DEP';
export type SlotStatus = 'planifie' | 'donne' | 'absent' | 'annule';

export interface SlotAssignment {
  date: string;
  slot: SlotId;
  patientId: string;
  status: SlotStatus;
  updatedAt: string;
}

export interface Holiday {
  date: string;
  label: string;
}

export interface WeekInfo {
  weekStart: string;
  doctor: string;
}

export interface Settings {
  infoBlock: string;
  /** "Médecin de la semaine" select options, in display order; [] = none configured. */
  doctors: string[];
}

export const DOCTORS_MAX = 50;
export const DOCTOR_NAME_MAX = 120;

export interface AuditEntry {
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  entityType: 'patient' | 'slot' | 'holiday' | 'week' | 'settings' | 'user';
  entityId: string;
  summary: string;
  detail: string | null;
  /** Patient concerned (uuid, not PII) when entityType is patient/slot; omitted otherwise. */
  patientId?: string;
}

export interface AppUser {
  email: string;
  status: string;
  createdAt: string;
  /** Short display identity ("" = unset → UI falls back to email). */
  initials: string;
  /** Present (true) only on soft-deleted users (USERDEL tombstones). */
  deleted?: true;
  deletedAt?: string;
}

export const ARCHIVE_REASON_CODES: readonly ArchiveReasonCode[] = [
  'abandon_tx',
  'cessation_md',
  'autre',
];

/** French labels for archive motifs — also the SPA checklist strings (CONTRACT.md). */
export const ARCHIVE_REASON_LABELS: Record<Exclude<ArchiveReasonCode, 'autre'>, string> = {
  abandon_tx: 'Abandon du Tx',
  cessation_md: 'Cessation par le MD traitant',
};

export function isArchiveReasonCode(s: unknown): s is ArchiveReasonCode {
  return typeof s === 'string' && (ARCHIVE_REASON_CODES as readonly string[]).includes(s);
}

/** Cap for free-text PII fields (attendingPhysician, preferences, archive otherText) — keeps the KMS plaintext small. */
export const FREE_TEXT_MAX = 500;

/** Hono environment: variables attached by middleware. */
export type AppEnv = { Variables: { actor: string } };

export const SLOT_IDS: readonly SlotId[] = ['R1', 'R2', 'DEP'];
export const SLOT_STATUSES: readonly SlotStatus[] = ['planifie', 'donne', 'absent', 'annule'];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Today's local date (YYYY-MM-DD) in America/Toronto. */
export function torontoToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Toronto',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

/**
 * UTC instant (ISO 8601) of local midnight in America/Toronto for a YYYY-MM-DD
 * date, `dayOffset` days later — used to bound audit ranges in the user's day.
 */
export function torontoMidnightUtc(date: string, dayOffset = 0): string {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  const d = Number(date.slice(8, 10));
  const noonUtc = Date.UTC(y, m - 1, d + dayOffset, 12);
  // Toronto is UTC-4 (EDT) or UTC-5 (EST): probe the local hour at noon UTC.
  const localHour = Number(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Toronto',
      hour: 'numeric',
      hourCycle: 'h23',
    }).format(new Date(noonUtc)),
  );
  const offsetHours = 12 - localHour;
  return new Date(Date.UTC(y, m - 1, d + dayOffset, offsetHours)).toISOString();
}

/** Valid YYYY-MM-DD calendar date. */
export function isValidDate(s: unknown): s is string {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Monday..Friday check for a YYYY-MM-DD string. */
export function isWeekday(date: string): boolean {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day >= 1 && day <= 5;
}

/** Monday check for a YYYY-MM-DD string. */
export function isMonday(date: string): boolean {
  return new Date(`${date}T00:00:00Z`).getUTCDay() === 1;
}

export function isSlotId(s: unknown): s is SlotId {
  return typeof s === 'string' && (SLOT_IDS as readonly string[]).includes(s);
}

export function isSlotStatus(s: unknown): s is SlotStatus {
  return typeof s === 'string' && (SLOT_STATUSES as readonly string[]).includes(s);
}

/** frequency: times and perWeeks integers >= 1, no upper bound */
export function isValidFrequency(f: unknown): f is Frequency {
  if (typeof f !== 'object' || f === null) return false;
  const { times, perWeeks } = f as Record<string, unknown>;
  return (
    typeof times === 'number' && Number.isInteger(times) && times >= 1 &&
    typeof perWeeks === 'number' && Number.isInteger(perWeeks) && perWeeks >= 1
  );
}

export function isNonEmptyString(s: unknown): s is string {
  return typeof s === 'string' && s.trim().length > 0;
}

export function formatFrequency(f: Frequency): string {
  return `${f.times} fois par ${f.perWeeks} semaine${f.perWeeks > 1 ? 's' : ''}`;
}
