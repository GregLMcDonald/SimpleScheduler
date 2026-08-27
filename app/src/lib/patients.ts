import type { Frequency, Patient } from '../types';

/** « 3 fois / semaine » ou « 1 fois / 2 semaines » */
export function formatFrequency(f: Frequency): string {
  if (f.perWeeks === 1) {
    return `${f.times} fois / semaine`;
  }
  return `${f.times} fois / ${f.perWeeks} semaines`;
}

/** « 3:1 » — X traitements par période de Y semaines (forme compacte). */
export function formatFrequencyRatio(f: Frequency): string {
  return `${f.times}:${f.perWeeks}`;
}

/** Nombre de jours entiers entre deux traitements : floor(7·Y/X). */
export function frequencyIntervalDays(f: Frequency): number {
  return Math.floor((f.perWeeks * 7) / f.times);
}

/** « 2 j » — intervalle en jours (forme compacte). */
export function formatFrequencyInterval(f: Frequency): string {
  return `${frequencyIntervalDays(f)} j`;
}

/** « Marie Tremblay » — prénom puis nom; sécuritaire pour patient purgé. */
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
