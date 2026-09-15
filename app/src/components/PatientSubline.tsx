import type { Patient } from '../types';

interface PatientSublineProps {
  patient: Patient;
  /** Prepend the file number to the first line (palette only — the tables have their own column). */
  withFileNumber?: boolean;
}

/**
 * Discreet detail lines rendered under a patient's name, shared by the palette
 * card, the Patients table and the print roster: "<dossier> · <médecin traitant>"
 * (each part only when set) then the scheduling preferences. Renders nothing
 * when there is nothing to show.
 */
export function PatientSubline({ patient, withFileNumber = false }: PatientSublineProps) {
  const head = [withFileNumber ? patient.fileNumber : null, patient.attendingPhysician]
    .filter((s): s is string => !!s && s.trim().length > 0)
    .join(' · ');
  const prefs = patient.preferences?.trim() ?? '';
  if (!head && !prefs) return null;
  return (
    <>
      {head && <span className="patient-sub">{head}</span>}
      {prefs && <span className="patient-sub patient-sub-prefs">{prefs}</span>}
    </>
  );
}
