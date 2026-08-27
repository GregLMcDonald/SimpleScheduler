// Types miroir du contrat technique (docs/CONTRACT.md)

export type Frequency = { times: number; perWeeks: number }; // "3 fois par 1 semaine"

export type PatientStatus = 'actif' | 'archive' | 'supprime';

export interface Patient {
  id: string;
  status: PatientStatus;
  firstName: string | null; // null ssi status === 'supprime' (purgé)
  lastName: string | null;
  fileNumber: string | null;
  frequency: Frequency;
  note: string;
  createdAt: string; // ISO 8601
  updatedAt: string;
  deletedAt: string | null;
  lastTreatment: string | null; // réponse seulement — date (YYYY-MM-DD) du traitement le plus récent (<= aujourd'hui)
}

export type SlotId = 'R1' | 'R2' | 'DEP';

export type SlotStatus = 'planifie' | 'donne' | 'absent' | 'annule';

export interface SlotAssignment {
  date: string; // YYYY-MM-DD (jour de semaine)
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
  weekStart: string; // un lundi (YYYY-MM-DD)
  doctor: string; // nom libre du médecin de la semaine ("" = non défini)
}

export interface Settings {
  infoBlock: string;
}

export interface AuditEntry {
  id: string;
  timestamp: string; // ISO 8601
  actor: string;
  action: string;
  entityType: 'patient' | 'slot' | 'holiday' | 'settings' | 'user';
  entityId: string;
  patientId?: string; // présent quand entityType est 'patient' ou 'slot'
  summary: string;
  detail: string | null;
}

export interface AppUser {
  email: string;
  status: string;
  createdAt: string;
  initials: string; // "" = non défini → l'UI retombe sur le courriel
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
  entries: AuditEntry[]; // ascendant (chronologique) pour la journée demandée
}
