import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useApi } from '../api/client';
import { ErrorBox, Loading } from '../components/Feedback';
import {
  addDays,
  formatDateTime,
  formatLongDate,
  formatTime,
  parseIsoDate,
  toIsoDate,
} from '../lib/dates';
import { patientFullName } from '../lib/patients';
import { actorLabel, initialsByEmail } from '../lib/users';
import type { AppUser, AuditEntry, Patient, SlotAssignment } from '../types';

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Une erreur inattendue est survenue.';
}

type EntityTypeFilter = AuditEntry['entityType'] | '';

const TYPE_OPTIONS: readonly [AuditEntry['entityType'], string][] = [
  ['patient', 'Patients'],
  ['slot', 'Horaire'],
  ['holiday', 'Congés'],
  ['week', 'Semaines'],
  ['settings', 'Réglages'],
  ['user', 'Utilisateurs'],
];

const PAGE_SIZE = 50;

// Patient view: fiche changes and slot assignments, merged chronologically.
type PatientItem =
  | { kind: 'audit'; sortKey: string; entry: AuditEntry }
  | { kind: 'slot'; sortKey: string; assignment: SlotAssignment };

const AUDIT_ACTION_LABELS: Record<string, string> = {
  'patient.create': 'Créé',
  'patient.update': 'Modifié',
  'patient.archive': 'Archivé',
  'patient.reactivate': 'Réactivé',
  'patient.purge': 'Supprimé',
};

const collator = new Intl.Collator('fr-CA', { sensitivity: 'base' });

export function AuditPage() {
  const api = useApi();
  const [searchParams, setSearchParams] = useSearchParams();

  // Filters — the patient filter is deep-linkable (?patient=<uuid>, not PII).
  const patientFilter = searchParams.get('patient') ?? '';
  const [actorFilter, setActorFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState<EntityTypeFilter>('');
  const [viewMode, setViewMode] = useState<'day' | 'all'>('day');

  const [date, setDate] = useState(() => toIsoDate(new Date()));
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [patientItems, setPatientItems] = useState<PatientItem[] | null>(null);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [users, setUsers] = useState<AppUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function setPatientFilter(id: string) {
    setSearchParams(id ? { patient: id } : {}, { replace: true });
  }

  // Patients (badge + filter options) and users (initials + filter options) —
  // loaded once; initials are optional: on failure we fall back to emails.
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

  const filters = useMemo(
    () => ({
      ...(typeFilter ? { entityType: typeFilter } : {}),
      ...(actorFilter ? { actor: actorFilter } : {}),
    }),
    [typeFilter, actorFilter],
  );

  const loadDay = useCallback(
    async (d: string) => {
      setError(null);
      setLoading(true);
      try {
        const res = await api.getAuditByDate(d, filters);
        setEntries(res.entries);
      } catch (err) {
        setError(errMessage(err));
        setEntries([]);
      } finally {
        setLoading(false);
      }
    },
    [api, filters],
  );

  // Dateless paged list (newest first). A filtered page may come back short or
  // even empty with a cursor — keep paging until entries arrive or cursor is null.
  const loadFirstPage = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      const res = await api.getAudit(PAGE_SIZE, null, filters);
      setEntries(res.entries);
      setCursor(res.cursor);
    } catch (err) {
      setError(errMessage(err));
      setEntries([]);
      setCursor(null);
    } finally {
      setLoading(false);
    }
  }, [api, filters]);

  async function loadMore() {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const res = await api.getAudit(PAGE_SIZE, cursor, filters);
      setEntries((prev) => [...prev, ...res.entries]);
      setCursor(res.cursor);
    } catch (err) {
      setError(errMessage(err));
    } finally {
      setLoadingMore(false);
    }
  }

  // All-time view for one patient: fiche history + assignments, merged.
  const loadPatient = useCallback(
    async (id: string) => {
      setError(null);
      setLoading(true);
      setPatientItems(null);
      try {
        const [audit, assignments] = await Promise.all([
          api.patientAudit(id),
          api.patientHistory(id),
        ]);
        const items: PatientItem[] = [
          ...audit.map((entry) => ({ kind: 'audit' as const, sortKey: entry.timestamp, entry })),
          ...assignments.map((assignment) => ({
            kind: 'slot' as const,
            sortKey: `${assignment.date}T12:00:00`,
            assignment,
          })),
        ].sort((a, b) => b.sortKey.localeCompare(a.sortKey));
        setPatientItems(items);
      } catch (err) {
        setError(errMessage(err));
      } finally {
        setLoading(false);
      }
    },
    [api],
  );

  useEffect(() => {
    if (patientFilter) {
      void loadPatient(patientFilter);
    } else if (viewMode === 'day') {
      void loadDay(date);
    } else {
      void loadFirstPage();
    }
  }, [patientFilter, viewMode, date, loadDay, loadFirstPage, loadPatient]);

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

  // Filter options: patients in "Prénom Nom" fr-CA alphabetical order,
  // purged ones labeled with their deletion date.
  const patientOptions = useMemo(
    () =>
      [...patients].sort((a, b) =>
        collator.compare(patientFullName(a), patientFullName(b)),
      ),
    [patients],
  );

  const userOptions = useMemo(
    () =>
      [...users].sort((a, b) => collator.compare(a.email, b.email)),
    [users],
  );

  function patientLabel(e: AuditEntry): string | null {
    if (!e.patientId) return null;
    const p = patientById.get(e.patientId);
    if (!p) return 'Patient inconnu';
    return patientFullName(p); // "Patient supprimé (le <date>)" when purged
  }

  // Patient-view items filtered by the secondary filters (client-side: the two
  // per-patient endpoints have no server filters, and the volume is small).
  const visiblePatientItems = useMemo(() => {
    if (!patientItems) return null;
    return patientItems.filter((item) => {
      if (item.kind === 'slot') {
        return (typeFilter === '' || typeFilter === 'slot') && actorFilter === '';
      }
      if (typeFilter && item.entry.entityType !== typeFilter) return false;
      if (actorFilter && item.entry.actor !== actorFilter) return false;
      return true;
    });
  }, [patientItems, typeFilter, actorFilter]);

  const filteredPatient = patientFilter ? patientById.get(patientFilter) : undefined;

  const entryList = (
    <ol className="log-list">
      {entries.map((e) => {
        const label = patientLabel(e);
        return (
          <li key={e.id} className="log-row">
            <span className="log-time">
              {viewMode === 'day' ? formatTime(e.timestamp) : formatDateTime(e.timestamp)}
            </span>
            <span className="log-actor" title={e.actor}>
              {actorLabel(initialsMap, e.actor)}
            </span>
            <span className="log-body">
              <span className="log-summary">
                {e.summary}
                {label && (
                  <button
                    type="button"
                    className="badge badge-patient log-badge log-badge-btn"
                    title="Filtrer sur ce patient"
                    onClick={() => setPatientFilter(e.patientId!)}
                  >
                    {label}
                  </button>
                )}
              </span>
              {e.detail && <span className="log-detail">{e.detail}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );

  return (
    <div>
      <div className="page-header">
        <h1>Historique</h1>
      </div>

      <div className="audit-filters">
        <label className="field">
          <span>Patient</span>
          <select
            value={patientFilter}
            onChange={(e) => setPatientFilter(e.target.value)}
            aria-label="Filtrer par patient"
          >
            <option value="">Tous les patients</option>
            {patientOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {patientFullName(p)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Utilisateur</span>
          <select
            value={actorFilter}
            onChange={(e) => setActorFilter(e.target.value)}
            aria-label="Filtrer par utilisateur"
          >
            <option value="">Tous les utilisateurs</option>
            {userOptions.map((u) => (
              <option key={`${u.email}-${u.deletedAt ?? 'actif'}`} value={u.email}>
                {u.initials ? `${u.initials} — ${u.email}` : u.email}
                {u.deleted ? ' (supprimé)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Type</span>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as EntityTypeFilter)}
            aria-label="Filtrer par type d’événement"
          >
            <option value="">Tous les types</option>
            {TYPE_OPTIONS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {!patientFilter && (
        <div className="day-nav">
          <div className="seg-control" role="group" aria-label="Période affichée">
            <button
              type="button"
              className={`seg-option${viewMode === 'day' ? ' seg-active' : ''}`}
              aria-pressed={viewMode === 'day'}
              onClick={() => setViewMode('day')}
            >
              Par jour
            </button>
            <button
              type="button"
              className={`seg-option${viewMode === 'all' ? ' seg-active' : ''}`}
              aria-pressed={viewMode === 'all'}
              onClick={() => setViewMode('all')}
            >
              Récents
            </button>
          </div>
          {viewMode === 'day' && (
            <>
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
            </>
          )}
        </div>
      )}

      {!patientFilter && viewMode === 'day' && (
        <p className="day-nav-label">{formatLongDate(date)}</p>
      )}
      {patientFilter && (
        <p className="day-nav-label">
          {filteredPatient ? patientFullName(filteredPatient) : 'Patient'} — historique complet
        </p>
      )}

      {loading ? (
        <Loading label="Chargement de l’historique…" />
      ) : error ? (
        <ErrorBox
          message={error}
          onRetry={() => {
            if (patientFilter) void loadPatient(patientFilter);
            else if (viewMode === 'day') void loadDay(date);
            else void loadFirstPage();
          }}
        />
      ) : patientFilter ? (
        visiblePatientItems === null || visiblePatientItems.length === 0 ? (
          <p className="empty-state">Aucun événement.</p>
        ) : (
          <ul className="history-list history-page-list">
            {visiblePatientItems.map((item, i) =>
              item.kind === 'slot' ? (
                <li
                  key={`s-${item.assignment.date}-${item.assignment.slot}-${i}`}
                  className="history-item"
                >
                  <span className="history-chip chip-slot">Horaire</span>
                  <div className="history-body">
                    <div className="history-main">
                      Attribué au {formatLongDate(item.assignment.date)}
                    </div>
                  </div>
                </li>
              ) : (
                <li key={`a-${item.entry.id}`} className="history-item">
                  <span className="history-chip chip-audit">Fiche</span>
                  <div className="history-body">
                    <div className="history-main">
                      {AUDIT_ACTION_LABELS[item.entry.action] ?? item.entry.summary}
                    </div>
                    {item.entry.detail && (
                      <div className="history-detail">{item.entry.detail}</div>
                    )}
                    <div className="history-meta">
                      {actorLabel(initialsMap, item.entry.actor)} ·{' '}
                      {formatDateTime(item.entry.timestamp)}
                    </div>
                  </div>
                </li>
              ),
            )}
          </ul>
        )
      ) : entries.length === 0 && (viewMode === 'day' || !cursor) ? (
        <p className="empty-state">
          {viewMode === 'day' ? 'Aucun événement ce jour.' : 'Aucun événement.'}
        </p>
      ) : (
        <>
          {entryList}
          {viewMode === 'all' && cursor && (
            <div className="load-more">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={loadingMore}
                onClick={() => void loadMore()}
              >
                {loadingMore ? 'Chargement…' : 'Charger plus'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
