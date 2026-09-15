import { useMemo } from 'react';
import { useAuth } from '../auth/AuthContext';
import type {
  AppUser,
  ArchiveReasonCode,
  AuditDayResponse,
  AuditEntry,
  AuditResponse,
  Frequency,
  Holiday,
  Patient,
  ScheduleResponse,
  Settings,
  SlotAssignment,
  SlotId,
  SlotStatus,
  WeekInfo,
} from '../types';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface Api {
  listPatients(): Promise<Patient[]>;
  getPatient(id: string): Promise<Patient>;
  createPatient(body: {
    firstName: string;
    lastName: string;
    fileNumber: string;
    frequency: Frequency;
    attendingPhysician?: string;
    preferences?: string;
  }): Promise<Patient>;
  updatePatient(
    id: string,
    body: Partial<{
      firstName: string;
      lastName: string;
      fileNumber: string;
      frequency: Frequency;
      attendingPhysician: string;
      preferences: string;
    }>,
  ): Promise<Patient>;
  archivePatient(
    id: string,
    body: { reasons: ArchiveReasonCode[]; otherText?: string },
  ): Promise<Patient>;
  reactivatePatient(id: string): Promise<Patient>;
  purgePatient(id: string): Promise<{ ok: true }>;
  patientHistory(id: string): Promise<SlotAssignment[]>;
  patientAudit(id: string): Promise<AuditEntry[]>;
  getSchedule(from: string, to: string): Promise<ScheduleResponse>;
  putWeek(body: { weekStart: string; doctor: string }): Promise<WeekInfo>;
  putSlot(body: {
    date: string;
    slot: SlotId;
    patientId: string;
    status?: SlotStatus;
  }): Promise<SlotAssignment>;
  clearSlot(body: { date: string; slot: SlotId }): Promise<{ ok: true }>;
  listHolidays(): Promise<Holiday[]>;
  putHoliday(body: { date: string; label: string }): Promise<Holiday>;
  deleteHoliday(body: { date: string }): Promise<{ ok: true }>;
  getSettings(): Promise<Settings>;
  putSettings(body: Partial<Settings>): Promise<Settings>;
  getAudit(
    limit?: number,
    cursor?: string | null,
    filters?: AuditFilters,
  ): Promise<AuditResponse>;
  getAuditByDate(date: string, filters?: AuditFilters): Promise<AuditDayResponse>;
  listUsers(): Promise<AppUser[]>;
  inviteUser(email: string): Promise<{ ok: true }>;
  deleteUser(email: string): Promise<{ ok: true }>;
  putUserInitials(body: { email: string; initials: string }): Promise<AppUser>;
}

export interface AuditFilters {
  entityType?: AuditEntry['entityType'];
  actor?: string;
  /** Closed date range (YYYY-MM-DD, both or neither) — paged list only. */
  from?: string;
  to?: string;
}

function filterQuery(filters?: AuditFilters): string {
  if (!filters) return '';
  const parts: string[] = [];
  if (filters.entityType) parts.push(`entityType=${encodeURIComponent(filters.entityType)}`);
  if (filters.actor) parts.push(`actor=${encodeURIComponent(filters.actor)}`);
  if (filters.from && filters.to) {
    parts.push(`from=${encodeURIComponent(filters.from)}`, `to=${encodeURIComponent(filters.to)}`);
  }
  return parts.length > 0 ? `&${parts.join('&')}` : '';
}

/** API client — attaches the identity token; signs out on 401. */
export function useApi(): Api {
  const { getIdToken, signOut } = useAuth();

  return useMemo(() => {
    async function request<T>(path: string, init?: RequestInit): Promise<T> {
      const token = await getIdToken();
      let res: Response;
      try {
        res = await fetch(`/api${path}`, {
          ...init,
          headers: {
            ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
            Authorization: `Bearer ${token}`,
            ...(init?.headers ?? {}),
          },
        });
      } catch {
        throw new ApiError(0, 'Erreur réseau. Vérifiez votre connexion.');
      }
      if (res.status === 401) {
        signOut('Votre session est expirée. Veuillez vous reconnecter.');
        throw new ApiError(401, 'Session expirée');
      }
      if (!res.ok) {
        let message = `Erreur du serveur (${res.status}).`;
        try {
          const body = (await res.json()) as { error?: string };
          if (body?.error) message = body.error;
        } catch {
          // non-JSON body — keep the generic message
        }
        throw new ApiError(res.status, message);
      }
      return (await res.json()) as T;
    }

    const json = (body: unknown): RequestInit['body'] => JSON.stringify(body);

    const api: Api = {
      listPatients: () => request('/patients'),
      getPatient: (id) => request(`/patients/${id}`),
      createPatient: (body) => request('/patients', { method: 'POST', body: json(body) }),
      updatePatient: (id, body) =>
        request(`/patients/${id}`, { method: 'PUT', body: json(body) }),
      archivePatient: (id, body) =>
        request(`/patients/${id}/archive`, { method: 'POST', body: json(body) }),
      reactivatePatient: (id) => request(`/patients/${id}/reactivate`, { method: 'POST' }),
      purgePatient: (id) => request(`/patients/${id}/purge`, { method: 'POST' }),
      patientHistory: (id) => request(`/patients/${id}/history`),
      patientAudit: (id) => request(`/patients/${id}/audit`),
      getSchedule: (from, to) => request(`/schedule?from=${from}&to=${to}`),
      putWeek: (body) => request('/weeks', { method: 'PUT', body: json(body) }),
      putSlot: (body) => request('/schedule/slot', { method: 'PUT', body: json(body) }),
      clearSlot: (body) => request('/schedule/slot', { method: 'DELETE', body: json(body) }),
      listHolidays: () => request('/holidays'),
      putHoliday: (body) => request('/holidays', { method: 'PUT', body: json(body) }),
      deleteHoliday: (body) => request('/holidays', { method: 'DELETE', body: json(body) }),
      getSettings: () => request('/settings'),
      putSettings: (body) => request('/settings', { method: 'PUT', body: json(body) }),
      getAudit: (limit = 50, cursor, filters) =>
        request(
          `/audit?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}${filterQuery(filters)}`,
        ),
      getAuditByDate: (date, filters) =>
        request(`/audit?date=${encodeURIComponent(date)}${filterQuery(filters)}`),
      listUsers: () => request('/users'),
      inviteUser: (email) => request('/users/invite', { method: 'POST', body: json({ email }) }),
      deleteUser: (email) => request('/users/delete', { method: 'POST', body: json({ email }) }),
      putUserInitials: (body) => request('/users/initials', { method: 'PUT', body: json(body) }),
    };
    return api;
  }, [getIdToken, signOut]);
}
