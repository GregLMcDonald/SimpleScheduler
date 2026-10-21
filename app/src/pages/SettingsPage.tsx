import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { useApi } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { Modal } from '../components/Modal';
import { ErrorBox, Loading } from '../components/Feedback';
import { useToast } from '../components/Toast';
import { formatLongDate, formatShortDate } from '../lib/dates';
import type { AppUser, Holiday } from '../types';

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Une erreur inattendue est survenue.';
}

/** Cognito statuses in French (raw value shown as tooltip fallback). */
const USER_STATUS_LABELS: Record<string, string> = {
  CONFIRMED: 'Actif',
  FORCE_CHANGE_PASSWORD: 'Invitation envoyée',
  RESET_REQUIRED: 'Réinitialisation requise',
  DELETED: 'Retiré',
};

function userStatusLabel(status: string): string {
  return USER_STATUS_LABELS[status] ?? status;
}

export function SettingsPage() {
  const api = useApi();
  const toast = useToast();
  const { email: ownEmail } = useAuth();
  const [infoBlock, setInfoBlock] = useState('');
  const [showDeletedUsers, setShowDeletedUsers] = useState(false);
  const [deleteFor, setDeleteFor] = useState<AppUser | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [users, setUsers] = useState<AppUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviting, setInviting] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteSuccess, setInviteSuccess] = useState(false);
  const [editingInitials, setEditingInitials] = useState<string | null>(null); // email being edited
  const [initialsDraft, setInitialsDraft] = useState('');
  const [initialsError, setInitialsError] = useState<string | null>(null);
  const [initialsBusy, setInitialsBusy] = useState(false);
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [holidayDate, setHolidayDate] = useState('');
  const [holidayLabel, setHolidayLabel] = useState('');
  const [holidayBusy, setHolidayBusy] = useState(false);
  const [holidayError, setHolidayError] = useState<string | null>(null);
  // "Médecin de la semaine" options (Settings.doctors)
  const [doctors, setDoctors] = useState<string[]>([]);
  const [doctorName, setDoctorName] = useState('');
  const [doctorBusy, setDoctorBusy] = useState(false);
  const [doctorError, setDoctorError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      const [settings, userList, holidayList] = await Promise.all([
        api.getSettings(),
        api.listUsers(),
        api.listHolidays(),
      ]);
      setInfoBlock(settings.infoBlock);
      setDoctors(settings.doctors);
      setUsers(userList);
      setHolidays(holidayList);
    } catch (err) {
      setError(errMessage(err));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveSettings(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    try {
      const res = await api.putSettings({ infoBlock });
      setInfoBlock(res.infoBlock);
      toast.success('Informations pour l’équipe enregistrées');
    } catch (err) {
      setSaveError(errMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function saveDoctors(next: string[], confirmation: string) {
    setDoctorBusy(true);
    setDoctorError(null);
    try {
      const res = await api.putSettings({ doctors: next });
      setDoctors(res.doctors);
      toast.success(confirmation);
      return true;
    } catch (err) {
      setDoctorError(errMessage(err));
      return false;
    } finally {
      setDoctorBusy(false);
    }
  }

  async function addDoctor(e: FormEvent) {
    e.preventDefault();
    const name = doctorName.trim();
    if (!name) return;
    if (doctors.includes(name)) {
      setDoctorError('Ce médecin est déjà dans la liste.');
      return;
    }
    if (await saveDoctors([...doctors, name], `${name} ajouté à la liste`)) setDoctorName('');
  }

  async function invite(e: FormEvent) {
    e.preventDefault();
    setInviting(true);
    setInviteError(null);
    setInviteSuccess(false);
    try {
      await api.inviteUser(inviteEmail.trim());
      setInviteSuccess(true);
      toast.success('Invitation envoyée');
      setInviteEmail('');
      setUsers(await api.listUsers());
    } catch (err) {
      setInviteError(errMessage(err));
    } finally {
      setInviting(false);
    }
  }

  function startEditInitials(u: AppUser) {
    setInitialsError(null);
    setInitialsDraft(u.initials);
    setEditingInitials(u.email);
  }

  // Explicit save (✓ button or Enter) — never on blur, so the user always
  // sees the confirmation toast or the error.
  async function saveInitials(email: string) {
    const initials = initialsDraft.trim();
    const current = users.find((u) => u.email === email);
    if (current && current.initials === initials) {
      setEditingInitials(null); // nothing to do
      return;
    }
    setInitialsBusy(true);
    setInitialsError(null);
    try {
      const updated = await api.putUserInitials({ email, initials });
      setUsers((prev) => prev.map((u) => (u.email === email ? updated : u)));
      setEditingInitials(null);
      toast.success(initials ? `Initiales enregistrées : ${initials}` : 'Initiales effacées');
    } catch (err) {
      setInitialsError(errMessage(err));
    } finally {
      setInitialsBusy(false);
    }
  }

  async function addHoliday(e: FormEvent) {
    e.preventDefault();
    const date = holidayDate;
    const label = holidayLabel.trim();
    if (!date || !label) return;
    setHolidayBusy(true);
    setHolidayError(null);
    try {
      const saved = await api.putHoliday({ date, label });
      setHolidays((prev) =>
        [...prev.filter((h) => h.date !== saved.date), saved].sort((a, b) =>
          a.date.localeCompare(b.date),
        ),
      );
      setHolidayDate('');
      setHolidayLabel('');
      toast.success(`Férié enregistré : ${saved.label} (${formatShortDate(saved.date)})`);
    } catch (err) {
      setHolidayError(errMessage(err));
    } finally {
      setHolidayBusy(false);
    }
  }

  async function deleteHoliday(h: Holiday) {
    if (!window.confirm(`Retirer le férié « ${h.label} » du ${formatShortDate(h.date)} ?`)) {
      return;
    }
    setHolidayBusy(true);
    setHolidayError(null);
    try {
      await api.deleteHoliday({ date: h.date });
      setHolidays((prev) => prev.filter((x) => x.date !== h.date));
      toast.success(`Férié retiré : ${h.label}`);
    } catch (err) {
      setHolidayError(errMessage(err));
    } finally {
      setHolidayBusy(false);
    }
  }

  async function confirmDeleteUser() {
    if (!deleteFor) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.deleteUser(deleteFor.email);
      setDeleteFor(null);
      toast.success('Utilisateur retiré');
      setUsers(await api.listUsers());
    } catch (err) {
      setDeleteError(errMessage(err));
    } finally {
      setDeleting(false);
    }
  }

  function initialsKeyDown(e: KeyboardEvent<HTMLInputElement>, email: string) {
    if (e.key === 'Enter') {
      e.preventDefault();
      void saveInitials(email);
    } else if (e.key === 'Escape') {
      setEditingInitials(null);
    }
  }

  if (loading) {
    return (
      <div>
        <div className="page-header">
          <h1>Réglages</h1>
        </div>
        <Loading label="Chargement des réglages…" />
      </div>
    );
  }

  if (error) {
    return (
      <div>
        <div className="page-header">
          <h1>Réglages</h1>
        </div>
        <ErrorBox message={error} onRetry={() => void load()} />
      </div>
    );
  }

  return (
    <div>
      <div className="page-header">
        <h1>Réglages</h1>
      </div>

      <section className="settings-section">
        <h2>Informations pour l’équipe</h2>
        <p className="section-hint">
          Ce texte est imprimé tel quel à la fin de l’horaire (page Impression).
        </p>
        <form onSubmit={saveSettings}>
          <textarea
            className="info-block-editor"
            rows={8}
            value={infoBlock}
            onChange={(e) => setInfoBlock(e.target.value)}
            aria-label="Informations pour l’équipe"
          />
          {saveError && <ErrorBox message={saveError} />}
          <div className="settings-actions">
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Enregistrement…' : 'Enregistrer'}
            </button>
          </div>
        </form>
      </section>

      <section className="settings-section">
        <h2>Médecins de la semaine</h2>
        <p className="section-hint">
          Ces noms sont proposés dans le sélecteur « Médecin de la semaine » de l’Horaire.
          Retirer un nom ne modifie pas les semaines déjà attribuées.
        </p>
        {doctorError && <ErrorBox message={doctorError} />}
        {doctors.length === 0 ? (
          <p className="empty-state">Aucun médecin inscrit.</p>
        ) : (
          <ul className="holiday-list">
            {doctors.map((d) => (
              <li key={d} className="holiday-row">
                <span className="holiday-name">{d}</span>
                <button
                  type="button"
                  className="btn-link btn-link-danger"
                  disabled={doctorBusy}
                  onClick={() => void saveDoctors(doctors.filter((x) => x !== d), `${d} retiré de la liste`)}
                >
                  Retirer
                </button>
              </li>
            ))}
          </ul>
        )}
        <form className="holiday-form" onSubmit={(e) => void addDoctor(e)}>
          <label className="field field-inline">
            <span>Nom</span>
            <input
              type="text"
              value={doctorName}
              onChange={(e) => {
                setDoctorName(e.target.value);
                setDoctorError(null);
              }}
              placeholder="ex. Dre Tremblay"
              maxLength={120}
              required
            />
          </label>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={doctorBusy || !doctorName.trim()}
          >
            {doctorBusy ? 'Enregistrement…' : 'Ajouter'}
          </button>
        </form>
      </section>

      <section className="settings-section">
        <h2>Utilisateurs</h2>
        {initialsError && <ErrorBox message={initialsError} />}
        {users.length === 0 ? (
          <p className="empty-state">Aucun utilisateur.</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Courriel</th>
                  <th>Initiales</th>
                  <th>Statut</th>
                  <th>Créé le</th>
                  <th className="actions-col">
                    <span className="visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {users
                  .filter((u) => showDeletedUsers || !u.deleted)
                  .map((u) => (
                  <tr
                    key={`${u.email}-${u.deletedAt ?? 'actif'}`}
                    className={u.deleted ? 'row-archived' : undefined}
                  >
                    <td>{u.email}</td>
                    <td className="initials-cell">
                      {u.deleted ? (
                        <span>{u.initials || '—'}</span>
                      ) : editingInitials === u.email ? (
                        <span className="initials-editor">
                          <input
                            type="text"
                            className="initials-input"
                            value={initialsDraft}
                            maxLength={8}
                            autoFocus
                            disabled={initialsBusy}
                            aria-label={`Initiales de ${u.email}`}
                            onChange={(e) => setInitialsDraft(e.target.value)}
                            onKeyDown={(e) => initialsKeyDown(e, u.email)}
                          />
                          <button
                            type="button"
                            className="btn-mini btn-mini-ok"
                            aria-label="Enregistrer les initiales"
                            title="Enregistrer"
                            disabled={initialsBusy}
                            onClick={() => void saveInitials(u.email)}
                          >
                            ✓
                          </button>
                          <button
                            type="button"
                            className="btn-mini"
                            aria-label="Annuler"
                            title="Annuler"
                            disabled={initialsBusy}
                            onClick={() => setEditingInitials(null)}
                          >
                            ✕
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          className={
                            u.initials ? 'initials-display' : 'initials-display initials-empty'
                          }
                          title="Cliquer pour modifier les initiales"
                          aria-label={`Modifier les initiales de ${u.email}`}
                          onClick={() => startEditInitials(u)}
                        >
                          {u.initials || 'Définir…'}
                          <span className="edit-glyph" aria-hidden="true">✎</span>
                        </button>
                      )}
                    </td>
                    <td title={u.status}>{userStatusLabel(u.status)}</td>
                    <td>
                      {u.deleted
                        ? u.deletedAt
                          ? `Retiré le ${formatShortDate(u.deletedAt.slice(0, 10))}`
                          : '—'
                        : formatShortDate(u.createdAt.slice(0, 10))}
                    </td>
                    <td className="actions-cell">
                      {!u.deleted && u.email !== ownEmail && (
                        <button
                          type="button"
                          className="btn-link btn-link-danger"
                          onClick={() => {
                            setDeleteError(null);
                            setDeleteFor(u);
                          }}
                        >
                          Retirer
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {users.some((u) => u.deleted) && (
          <label className="toggle">
            <input
              type="checkbox"
              checked={showDeletedUsers}
              onChange={(e) => setShowDeletedUsers(e.target.checked)}
            />
            Afficher les utilisateurs retirés
          </label>
        )}

        <form className="invite-form" onSubmit={invite}>
          <label className="field field-inline">
            <span>Inviter un utilisateur</span>
            <input
              type="email"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="courriel@exemple.ca"
              required
            />
          </label>
          <button type="submit" className="btn btn-primary" disabled={inviting || !inviteEmail.trim()}>
            {inviting ? 'Envoi…' : 'Inviter'}
          </button>
        </form>
        {inviteError && <ErrorBox message={inviteError} />}
        {inviteSuccess && (
          <p className="feedback feedback-success">
            Invitation envoyée — un mot de passe temporaire a été transmis par courriel.
          </p>
        )}
      </section>

      {deleteFor && (
        <Modal title="Retirer l’utilisateur" onClose={() => setDeleteFor(null)}>
          <p>
            Retirer le compte de <strong>{deleteFor.email}</strong> ?
          </p>
          <p>
            Cette personne ne pourra plus se connecter. Son courriel pourra être invité de
            nouveau plus tard, et l’historique continuera d’afficher ses initiales (ou son
            courriel) pour les actions passées.
          </p>
          {deleteError && <ErrorBox message={deleteError} />}
          <div className="modal-actions">
            <button type="button" className="btn btn-secondary" onClick={() => setDeleteFor(null)}>
              Annuler
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={deleting}
              onClick={() => void confirmDeleteUser()}
            >
              {deleting ? 'Retrait…' : 'Retirer'}
            </button>
          </div>
        </Modal>
      )}

      <section className="settings-section">
        <h2>Jours fériés</h2>
        <p className="section-hint">
          Les fériés sont mis en évidence à l’Horaire et à l’Impression, sans bloquer la
          planification. Enregistrer une date déjà inscrite en modifie le nom.
        </p>
        {holidayError && <ErrorBox message={holidayError} />}
        {holidays.length === 0 ? (
          <p className="empty-state">Aucun jour férié inscrit.</p>
        ) : (
          <ul className="holiday-list">
            {[...holidays]
              .sort((a, b) => a.date.localeCompare(b.date))
              .map((h) => (
                <li key={h.date} className="holiday-row">
                  <span className="holiday-date">{formatLongDate(h.date)}</span>
                  <span className="holiday-name">{h.label}</span>
                  <button
                    type="button"
                    className="btn-link btn-link-danger"
                    disabled={holidayBusy}
                    onClick={() => void deleteHoliday(h)}
                  >
                    Retirer
                  </button>
                </li>
              ))}
          </ul>
        )}

        <form className="holiday-form" onSubmit={addHoliday}>
          <label className="field field-inline">
            <span>Date</span>
            <input
              type="date"
              value={holidayDate}
              onChange={(e) => setHolidayDate(e.target.value)}
              required
            />
          </label>
          <label className="field field-inline">
            <span>Nom</span>
            <input
              type="text"
              value={holidayLabel}
              onChange={(e) => setHolidayLabel(e.target.value)}
              placeholder="ex. Fête du travail"
              required
            />
          </label>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={holidayBusy || !holidayDate || !holidayLabel.trim()}
          >
            {holidayBusy ? 'Enregistrement…' : 'Ajouter'}
          </button>
        </form>
      </section>
    </div>
  );
}
