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

export function sortPatientsByName(patients: Patient[]): Patient[] {
  return [...patients].sort((a, b) =>
    `${a.lastName ?? ''} ${a.firstName ?? ''}`.localeCompare(
      `${b.lastName ?? ''} ${b.firstName ?? ''}`,
      'fr',
    ),
  );
}
