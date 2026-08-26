import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useApi } from '../api/client';
import { Modal } from '../components/Modal';
import { ErrorBox, Loading } from '../components/Feedback';
import {
  formatShortDate,
  formatShortDayMonth,
  mondayOf,
  toIsoDate,
  weekLabel,
  weekdaysOf,
} from '../lib/dates';
import { formatFrequency, patientFullName, sortPatientsByName } from '../lib/patients';
import type { Holiday, Patient, SlotAssignment, SlotId, WeekInfo } from '../types';

const SLOT_IDS: SlotId[] = ['R1', 'R2', 'DEP']; // ordre des rangées : R1, R2, DEP

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Une erreur inattendue est survenue.';
}

function splitKey(key: string): { date: string; slot: SlotId } {
  const [date, slot] = key.split('#');
  return { date, slot: slot as SlotId };
}

type DragSource =
  | { kind: 'palette'; patientId: string }
  | { kind: 'slot'; key: string; assignment: SlotAssignment };

interface DragState {
  source: DragSource;
  label: string;
  x: number;
  y: number;
  over: string | null; // clé de case, 'discard', ou null
}

interface PendingDrag {
  source: DragSource;
  label: string;
  startX: number;
  startY: number;
  pointerId: number;
}

export function SchedulePage() {
  const api = useApi();
  const [monday, setMonday] = useState<Date>(() => mondayOf(new Date()));
  const [slots, setSlots] = useState<SlotAssignment[]>([]);
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [weeks, setWeeks] = useState<WeekInfo[]>([]);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [holidayDialog, setHolidayDialog] = useState<string | null>(null); // date
  const [holidayLabel, setHolidayLabel] = useState('');

  // Sélection tactile (case vide OU carte patient), menu « Retirer » sur case attribuée
  const [selectedSlot, setSelectedSlot] = useState<string | null>(null);
  const [selectedPatient, setSelectedPatient] = useState<string | null>(null);
  const [assignedMenu, setAssignedMenu] = useState<string | null>(null);

  // Glisser-déposer (pointer events)
  const pendingDrag = useRef<PendingDrag | null>(null);
  const suppressClick = useRef(false);
  const [drag, setDrag] = useState<DragState | null>(null);

  // Médecin de la semaine
  const [editingDoctor, setEditingDoctor] = useState(false);
  const [doctorDraft, setDoctorDraft] = useState('');
  const cancelDoctorEdit = useRef(false);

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
      setWeeks(schedule.weeks ?? []);
      setPatients(patientList);
    } catch (err) {
      setError(errMessage(err));
    } finally {
      setLoading(false);
    }
  }, [api, fromIso, toIso]);

  useEffect(() => {
    setLoading(true);
    setSelectedSlot(null);
    setSelectedPatient(null);
    setAssignedMenu(null);
    setEditingDoctor(false);
    void load();
  }, [load]);

  // Désélection en touchant ailleurs
  useEffect(() => {
    function onDocPointerDown(e: PointerEvent) {
      const t = e.target as HTMLElement | null;
      if (t && t.closest('.slot, .palette-card, .slot-menu')) return;
      setSelectedSlot(null);
      setSelectedPatient(null);
      setAssignedMenu(null);
    }
    document.addEventListener('pointerdown', onDocPointerDown);
    return () => document.removeEventListener('pointerdown', onDocPointerDown);
  }, []);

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

  const doctor = weeks.find((w) => w.weekStart === fromIso)?.doctor ?? '';

  function clearSelection() {
    setSelectedSlot(null);
    setSelectedPatient(null);
    setAssignedMenu(null);
  }

  // --- Mutations optimistes (attribution / retrait / déplacement) ---

  async function runOptimistic(next: SlotAssignment[], fn: () => Promise<unknown>) {
    setActionError(null);
    const prev = slots;
    setSlots(next);
    try {
      await fn();
      await load(); // resynchronisation silencieuse
    } catch (err) {
      setSlots(prev);
      setActionError(errMessage(err));
    }
  }

  function assign(date: string, slot: SlotId, patientId: string) {
    clearSelection();
    const optimistic: SlotAssignment = {
      date,
      slot,
      patientId,
      status: 'planifie',
      updatedAt: new Date().toISOString(),
    };
    void runOptimistic(
      [...slots.filter((s) => !(s.date === date && s.slot === slot)), optimistic],
      () => api.putSlot({ date, slot, patientId }),
    );
  }

  function removeAssignment(a: SlotAssignment) {
    clearSelection();
    void runOptimistic(
      slots.filter((s) => !(s.date === a.date && s.slot === a.slot)),
      () => api.clearSlot({ date: a.date, slot: a.slot }),
    );
  }

  function moveAssignment(a: SlotAssignment, date: string, slot: SlotId) {
    clearSelection();
    const moved: SlotAssignment = { ...a, date, slot, status: 'planifie' };
    void runOptimistic(
      [...slots.filter((s) => !(s.date === a.date && s.slot === a.slot)), moved],
      async () => {
        await api.clearSlot({ date: a.date, slot: a.slot });
        await api.putSlot({ date, slot, patientId: a.patientId });
      },
    );
  }

  // --- Interactions tactiles (tap) ---

  function onEmptySlotClick(key: string) {
    if (suppressClick.current) return;
    if (selectedPatient) {
      const { date, slot } = splitKey(key);
      assign(date, slot, selectedPatient);
      return;
    }
    setAssignedMenu(null);
    setSelectedSlot((k) => (k === key ? null : key));
  }

  function onCardClick(patientId: string) {
    if (suppressClick.current) return;
    if (selectedSlot) {
      const { date, slot } = splitKey(selectedSlot);
      assign(date, slot, patientId);
      return;
    }
    setAssignedMenu(null);
    setSelectedPatient((id) => (id === patientId ? null : patientId));
  }

  function onAssignedClick(key: string) {
    if (suppressClick.current) return;
    setSelectedSlot(null);
    setSelectedPatient(null);
    setAssignedMenu((k) => (k === key ? null : key));
  }

  // --- Glisser-déposer (pointer events, avec seuil) ---

  function hitTest(x: number, y: number): string | null {
    const el = document.elementFromPoint(x, y);
    if (!el) return null;
    if (el.closest('[data-discard]')) return 'discard';
    const slotEl = el.closest('[data-slotkey]') as HTMLElement | null;
    return slotEl?.dataset.slotkey ?? null;
  }

  function onDragPointerDown(e: React.PointerEvent, source: DragSource, label: string) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    pendingDrag.current = {
      source,
      label,
      startX: e.clientX,
      startY: e.clientY,
      pointerId: e.pointerId,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  function onDragPointerMove(e: React.PointerEvent) {
    const p = pendingDrag.current;
    if (!p || p.pointerId !== e.pointerId) return;
    if (!drag && Math.hypot(e.clientX - p.startX, e.clientY - p.startY) < 6) return;
    if (!drag) suppressClick.current = true;
    setDrag({
      source: p.source,
      label: p.label,
      x: e.clientX,
      y: e.clientY,
      over: hitTest(e.clientX, e.clientY),
    });
  }

  function onDragPointerUp(e: React.PointerEvent) {
    const p = pendingDrag.current;
    if (!p || p.pointerId !== e.pointerId) return;
    pendingDrag.current = null;
    if (!drag) return; // simple tap : laisser le clic faire son travail
    const target = drag.over;
    setDrag(null);
    window.setTimeout(() => {
      suppressClick.current = false;
    }, 0);
    handleDrop(p.source, target);
  }

  function onDragPointerCancel() {
    pendingDrag.current = null;
    setDrag(null);
    suppressClick.current = false;
  }

  function handleDrop(source: DragSource, target: string | null) {
    if (!target) return;
    if (target === 'discard') {
      if (source.kind === 'slot') removeAssignment(source.assignment);
      return;
    }
    const occupied = slotMap.get(target);
    const { date, slot } = splitKey(target);
    if (source.kind === 'palette') {
      if (occupied) {
        setActionError('Case déjà occupée');
        return;
      }
      assign(date, slot, source.patientId);
    } else {
      if (target === source.key) return;
      if (occupied) {
        setActionError('Case déjà occupée');
        return;
      }
      moveAssignment(source.assignment, date, slot);
    }
  }

  // --- Fériés ---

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

  // --- Médecin de la semaine ---

  function startDoctorEdit() {
    cancelDoctorEdit.current = false;
    setDoctorDraft(doctor);
    setEditingDoctor(true);
  }

  async function saveDoctor() {
    setEditingDoctor(false);
    if (cancelDoctorEdit.current) {
      cancelDoctorEdit.current = false;
      return;
    }
    const value = doctorDraft.trim();
    if (value === doctor) return;
    setActionError(null);
    try {
      await api.putWeek({ weekStart: fromIso, doctor: value });
      setWeeks((ws) => [
        ...ws.filter((w) => w.weekStart !== fromIso),
        { weekStart: fromIso, doctor: value },
      ]);
    } catch (err) {
      setActionError(errMessage(err));
    }
  }

  return (
    <div>
      <div className="page-header">
        <h1>Horaire</h1>
        <div className="week-nav">
          <button
            type="button"
            className="btn btn-secondary"
            aria-label="Semaine précédente"
            onClick={() =>
              setMonday((m) => mondayOf(new Date(m.getFullYear(), m.getMonth(), m.getDate() - 7)))
            }
          >
            ‹ Préc.
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setMonday(mondayOf(new Date()))}
          >
            Aujourd’hui
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            aria-label="Semaine suivante"
            onClick={() =>
              setMonday((m) => mondayOf(new Date(m.getFullYear(), m.getMonth(), m.getDate() + 7)))
            }
          >
            Suiv. ›
          </button>
        </div>
      </div>

      {actionError && <ErrorBox message={actionError} />}

      {loading ? (
        <Loading label="Chargement de l’horaire…" />
      ) : error ? (
        <ErrorBox message={error} onRetry={() => { setLoading(true); void load(); }} />
      ) : (
        <>
          <div className="week-bar">
            <span className="week-label">{weekLabel(monday)}</span>
            {editingDoctor ? (
              <input
                type="text"
                className="doctor-input"
                value={doctorDraft}
                placeholder="Médecin de la semaine"
                aria-label="Médecin de la semaine"
                autoFocus
                onChange={(e) => setDoctorDraft(e.target.value)}
                onBlur={() => void saveDoctor()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') {
                    cancelDoctorEdit.current = true;
                    e.currentTarget.blur();
                  }
                }}
              />
            ) : (
              <button
                type="button"
                className={`doctor-display${doctor ? '' : ' doctor-empty'}`}
                onClick={startDoctorEdit}
                title="Modifier le médecin de la semaine"
              >
                {doctor || 'Médecin de la semaine'}
                <span className="doctor-edit-icon" aria-hidden="true">
                  ✎
                </span>
              </button>
            )}
          </div>

          <div className="schedule-wrap">
            <table className="schedule-table">
              <thead>
                <tr>
                  {days.map((day) => {
                    const iso = toIsoDate(day);
                    const holiday = holidayMap.get(iso);
                    const classes = [
                      holiday ? 'day-holiday' : '',
                      iso === todayIso ? 'col-today' : '',
                    ]
                      .filter(Boolean)
                      .join(' ');
                    return (
                      <th key={iso} scope="col" className={classes || undefined}>
                        <div className="day-header">
                          <span className="day-name">{formatShortDayMonth(day)}</span>
                          {holiday && (
                            <span className="holiday-badge" title={`Férié — ${holiday.label}`}>
                              Férié — {holiday.label}
                            </span>
                          )}
                          <button
                            type="button"
                            className="btn-link holiday-toggle"
                            disabled={busy}
                            onClick={() => toggleHoliday(iso)}
                          >
                            {holiday ? 'Retirer férié' : 'Férié'}
                          </button>
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {SLOT_IDS.map((slotId) => (
                  <tr key={slotId}>
                    {days.map((day) => {
                      const iso = toIsoDate(day);
                      const key = `${iso}#${slotId}`;
                      const assignment = slotMap.get(key);
                      const holiday = holidayMap.get(iso);
                      const tdClasses = [
                        holiday ? 'cell-holiday' : '',
                        iso === todayIso ? 'col-today' : '',
                        drag?.over === key ? 'cell-dropover' : '',
                      ]
                        .filter(Boolean)
                        .join(' ');
                      if (!assignment) {
                        return (
                          <td key={key} data-slotkey={key} className={tdClasses || undefined}>
                            <button
                              type="button"
                              className={`slot slot-empty${selectedSlot === key ? ' slot-selected' : ''}`}
                              aria-label={`Attribuer la case du ${formatShortDate(iso)}`}
                              onClick={() => onEmptySlotClick(key)}
                            >
                              {selectedSlot === key ? 'Choisir un patient…' : '+'}
                            </button>
                          </td>
                        );
                      }
                      const patient = patientById.get(assignment.patientId);
                      const purged = !patient || patient.status === 'supprime';
                      const name = purged
                        ? `Supprimé${patient?.deletedAt ? ` le ${formatShortDate(patient.deletedAt.slice(0, 10))}` : ''}`
                        : patientFullName(patient);
                      const isDragSource =
                        drag?.source.kind === 'slot' && drag.source.key === key;
                      return (
                        <td key={key} data-slotkey={key} className={tdClasses || undefined}>
                          <div className="slot-anchor">
                            <div
                              className={`slot slot-filled${purged ? ' slot-purged' : ''}${assignedMenu === key ? ' slot-selected' : ''}${isDragSource ? ' slot-dragging' : ''}`}
                              role="button"
                              tabIndex={0}
                              aria-label={`${name} — ${formatShortDate(iso)}`}
                              onClick={() => onAssignedClick(key)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  onAssignedClick(key);
                                }
                              }}
                              onPointerDown={
                                purged
                                  ? undefined
                                  : (e) =>
                                      onDragPointerDown(
                                        e,
                                        { kind: 'slot', key, assignment },
                                        name,
                                      )
                              }
                              onPointerMove={onDragPointerMove}
                              onPointerUp={onDragPointerUp}
                              onPointerCancel={onDragPointerCancel}
                            >
                              <span className="slot-name">{name}</span>
                            </div>
                            {assignedMenu === key && (
                              <div className="slot-menu" role="menu">
                                <button
                                  type="button"
                                  className="slot-menu-item"
                                  onClick={() => removeAssignment(assignment)}
                                >
                                  Retirer
                                </button>
                              </div>
                            )}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <section className="palette" aria-label="Patients actifs">
            <h2>Patients actifs</h2>
            {actifPatients.length === 0 ? (
              <p className="empty-state">Aucun patient actif au registre.</p>
            ) : (
              <div className="palette-cards">
                {actifPatients.map((p) => {
                  const isDragSource =
                    drag?.source.kind === 'palette' && drag.source.patientId === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={`palette-card${selectedPatient === p.id ? ' palette-selected' : ''}${isDragSource ? ' slot-dragging' : ''}`}
                      onClick={() => onCardClick(p.id)}
                      onPointerDown={(e) =>
                        onDragPointerDown(
                          e,
                          { kind: 'palette', patientId: p.id },
                          patientFullName(p),
                        )
                      }
                      onPointerMove={onDragPointerMove}
                      onPointerUp={onDragPointerUp}
                      onPointerCancel={onDragPointerCancel}
                    >
                      <span className="palette-name">{patientFullName(p)}</span>
                      <span className="palette-freq">{formatFrequency(p.frequency)}</span>
                    </button>
                  );
                })}
              </div>
            )}
            <p className="palette-hint">
              Touchez une case vide puis un patient (ou l’inverse), ou glissez une carte vers une
              case. Touchez une case attribuée pour la retirer.
            </p>
          </section>
        </>
      )}

      {drag && (
        <div className="drag-ghost" style={{ left: drag.x, top: drag.y }}>
          {drag.label}
        </div>
      )}
      {drag?.source.kind === 'slot' && (
        <div
          data-discard
          className={`discard-zone${drag.over === 'discard' ? ' discard-active' : ''}`}
        >
          Retirer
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
