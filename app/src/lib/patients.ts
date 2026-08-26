import type { Frequency, Patient } from '../types';

/** « 3 fois / semaine » ou « 1 fois / 2 semaines » */
export function formatFrequency(f: Frequency): string {
  if (f.perWeeks === 1) {
    return `${f.times} fois / semaine`;
  }
  return `${f.times} fois / ${f.perWeeks} semaines`;
}

/** « Tremblay, Marie » — noms complets; sécuritaire pour patient purgé. */
export function patientFullName(p: Patient): string {
  if (p.status === 'supprime' || (!p.firstName && !p.lastName)) {
    return 'Patient supprimé';
  }
  return `${p.lastName ?? ''}, ${p.firstName ?? ''}`.replace(/^, |, $/g, '');
}

export function sortPatientsByName(patients: Patient[]): Patient[] {
  return [...patients].sort((a, b) =>
    `${a.lastName ?? ''} ${a.firstName ?? ''}`.localeCompare(
      `${b.lastName ?? ''} ${b.firstName ?? ''}`,
      'fr',
    ),
  );
}
