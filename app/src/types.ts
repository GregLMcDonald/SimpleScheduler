// Types mirroring the technical contract (docs/CONTRACT.md)

export type Frequency = { times: number; perWeeks: number }; // "3 fois par 1 semaine"

export type PatientStatus = 'actif' | 'archive' | 'supprime';

export type ArchiveReasonCode = 'abandon_tx' | 'cessation_md' | 'autre';

export interface Patient {
  id: string;
  status: PatientStatus;
  firstName: string | null; // null iff status === 'supprime' (purged)
  lastName: string | null;
  fileNumber: string | null;
  attendingPhysician: string | null; // "Médecin traitant"; "" = unset, null iff purged
  preferences: string | null; // free-text scheduling preferences; "" = unset, null iff purged
  archiveReason: string | null; // French motif rendering; non-null only while archived
  frequency: Frequency;
  note: string;
  createdAt: string; // ISO 8601
  updatedAt: string;
  deletedAt: string | null;
  lastTreatment: string | null; // response-only — date (YYYY-MM-DD) of the most recent treatment (<= today)
  nextTreatment: string | null; // response-only — date of the next scheduled assignment (> today)
}

export type SlotId = 'R1' | 'R2' | 'DEP';

export type SlotStatus = 'planifie' | 'donne' | 'absent' | 'annule';

export interface SlotAssignment {
  date: string; // YYYY-MM-DD (weekday)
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
  weekStart: string; // a Monday (YYYY-MM-DD)
  doctor: string; // free-text name of the week's physician ("" = unset)
}

export interface Settings {
  infoBlock: string;
  doctors: string[]; // "Médecin de la semaine" select options, in display order
}

export interface AuditEntry {
  id: string;
  timestamp: string; // ISO 8601
  actor: string;
  action: string;
  entityType: 'patient' | 'slot' | 'holiday' | 'week' | 'settings' | 'user';
  entityId: string;
  patientId?: string; // present when entityType is 'patient' or 'slot'
  summary: string;
  detail: string | null;
}

export interface AppUser {
  email: string;
  status: string;
  createdAt: string;
  initials: string; // "" = unset → the UI falls back to the email
  deleted?: true; // soft-deleted users (tombstones) only
  deletedAt?: string;
}

export interface ScheduleResponse {
  slots: SlotAssignment[];
  holidays: Holiday[];
  weeks: WeekInfo[];
}

export interface AuditResponse {
  entries: AuditEntry[];
  cursor: string | null;
}

export interface AuditDayResponse {
  entries: AuditEntry[]; // ascending (chronological) for the requested day
}
