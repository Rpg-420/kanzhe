'use client';

/**
 * /admin/search — global search across the admin surface.
 *
 * The palette's "search everywhere" row lands here with ?q=. The API answers
 * one group per module the caller may read and drops empty groups, so a module
 * the caller cannot read never appears in the results.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { MessageKey } from '@kanzhe/core';
import { useLocale } from '../../i18n';
import { IconSearch } from '../../components/Icons';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { AdminLoading, AdminSection, EmptyState, srOnly } from '../admin-ui';

interface SearchItem {
  id: string;
  title: string;
  subtitle?: string;
  href: string;
}

type SearchGroupId = 'users' | 'tracks' | 'artists' | 'playlists';

interface SearchGroup {
  id: SearchGroupId;
  items: SearchItem[];
  total: number;
}

interface SearchResponse {
  query: string;
  groups: SearchGroup[];
}

const GROUP_KEYS: Record<SearchGroupId, MessageKey> = {
  users: 'adminSearchGroupUsers',
  tracks: 'adminSearchGroupTracks',
  artists: 'adminSearchGroupArtists',
  playlists: 'adminSearchGroupPlaylists',
};

const MIN_QUERY = 2;

export default function AdminSearchPage() {
  const { t: tr, num } = useLocale();
  const [input, setInput] = useState('');
  const [applied, setApplied] = useState('');
  const [ready, setReady] = useState(false);

  // Read ?q= once on mount. window.location instead of useSearchParams keeps
  // the page out of a Suspense boundary, matching the tracks page.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('q') ?? '';
    setInput(q);
    setApplied(q.trim());
    setReady(true);
  }, []);

  const path = ready && applied.length >= MIN_QUERY
    ? `/admin/search?q=${encodeURIComponent(applied)}`
    : null;
  const results = useResource<SearchResponse>(path);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const q = input.replace(/\s+/g, ' ').trim();
    setApplied(q);
    try {
      const url = new URL(window.location.href);
      if (q) url.searchParams.set('q', q);
      else url.searchParams.delete('q');
      window.history.replaceState(null, '', url.toString());
    } catch {
      /* private mode: the search still works, only the URL is not updated */
    }
  }

  return (
    <>
      <form className="adm-toolbar" role="search" onSubmit={submit} style={{ marginBottom: 14 }}>
        <label htmlFor="adm-global-search" style={srOnly}>{tr('adminSearchTitle')}</label>
        <input
          id="adm-global-search"
          type="search"
          className="adm-input"
          style={{ flex: '1 1 240px', maxWidth: 520 }}
          placeholder={tr('adminSearchPlaceholder')}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          autoComplete="off"
          maxLength={120}
        />
        <button type="submit" className="adm-btn" data-variant="primary">
          <IconSearch size={15} />
          {tr('adminSearchAction')}
        </button>
      </form>

      {applied.length < MIN_QUERY ? (
        <EmptyState title={tr('adminSearchPrompt')} hint={tr('adminSearchHint')} />
      ) : results.status !== 'ok' ? (
        <>
          <AdminLoading status={results.status} />
          <ResourceMessage status={results.status} error={results.error} retry={results.retry} />
        </>
      ) : results.data && results.data.groups.length === 0 ? (
        <EmptyState
          title={tr('adminSearchNoResults', { query: applied })}
          hint={tr('adminSearchHint')}
        />
      ) : (
        results.data?.groups.map((group) => (
          <AdminSection
            key={group.id}
            title={tr(GROUP_KEYS[group.id])}
            actions={(
              <span className="adm-hint">
                {tr('adminSearchGroupTotal', { shown: num(group.items.length), total: num(group.total) })}
              </span>
            )}
          >
            <ul className="adm-list">
              {group.items.map((item) => (
                <li key={item.id}>
                  <Link href={item.href} className="adm-list-item">
                    <span style={{ minWidth: 0, display: 'grid', gap: 2 }}>
                      <strong style={{ fontWeight: 650 }}>{item.title}</strong>
                      {item.subtitle && (
                        <span style={{ color: 'var(--muted)', fontSize: 12 }} dir="auto">{item.subtitle}</span>
                      )}
                    </span>
                    <span aria-hidden="true" style={{ color: 'var(--muted)' }}>←</span>
                  </Link>
                </li>
              ))}
            </ul>
          </AdminSection>
        ))
      )}
    </>
  );
}
