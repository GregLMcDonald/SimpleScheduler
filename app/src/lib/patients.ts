import type { Frequency, Patient } from '../types';

/** "3 fois / semaine" or "1 fois / 2 semaines" */
export function formatFrequency(f: Frequency): string {
  if (f.perWeeks === 1) {
    return `${f.times} fois / semaine`;
  }
  return `${f.times} fois / ${f.perWeeks} semaines`;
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

/** "Marie Tremblay" — first name then last name; safe for a purged patient. */
export function patientFullName(p: Patient): string {
  if (p.status === 'supprime' || (!p.firstName && !p.lastName)) {
    return 'Patient supprimé';
  }
  return `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim();
}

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

// One shared preference for every patient list (palette and Patients page).
const PATIENT_SORT_KEY = 'horaire.paletteSort';

export function loadPatientSort(): PatientSort {
  try {
    const v = localStorage.getItem(PATIENT_SORT_KEY);
    return v === 'prenom' || v === 'freq' ? v : 'nom';
  } catch {
    return 'nom';
  }
}

export function savePatientSort(mode: PatientSort) {
  try {
    localStorage.setItem(PATIENT_SORT_KEY, mode);
  } catch {
    // local storage unavailable — preference not persisted
  }
}

/** Treatments per week, for frequency ordering (3:1 → 3, 1:2 → 0.5). */
export function treatmentsPerWeek(f: Frequency): number {
  return f.times / f.perWeeks;
}

/** Display name per sort mode: 'nom' → "Tremblay, Marie"; others → "Marie Tremblay". */
export function patientDisplayName(p: Patient, mode: PatientSort): string {
  if (p.status === 'supprime' || (!p.firstName && !p.lastName)) {
    return 'Patient supprimé';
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
