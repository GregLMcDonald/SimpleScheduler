import { useState, type FormEvent } from 'react';
import type { ArchiveReasonCode } from '../types';
import { ARCHIVE_REASON_OPTIONS } from '../lib/patients';
import { Modal } from './Modal';

interface ArchiveDialogProps {
  /** Display name of the patient being archived. */
  patientName: string;
  busy: boolean;
  error: string | null;
  onConfirm: (body: { reasons: ArchiveReasonCode[]; otherText?: string }) => void;
  onCancel: () => void;
}

/**
 * Archive confirmation with the required motif checklist (CONTRACT.md,
 * Archive semantics). Confirm stays disabled until the motif is valid.
 */
export function ArchiveDialog({ patientName, busy, error, onConfirm, onCancel }: ArchiveDialogProps) {
  const [checked, setChecked] = useState<Set<ArchiveReasonCode>>(new Set());
  const [otherText, setOtherText] = useState('');

  const needsOther = checked.has('autre');
  const valid = checked.size > 0 && (!needsOther || otherText.trim().length > 0);

  function toggle(code: ArchiveReasonCode) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    onConfirm({
      reasons: [...checked],
      ...(needsOther ? { otherText: otherText.trim() } : {}),
    });
  }

  return (
    <Modal title="Archiver le patient" onClose={onCancel}>
      <form onSubmit={submit}>
        <p>
          Archiver <strong>{patientName}</strong> ? Le patient pourra être réactivé depuis la page
          Patients.
        </p>
        <fieldset className="archive-reasons">
          <legend>Motif d’archivage (requis)</legend>
          {ARCHIVE_REASON_OPTIONS.map(([code, label]) => (
            <label key={code} className="archive-reason">
              <input
                type="checkbox"
                checked={checked.has(code)}
                onChange={() => toggle(code)}
              />
              <span>{label}</span>
            </label>
          ))}
          {needsOther && (
            <label className="field archive-other">
              <span>Précisez</span>
              <input
                type="text"
                value={otherText}
                onChange={(e) => setOtherText(e.target.value)}
                maxLength={500}
                required
                autoFocus
              />
            </label>
          )}
        </fieldset>
        {error && (
          <div className="feedback feedback-error" role="alert">
            {error}
          </div>
        )}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>
            Annuler
          </button>
          <button type="submit" className="btn btn-primary" disabled={!valid || busy}>
            {busy ? 'Archivage…' : 'Archiver'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
