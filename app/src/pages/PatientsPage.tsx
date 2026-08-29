import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { ArchiveDialog } from '../components/ArchiveDialog';
import { Modal } from '../components/Modal';
import { ErrorBox, Loading } from '../components/Feedback';
import { formatDateTime, formatLongDate, parseIsoDate, toIsoDate } from '../lib/dates';
import {
  formatFrequencyRatio,
  loadPatientSort,
  PATIENT_SORT_OPTIONS,
  patientDisplayName,
  patientFullName,
  savePatientSort,
  sortPatients,
  type PatientSort,
} from '../lib/patients';
import { actorLabel, initialsByEmail } from '../lib/users';
import type {
  AppUser,
  ArchiveReasonCode,
  AuditEntry,
  Patient,
  SlotAssignment,
  SlotId,
} from '../types';

const AUDIT_ACTION_LABELS: Record<string, string> = {
  'patient.create': 'Créé',
  'patient.update': 'Modifié',
  'patient.archive': 'Archivé',
  'patient.reactivate': 'Réactivé',
  'patient.purge': 'Supprimé',
};

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Une erreur inattendue est survenue.';
}

interface FormState {
  id: string | null; // null = creation
  firstName: string;
  lastName: string;
  fileNumber: string;
  times: string;
  perWeeks: string;
  preferences: string;
  // Optional first assignment (creation only) so lastTreatment is meaningful
  // from the start; the SPA chains POST /patients + PUT /schedule/slot.
  firstDate: string; // '' = none
  firstSlot: SlotId | '';
}

const EMPTY_FORM: FormState = {
  id: null,
  firstName: '',
  lastName: '',
  fileNumber: '',
  times: '3',
  perWeeks: '1',
  preferences: '',
  firstDate: '',
  firstSlot: '',
};

const SLOT_CHOICES: readonly [SlotId, string][] = [
  ['R1', 'Régulier 1'],
  ['R2', 'Régulier 2'],
  ['DEP', 'Dépannage'],
];

function isWeekdayIso(iso: string): boolean {
  const day = parseIsoDate(iso).getDay();
  return day >= 1 && day <= 5;
}

type HistoryItem =
  | { kind: 'audit'; sortKey: string; entry: AuditEntry }
  | { kind: 'slot'; sortKey: string; assignment: SlotAssignment };

export function PatientsPage() {
  const api = useApi();
  const { sub } = useAuth();
  const [patients, setPatients] = useState<Patient[]>([]);
  const [users, setUsers] = useState<AppUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [sort, setSort] = useState<PatientSort>(() => loadPatientSort(sub));

  function changeSort(mode: PatientSort) {
    setSort(mode);
    savePatientSort(sub, mode);
  }
  const [form, setForm] = useState<FormState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [historyFor, setHistoryFor] = useState<Patient | null>(null);
  const [historyItems, setHistoryItems] = useState<HistoryItem[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [purgeFor, setPurgeFor] = useState<Patient | null>(null);
  const [purgeText, setPurgeText] = useState('');
  const [archiveFor, setArchiveFor] = useState<Patient | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setPatients(await api.listPatients());
    } catch (err) {
      setError(errMessage(err));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  // User initials for actor display — failure tolerated (falls back to email).
  useEffect(() => {
    api
      .listUsers()
      .then(setUsers)
      .catch(() => setUsers([]));
  }, [api]);

  const initialsMap = useMemo(() => initialsByEmail(users), [users]);

  // Close the "⋯" menu when clicking elsewhere
  useEffect(() => {
    if (!menuFor) return;
    const onDocPointerDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && t.closest('.row-menu-anchor')) return;
      setMenuFor(null);
    };
    document.addEventListener('pointerdown', onDocPointerDown);
    return () => document.removeEventListener('pointerdown', onDocPointerDown);
  }, [menuFor]);

  const visible = useMemo(() => {
    const filtered = patients.filter((p) =>
      showArchived ? p.status === 'actif' || p.status === 'archive' : p.status === 'actif',
    );
    return sortPatients(filtered, sort);
  }, [patients, showArchived, sort]);

  async function mutate(fn: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setActionError(null);
    try {
      await fn();
      await load();
      return true;
    } catch (err) {
      setActionError(errMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  function openEdit(p: Patient) {
    setFormError(null);
    setForm({
      id: p.id,
      firstName: p.firstName ?? '',
      lastName: p.lastName ?? '',
      fileNumber: p.fileNumber ?? '',
      times: String(p.frequency.times),
      perWeeks: String(p.frequency.perWeeks),
      preferences: p.preferences ?? '',
      firstDate: '',
      firstSlot: '',
    });
  }

  async function submitForm(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    const times = Number(form.times);
    const perWeeks = Number(form.perWeeks);
    if (!Number.isInteger(times) || times < 1) {
      setFormError('La fréquence doit être d’au moins 1 fois.');
      return;
    }
    if (!Number.isInteger(perWeeks) || perWeeks < 1) {
      setFormError('Le nombre de semaines doit être d’au moins 1.');
      return;
    }
    const isCreation = !form.id;
    const wantsFirstSlot = isCreation && (form.firstDate !== '' || form.firstSlot !== '');
    if (wantsFirstSlot) {
      if (form.firstDate === '' || form.firstSlot === '') {
        setFormError('Premier traitement : indiquez la date ET la case.');
        return;
      }
      if (!isWeekdayIso(form.firstDate)) {
        setFormError('Premier traitement : la date doit être un jour de semaine (lundi à vendredi).');
        return;
      }
    }
    setFormError(null);
    setBusy(true);
    try {
      const body = {
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim(),
        fileNumber: form.fileNumber.trim(),
        frequency: { times, perWeeks },
        preferences: form.preferences.trim(),
      };
      if (form.id) {
        await api.updatePatient(form.id, body);
      } else {
        const created = await api.createPatient(body);
        if (wantsFirstSlot && form.firstSlot !== '') {
          // Past or today → 'donne' so lastTreatment reflects it immediately.
          const status = form.firstDate <= toIsoDate(new Date()) ? 'donne' : 'planifie';
          try {
            await api.putSlot({
              date: form.firstDate,
              slot: form.firstSlot,
              patientId: created.id,
              status,
            });
          } catch (err) {
            // The patient IS created — report the failed assignment, don't undo.
            setActionError(`Patient créé, mais l’attribution du premier traitement a échoué : ${errMessage(err)}`);
          }
        }
      }
      setForm(null);
      await load();
    } catch (err) {
      setFormError(errMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function confirmArchive(body: { reasons: ArchiveReasonCode[]; otherText?: string }) {
    if (!archiveFor) return;
    setArchiving(true);
    setArchiveError(null);
    try {
      await api.archivePatient(archiveFor.id, body);
      setArchiveFor(null);
      await load();
    } catch (err) {
      setArchiveError(errMessage(err));
    } finally {
      setArchiving(false);
    }
  }

  function openHistory(p: Patient) {
    setHistoryFor(p);
    setHistoryItems(null);
    setHistoryError(null);
    Promise.all([api.patientAudit(p.id), api.patientHistory(p.id)])
      .then(([audit, assignments]) => {
        const items: HistoryItem[] = [
          ...audit.map((entry) => ({
            kind: 'audit' as const,
            sortKey: entry.timestamp,
            entry,
          })),
          ...assignments.map((assignment) => ({
            kind: 'slot' as const,
            sortKey: `${assignment.date}T12:00:00`,
            assignment,
          })),
        ].sort((a, b) => b.sortKey.localeCompare(a.sortKey));
        setHistoryItems(items);
      })
      .catch((err) => setHistoryError(errMessage(err)));
  }

  async function confirmPurge() {
    if (!purgeFor || purgeText !== 'SUPPRIMER') return;
    const ok = await mutate(() => api.purgePatient(purgeFor.id));
    if (ok) {
      setPurgeFor(null);
      setPurgeText('');
    }
  }

  return (
    <div>
      {/* Title row with the add button; the archived toggle sits on its own line */}
      <div className="patients-header">
        <div className="patients-header-top">
          <h1>Patients</h1>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setFormError(null);
              setForm({ ...EMPTY_FORM });
            }}
          >
            + Ajouter un patient
          </button>
        </div>
        <div className="patients-header-controls">
          <div className="seg-control" role="group" aria-label="Tri des patients">
            {PATIENT_SORT_OPTIONS.map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                className={`seg-option${sort === mode ? ' seg-active' : ''}`}
                aria-pressed={sort === mode}
                onClick={() => changeSort(mode)}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="toggle">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
            />
            Afficher les archivés
          </label>
        </div>
      </div>

      {actionError && <ErrorBox message={actionError} />}

      {loading ? (
        <Loading label="Chargement des patients…" />
      ) : error ? (
        <ErrorBox message={error} onRetry={() => { setLoading(true); void load(); }} />
      ) : visible.length === 0 ? (
        <p className="empty-state">
          {showArchived
            ? 'Aucun patient actif ou archivé au registre.'
            : 'Aucun patient actif au registre. Utilisez « Ajouter un patient » pour commencer.'}
        </p>
      ) : (
        <div className="table-wrap table-wrap-menu">
          <table className="data-table patients-table">
            <thead>
              <tr>
                <th>Nom</th>
                <th>Dossier</th>
                <th>Fréq.</th>
                <th className="actions-col">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((p) => (
                <tr key={p.id} className={p.status === 'archive' ? 'row-archived' : undefined}>
                  <td className="name-cell">
                    {patientDisplayName(p, sort)}
                    {p.status === 'archive' && (
                      <span className="badge badge-archived">Archivé</span>
                    )}
                    {p.status === 'archive' && p.archiveReason && (
                      <div className="archive-reason-note">{p.archiveReason}</div>
                    )}
                  </td>
                  <td>{p.fileNumber}</td>
                  <td>{formatFrequencyRatio(p.frequency)}</td>
                  <td className="actions-cell">
                    <div className="row-menu-anchor">
                      <button
                        type="button"
                        className="row-menu-btn"
                        aria-label={`Actions pour ${patientFullName(p)}`}
                        aria-haspopup="menu"
                        aria-expanded={menuFor === p.id}
                        title="Actions"
                        disabled={busy}
                        onClick={() => setMenuFor((m) => (m === p.id ? null : p.id))}
                      >
                        ⋯
                      </button>
                      {menuFor === p.id && (
                        <div className="row-menu" role="menu">
                          <button
                            type="button"
                            className="row-menu-item"
                            role="menuitem"
                            onClick={() => {
                              setMenuFor(null);
                              openEdit(p);
                            }}
                          >
                            Modifier
                          </button>
                          {p.status === 'actif' ? (
                            <button
                              type="button"
                              className="row-menu-item"
                              role="menuitem"
                              onClick={() => {
                                setMenuFor(null);
                                setArchiveError(null);
                                setArchiveFor(p);
                              }}
                            >
                              Archiver
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="row-menu-item"
                              role="menuitem"
                              onClick={() => {
                                setMenuFor(null);
                                void mutate(() => api.reactivatePatient(p.id));
                              }}
                            >
                              Réactiver
                            </button>
                          )}
                          <button
                            type="button"
                            className="row-menu-item"
                            role="menuitem"
                            onClick={() => {
                              setMenuFor(null);
                              openHistory(p);
                            }}
                          >
                            Historique
                          </button>
                          {p.status === 'archive' && (
                            <button
                              type="button"
                              className="row-menu-item row-menu-danger"
                              role="menuitem"
                              onClick={() => {
                                setMenuFor(null);
                                setPurgeText('');
                                setPurgeFor(p);
                              }}
                            >
                              Supprimer définitivement
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {form && (
        <Modal
          title={form.id ? 'Modifier le patient' : 'Ajouter un patient'}
          onClose={() => setForm(null)}
          width={520}
        >
          <form onSubmit={submitForm}>
            {formError && <ErrorBox message={formError} />}
            <div className="field-row">
              <label className="field">
                <span>Prénom</span>
                <input
                  type="text"
                  value={form.firstName}
                  onChange={(e) => setForm({ ...form, firstName: e.target.value })}
                  required
                  autoFocus
                />
              </label>
              <label className="field">
                <span>Nom</span>
                <input
                  type="text"
                  value={form.lastName}
                  onChange={(e) => setForm({ ...form, lastName: e.target.value })}
                  required
                />
              </label>
            </div>
            <label className="field">
              <span>N° dossier</span>
              <input
                type="text"
                value={form.fileNumber}
                onChange={(e) => setForm({ ...form, fileNumber: e.target.value })}
                required
              />
            </label>
            <div className="field">
              <span>Fréquence</span>
              <div className="frequency-inputs">
                <input
                  type="number"
                  min={1}
                  value={form.times}
                  onChange={(e) => setForm({ ...form, times: e.target.value })}
                  aria-label="Nombre de fois"
                  required
                />
                <span>fois par</span>
                <input
                  type="number"
                  min={1}
                  value={form.perWeeks}
                  onChange={(e) => setForm({ ...form, perWeeks: e.target.value })}
                  aria-label="Nombre de semaines"
                  required
                />
                <span>semaine(s)</span>
              </div>
            </div>
            <label className="field">
              <span>Préférences (facultatif)</span>
              <textarea
                value={form.preferences}
                onChange={(e) => setForm({ ...form, preferences: e.target.value })}
                maxLength={500}
                rows={2}
                placeholder="Préférences d’horaire — visibles dans la palette"
              />
            </label>
            {!form.id && (
              <fieldset className="first-slot">
                <legend>Premier traitement (facultatif)</legend>
                <div className="field-row">
                  <label className="field">
                    <span>Date</span>
                    <input
                      type="date"
                      value={form.firstDate}
                      onChange={(e) => setForm({ ...form, firstDate: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span>Case</span>
                    <select
                      value={form.firstSlot}
                      onChange={(e) => setForm({ ...form, firstSlot: e.target.value as SlotId | '' })}
                    >
                      <option value="">—</option>
                      {SLOT_CHOICES.map(([id, label]) => (
                        <option key={id} value={id}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <p className="section-hint">
                  Une date passée est enregistrée comme traitement donné (Tx Dern.), une date
                  future comme traitement planifié.
                </p>
              </fieldset>
            )}
            <div className="modal-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setForm(null)}>
                Annuler
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? 'Enregistrement…' : 'Enregistrer'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {historyFor && (
        <Modal
          title={`Historique — ${patientFullName(historyFor)}`}
          onClose={() => setHistoryFor(null)}
          width={560}
        >
          {historyError ? (
            <ErrorBox message={historyError} />
          ) : historyItems === null ? (
            <Loading label="Chargement de l’historique…" />
          ) : historyItems.length === 0 ? (
            <p className="empty-state">Aucune activité pour ce patient.</p>
          ) : (
            <ul className="history-list">
              {historyItems.map((item, i) =>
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
          )}
          <p className="history-more">
            <Link to={`/historique?patient=${historyFor.id}`} onClick={() => setHistoryFor(null)}>
              Voir dans l’historique
            </Link>
          </p>
        </Modal>
      )}

      {purgeFor && (
        <Modal
          title="Supprimer définitivement"
          onClose={() => setPurgeFor(null)}
          width={520}
        >
          <p>
            Vous êtes sur le point de supprimer définitivement{' '}
            <strong>{patientFullName(purgeFor)}</strong> (dossier {purgeFor.fileNumber}).
          </p>
          <p>
            Cette action est <strong>définitive et irréversible</strong> : le nom, le prénom, le
            numéro de dossier et toutes les notes seront effacés de façon permanente. L’historique
            des modifications de la fiche sera supprimé; seul l’historique des traitements est
            conservé, anonymisé.
          </p>
          <label className="field">
            <span>
              Pour confirmer, tapez <strong>SUPPRIMER</strong>
            </span>
            <input
              type="text"
              value={purgeText}
              onChange={(e) => setPurgeText(e.target.value)}
              autoFocus
            />
          </label>
          <div className="modal-actions">
            <button type="button" className="btn btn-secondary" onClick={() => setPurgeFor(null)}>
              Annuler
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={purgeText !== 'SUPPRIMER' || busy}
              onClick={() => void confirmPurge()}
            >
              {busy ? 'Suppression…' : 'Supprimer définitivement'}
            </button>
          </div>
        </Modal>
      )}

      {archiveFor && (
        <ArchiveDialog
          patientName={patientFullName(archiveFor)}
          busy={archiving}
          error={archiveError}
          onConfirm={(body) => void confirmArchive(body)}
          onCancel={() => {
            setArchiveFor(null);
            setArchiveError(null);
          }}
        />
      )}
    </div>
  );
}
