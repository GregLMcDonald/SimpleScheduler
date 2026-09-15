import type { ArchiveReasonCode, Frequency, Patient } from '../types';
import { loadPref, savePref } from './prefs';

/** "3 fois / semaine" or "1 fois / 2 semaines" */
export function formatFrequency(f: Frequency): string {
  if (f.perWeeks === 1) {
    return `${f.times} fois / semaine`;
  }
  return `${f.times} fois / ${f.perWeeks} semaines`;
}

/** "1 / 3 sem." or "4 / sem." — compact print form. */
export function formatFrequencyCompact(f: Frequency): string {
  return f.perWeeks === 1 ? `${f.times} / sem.` : `${f.times} / ${f.perWeeks} sem.`;
}

/** "3:1" — X treatments per period of Y weeks (compact form). */
export function formatFrequencyRatio(f: Frequency): string {
  return `${f.times}:${f.perWeeks}`;
}

/** Whole days between two treatments: floor(7·Y/X). */
export function frequencyIntervalDays(f: Frequency): number {
  return Math.floor((f.perWeeks * 7) / f.times);
}

/** "2" — interval in days (bare number, compact form). */
export function formatFrequencyInterval(f: Frequency): string {
  return String(frequencyIntervalDays(f));
}

/** "12 mars 2026"-style short date for a purge timestamp. */
function shortDeletedDate(deletedAt: string | null): string | null {
  if (!deletedAt) return null;
  const d = new Date(`${deletedAt.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('fr-CA', { day: 'numeric', month: 'long', year: 'numeric' }).format(d);
}

/**
 * "Marie Tremblay" — first name then last name; a purged patient renders as
 * "Patient supprimé (le <date>)" (standardized — CONTRACT.md).
 */
export function patientFullName(p: Patient): string {
  if (p.status === 'supprime' || (!p.firstName && !p.lastName)) {
    const date = shortDeletedDate(p.deletedAt);
    return date ? `Patient supprimé (le ${date})` : 'Patient supprimé';
  }
  return `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim();
}

/** French labels for the archive motif checklist (CONTRACT.md, Archive semantics). */
export const ARCHIVE_REASON_OPTIONS: readonly [ArchiveReasonCode, string][] = [
  ['abandon_tx', 'Abandon du traitement'],
  ['cessation_md', 'Cessation par le MD traitant'],
  ['autre', 'Autre'],
];

// French collation: accents sort with their base letter (É with E), case-insensitive.
const collator = new Intl.Collator('fr-CA', { sensitivity: 'base' });

export function sortPatientsByName(patients: Patient[]): Patient[] {
  return [...patients].sort((a, b) =>
    collator.compare(
      `${a.lastName ?? ''} ${a.firstName ?? ''}`,
      `${b.lastName ?? ''} ${b.firstName ?? ''}`,
    ),
  );
}

/** Patient sort modes: family name, first name, or most-frequent-first. */
export type PatientSort = 'nom' | 'prenom' | 'freq';

export const PATIENT_SORT_OPTIONS: readonly [PatientSort, string][] = [
  ['nom', 'Nom'],
  ['prenom', 'Pré.'],
  ['freq', 'Fréq.'],
];

// One shared preference for every patient list (palette and Patients page),
// namespaced per user; the pre-namespacing global key is the migration fallback.
const PATIENT_SORT_PREF = 'paletteSort';
const PATIENT_SORT_LEGACY_KEY = 'horaire.paletteSort';

export function loadPatientSort(sub: string | null): PatientSort {
  const v = loadPref(sub, PATIENT_SORT_PREF, PATIENT_SORT_LEGACY_KEY);
  return v === 'prenom' || v === 'freq' ? v : 'nom';
}

export function savePatientSort(sub: string | null, mode: PatientSort) {
  savePref(sub, PATIENT_SORT_PREF, mode);
}

/** Treatments per week, for frequency ordering (3:1 → 3, 1:2 → 0.5). */
export function treatmentsPerWeek(f: Frequency): number {
  return f.times / f.perWeeks;
}

/** Display name per sort mode: 'nom' → "Tremblay, Marie"; others → "Marie Tremblay". */
export function patientDisplayName(p: Patient, mode: PatientSort): string {
  if (p.status === 'supprime' || (!p.firstName && !p.lastName)) {
    return patientFullName(p);
  }
  if (mode === 'nom') {
    return [p.lastName, p.firstName].filter(Boolean).join(', ');
  }
  return `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim();
}

export function sortPatients(patients: Patient[], mode: PatientSort): Patient[] {
  const byFirstLast = (a: Patient, b: Patient) =>
    collator.compare(
      `${a.firstName ?? ''} ${a.lastName ?? ''}`,
      `${b.firstName ?? ''} ${b.lastName ?? ''}`,
    );
  return [...patients].sort((a, b) => {
    if (mode === 'nom') {
      return collator.compare(
        `${a.lastName ?? ''} ${a.firstName ?? ''}`,
        `${b.lastName ?? ''} ${b.firstName ?? ''}`,
      );
    }
    if (mode === 'freq') {
      const diff = treatmentsPerWeek(b.frequency) - treatmentsPerWeek(a.frequency);
      if (diff !== 0) return diff;
    }
    return byFirstLast(a, b);
  });
}
