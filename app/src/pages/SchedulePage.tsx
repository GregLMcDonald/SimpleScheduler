import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useApi } from '../api/client';
import { Modal } from '../components/Modal';
import { ErrorBox, Loading } from '../components/Feedback';
import {
  formatDayMonth,
  formatShortDate,
  mondayOf,
  toIsoDate,
  weekLabel,
  weekdaysOf,
} from '../lib/dates';
import { formatFrequency, patientFullName, sortPatientsByName } from '../lib/patients';
import type { Holiday, Patient, SlotAssignment, SlotId, SlotStatus } from '../types';

const SLOT_ROWS: { id: SlotId; label: string }[] = [
  { id: 'R1', label: 'Régulier 1' },
  { id: 'R2', label: 'Régulier 2' },
  { id: 'DEP', label: 'Dépannage' },
];

const STATUS_LABELS: Record<SlotStatus, string> = {
  planifie: 'Planifié',
  donne: 'Donné',
  absent: 'Absent',
  annule: 'Annulé',
};

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Une erreur inattendue est survenue.';
}

export function SchedulePage() {
  const api = useApi();
  const [monday, setMonday] = useState<Date>(() => mondayOf(new Date()));
  const [slots, setSlots] = useState<SlotAssignment[]>([]);
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [openPicker, setOpenPicker] = useState<string | null>(null); // "date#slot"
  const [holidayDialog, setHolidayDialog] = useState<string | null>(null); // date
  const [holidayLabel, setHolidayLabel] = useState('');

  const days = useMemo(() => weekdaysOf(monday), [monday]);
  const fromIso = toIsoDate(days[0]);
  const toIso = toIsoDate(days[4]);
  const todayIso = toIsoDate(new Date());

  const load = useCallback(async () => {
    setError(null);
    try {
      const [schedule, patientList] = await Promise.all([
        api.getSchedule(fromIso, toIso),
        api.listPatients(),
      ]);
      setSlots(schedule.slots);
      setHolidays(schedule.holidays);
      setPatients(patientList);
    } catch (err) {
      setError(errMessage(err));
    } finally {
      setLoading(false);
    }
  }, [api, fromIso, toIso]);

  useEffect(() => {
    setLoading(true);
    setOpenPicker(null);
    void load();
  }, [load]);

  const patientById = useMemo(() => {
    const map = new Map<string, Patient>();
    for (const p of patients) map.set(p.id, p);
    return map;
  }, [patients]);

  const actifPatients = useMemo(
    () => sortPatientsByName(patients.filter((p) => p.status === 'actif')),
    [patients],
  );

  const slotMap = useMemo(() => {
    const map = new Map<string, SlotAssignment>();
    for (const s of slots) map.set(`${s.date}#${s.slot}`, s);
    return map;
  }, [slots]);

  const holidayMap = useMemo(() => {
    const map = new Map<string, Holiday>();
    for (const h of holidays) map.set(h.date, h);
    return map;
  }, [holidays]);

  async function mutate(fn: () => Promise<unknown>) {
    setBusy(true);
    setActionError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setActionError(errMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function assign(date: string, slot: SlotId, patientId: string) {
    setOpenPicker(null);
    void mutate(() => api.putSlot({ date, slot, patientId }));
  }

  function setStatus(assignment: SlotAssignment, status: SlotStatus) {
    void mutate(() =>
      api.putSlot({
        date: assignment.date,
        slot: assignment.slot,
        patientId: assignment.patientId,
        status,
      }),
    );
  }

  function clearSlot(assignment: SlotAssignment) {
    const p = patientById.get(assignment.patientId);
    const name = p ? patientFullName(p) : 'ce patient';
    if (!window.confirm(`Libérer cette case (${name}) ?`)) return;
    void mutate(() => api.clearSlot({ date: assignment.date, slot: assignment.slot }));
  }

  function toggleHoliday(date: string) {
    const existing = holidayMap.get(date);
    if (existing) {
      if (!window.confirm(`Retirer le férié « ${existing.label} » du ${formatShortDate(date)} ?`)) {
        return;
      }
      void mutate(() => api.deleteHoliday({ date }));
    } else {
      setHolidayLabel('');
      setHolidayDialog(date);
    }
  }

  function submitHoliday(e: FormEvent) {
    e.preventDefault();
    const date = holidayDialog;
    const label = holidayLabel.trim();
    if (!date || !label) return;
    setHolidayDialog(null);
    void mutate(() => api.putHoliday({ date, label }));
  }

  return (
    <div>
      <div className="page-header">
        <h1>Horaire</h1>
        <div className="week-nav">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setMonday((m) => mondayOf(new Date(m.getFullYear(), m.getMonth(), m.getDate() - 7)))}
          >
            ‹ Semaine précédente
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => setMonday(mondayOf(new Date()))}>
            Aujourd’hui
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setMonday((m) => mondayOf(new Date(m.getFullYear(), m.getMonth(), m.getDate() + 7)))}
          >
            Semaine suivante ›
          </button>
        </div>
        <span className="week-label">{weekLabel(monday)}</span>
      </div>

      {actionError && <ErrorBox message={actionError} />}

      {loading ? (
        <Loading label="Chargement de l’horaire…" />
      ) : error ? (
        <ErrorBox message={error} onRetry={() => { setLoading(true); void load(); }} />
      ) : (
        <div className="schedule-wrap">
          <table className="schedule-table">
            <thead>
              <tr>
                <th className="row-label-col" scope="col">
                  <span className="visually-hidden">Case</span>
                </th>
                {days.map((day) => {
                  const iso = toIsoDate(day);
                  const holiday = holidayMap.get(iso);
                  return (
                    <th key={iso} scope="col" className={holiday ? 'day-holiday' : undefined}>
                      <div className={`day-header${iso === todayIso ? ' day-today' : ''}`}>
                        <span className="day-name">{formatDayMonth(day)}</span>
                        {holiday && <span className="holiday-badge">Férié — {holiday.label}</span>}
                        <button
                          type="button"
                          className="btn-link"
                          disabled={busy}
                          onClick={() => toggleHoliday(iso)}
                        >
                          {holiday ? 'Retirer le férié' : 'Férié'}
                        </button>
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {SLOT_ROWS.map((row) => (
                <tr key={row.id}>
                  <th scope="row" className="row-label">
                    {row.label}
                  </th>
                  {days.map((day) => {
                    const iso = toIsoDate(day);
                    const key = `${iso}#${row.id}`;
                    const assignment = slotMap.get(key);
                    const holiday = holidayMap.get(iso);
                    return (
                      <td key={key} className={holiday ? 'cell-holiday' : undefined}>
                        <SlotCell
                          assignment={assignment}
                          patient={assignment ? patientById.get(assignment.patientId) : undefined}
                          holiday={!!holiday}
                          busy={busy}
                          pickerOpen={openPicker === key}
                          actifPatients={actifPatients}
                          onOpenPicker={() => setOpenPicker(openPicker === key ? null : key)}
                          onClosePicker={() => setOpenPicker(null)}
                          onAssign={(patientId) => assign(iso, row.id, patientId)}
                          onStatus={(status) => assignment && setStatus(assignment, status)}
                          onClear={() => assignment && clearSlot(assignment)}
                        />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {holidayDialog && (
        <Modal title={`Férié — ${formatShortDate(holidayDialog)}`} onClose={() => setHolidayDialog(null)}>
          <form onSubmit={submitHoliday}>
            <label className="field">
              <span>Nom du férié</span>
              <input
                type="text"
                value={holidayLabel}
                onChange={(e) => setHolidayLabel(e.target.value)}
                placeholder="ex. Fête du travail"
                required
                autoFocus
              />
            </label>
            <div className="modal-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setHolidayDialog(null)}>
                Annuler
              </button>
              <button type="submit" className="btn btn-primary" disabled={!holidayLabel.trim()}>
                Marquer férié
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

interface SlotCellProps {
  assignment: SlotAssignment | undefined;
  patient: Patient | undefined;
  holiday: boolean;
  busy: boolean;
  pickerOpen: boolean;
  actifPatients: Patient[];
  onOpenPicker: () => void;
  onClosePicker: () => void;
  onAssign: (patientId: string) => void;
  onStatus: (status: SlotStatus) => void;
  onClear: () => void;
}

function SlotCell({
  assignment,
  patient,
  holiday,
  busy,
  pickerOpen,
  actifPatients,
  onOpenPicker,
  onClosePicker,
  onAssign,
  onStatus,
  onClear,
}: SlotCellProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState('');

  useEffect(() => {
    if (!pickerOpen) return;
    setFilter('');
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClosePicker();
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [pickerOpen, onClosePicker]);

  // Case vide
  if (!assignment) {
    if (holiday) {
      return <div className="slot slot-empty slot-muted">—</div>;
    }
    return (
      <div className="slot-picker-anchor" ref={ref}>
        <button type="button" className="slot slot-empty" onClick={onOpenPicker} disabled={busy}>
          + Attribuer
        </button>
        {pickerOpen && (
          <div className="slot-picker" role="menu">
            <input
              type="search"
              className="slot-picker-filter"
              placeholder="Filtrer…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              autoFocus
            />
            <div className="slot-picker-list">
              {actifPatients.length === 0 ? (
                <p className="slot-picker-empty">Aucun patient actif au registre.</p>
              ) : (
                actifPatients
                  .filter((p) => {
                    const q = filter.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      patientFullName(p).toLowerCase().includes(q) ||
                      (p.fileNumber ?? '').toLowerCase().includes(q)
                    );
                  })
                  .map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className="slot-picker-item"
                      onClick={() => onAssign(p.id)}
                    >
                      <span className="picker-name">{patientFullName(p)}</span>
                      <span className="picker-meta">
                        Dossier {p.fileNumber} · {formatFrequency(p.frequency)}
                      </span>
                    </button>
                  ))
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  // Patient purgé
  if (!patient || patient.status === 'supprime') {
    const deletedAt = patient?.deletedAt;
    return (
      <div className="slot slot-purged">
        Supprimé{deletedAt ? ` le ${formatShortDate(deletedAt.slice(0, 10))}` : ''}
      </div>
    );
  }

  return (
    <div className={`slot slot-filled status-${assignment.status}${holiday ? ' slot-muted' : ''}`}>
      <span className="slot-name">{patientFullName(patient)}</span>
      <span className="slot-file">Dossier {patient.fileNumber}</span>
      {!holiday && (
        <div className="slot-actions">
          <select
            className={`status-select status-${assignment.status}`}
            value={assignment.status}
            disabled={busy}
            aria-label="Statut du traitement"
            onChange={(e) => onStatus(e.target.value as SlotStatus)}
          >
            {(Object.keys(STATUS_LABELS) as SlotStatus[]).map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </select>
          <button type="button" className="btn-link btn-link-danger" onClick={onClear} disabled={busy}>
            Libérer
          </button>
        </div>
      )}
      {holiday && <span className="slot-status-text">{STATUS_LABELS[assignment.status]}</span>}
    </div>
  );
}
