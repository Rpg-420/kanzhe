'use client';

/**
 * "Export my library" — the account-level download.
 *
 * `GET /me/export` is authenticated and answers with a JSON attachment, so the
 * token is sent explicitly (the shared client is not involved: this needs the
 * raw Response to build a Blob). The file is named `kanzhe-export-YYYY-MM-DD.json`
 * for the same reason the API names it that way — two exports on different days
 * must not collide.
 *
 * Signed out the endpoint is a 401, so the button is disabled instead of
 * offering a download that can only fail.
 */
import { useState } from 'react';
import { API, authHeaders } from '../api';
import { IconDownload } from '../components/Icons';
import { useLocale } from '../i18n';

/** Body of a failed response, if it carried a readable reason. */
async function errorReason(res: Response): Promise<string | null> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === 'object') {
      const record = body as Record<string, unknown>;
      if (typeof record.error === 'string' && record.error.trim()) return record.error;
      if (typeof record.message === 'string' && record.message.trim()) return record.message;
    }
  } catch {
    /* not JSON — the caller falls back to its own wording */
  }
  return null;
}

export function ExportCard({ signedIn }: { signedIn: boolean }) {
  const { t } = useLocale();
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);

  const run = async () => {
    if (!signedIn || loading) return;
    setLoading(true);
    setFailed(false);
    setMessage('');
    try {
      const res = await fetch(`${API}/api/v1/me/export`, { headers: authHeaders(), signal: AbortSignal.timeout(15_000) });
      if (!res.ok) {
        setFailed(true);
        setMessage((await errorReason(res)) ?? (res.status === 401 ? t('exportNeedsLogin') : t('exportFailed')));
        return;
      }
      const blob = await res.blob();
      if (blob.size === 0) {
        setFailed(true);
        setMessage(t('exportFailed'));
        return;
      }
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `kanzhe-export-${new Date().toISOString().slice(0, 10)}.json`;
      anchor.click();
      // The click is synchronous but the download reads the blob asynchronously;
      // revoking on the next task keeps the URL alive for it and frees it after.
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage(t('exportReady'));
    } catch {
      setFailed(true);
      setMessage(t('exportFailed'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="pref-card">
      <div className="pref-card-head">
        <h3><IconDownload size={16} />{t('exportTitle')}</h3>
      </div>
      <p className="pf-muted">{t('exportDesc')}</p>
      {!signedIn ? (
        <p className="pf-muted">{t('exportNeedsLogin')}</p>
      ) : (
        <div>
          <button
            type="button"
            className="btn-primary"
            onClick={() => void run()}
            disabled={loading}
            aria-busy={loading}
          >
            {loading ? t('exportBusy') : t('exportAction')}
          </button>
        </div>
      )}
      {message && (
        <p
          className={failed ? 'pf-note pf-err' : 'pf-note'}
          role="status"
          aria-live="polite"
        >
          {message}
        </p>
      )}
    </section>
  );
}
