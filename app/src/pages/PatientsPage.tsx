import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useApi } from '../api/client';
import { Modal } from '../components/Modal';
import { ErrorBox, Loading } from '../components/Feedback';
import { formatShortDate } from '../lib/dates';
import { formatFrequency, patientFullName, sortPatientsByName } from '../lib/patients';
import type { Patient, SlotAssignment, SlotStatus } from '../types';

const SLOT_LABELS: Record<string, string> = {
  R1: 'Régulier 1',
  R2: 'Régulier 2',
  DEP: 'Dépannage',
};

const STATUS_LABELS: Record<SlotStatus, string> = {
  planifie: 'Planifié',
  donne: 'Donné',
  absent: 'Absent',
  annule: 'Annulé',
};

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Une erreur inattendue est survenue.';
}

interface FormState {
  id: string | null; // null = création
  firstName: string;
  lastName: string;
  fileNumber: string;
  times: string;
  perWeeks: string;
  note: string;
}

const EMPTY_FORM: FormState = {
  id: null,
  firstName: '',
  lastName: '',
  fileNumber: '',
  times: '3',
  perWeeks: '1',
  note: '',
};

export function PatientsPage() {
  const api = useApi();
  const [patients, setPatients] = useState<Patient[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [form, setForm] = useState<FormState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [historyFor, setHistoryFor] = useState<Patient | null>(null);
  const [history, setHistory] = useState<SlotAssignment[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [purgeFor, setPurgeFor] = useState<Patient | null>(null);
  const [purgeText, setPurgeText] = useState('');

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

  const visible = useMemo(() => {
    const filtered = patients.filter((p) =>
      showArchived ? p.status === 'actif' || p.status === 'archive' : p.status === 'actif',
    );
    return sortPatientsByName(filtered);
  }, [patients, showArchived]);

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
      note: p.note,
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
    if (!Number.isInteger(perWeeks) || perWeeks < 1 || perWeeks > 8) {
      setFormError('Le nombre de semaines doit être entre 1 et 8.');
      return;
    }
    setFormError(null);
    setBusy(true);
    try {
      const body = {
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim(),
        fileNumber: form.fileNumber.trim(),
        frequency: { times, perWeeks },
        note: form.note.trim(),
      };
      if (form.id) {
        await api.updatePatient(form.id, body);
      } else {
        await api.createPatient(body);
      }
      setForm(null);
      await load();
    } catch (err) {
      setFormError(errMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function openHistory(p: Patient) {
    setHistoryFor(p);
    setHistory(null);
    setHistoryError(null);
    api
      .patientHistory(p.id)
      .then(setHistory)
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
      <div className="page-header">
        <h1>Patients</h1>
        <label className="toggle">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(e) => setShowArchived(e.target.checked)}
          />
          Afficher les archivés
        </label>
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
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Nom</th>
                <th>Prénom</th>
                <th>N° dossier</th>
                <th>Fréquence</th>
                <th>Note</th>
                <th className="actions-col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((p) => (
                <tr key={p.id} className={p.status === 'archive' ? 'row-archived' : undefined}>
                  <td>
                    {p.lastName}
                    {p.status === 'archive' && <span className="badge badge-archived">Archivé</span>}
                  </td>
                  <td>{p.firstName}</td>
                  <td>{p.fileNumber}</td>
                  <td>{formatFrequency(p.frequency)}</td>
                  <td className="note-cell">{p.note || '—'}</td>
                  <td className="actions-cell">
                    <button type="button" className="btn-link" disabled={busy} onClick={() => openEdit(p)}>
                      Modifier
                    </button>
                    {p.status === 'actif' ? (
                      <button
                        type="button"
                        className="btn-link"
                        disabled={busy}
                        onClick={() => void mutate(() => api.archivePatient(p.id))}
                      >
                        Archiver
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn-link"
                        disabled={busy}
                        onClick={() => void mutate(() => api.reactivatePatient(p.id))}
                      >
                        Réactiver
                      </button>
                    )}
                    <button type="button" className="btn-link" disabled={busy} onClick={() => openHistory(p)}>
                      Historique
                    </button>
                    {p.status === 'archive' && (
                      <button
                        type="button"
                        className="btn-link btn-link-danger"
                        disabled={busy}
                        onClick={() => {
                          setPurgeText('');
                          setPurgeFor(p);
                        }}
                      >
                        Supprimer définitivement
                      </button>
                    )}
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
                  max={8}
                  value={form.perWeeks}
                  onChange={(e) => setForm({ ...form, perWeeks: e.target.value })}
                  aria-label="Nombre de semaines"
                  required
                />
                <span>semaine(s)</span>
              </div>
            </div>
            <label className="field">
              <span>Note</span>
              <textarea
                rows={3}
                value={form.note}
                onChange={(e) => setForm({ ...form, note: e.target.value })}
              />
              <small className="field-hint">Aucune info clinique — logistique seulement</small>
            </label>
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
          width={520}
        >
          {historyError ? (
            <ErrorBox message={historyError} />
          ) : history === null ? (
            <Loading label="Chargement de l’historique…" />
          ) : history.length === 0 ? (
            <p className="empty-state">Aucun traitement à l’horaire pour ce patient.</p>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Case</th>
                    <th>Statut</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((s) => (
                    <tr key={`${s.date}#${s.slot}`}>
                      <td>{formatShortDate(s.date)}</td>
                      <td>{SLOT_LABELS[s.slot] ?? s.slot}</td>
                      <td>
                        <span className={`badge status-${s.status}`}>{STATUS_LABELS[s.status]}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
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
            Cette action est <strong>définitive et irréversible</strong> : le nom, le prénom et le
            numéro de dossier seront effacés de façon permanente, y compris dans l’historique.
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
    </div>
  );
}
