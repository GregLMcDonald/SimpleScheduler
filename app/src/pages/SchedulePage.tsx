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
  patientDisplayName,
  patientFullName,
  sortPatients,
  type PatientSort,
} from '../lib/patients';
import type { Holiday, Patient, SlotAssignment, SlotId, WeekInfo } from '../types';

const SLOT_IDS: SlotId[] = ['R1', 'R2', 'DEP']; // row order: R1, R2, DEP

// Drag and drop: touch settings
const LONG_PRESS_MS = 300; // long press before pickup (touch/stylus)
const LONG_PRESS_TOLERANCE_PX = 8; // beyond this, it's a scroll
const MOUSE_DRAG_THRESHOLD_PX = 6; // movement threshold for the mouse
const AUTO_SCROLL_MARGIN_PX = 70; // zone near the edges that triggers auto-scroll
const AUTO_SCROLL_MAX_SPEED_PX = 16; // max speed (px per frame)

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Une erreur inattendue est survenue.';
}

function splitKey(key: string): { date: string; slot: SlotId } {
  const [date, slot] = key.split('#');
  return { date, slot: slot as SlotId };
}

// Frequency representation in the palette: "X:Y" or interval in days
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
    // local storage unavailable — preference not persisted
  }
}

const PALETTE_SORT_KEY = 'horaire.paletteSort';

function loadPaletteSort(): PatientSort {
  try {
    const v = localStorage.getItem(PALETTE_SORT_KEY);
    return v === 'prenom' || v === 'freq' ? v : 'nom';
  } catch {
    return 'nom';
  }
}

function savePaletteSort(mode: PatientSort) {
  try {
    localStorage.setItem(PALETTE_SORT_KEY, mode);
  } catch {
    // local storage unavailable — preference not persisted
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
  over: string | null; // slot key, 'discard', or null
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
  const [weekLoading, setWeekLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Palette: frequency representation + sort order + help
  const [freqMode, setFreqMode] = useState<FreqMode>(loadFreqMode);
  const [paletteSort, setPaletteSort] = useState<PatientSort>(loadPaletteSort);
  const [freqHelpOpen, setFreqHelpOpen] = useState(false);

  function changePaletteSort(mode: PatientSort) {
    setPaletteSort(mode);
    savePaletteSort(mode);
  }

  // Archive from the palette: confirmation target + in-flight flag
  const [archiveFor, setArchiveFor] = useState<Patient | null>(null);
  const [archiving, setArchiving] = useState(false);

  // Touch selection (empty slot OR patient card), "Retirer" menu on an assigned slot
  const [selectedSlot, setSelectedSlot] = useState<string | null>(null);
  const [selectedPatient, setSelectedPatient] = useState<string | null>(null);
  const [assignedMenu, setAssignedMenu] = useState<string | null>(null);

  // Drag and drop (pointer events)
  const pendingDrag = useRef<PendingDrag | null>(null);
  const suppressClick = useRef(false);
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragActive = useRef(false); // synchronous mirror of `drag` for native listeners
  const longPressTimer = useRef<number | null>(null);
  const pointerPos = useRef({ x: 0, y: 0 });
  const autoScrollRaf = useRef<number | null>(null);

  // Doctor of the week
  const [editingDoctor, setEditingDoctor] = useState(false);
  const [doctorDraft, setDoctorDraft] = useState('');
  const cancelDoctorEdit = useRef(false);

  const days = useMemo(() => weekdaysOf(monday), [monday]);
  const fromIso = toIsoDate(days[0]);
  const toIso = toIsoDate(days[4]);
  const todayIso = toIsoDate(new Date());

  // Visible week, readable from async callbacks: a schedule response for a week
  // the user has already left must be dropped, never applied.
  const fromIsoRef = useRef(fromIso);
  fromIsoRef.current = fromIso;

  // The patient list is fetched once on mount (it is slow: KMS decrypts +
  // per-patient queries). Week navigation only refetches the schedule; if the
  // patients fetch failed, it is retried on the next navigation.
  const patientsLoadedRef = useRef(false);

  const loadSchedule = useCallback(
    async (from: string, to: string) => {
      const schedule = await api.getSchedule(from, to);
      if (fromIsoRef.current !== from) return; // user navigated away: stale response
      setSlots(schedule.slots);
      setHolidays(schedule.holidays);
      setWeeks(schedule.weeks ?? []);
    },
    [api],
  );

  const loadPatients = useCallback(async () => {
    const patientList = await api.listPatients();
    patientsLoadedRef.current = true;
    setPatients(patientList);
  }, [api]);

  // Refreshes a single patient after a slot mutation (keeps lastTreatment /
  // nextTreatment / badges current). Silent on failure: the stale entry stays
  // until the next full load. Merging by id is race-safe across navigations.
  const refreshPatient = useCallback(
    async (id: string) => {
      try {
        const fresh = await api.getPatient(id);
        setPatients((ps) => ps.map((p) => (p.id === fresh.id ? fresh : p)));
      } catch {
        // keep the stale entry; the next full patients load will fix it
      }
    },
    [api],
  );

  // Schedule for the visible week + the patient list if it is still missing
  const load = useCallback(async () => {
    setError(null);
    try {
      await Promise.all([
        loadSchedule(fromIso, toIso),
        patientsLoadedRef.current ? undefined : loadPatients(),
      ]);
    } catch (err) {
      setError(errMessage(err));
    } finally {
      setLoading(false);
      setWeekLoading(false);
    }
  }, [loadSchedule, loadPatients, fromIso, toIso]);

  useEffect(() => {
    // Full-page loading only until the first successful load; week navigation
    // only dims the grid while the schedule refetches.
    if (patientsLoadedRef.current) setWeekLoading(true);
    else setLoading(true);
    setSelectedSlot(null);
    setSelectedPatient(null);
    setAssignedMenu(null);
    setEditingDoctor(false);
    void load();
  }, [load]);

  // Deselect when tapping elsewhere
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
    () => sortPatients(patients.filter((p) => p.status === 'actif'), paletteSort),
    [patients, paletteSort],
  );

  const slotMap = useMemo(() => {
    const map = new Map<string, SlotAssignment>();
    for (const s of slots) map.set(`${s.date}#${s.slot}`, s);
    return map;
  }, [slots]);

  // Number of slots occupied per patient in the displayed week (derived from `slots`,
  // so always current after optimistic updates)
  const assignedCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of slots) map.set(s.patientId, (map.get(s.patientId) ?? 0) + 1);
    return map;
  }, [slots]);

  // Same-day duplicates: count of slots per date#patientId in the displayed week
  // (derived from `slots`, so always current after optimistic updates)
  const sameDayCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of slots) {
      const k = `${s.date}#${s.patientId}`;
      map.set(k, (map.get(k) ?? 0) + 1);
    }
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

  // --- Optimistic mutations (assign / remove / move) ---

  async function runOptimistic(
    next: SlotAssignment[],
    fn: () => Promise<unknown>,
    affectedPatientId: string,
  ) {
    setActionError(null);
    const prev = slots;
    setSlots(next);
    try {
      await fn();
    } catch (err) {
      setSlots(prev);
      setActionError(errMessage(err));
      return;
    }
    // Silent resync: only the visible week's schedule + only the affected
    // patient, run concurrently. The mutation succeeded, so a resync failure
    // never rolls back the optimistic state.
    await Promise.all([
      loadSchedule(fromIso, toIso).catch(() => {
        // keep the optimistic slots; the next navigation will resync
      }),
      refreshPatient(affectedPatientId),
    ]);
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
      patientId,
    );
  }

  function removeAssignment(a: SlotAssignment) {
    clearSelection();
    void runOptimistic(
      slots.filter((s) => !(s.date === a.date && s.slot === a.slot)),
      () => api.clearSlot({ date: a.date, slot: a.slot }),
      a.patientId,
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
      a.patientId,
    );
  }

  // --- Touch interactions (tap) ---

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

  // --- Drag and drop (pointer events) ---
  // Mouse: immediate pickup after a slight movement (threshold).
  // Touch/stylus: long press (~300 ms) before pickup, to preserve the page's
  // native scrolling (touch-action: pan-y on draggable elements).
  // Once the drag is active, a non-passive `touchmove` listener at the document
  // level blocks the remaining native scrolling via preventDefault.

  function hitTest(x: number, y: number): string | null {
    const el = document.elementFromPoint(x, y);
    if (!el) return null;
    if (el.closest('[data-discard]')) return 'discard';
    const slotEl = el.closest('[data-slotkey]') as HTMLElement | null;
    return slotEl?.dataset.slotkey ?? null;
  }

  // Blocks native scrolling during an active drag (must be non-passive)
  const blockTouchScroll = useCallback((e: TouchEvent) => {
    e.preventDefault();
  }, []);

  // Auto-scroll near the window edges during a drag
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
      // the content moves under the pointer: recompute the hovered target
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

  // Cleanup on unmount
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
      // Touch: pickup only happens after a motionless long press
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
        // The finger moves before the long press: it's a scroll, let the
        // browser handle it (touch-action: pan-y)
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
    if (!dragActive.current) return; // simple tap: let the click do its job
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

  // --- Palette: frequency representation toggle ---

  function changeFreqMode(mode: FreqMode) {
    setFreqMode(mode);
    saveFreqMode(mode);
  }

  const formatPaletteFrequency = freqMode === 'interval' ? formatFrequencyInterval : formatFrequencyRatio;

  // Both treatment-date columns follow the toggle: dates (DD/MM) in ratio mode,
  // signed relative days in interval mode ("-3" = 3 days ago, "0" = today,
  // "+2" = in 2 days) — comparable to the interval, and compact enough for
  // narrow columns on small screens.
  function formatTreatmentDate(iso: string | null): string {
    if (!iso) return '—';
    if (freqMode === 'ratio') return formatDdMm(iso);
    const days = Math.round((new Date(`${iso}T12:00:00`).getTime() - Date.now()) / 86_400_000);
    return days > 0 ? `+${days}` : String(days);
  }

  // --- Archive from the palette ---

  async function confirmArchive() {
    if (!archiveFor) return;
    setArchiving(true);
    setActionError(null);
    try {
      const archived = await api.archivePatient(archiveFor.id);
      setArchiveFor(null);
      // The endpoint returns the updated patient: merge it directly, no refetch
      setPatients((ps) => ps.map((p) => (p.id === archived.id ? archived : p)));
    } catch (err) {
      setActionError(errMessage(err));
    } finally {
      setArchiving(false);
    }
  }

  // --- Doctor of the week ---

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
            className="btn btn-secondary btn-round"
            aria-label="Semaine précédente"
            onClick={() =>
              setMonday((m) => mondayOf(new Date(m.getFullYear(), m.getMonth(), m.getDate() - 7)))
            }
          >
            ‹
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
            className="btn btn-secondary btn-round"
            aria-label="Semaine suivante"
            onClick={() =>
              setMonday((m) => mondayOf(new Date(m.getFullYear(), m.getMonth(), m.getDate() + 7)))
            }
          >
            ›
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

          <div
            className="schedule-wrap"
            // Week navigation: lighter loading state, only on the grid
            style={weekLoading ? { opacity: 0.5 } : undefined}
          >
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
                            <span className="holiday-badge" title={holiday.label}>
                              {holiday.label}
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
                      // Same patient in more than one slot that day → discreet warning
                      const dupCount = assignment
                        ? (sameDayCounts.get(`${iso}#${assignment.patientId}`) ?? 0)
                        : 0;
                      const isDup = dupCount > 1;
                      const tdClasses = [
                        holiday ? 'cell-holiday' : '',
                        iso === todayIso ? 'col-today' : '',
                        isDup ? 'cell-dup' : '',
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
                            {isDup && (
                              <span className="dup-badge" aria-hidden="true">
                                ⚠
                              </span>
                            )}
                            {isDup && assignedMenu === key && (
                              <div className="dup-note" role="note">
                                {dupCount === 2
                                  ? `Déjà attribué le ${day.toLocaleDateString('fr-CA', { weekday: 'long' })}`
                                  : `Attribué ${dupCount} fois ce jour`}
                              </div>
                            )}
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
              <div className="seg-control" role="group" aria-label="Tri des patients">
                {(
                  [
                    ['nom', 'Nom'],
                    ['prenom', 'Pré.'],
                    ['freq', 'Fréq.'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    className={`seg-option${paletteSort === mode ? ' seg-active' : ''}`}
                    aria-pressed={paletteSort === mode}
                    onClick={() => changePaletteSort(mode)}
                  >
                    {label}
                  </button>
                ))}
              </div>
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
                {/* Two-row header: "TX" group label above "Dern." / "Proch." */}
                <div className="palette-list-head" aria-hidden="true">
                  <span className="palette-col-label palette-col-freq">Fréq.</span>
                  <span className="palette-col-label palette-col-tx-group">Tx</span>
                  <span className="palette-col-label palette-col-dern">Dern.</span>
                  <span className="palette-col-label palette-col-proch">Proch.</span>
                </div>
                {actifPatients.map((p) => {
                  const isDragSource =
                    drag?.source.kind === 'palette' && drag.source.patientId === p.id;
                  const count = assignedCounts.get(p.id) ?? 0;
                  return (
                    <div key={p.id} className="palette-row">
                      <button
                        type="button"
                        className="palette-archive-btn"
                        aria-label={`Archiver ${patientFullName(p)}`}
                        title="Archiver"
                        // Never feed the row's drag/tap-assign machinery
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          setArchiveFor(p);
                        }}
                      >
                        <svg
                          aria-hidden="true"
                          width="14"
                          height="14"
                          viewBox="0 0 16 16"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <rect x="1.5" y="2.5" width="13" height="3.5" rx="0.8" />
                          <path d="M3 6v6.5A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5V6" />
                          <path d="M6.2 9h3.6" />
                        </svg>
                      </button>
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
                        <span className="palette-name">{patientDisplayName(p, paletteSort)}</span>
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
                      <span className="palette-last">{formatTreatmentDate(p.lastTreatment)}</span>
                      <span className="palette-last">{formatTreatmentDate(p.nextTreatment)}</span>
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
          <p>
            En mode intervalle, les colonnes <strong>Dern.</strong> et <strong>Proch.</strong>{' '}
            affichent un nombre de jours signé : -3 = il y a 3 jours, 0 = aujourd’hui,
            +2 = dans 2 jours.
          </p>
          <p className="section-hint">Exemple : 3:1 → 2 ; 1:2 → 14.</p>
          <div className="modal-actions">
            <button type="button" className="btn btn-primary" onClick={() => setFreqHelpOpen(false)}>
              Fermer
            </button>
          </div>
        </Modal>
      )}

      {archiveFor && (
        <Modal title="Archiver le patient" onClose={() => setArchiveFor(null)}>
          <p>
            Archiver <strong>{patientFullName(archiveFor)}</strong> ?
          </p>
          <p>
            Le patient quittera la liste des patients actifs. Il pourra être réactivé à tout
            moment depuis la page Patients.
          </p>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setArchiveFor(null)}
            >
              Annuler
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={archiving}
              onClick={() => void confirmArchive()}
            >
              {archiving ? 'Archivage…' : 'Archiver'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
