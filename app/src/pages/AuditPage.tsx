import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useApi, type AuditFilters } from '../api/client';
import { ErrorBox, Loading } from '../components/Feedback';
import { addDays, formatDateTime, formatShortDate, toIsoDate } from '../lib/dates';
import { patientFullName } from '../lib/patients';
import { actorLabel, initialsByEmail } from '../lib/users';
import type { AppUser, AuditEntry, Patient } from '../types';

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Une erreur inattendue est survenue.';
}

type EntityType = AuditEntry['entityType'];
type EntityTypeFilter = EntityType | '';

const TYPE_OPTIONS: readonly [EntityType, string][] = [
  ['patient', 'Patients'],
  ['slot', 'Horaire'],
  ['holiday', 'Congés'],
  ['week', 'Semaines'],
  ['settings', 'Réglages'],
  ['user', 'Utilisateurs'],
];

// Only these event types carry a patient — the Patient filter is disabled otherwise.
const PATIENT_TYPES: readonly EntityTypeFilter[] = ['', 'patient', 'slot'];

const PAGE_SIZE = 50;

// Period presets: last N days (today included) or everything.
type Preset = '7' | '30' | 'all';
const PRESETS: readonly [Preset, string][] = [
  ['7', '7 derniers jours'],
  ['30', '30 derniers jours'],
  ['all', 'Tout'],
];

interface Period {
  from: string; // '' = unbounded
  to: string;
}

function presetPeriod(preset: Preset): Period {
  const today = new Date();
  if (preset === 'all') return { from: '', to: '' };
  return { from: toIsoDate(addDays(today, -(Number(preset) - 1))), to: toIsoDate(today) };
}

const collator = new Intl.Collator('fr-CA', { sensitivity: 'base' });

export function AuditPage() {
  const api = useApi();
  const [searchParams, setSearchParams] = useSearchParams();

  // Filters — the patient filter is deep-linkable (?patient=<uuid>, not PII).
  const patientFilter = searchParams.get('patient') ?? '';
  const [typeFilter, setTypeFilter] = useState<EntityTypeFilter>('');
  const [actorFilter, setActorFilter] = useState('');
  const [preset, setPreset] = useState<Preset | null>('7');
  const [period, setPeriod] = useState<Period>(() => presetPeriod('7'));

  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [patientEntries, setPatientEntries] = useState<AuditEntry[] | null>(null);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [users, setUsers] = useState<AppUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function setPatientFilter(id: string) {
    setSearchParams(id ? { patient: id } : {}, { replace: true });
  }

  const patientAllowed = PATIENT_TYPES.includes(typeFilter);

  function changeType(t: EntityTypeFilter) {
    setTypeFilter(t);
    // A type without patients makes the patient filter meaningless — clear it.
    if (!PATIENT_TYPES.includes(t) && patientFilter) setPatientFilter('');
  }

  function choosePreset(p: Preset) {
    setPreset(p);
    setPeriod(presetPeriod(p));
  }

  function changePeriod(next: Period) {
    setPreset(null);
    setPeriod(next);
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

  // Only a complete range is sent; a half-typed one shows everything meanwhile.
  const rangeComplete = period.from !== '' && period.to !== '' && period.from <= period.to;

  const filters = useMemo<AuditFilters>(
    () => ({
      ...(typeFilter ? { entityType: typeFilter } : {}),
      ...(actorFilter ? { actor: actorFilter } : {}),
      ...(rangeComplete ? { from: period.from, to: period.to } : {}),
    }),
    [typeFilter, actorFilter, rangeComplete, period.from, period.to],
  );

  // Global list: cursor-paged, newest first. A filtered page may come back short
  // or even empty with a cursor — the user keeps paging with "Charger plus".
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

  // One patient: their whole audit partition (fiche + slot events), filtered client-side.
  const loadPatient = useCallback(
    async (id: string) => {
      setError(null);
      setLoading(true);
      setPatientEntries(null);
      try {
        setPatientEntries(await api.patientAudit(id));
      } catch (err) {
        setError(errMessage(err));
      } finally {
        setLoading(false);
      }
    },
    [api],
  );

  useEffect(() => {
    if (patientFilter) void loadPatient(patientFilter);
    else void loadFirstPage();
  }, [patientFilter, loadFirstPage, loadPatient]);

  const patientById = useMemo(() => {
    const map = new Map<string, Patient>();
    for (const p of patients) map.set(p.id, p);
    return map;
  }, [patients]);

  const initialsMap = useMemo(() => initialsByEmail(users), [users]);

  const patientOptions = useMemo(
    () => [...patients].sort((a, b) => collator.compare(patientFullName(a), patientFullName(b))),
    [patients],
  );

  const userOptions = useMemo(
    () => [...users].sort((a, b) => collator.compare(a.email, b.email)),
    [users],
  );

  function patientLabel(e: AuditEntry): string | null {
    if (!e.patientId) return null;
    const p = patientById.get(e.patientId);
    if (!p) return 'Patient inconnu';
    return patientFullName(p); // "Patient supprimé (le <date>)" when purged
  }

  const visible = useMemo<AuditEntry[]>(() => {
    if (!patientFilter) return entries;
    if (!patientEntries) return [];
    return patientEntries.filter((e) => {
      if (typeFilter && e.entityType !== typeFilter) return false;
      if (actorFilter && e.actor !== actorFilter) return false;
      if (rangeComplete) {
        const day = toIsoDate(new Date(e.timestamp)); // local calendar day
        if (day < period.from || day > period.to) return false;
      }
      return true;
    });
  }, [patientFilter, entries, patientEntries, typeFilter, actorFilter, rangeComplete, period]);

  const filteredPatient = patientFilter ? patientById.get(patientFilter) : undefined;

  const periodLabel = rangeComplete
    ? `Du ${formatShortDate(period.from)} au ${formatShortDate(period.to)}`
    : 'Tous les événements';

  return (
    <div>
      <div className="page-header">
        <h1>Historique</h1>
      </div>

      <div className="audit-filters">
        <label className="field">
          <span>Type</span>
          <select
            value={typeFilter}
            onChange={(e) => changeType(e.target.value as EntityTypeFilter)}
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
        <label className="field">
          <span>Patient</span>
          <select
            value={patientFilter}
            onChange={(e) => setPatientFilter(e.target.value)}
            aria-label="Filtrer par patient"
            disabled={!patientAllowed}
            title={patientAllowed ? undefined : 'Ce type d’événement ne concerne pas un patient'}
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
      </div>

      <div className="day-nav period-nav">
        <div className="seg-control" role="group" aria-label="Période affichée">
          {PRESETS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={`seg-option${preset === value ? ' seg-active' : ''}`}
              aria-pressed={preset === value}
              onClick={() => choosePreset(value)}
            >
              {label}
            </button>
          ))}
        </div>
        <label className="period-field">
          <span>Du</span>
          <input
            type="date"
            className="day-nav-date"
            value={period.from}
            max={period.to || undefined}
            onChange={(e) => changePeriod({ ...period, from: e.target.value })}
            aria-label="Début de la période"
          />
        </label>
        <label className="period-field">
          <span>au</span>
          <input
            type="date"
            className="day-nav-date"
            value={period.to}
            min={period.from || undefined}
            onChange={(e) => changePeriod({ ...period, to: e.target.value })}
            aria-label="Fin de la période"
          />
        </label>
      </div>

      <p className="day-nav-label">
        {filteredPatient ? `${patientFullName(filteredPatient)} — ` : ''}
        {periodLabel}
      </p>

      {loading ? (
        <Loading label="Chargement de l’historique…" />
      ) : error ? (
        <ErrorBox
          message={error}
          onRetry={() => {
            if (patientFilter) void loadPatient(patientFilter);
            else void loadFirstPage();
          }}
        />
      ) : visible.length === 0 && (patientFilter || !cursor) ? (
        <p className="empty-state">Aucun événement pour cette période.</p>
      ) : (
        <>
          <ol className="log-list">
            {visible.map((e) => {
              const label = patientLabel(e);
              return (
                <li key={e.id} className="log-row">
                  <span className="log-time">{formatDateTime(e.timestamp)}</span>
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
          {!patientFilter && cursor && (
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
