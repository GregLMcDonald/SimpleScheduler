import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { useApi } from '../api/client';
import { ErrorBox, Loading } from '../components/Feedback';
import { formatLongDate, formatShortDate } from '../lib/dates';
import type { AppUser, Holiday } from '../types';

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Une erreur inattendue est survenue.';
}

export function SettingsPage() {
  const api = useApi();
  const [infoBlock, setInfoBlock] = useState('');
  const [users, setUsers] = useState<AppUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviting, setInviting] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteSuccess, setInviteSuccess] = useState(false);
  const [editingInitials, setEditingInitials] = useState<string | null>(null); // courriel en édition
  const [initialsDraft, setInitialsDraft] = useState('');
  const [initialsError, setInitialsError] = useState<string | null>(null);
  const initialsCancelled = useRef(false);
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [holidayDate, setHolidayDate] = useState('');
  const [holidayLabel, setHolidayLabel] = useState('');
  const [holidayBusy, setHolidayBusy] = useState(false);
  const [holidayError, setHolidayError] = useState<string | null>(null);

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
    setSaved(false);
    try {
      const res = await api.putSettings({ infoBlock });
      setInfoBlock(res.infoBlock);
      setSaved(true);
    } catch (err) {
      setSaveError(errMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function invite(e: FormEvent) {
    e.preventDefault();
    setInviting(true);
    setInviteError(null);
    setInviteSuccess(false);
    try {
      await api.inviteUser(inviteEmail.trim());
      setInviteSuccess(true);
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
    initialsCancelled.current = false;
    setInitialsDraft(u.initials);
    setEditingInitials(u.email);
  }

  async function saveInitials(email: string) {
    if (initialsCancelled.current) {
      initialsCancelled.current = false;
      return;
    }
    const initials = initialsDraft.trim();
    setEditingInitials(null);
    const current = users.find((u) => u.email === email);
    if (current && current.initials === initials) return; // rien à faire
    try {
      const updated = await api.putUserInitials({ email, initials });
      setUsers((prev) => prev.map((u) => (u.email === email ? updated : u)));
    } catch (err) {
      setInitialsError(errMessage(err));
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
    } catch (err) {
      setHolidayError(errMessage(err));
    } finally {
      setHolidayBusy(false);
    }
  }

  function initialsKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.currentTarget.blur(); // le blur déclenche l'enregistrement
    } else if (e.key === 'Escape') {
      initialsCancelled.current = true;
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
            onChange={(e) => {
              setInfoBlock(e.target.value);
              setSaved(false);
            }}
            aria-label="Informations pour l’équipe"
          />
          {saveError && <ErrorBox message={saveError} />}
          <div className="settings-actions">
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Enregistrement…' : 'Enregistrer'}
            </button>
            {saved && <span className="save-confirm">Enregistré.</span>}
          </div>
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
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.email}>
                    <td>{u.email}</td>
                    <td className="initials-cell">
                      {editingInitials === u.email ? (
                        <input
                          type="text"
                          className="initials-input"
                          value={initialsDraft}
                          maxLength={8}
                          autoFocus
                          aria-label={`Initiales de ${u.email}`}
                          onChange={(e) => setInitialsDraft(e.target.value)}
                          onKeyDown={initialsKeyDown}
                          onBlur={() => void saveInitials(u.email)}
                        />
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
                    <td>{u.status}</td>
                    <td>{formatShortDate(u.createdAt.slice(0, 10))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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
