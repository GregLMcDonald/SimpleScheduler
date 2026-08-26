import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from '../api/client';
import { ErrorBox, Loading } from '../components/Feedback';
import { formatDateTime } from '../lib/dates';
import type { AuditEntry } from '../types';

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Une erreur inattendue est survenue.';
}

export function AuditPage() {
  const api = useApi();
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadedRef = useRef(false);

  const loadFirst = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      const res = await api.getAudit(50);
      setEntries(res.entries);
      setCursor(res.cursor);
    } catch (err) {
      setError(errMessage(err));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    void loadFirst();
  }, [loadFirst]);

  async function loadMore() {
    if (!cursor) return;
    setLoadingMore(true);
    setError(null);
    try {
      const res = await api.getAudit(50, cursor);
      setEntries((prev) => [...prev, ...res.entries]);
      setCursor(res.cursor);
    } catch (err) {
      setError(errMessage(err));
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <div>
      <div className="page-header">
        <h1>Historique</h1>
      </div>

      {loading ? (
        <Loading label="Chargement de l’historique…" />
      ) : (
        <>
          {error && <ErrorBox message={error} onRetry={() => void loadFirst()} />}
          {entries.length === 0 && !error ? (
            <p className="empty-state">Aucune activité enregistrée pour l’instant.</p>
          ) : (
            <ul className="audit-list">
              {entries.map((e) => (
                <li key={e.id} className="audit-item">
                  <div className="audit-meta">
                    <span className="audit-time">{formatDateTime(e.timestamp)}</span>
                    <span className="audit-actor">{e.actor}</span>
                  </div>
                  <div className="audit-summary">{e.summary}</div>
                  {e.detail && <div className="audit-detail">{e.detail}</div>}
                </li>
              ))}
            </ul>
          )}
          {cursor && (
            <div className="load-more">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void loadMore()}
                disabled={loadingMore}
              >
                {loadingMore ? 'Chargement…' : 'Charger plus'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
