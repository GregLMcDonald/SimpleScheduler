import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { ErrorBox, Loading } from '../components/Feedback';
import { PatientFormDialog } from '../components/PatientFormDialog';
import { PatientSubline } from '../components/PatientSubline';
import { useToast } from '../components/Toast';
import {
  addDays,
  formatDdMm,
  formatShortDate,
  formatShortDayMonth,
  mondayOf,
  toIsoDate,
  weekLabel,
  weekdaysOf,
} from '../lib/dates';
import { loadPref, savePref } from '../lib/prefs';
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

// Number of week grids displayed (per-user preference)
const WEEKS_SHOWN_PREF = 'weeksShown';
const WEEKS_SHOWN_OPTIONS = [1, 2, 3, 4] as const;

// Select value prefix for a week's legacy free-text doctor that matches no
// configured option (shown disabled; never saved back).
const LEGACY_DOCTOR = 'legacy:';

function parseWeeksShown(v: string | null): number {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 4 ? n : 1;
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
  const toast = useToast();
  const { sub } = useAuth();
  const [monday, setMonday] = useState<Date>(() => mondayOf(new Date()));
  const [slots, setSlots] = useState<SlotAssignment[]>([]);
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [weeks, setWeeks] = useState<WeekInfo[]>([]);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [loading, setLoading] = useState(true);
  const [weekLoading, setWeekLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Palette sort order + number of visible week grids (per-user preferences)
  const [paletteSort, setPaletteSort] = useState<PatientSort>(() => loadPatientSort(sub));
  const [weeksShown, setWeeksShown] = useState<number>(() =>
    parseWeeksShown(loadPref(sub, WEEKS_SHOWN_PREF)),
  );

  function changePaletteSort(mode: PatientSort) {
    setPaletteSort(mode);
    savePatientSort(sub, mode);
  }

  function changeWeeksShown(n: number) {
    setWeeksShown(n);
    savePref(sub, WEEKS_SHOWN_PREF, String(n));
  }

  // Edit a patient from the palette (shared create/edit dialog)
  const [editFor, setEditFor] = useState<Patient | null>(null);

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

  // Doctor of the week — editable per visible grid (keyed by that week's Monday).
  // `doctorOptions` (Settings.doctors) feeds the select; the text input is the
  // fallback while no option is configured.
  const [editingDoctorWeek, setEditingDoctorWeek] = useState<string | null>(null);
  const [doctorDraft, setDoctorDraft] = useState('');
  const cancelDoctorEdit = useRef(false);
  const [doctorOptions, setDoctorOptions] = useState<string[]>([]);

  useEffect(() => {
    api
      .getSettings()
      .then((s) => setDoctorOptions(s.doctors))
      .catch(() => setDoctorOptions([])); // fallback: free-text input
  }, [api]);

  // Visible weeks: `monday` is the FIRST displayed week; navigation shifts it.
  const weekMondays = useMemo(
    () => Array.from({ length: weeksShown }, (_, i) => addDays(monday, i * 7)),
    [monday, weeksShown],
  );
  const fromIso = toIsoDate(monday);
  const toIso = toIsoDate(addDays(monday, (weeksShown - 1) * 7 + 4));
  const todayIso = toIsoDate(new Date());

  // Visible range, readable from async callbacks: a schedule response for a range
  // the user has already left must be dropped, never applied.
  const rangeKey = `${fromIso}|${toIso}`;
  const rangeKeyRef = useRef(rangeKey);
  rangeKeyRef.current = rangeKey;

  // The patient list is fetched once on mount (it is slow: KMS decrypts +
  // per-patient queries). Week navigation only refetches the schedule; if the
  // patients fetch failed, it is retried on the next navigation.
  const patientsLoadedRef = useRef(false);

  const loadSchedule = useCallback(
    async (from: string, to: string) => {
      const schedule = await api.getSchedule(from, to);
      if (rangeKeyRef.current !== `${from}|${to}`) return; // user navigated away: stale response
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
    setEditingDoctorWeek(null);
    void load();
  }, [load]);

  // Deselect when TAPPING elsewhere — a tap is pointerdown + pointerup on the
  // same spot. A touch that starts a scroll (to carry a selected card up to
  // the grid) moves or gets cancelled, and must keep the selection.
  useEffect(() => {
    const TAP_SLOP_PX = 10;
    let start: { x: number; y: number } | null = null;
    function isInteractive(t: EventTarget | null) {
      const el = t as HTMLElement | null;
      return !!el && !!el.closest('.slot, .palette-card, .slot-menu');
    }
    function onDocPointerDown(e: PointerEvent) {
      start = isInteractive(e.target) ? null : { x: e.clientX, y: e.clientY };
    }
    function onDocPointerUp(e: PointerEvent) {
      if (!start) return;
      const moved = Math.hypot(e.clientX - start.x, e.clientY - start.y) > TAP_SLOP_PX;
      start = null;
      if (moved || isInteractive(e.target)) return;
      setSelectedSlot(null);
      setSelectedPatient(null);
      setAssignedMenu(null);
    }
    function onDocPointerCancel() {
      start = null; // the browser took over (scroll): not a tap
    }
    document.addEventListener('pointerdown', onDocPointerDown);
    document.addEventListener('pointerup', onDocPointerUp);
    document.addEventListener('pointercancel', onDocPointerCancel);
    return () => {
      document.removeEventListener('pointerdown', onDocPointerDown);
      document.removeEventListener('pointerup', onDocPointerUp);
      document.removeEventListener('pointercancel', onDocPointerCancel);
    };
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

  const doctorFor = (weekIso: string) => weeks.find((w) => w.weekStart === weekIso)?.doctor ?? '';

  // Patient whose existing assignments are highlighted in the visible grids:
  // the tapped palette card, or the patient being dragged.
  const highlightId =
    selectedPatient ??
    (drag?.source.kind === 'palette'
      ? drag.source.patientId
      : drag?.source.kind === 'slot'
        ? drag.source.assignment.patientId
        : null);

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
    confirmation: string,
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
    toast.success(confirmation);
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
      `Traitement placé le ${formatDdMm(date)}`,
    );
  }

  function removeAssignment(a: SlotAssignment) {
    clearSelection();
    void runOptimistic(
      slots.filter((s) => !(s.date === a.date && s.slot === a.slot)),
      () => api.clearSlot({ date: a.date, slot: a.slot }),
      a.patientId,
      `Traitement retiré du ${formatDdMm(a.date)}`,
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
      `Traitement déplacé au ${formatDdMm(date)}`,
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

  // Frequency representation is fixed to "X:Y" (CONTRACT.md); the former
  // interval-in-days formatters remain in lib/patients.ts, unused.
  function formatTreatmentDate(iso: string | null): string {
    return iso ? formatDdMm(iso) : '—';
  }

  // --- Edit from the palette ---

  function onPatientSaved(saved: Patient) {
    setEditFor(null);
    toast.success('Patient enregistré');
    // The endpoint returns the updated patient: merge it directly, no refetch
    setPatients((ps) => ps.map((p) => (p.id === saved.id ? saved : p)));
  }

  // --- Doctor of the week (one editor per visible grid) ---

  function startDoctorEdit(weekIso: string) {
    cancelDoctorEdit.current = false;
    setDoctorDraft(doctorFor(weekIso));
    setEditingDoctorWeek(weekIso);
  }

  async function saveDoctor(weekIso: string, chosen?: string) {
    setEditingDoctorWeek(null);
    if (cancelDoctorEdit.current) {
      cancelDoctorEdit.current = false;
      return;
    }
    // "Stamp": the option label is written as plain text into the week's doctor
    const value = (chosen ?? doctorDraft).trim();
    if (value === doctorFor(weekIso)) return;
    setActionError(null);
    try {
      await api.putWeek({ weekStart: weekIso, doctor: value });
      setWeeks((ws) => [
        ...ws.filter((w) => w.weekStart !== weekIso),
        { weekStart: weekIso, doctor: value },
      ]);
      toast.success(value ? `Médecin de la semaine : ${value}` : 'Médecin de la semaine effacé');
    } catch (err) {
      setActionError(errMessage(err));
    }
  }

  // ‹ / Aujourd’hui / › — rendered in the header AND between the last grid and
  // the palette, so later weeks are reachable without scrolling back up.
  const weekNav = (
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
  );

  return (
    <div>
      <div className="page-header">
        <h1>Horaire</h1>
        <div className="week-controls">
          {weekNav}
          <div className="seg-control" role="group" aria-label="Nombre de semaines affichées">
            {WEEKS_SHOWN_OPTIONS.map((n) => (
              <button
                key={n}
                type="button"
                className={`seg-option${weeksShown === n ? ' seg-active' : ''}`}
                aria-pressed={weeksShown === n}
                onClick={() => changeWeeksShown(n)}
              >
                {n}
              </button>
            ))}
          </div>
        </div>
      </div>

      {actionError && <ErrorBox message={actionError} />}

      {loading ? (
        <Loading label="Chargement de l’horaire…" />
      ) : error ? (
        <ErrorBox message={error} onRetry={() => { setLoading(true); void load(); }} />
      ) : (
        <>
          {weekMondays.map((weekMonday) => {
            const weekIso = toIsoDate(weekMonday);
            const days = weekdaysOf(weekMonday);
            const doctor = doctorFor(weekIso);
            return (
          <div key={weekIso} className="week-block">
          <div className="week-bar">
            <span className="week-label">{weekLabel(weekMonday)}</span>
            {doctorOptions.length > 0 && (!doctor || editingDoctorWeek === weekIso) ? (
              <select
                className="doctor-input doctor-select"
                aria-label="Médecin de la semaine"
                // Legacy free-text value that matches no option: shown, disabled, preselected
                value={doctor && !doctorOptions.includes(doctor) ? `${LEGACY_DOCTOR}${doctor}` : doctor}
                autoFocus={editingDoctorWeek === weekIso}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v.startsWith(LEGACY_DOCTOR)) return;
                  void saveDoctor(weekIso, v);
                }}
                onBlur={() => {
                  if (editingDoctorWeek === weekIso) {
                    cancelDoctorEdit.current = true;
                    void saveDoctor(weekIso);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') e.currentTarget.blur();
                }}
              >
                {doctor ? (
                  <>
                    {!doctorOptions.includes(doctor) && (
                      <option value={`${LEGACY_DOCTOR}${doctor}`} disabled>
                        {doctor}
                      </option>
                    )}
                    <option value="">— Effacer —</option>
                  </>
                ) : (
                  <option value="" disabled>
                    Médecin de la semaine…
                  </option>
                )}
                {doctorOptions.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            ) : editingDoctorWeek === weekIso ? (
              <input
                type="text"
                className="doctor-input"
                value={doctorDraft}
                placeholder="Médecin de la semaine"
                aria-label="Médecin de la semaine"
                autoFocus
                onChange={(e) => setDoctorDraft(e.target.value)}
                onBlur={() => void saveDoctor(weekIso)}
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
                onClick={() => startDoctorEdit(weekIso)}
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
                        assignment && highlightId && assignment.patientId === highlightId
                          ? 'cell-highlight'
                          : '',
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
          </div>
            );
          })}

          <div className="week-nav-bottom">{weekNav}</div>

          <section className="palette" aria-label="Patients actifs">
            <div className="palette-head">
              <div className="seg-control" role="group" aria-label="Tri des patients">
                {PATIENT_SORT_OPTIONS.map(([mode, label]) => (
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
                        className="palette-edit-btn"
                        aria-label={`Modifier ${patientFullName(p)}`}
                        title="Modifier"
                        // Never feed the row's drag/tap-assign machinery
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditFor(p);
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
                          <path d="M11.3 2.2a1.6 1.6 0 0 1 2.3 0l.2.2a1.6 1.6 0 0 1 0 2.3L6 12.5l-3.3.8.8-3.3z" />
                          <path d="M10.2 3.5l2.3 2.3" />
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
                        <PatientSubline patient={p} withFileNumber />
                        {count > 0 && (
                          <span
                            className="palette-count"
                            title={
                              count > 1
                                ? `${count} cases attribuées dans la période affichée`
                                : '1 case attribuée dans la période affichée'
                            }
                          >
                            {count}
                          </span>
                        )}
                      </button>
                      <span className="palette-freq">{formatFrequencyRatio(p.frequency)}</span>
                      <span className="palette-last">{formatTreatmentDate(p.lastTreatment)}</span>
                      <span className="palette-last">{formatTreatmentDate(p.nextTreatment)}</span>
                    </div>
                  );
                })}
              </div>
            )}
            <p className="palette-hint">
              Touchez une case vide puis un patient (ou l’inverse), ou maintenez une carte puis
              glissez-la vers une case. Touchez une case attribuée pour la retirer. Touchez un
              patient pour surligner ses cases dans la grille.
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

      {editFor && (
        <PatientFormDialog
          patient={editFor}
          onSaved={onPatientSaved}
          onClose={() => setEditFor(null)}
        />
      )}
    </div>
  );
}
