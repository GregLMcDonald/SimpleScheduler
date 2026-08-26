import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApi } from '../api/client';
import { ErrorBox, Loading } from '../components/Feedback';
import { addDays, formatLongDate, formatTime, parseIsoDate, toIsoDate } from '../lib/dates';
import { patientFullName } from '../lib/patients';
import { actorLabel, initialsByEmail } from '../lib/users';
import type { AppUser, AuditEntry, Patient } from '../types';

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Une erreur inattendue est survenue.';
}

export function AuditPage() {
  const api = useApi();
  const [date, setDate] = useState(() => toIsoDate(new Date()));
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [users, setUsers] = useState<AppUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Patients (badge) et utilisateurs (initiales) — chargés une fois; les initiales
  // sont facultatives : en cas d'échec on retombe sur les courriels.
  useEffect(() => {
    api
      .listPatients()
      .then(setPatients)
      .catch(() => setPatients([]));
    api
      .listUsers()
      .then(setUsers)
      .catch(() => setUsers([]));
  }, [api]);

  const loadDay = useCallback(
    async (d: string) => {
      setError(null);
      setLoading(true);
      try {
        const res = await api.getAuditByDate(d);
        setEntries(res.entries);
      } catch (err) {
        setError(errMessage(err));
        setEntries([]);
      } finally {
        setLoading(false);
      }
    },
    [api],
  );

  useEffect(() => {
    void loadDay(date);
  }, [date, loadDay]);

  const today = toIsoDate(new Date());

  function shiftDay(delta: number) {
    setDate((d) => toIsoDate(addDays(parseIsoDate(d), delta)));
  }

  const patientById = useMemo(() => {
    const map = new Map<string, Patient>();
    for (const p of patients) map.set(p.id, p);
    return map;
  }, [patients]);

  const initialsMap = useMemo(() => initialsByEmail(users), [users]);

  function patientLabel(e: AuditEntry): string | null {
    if (!e.patientId) return null;
    const p = patientById.get(e.patientId);
    if (!p) return 'Patient inconnu';
    return patientFullName(p); // « Patient supprimé » si purgé
  }

  return (
    <div>
      <div className="page-header">
        <h1>Historique</h1>
      </div>

      <div className="day-nav">
        <button
          type="button"
          className="btn btn-secondary day-nav-btn"
          onClick={() => shiftDay(-1)}
          aria-label="Jour précédent"
        >
          ‹
        </button>
        <input
          type="date"
          className="day-nav-date"
          value={date}
          onChange={(e) => {
            if (e.target.value) setDate(e.target.value);
          }}
          aria-label="Date affichée"
        />
        <button
          type="button"
          className="btn btn-secondary day-nav-btn"
          onClick={() => shiftDay(1)}
          aria-label="Jour suivant"
        >
          ›
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => setDate(today)}
          disabled={date === today}
        >
          Aujourd’hui
        </button>
      </div>

      <p className="day-nav-label">{formatLongDate(date)}</p>

      {loading ? (
        <Loading label="Chargement de l’historique…" />
      ) : error ? (
        <ErrorBox message={error} onRetry={() => void loadDay(date)} />
      ) : entries.length === 0 ? (
        <p className="empty-state">Aucun événement ce jour.</p>
      ) : (
        <ol className="log-list">
          {entries.map((e) => {
            const label = patientLabel(e);
            return (
              <li key={e.id} className="log-row">
                <span className="log-time">{formatTime(e.timestamp)}</span>
                <span className="log-actor" title={e.actor}>
                  {actorLabel(initialsMap, e.actor)}
                </span>
                <span className="log-body">
                  <span className="log-summary">
                    {e.summary}
                    {label && <span className="badge badge-patient log-badge">{label}</span>}
                  </span>
                  {e.detail && <span className="log-detail">{e.detail}</span>}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
