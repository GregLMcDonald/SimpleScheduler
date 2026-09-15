import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useApi } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { ErrorBox, Loading } from '../components/Feedback';
import {
  addDays,
  formatDdMm,
  formatShortDayMonthName,
  formatLongDate,
  mondayOf,
  parseIsoDate,
  toIsoDate,
  weekLabel,
  weekdaysOf,
} from '../lib/dates';
import { formatFrequencyCompact, patientFullName, sortPatientsByName } from '../lib/patients';
import { loadPref, savePref } from '../lib/prefs';
import type { Holiday, Patient, SlotAssignment, SlotId, WeekInfo } from '../types';

const SLOT_ROWS: SlotId[] = ['R1', 'R2', 'DEP'];

// Number of printed weeks (per-user preference, like the schedule's weeksShown)
const PRINT_WEEKS_PREF = 'printWeeks';

function parsePrintWeeks(v: string | null): number {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 4 ? n : 1;
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Une erreur inattendue est survenue.';
}

export function PrintPage() {
  const api = useApi();
  const { sub } = useAuth();
  // Deep link: /impression?semaines=2 overrides (and seeds) the saved week count.
  const [searchParams] = useSearchParams();
  const weeksParam = searchParams.get('semaines');
  // Default: the current week (the printout is usually made mid-week for the days ahead)
  const [startIso, setStartIso] = useState(() => toIsoDate(mondayOf(new Date())));
  const [weeks, setWeeks] = useState(() =>
    parsePrintWeeks(weeksParam ?? loadPref(sub, PRINT_WEEKS_PREF)),
  );

  function changeWeeks(n: number) {
    setWeeks(n);
    savePref(sub, PRINT_WEEKS_PREF, String(n));
  }
  const [slots, setSlots] = useState<SlotAssignment[]>([]);
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [weekInfos, setWeekInfos] = useState<WeekInfo[]>([]);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [infoBlock, setInfoBlock] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const startMonday = useMemo(() => mondayOf(parseIsoDate(startIso)), [startIso]);
  const weekMondays = useMemo(
    () => Array.from({ length: weeks }, (_, i) => addDays(startMonday, i * 7)),
    [startMonday, weeks],
  );

  const fromIso = toIsoDate(weekMondays[0]);
  const toIsoEnd = toIsoDate(addDays(weekMondays[weekMondays.length - 1], 4));

  const load = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      const [schedule, patientList, settings] = await Promise.all([
        api.getSchedule(fromIso, toIsoEnd),
        api.listPatients(),
        api.getSettings(),
      ]);
      setSlots(schedule.slots);
      setHolidays(schedule.holidays);
      setWeekInfos(schedule.weeks ?? []);
      setPatients(patientList);
      setInfoBlock(settings.infoBlock);
    } catch (err) {
      setError(errMessage(err));
    } finally {
      setLoading(false);
    }
  }, [api, fromIso, toIsoEnd]);

  useEffect(() => {
    void load();
  }, [load]);

  const patientById = useMemo(() => {
    const map = new Map<string, Patient>();
    for (const p of patients) map.set(p.id, p);
    return map;
  }, [patients]);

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

  // Roster: every actif patient, scheduled in the printed range or not
  // (CONTRACT.md, Impression) — the printout doubles as the caseload list.
  const roster = useMemo(
    () => sortPatientsByName(patients.filter((p) => p.status === 'actif')),
    [patients],
  );

  const txDate = (iso: string | null) => (iso ? formatDdMm(iso) : '—');

  // Second roster line: file number, attending physician, preferences — flowed
  // with bullet separators so a row stays two lines whenever possible.
  const rosterDetails = (p: Patient) =>
    [p.fileNumber, p.attendingPhysician, p.preferences]
      .map((s) => s?.trim() ?? '')
      .filter((s) => s.length > 0)
      .join(' • ');

  return (
    <div>
      <div className="page-header no-print">
        <h1>Impression</h1>
        <div className="print-controls">
          <label className="field field-inline">
            <span>Semaine de début</span>
            <input
              type="date"
              value={startIso}
              onChange={(e) => e.target.value && setStartIso(toIsoDate(mondayOf(parseIsoDate(e.target.value))))}
            />
          </label>
          <label className="field field-inline">
            <span>Nombre de semaines</span>
            <select value={weeks} onChange={(e) => changeWeeks(Number(e.target.value))}>
              <option value={1}>1</option>
              <option value={2}>2</option>
              <option value={3}>3</option>
              <option value={4}>4</option>
            </select>
          </label>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => window.print()}
            disabled={loading || !!error}
          >
            Imprimer
          </button>
        </div>
      </div>

      {loading ? (
        <Loading label="Préparation du document…" />
      ) : error ? (
        <ErrorBox message={error} onRetry={() => void load()} />
      ) : (
        <div className="print-document">
          <h1 className="print-title">Horaire des traitements ECT</h1>
          <p className="print-date">Imprimé le {formatLongDate(new Date())}</p>

          {weekMondays.map((monday) => {
            const days = weekdaysOf(monday);
            const mondayIso = toIsoDate(monday);
            const doctor = weekInfos.find((w) => w.weekStart === mondayIso)?.doctor ?? '';
            return (
              <section key={mondayIso} className="print-week">
                <div className="print-week-head">
                  <h2>{weekLabel(monday)}</h2>
                  {doctor && <span className="print-doctor">{doctor}</span>}
                </div>
                <table className="print-table">
                  <thead>
                    <tr>
                      {days.map((day) => {
                        const iso = toIsoDate(day);
                        const holiday = holidayMap.get(iso);
                        return (
                          <th key={iso}>
                            {formatShortDayMonthName(day)}
                            {holiday && (
                              <span className="print-holiday">{holiday.label}</span>
                            )}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {SLOT_ROWS.map((rowId) => (
                      <tr key={rowId}>
                        {days.map((day) => {
                          const iso = toIsoDate(day);
                          const a = slotMap.get(`${iso}#${rowId}`);
                          const p = a ? patientById.get(a.patientId) : undefined;
                          return (
                            <td key={iso}>
                              {a ? (
                                p && p.status !== 'supprime' ? (
                                  <span className="print-name">{patientFullName(p)}</span>
                                ) : (
                                  <span className="print-purged">Supprimé</span>
                                )
                              ) : (
                                ''
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            );
          })}

          <section className="print-roster">
            <h2>Patients actifs</h2>
            {roster.length === 0 ? (
              <p>Aucun patient actif au registre.</p>
            ) : (
              <table className="print-table print-roster-table">
                <thead>
                  <tr>
                    <th>Nom</th>
                    <th>Fréq.</th>
                    <th>Tx dern.</th>
                    <th>Tx proch.</th>
                  </tr>
                </thead>
                <tbody>
                  {roster.map((p) => (
                    <tr key={p.id}>
                      <td className="print-roster-name">
                        <span className="print-name">{patientFullName(p)}</span>
                        {rosterDetails(p) && (
                          <span className="print-roster-details">{rosterDetails(p)}</span>
                        )}
                      </td>
                      <td className="print-freq">{formatFrequencyCompact(p.frequency)}</td>
                      <td className="print-tx">{txDate(p.lastTreatment)}</td>
                      <td className="print-tx">{txDate(p.nextTreatment)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          {infoBlock.trim() && (
            <section className="print-info">
              <h2>Informations pour l’équipe</h2>
              <p className="info-block-text">{infoBlock}</p>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
