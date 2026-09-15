import { useState, type FormEvent } from 'react';
import { useApi } from '../api/client';
import { parseIsoDate, toIsoDate } from '../lib/dates';
import type { Patient, SlotId } from '../types';
import { ErrorBox } from './Feedback';
import { Modal } from './Modal';

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Une erreur inattendue est survenue.';
}

interface FormState {
  firstName: string;
  lastName: string;
  fileNumber: string;
  attendingPhysician: string;
  times: string;
  perWeeks: string;
  preferences: string;
  // Optional first assignment (creation only) so lastTreatment is meaningful
  // from the start; the SPA chains POST /patients + PUT /schedule/slot.
  firstDate: string; // '' = none
  firstSlot: SlotId | '';
}

const EMPTY_FORM: FormState = {
  firstName: '',
  lastName: '',
  fileNumber: '',
  attendingPhysician: '',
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

function fromPatient(p: Patient): FormState {
  return {
    firstName: p.firstName ?? '',
    lastName: p.lastName ?? '',
    fileNumber: p.fileNumber ?? '',
    attendingPhysician: p.attendingPhysician ?? '',
    times: String(p.frequency.times),
    perWeeks: String(p.frequency.perWeeks),
    preferences: p.preferences ?? '',
    firstDate: '',
    firstSlot: '',
  };
}

interface PatientFormDialogProps {
  /** Patient to edit; null opens the creation form. */
  patient: Patient | null;
  /**
   * Called once the patient is saved (created or updated) with the API's
   * fresh copy. `warning` is set when the patient was created but the optional
   * first assignment failed — the caller decides where to surface it.
   */
  onSaved: (patient: Patient, warning: string | null) => void;
  onClose: () => void;
}

/**
 * Create / edit patient dialog, shared by the Patients page and the schedule
 * palette (CONTRACT.md, Patients). Owns its form state and the API calls.
 */
export function PatientFormDialog({ patient, onSaved, onClose }: PatientFormDialogProps) {
  const api = useApi();
  const [form, setForm] = useState<FormState>(() => (patient ? fromPatient(patient) : EMPTY_FORM));
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isCreation = patient === null;

  async function submit(e: FormEvent) {
    e.preventDefault();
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
        attendingPhysician: form.attendingPhysician.trim(),
        frequency: { times, perWeeks },
        preferences: form.preferences.trim(),
      };
      if (patient) {
        onSaved(await api.updatePatient(patient.id, body), null);
        return;
      }
      let created = await api.createPatient(body);
      let warning: string | null = null;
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
          // Refresh so lastTreatment/nextTreatment reflect the assignment;
          // tolerate failure — the created copy is still correct.
          created = await api.getPatient(created.id).catch(() => created);
        } catch (err) {
          // The patient IS created — report the failed assignment, don't undo.
          warning = `Patient créé, mais l’attribution du premier traitement a échoué : ${errMessage(err)}`;
        }
      }
      onSaved(created, warning);
    } catch (err) {
      setFormError(errMessage(err));
      setBusy(false);
    }
  }

  return (
    <Modal title={isCreation ? 'Ajouter un patient' : 'Modifier le patient'} onClose={onClose} width={520}>
      <form onSubmit={(e) => void submit(e)}>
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
        <div className="field-row">
          <label className="field">
            <span>N° dossier</span>
            <input
              type="text"
              value={form.fileNumber}
              onChange={(e) => setForm({ ...form, fileNumber: e.target.value })}
              required
            />
          </label>
          <label className="field">
            <span>Médecin traitant (facultatif)</span>
            <input
              type="text"
              value={form.attendingPhysician}
              onChange={(e) => setForm({ ...form, attendingPhysician: e.target.value })}
              maxLength={500}
            />
          </label>
        </div>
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
        {isCreation && (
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
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
            Annuler
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Enregistrement…' : 'Enregistrer'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
