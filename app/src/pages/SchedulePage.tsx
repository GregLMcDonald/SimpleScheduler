import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '../api/client';
import { Modal } from '../components/Modal';
import { ErrorBox, Loading } from '../components/Feedback';
import {
  formatDdMm,
  formatShortDate,
  formatShortDayMonth,
  mondayOf,
  toIsoDate,
  weekLabel,
  weekdaysOf,
} from '../lib/dates';
import {
  formatFrequencyInterval,
  formatFrequencyRatio,
  patientFullName,
  sortPatientsByName,
} from '../lib/patients';
import type { Holiday, Patient, SlotAssignment, SlotId, WeekInfo } from '../types';

const SLOT_IDS: SlotId[] = ['R1', 'R2', 'DEP']; // ordre des rangées : R1, R2, DEP

// Glisser-déposer : réglages tactiles
const LONG_PRESS_MS = 300; // appui long avant la prise (tactile/stylet)
const LONG_PRESS_TOLERANCE_PX = 8; // au-delà, c'est un défilement
const MOUSE_DRAG_THRESHOLD_PX = 6; // seuil de mouvement pour la souris
const AUTO_SCROLL_MARGIN_PX = 70; // zone près des bords qui déclenche le défilement auto
const AUTO_SCROLL_MAX_SPEED_PX = 16; // vitesse max (px par image)

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Une erreur inattendue est survenue.';
}

function splitKey(key: string): { date: string; slot: SlotId } {
  const [date, slot] = key.split('#');
  return { date, slot: slot as SlotId };
}

// Représentation de la fréquence dans la palette : « X:Y » ou intervalle en jours
type FreqMode = 'ratio' | 'interval';
const FREQ_MODE_KEY = 'horaire.freqMode';

function loadFreqMode(): FreqMode {
  try {
    return localStorage.getItem(FREQ_MODE_KEY) === 'interval' ? 'interval' : 'ratio';
  } catch {
    return 'ratio';
  }
}

function saveFreqMode(mode: FreqMode) {
  try {
    localStorage.setItem(FREQ_MODE_KEY, mode);
  } catch {
    // stockage local indisponible — préférence non persistée
  }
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
  pointerType: string;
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

  // Palette : représentation de la fréquence + aide
  const [freqMode, setFreqMode] = useState<FreqMode>(loadFreqMode);
  const [freqHelpOpen, setFreqHelpOpen] = useState(false);

  // Sélection tactile (case vide OU carte patient), menu « Retirer » sur case attribuée
  const [selectedSlot, setSelectedSlot] = useState<string | null>(null);
  const [selectedPatient, setSelectedPatient] = useState<string | null>(null);
  const [assignedMenu, setAssignedMenu] = useState<string | null>(null);

  // Glisser-déposer (pointer events)
  const pendingDrag = useRef<PendingDrag | null>(null);
  const suppressClick = useRef(false);
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragActive = useRef(false); // miroir synchrone de `drag` pour les listeners natifs
  const longPressTimer = useRef<number | null>(null);
  const pointerPos = useRef({ x: 0, y: 0 });
  const autoScrollRaf = useRef<number | null>(null);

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

  // Nombre de cases occupées par patient dans la semaine affichée (dérivé de `slots`,
  // donc toujours à jour après les mises à jour optimistes)
  const assignedCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of slots) map.set(s.patientId, (map.get(s.patientId) ?? 0) + 1);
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

  // --- Glisser-déposer (pointer events) ---
  // Souris : prise immédiate après un léger mouvement (seuil).
  // Tactile/stylet : appui long (~300 ms) avant la prise, pour préserver le
  // défilement natif de la page (touch-action: pan-y sur les éléments glissables).
  // Une fois le glisser actif, un listener `touchmove` non passif au niveau du
  // document bloque le défilement natif restant via preventDefault.

  function hitTest(x: number, y: number): string | null {
    const el = document.elementFromPoint(x, y);
    if (!el) return null;
    if (el.closest('[data-discard]')) return 'discard';
    const slotEl = el.closest('[data-slotkey]') as HTMLElement | null;
    return slotEl?.dataset.slotkey ?? null;
  }

  // Bloque le défilement natif pendant un glisser actif (doit être non passif)
  const blockTouchScroll = useCallback((e: TouchEvent) => {
    e.preventDefault();
  }, []);

  // Défilement automatique près des bords de la fenêtre pendant un glisser
  const autoScrollStep = useCallback(() => {
    const { x, y } = pointerPos.current;
    const vh = window.innerHeight;
    let delta = 0;
    if (y < AUTO_SCROLL_MARGIN_PX) {
      delta = -Math.ceil(((AUTO_SCROLL_MARGIN_PX - y) / AUTO_SCROLL_MARGIN_PX) * AUTO_SCROLL_MAX_SPEED_PX);
    } else if (y > vh - AUTO_SCROLL_MARGIN_PX) {
      delta = Math.ceil(((y - (vh - AUTO_SCROLL_MARGIN_PX)) / AUTO_SCROLL_MARGIN_PX) * AUTO_SCROLL_MAX_SPEED_PX);
    }
    if (delta !== 0) {
      window.scrollBy(0, delta);
      // le contenu bouge sous le pointeur : recalculer la cible survolée
      setDrag((d) => (d ? { ...d, over: hitTest(x, y) } : d));
    }
    autoScrollRaf.current = requestAnimationFrame(autoScrollStep);
  }, []);

  const clearLongPress = useCallback(() => {
    if (longPressTimer.current !== null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  }, []);

  const startDrag = useCallback(
    (p: PendingDrag, x: number, y: number) => {
      dragActive.current = true;
      suppressClick.current = true;
      setDrag({ source: p.source, label: p.label, x, y, over: hitTest(x, y) });
      document.addEventListener('touchmove', blockTouchScroll, { passive: false });
      if (autoScrollRaf.current === null) {
        autoScrollRaf.current = requestAnimationFrame(autoScrollStep);
      }
    },
    [autoScrollStep, blockTouchScroll],
  );

  const endDragSideEffects = useCallback(() => {
    dragActive.current = false;
    document.removeEventListener('touchmove', blockTouchScroll);
    if (autoScrollRaf.current !== null) {
      cancelAnimationFrame(autoScrollRaf.current);
      autoScrollRaf.current = null;
    }
  }, [blockTouchScroll]);

  // Nettoyage au démontage
  useEffect(
    () => () => {
      clearLongPress();
      endDragSideEffects();
    },
    [clearLongPress, endDragSideEffects],
  );

  function onDragPointerDown(e: React.PointerEvent, source: DragSource, label: string) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    clearLongPress();
    pointerPos.current = { x: e.clientX, y: e.clientY };
    const pending: PendingDrag = {
      source,
      label,
      startX: e.clientX,
      startY: e.clientY,
      pointerId: e.pointerId,
      pointerType: e.pointerType,
    };
    pendingDrag.current = pending;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (e.pointerType !== 'mouse') {
      // Tactile : la prise n'a lieu qu'après un appui long immobile
      longPressTimer.current = window.setTimeout(() => {
        longPressTimer.current = null;
        const p = pendingDrag.current;
        if (!p || p.pointerId !== pending.pointerId || dragActive.current) return;
        navigator.vibrate?.(10);
        startDrag(p, pointerPos.current.x, pointerPos.current.y);
      }, LONG_PRESS_MS);
    }
  }

  function onDragPointerMove(e: React.PointerEvent) {
    const p = pendingDrag.current;
    if (!p || p.pointerId !== e.pointerId) return;
    pointerPos.current = { x: e.clientX, y: e.clientY };
    if (!dragActive.current) {
      const dist = Math.hypot(e.clientX - p.startX, e.clientY - p.startY);
      if (p.pointerType === 'mouse') {
        if (dist >= MOUSE_DRAG_THRESHOLD_PX) startDrag(p, e.clientX, e.clientY);
      } else if (dist > LONG_PRESS_TOLERANCE_PX) {
        // Le doigt bouge avant l'appui long : c'est un défilement, on laisse
        // le navigateur s'en charger (touch-action: pan-y)
        clearLongPress();
        pendingDrag.current = null;
      }
      return;
    }
    setDrag((d) =>
      d ? { ...d, x: e.clientX, y: e.clientY, over: hitTest(e.clientX, e.clientY) } : d,
    );
  }

  function onDragPointerUp(e: React.PointerEvent) {
    const p = pendingDrag.current;
    if (!p || p.pointerId !== e.pointerId) return;
    pendingDrag.current = null;
    clearLongPress();
    if (!dragActive.current) return; // simple tap : laisser le clic faire son travail
    endDragSideEffects();
    const target = drag ? drag.over : hitTest(e.clientX, e.clientY);
    setDrag(null);
    window.setTimeout(() => {
      suppressClick.current = false;
    }, 0);
    handleDrop(p.source, target);
  }

  function onDragPointerCancel() {
    pendingDrag.current = null;
    clearLongPress();
    endDragSideEffects();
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

  // --- Palette : bascule de la représentation de la fréquence ---

  function changeFreqMode(mode: FreqMode) {
    setFreqMode(mode);
    saveFreqMode(mode);
  }

  const formatPaletteFrequency = freqMode === 'interval' ? formatFrequencyInterval : formatFrequencyRatio;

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
                              {selectedSlot === key ? 'Qui?' : '+'}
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
                              onContextMenu={(e) => e.preventDefault()}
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
            <div className="palette-head">
              <h2>Patients actifs</h2>
              <div className="palette-tools">
                <div className="seg-control" role="group" aria-label="Représentation de la fréquence">
                  <button
                    type="button"
                    className={`seg-option${freqMode === 'ratio' ? ' seg-active' : ''}`}
                    aria-pressed={freqMode === 'ratio'}
                    onClick={() => changeFreqMode('ratio')}
                  >
                    X:Y
                  </button>
                  <button
                    type="button"
                    className={`seg-option${freqMode === 'interval' ? ' seg-active' : ''}`}
                    aria-pressed={freqMode === 'interval'}
                    onClick={() => changeFreqMode('interval')}
                  >
                    Jours
                  </button>
                </div>
                <button
                  type="button"
                  className="help-btn"
                  aria-label="Aide sur la représentation de la fréquence"
                  onClick={() => setFreqHelpOpen(true)}
                >
                  ?
                </button>
              </div>
            </div>
            {actifPatients.length === 0 ? (
              <p className="empty-state">Aucun patient actif au registre.</p>
            ) : (
              <div className="palette-list">
                <div className="palette-row palette-list-head" aria-hidden="true">
                  <span />
                  <span className="palette-col-label">Fréq.</span>
                  <span className="palette-col-label">Dernier tx</span>
                </div>
                {actifPatients.map((p) => {
                  const isDragSource =
                    drag?.source.kind === 'palette' && drag.source.patientId === p.id;
                  const count = assignedCounts.get(p.id) ?? 0;
                  return (
                    <div key={p.id} className="palette-row">
                      <button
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
                        onContextMenu={(e) => e.preventDefault()}
                      >
                        <span className="palette-name">{patientFullName(p)}</span>
                        {count > 0 && (
                          <span
                            className="palette-count"
                            title={
                              count > 1
                                ? `${count} cases attribuées cette semaine`
                                : '1 case attribuée cette semaine'
                            }
                          >
                            {count}
                          </span>
                        )}
                      </button>
                      <span className="palette-freq">{formatPaletteFrequency(p.frequency)}</span>
                      <span className="palette-last" title="Date du dernier traitement">
                        {p.lastTreatment ? formatDdMm(p.lastTreatment) : '—'}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
            <p className="palette-hint">
              Touchez une case vide puis un patient (ou l’inverse), ou maintenez une carte puis
              glissez-la vers une case. Touchez une case attribuée pour la retirer.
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

      {freqHelpOpen && (
        <Modal title="Fréquence — deux représentations" onClose={() => setFreqHelpOpen(false)}>
          <p>
            <strong>X:Y</strong> — X traitements par période de Y semaines.
          </p>
          <p>
            <strong>Intervalle (jours)</strong> — nombre de jours entiers entre deux traitements,
            soit floor(7 · Y / X).
          </p>
          <p className="section-hint">Exemple : 3:1 → 2 j ; 1:2 → 14 j.</p>
          <div className="modal-actions">
            <button type="button" className="btn btn-primary" onClick={() => setFreqHelpOpen(false)}>
              Fermer
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
