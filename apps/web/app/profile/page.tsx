'use client';

/** Public profile & insights — family profiles, follows, release radar, all from real tables. */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import type { Track } from '@jamiomusic/core';
import {
  Button,
  Card,
  MutedText,
  PageHeader,
  SectionTitle,
  chip,
  field,
  listRow,
  mutedText,
  pageWrap,
} from '@jamiomusic/ui';
import { LocaleToggle, useLocale } from '../i18n';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4001';

type Profile = {
  id: string;
  name: string;
  isDefault: boolean;
  kidMode: boolean;
  _count?: { likes: number; plays: number };
};

const iconBtn: React.CSSProperties = {
  background: 'transparent',
  color: 'var(--muted)',
  border: 'none',
  cursor: 'pointer',
  fontSize: 14,
};

export default function ProfilePage() {
  const { t: tr, num, date } = useLocale();
  const [token, setToken] = useState<string | null>(null);
  const [me, setMe] = useState<{ displayName: string; email: string; role: string } | null>(null);
  const [likes, setLikes] = useState<Track[]>([]);
  const [recent, setRecent] = useState<Track[]>([]);
  const [follows, setFollows] = useState<Array<{ id: string; name: string }>>([]);
  const [notifs, setNotifs] = useState<Array<{ trackId: string; title: string; artistName: string; at: string }>>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [activeProfile, setActiveProfile] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [profMsg, setProfMsg] = useState('');
  const [impTitle, setImpTitle] = useState('');
  const [impText, setImpText] = useState('');
  const [impMsg, setImpMsg] = useState('');

  const H = useCallback((): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {}), [token]);

  const load = useCallback(async () => {
    if (!token) return;
    const meR = await fetch(`${API}/api/v1/auth/me`, { headers: H() });
    if (meR.ok) setMe((await meR.json()).user);

    // Family profiles: resolve the active one (saved pick → default → first).
    const profR = await fetch(`${API}/api/v1/profiles`, { headers: H() });
    let profs: Profile[] = [];
    if (profR.ok) {
      profs = ((await profR.json()).profiles ?? []) as Profile[];
      setProfiles(profs);
    }
    let saved: string | null = null;
    try { saved = localStorage.getItem('jm_profile'); } catch {}
    const pick = profs.find((p) => p.id === saved)?.id ?? profs.find((p) => p.isDefault)?.id ?? profs[0]?.id ?? null;
    setActiveProfile(pick);
    if (pick) { try { localStorage.setItem('jm_profile', pick); } catch {} }

    // Likes/history come from the active profile when there is one.
    const likeR = await fetch(pick ? `${API}/api/v1/profiles/${pick}/likes` : `${API}/api/v1/likes`, { headers: H() });
    if (likeR.ok) setLikes((await likeR.json()).tracks ?? []);
    const recR = await fetch(pick ? `${API}/api/v1/profiles/${pick}/history` : `${API}/api/v1/recent`, { headers: H() });
    if (recR.ok) setRecent((await recR.json()).tracks ?? []);
    const folR = await fetch(`${API}/api/v1/follows`, { headers: H() });
    if (folR.ok) setFollows((await folR.json()).artists ?? []);
    const nR = await fetch(`${API}/api/v1/notifications`, { headers: H() });
    if (nR.ok) setNotifs((await nR.json()).notifications ?? []);
  }, [token, H]);

  useEffect(() => {
    const saved = localStorage.getItem('jm_token');
    if (!saved) return;
    setToken(saved);
    load();
  }, [load]);

  const unfollow = async (id: string) => {
    await fetch(`${API}/api/v1/artists/${id}/follow`, { method: 'DELETE', headers: H() });
    load();
  };

  const switchProfile = (id: string) => {
    setActiveProfile(id);
    try { localStorage.setItem('jm_profile', id); } catch {}
    load();
  };

  const createProfile = async () => {
    if (!newName.trim()) return;
    const res = await fetch(`${API}/api/v1/profiles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...H() },
      body: JSON.stringify({ name: newName.trim() }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setProfMsg(d.error ?? tr('profileCreateError')); return; }
    setProfMsg(tr('profileCreated', { name: d.profile.name }));
    setNewName('');
    load();
  };

  const makeDefault = async (id: string) => {
    await fetch(`${API}/api/v1/profiles/${id}/default`, { method: 'POST', headers: H() });
    load();
  };

  const deleteProfile = async (id: string) => {
    const res = await fetch(`${API}/api/v1/profiles/${id}`, { method: 'DELETE', headers: H() });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setProfMsg(d.error ?? tr('profileDeleteError')); return; }
    setProfMsg('');
    load();
  };

  const importPlaylist = async () => {
    if (!impText.trim()) return;
    const res = await fetch(`${API}/api/v1/playlists/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...H() },
      body: JSON.stringify({ title: impTitle, text: impText }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setImpMsg(d.error ?? tr('importError')); return; }
    const unmatched = (d.unmatched ?? []).length;
    setImpMsg(
      tr('imported', { title: d.playlist.title, matched: num((d.matched ?? []).length) }) +
        (unmatched ? tr('unmatchedSuffix', { n: num(unmatched) }) : ''),
    );
    setImpText('');
    setImpTitle('');
  };

  const header = (title: string) => (
    <PageHeader
      title={title}
      right={(
        <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <LocaleToggle />
          <Link href="/" style={{ color: 'var(--accent)' }}>{tr('backToPlayer')}</Link>
        </span>
      )}
    />
  );

  if (!token) {
    return (
      <main id="main" style={pageWrap}>
        {header(tr('profileTitle'))}
        <p style={mutedText}>{tr('profileLoginRequired')}</p>
      </main>
    );
  }

  const activeName = profiles.find((p) => p.id === activeProfile)?.name;

  return (
    <main id="main" style={pageWrap}>
      {header(`${tr('profileTitle')}${me ? `: ${me.displayName}` : ''}`)}

      <Card>
        <SectionTitle>{tr('familyTitle')}</SectionTitle>
        <p style={{ ...mutedText, fontSize: 12, marginTop: 0 }}>{tr('familyDesc')}</p>
        <ul style={{ listStyle: 'none', padding: 0, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {profiles.map((p) => (
            <li key={p.id} style={{ ...chip, display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                onClick={() => switchProfile(p.id)}
                aria-pressed={p.id === activeProfile}
                aria-label={`${p.name} — ${tr('activateProfile')}`}
                style={{
                  background: 'transparent',
                  border: 'none',
                  cursor: 'pointer',
                  fontWeight: p.id === activeProfile ? 700 : 400,
                  color: p.id === activeProfile ? 'var(--accent)' : 'var(--fg)',
                  fontFamily: 'inherit',
                }}
              >
                {p.name}{p.isDefault ? ` ${tr('defaultTag')}` : ''}{p.kidMode ? ` · ${tr('kidTag')}` : ''}
              </button>
              {!p.isDefault && (
                <button onClick={() => makeDefault(p.id)} title={tr('makeDefault')} aria-label={tr('makeDefault')} style={iconBtn}>☆</button>
              )}
              {!p.isDefault && (
                <button onClick={() => deleteProfile(p.id)} title={tr('deleteAction')} aria-label={`${tr('deleteAction')} ${p.name}`} style={iconBtn}>×</button>
              )}
            </li>
          ))}
          {profiles.length === 0 && <li style={mutedText}>{tr('noProfiles')}</li>}
        </ul>
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={tr('newMemberPlaceholder')}
            aria-label={tr('newMemberPlaceholder')}
            style={{ ...field, flex: 1 }}
          />
          <Button onClick={createProfile}>{tr('add')}</Button>
        </div>
        {profMsg && <p style={{ color: 'var(--accent)', fontSize: 13, marginBottom: 0 }} role="status" aria-live="polite">{profMsg}</p>}
      </Card>

      <Card>
        <SectionTitle>{tr('releasesTitle')}</SectionTitle>
        <ul style={{ listStyle: 'none', padding: 0 }}>
          {notifs.map((n) => (
            <li key={n.trackId} style={listRow}>
              <b>{n.artistName}</b> — {n.title}
              <span style={{ ...mutedText, fontSize: 12, marginInlineStart: 8 }}>{date(n.at)}</span>
            </li>
          ))}
          {notifs.length === 0 && <li style={mutedText}>{tr('noReleases')}</li>}
        </ul>
      </Card>

      <Card>
        <SectionTitle>{tr('followedArtistsTitle', { n: num(follows.length) })}</SectionTitle>
        <ul style={{ listStyle: 'none', padding: 0, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {follows.map((a) => (
            <li key={a.id} style={{ ...chip, display: 'flex', alignItems: 'center' }}>
              {a.name}
              <button
                onClick={() => unfollow(a.id)}
                style={{ background: 'transparent', color: 'var(--muted)', border: 'none', cursor: 'pointer', fontSize: 14, marginInlineStart: 6 }}
                title={tr('unfollow')}
                aria-label={`${tr('unfollow')} ${a.name}`}
              >
                ×
              </button>
            </li>
          ))}
          {follows.length === 0 && <li style={mutedText}>{tr('noFollows')}</li>}
        </ul>
      </Card>

      <Card>
        <SectionTitle>{activeName ? tr('statsTitleProfile', { name: activeName }) : tr('statsTitleMe')}</SectionTitle>
        <p style={mutedText}>
          {tr('statsCounts', { likes: num(likes.length), recent: num(recent.length) })}
        </p>
      </Card>

      <Card>
        <SectionTitle>{tr('likedTitle', { n: num(likes.length) })}</SectionTitle>
        <ul style={{ listStyle: 'none', padding: 0 }}>
          {likes.map((track) => <li key={track.id} style={listRow}>♪ {track.title} — <MutedText>{track.artistName}</MutedText></li>)}
          {likes.length === 0 && <li style={mutedText}>{tr('nothingLiked')}</li>}
        </ul>
      </Card>

      <Card>
        <SectionTitle>{tr('recentPlays')}</SectionTitle>
        <ul style={{ listStyle: 'none', padding: 0 }}>
          {recent.map((track) => <li key={track.id} style={listRow}>{track.title} — <MutedText>{track.artistName}</MutedText></li>)}
          {recent.length === 0 && <li style={mutedText}>{tr('noHistory')}</li>}
        </ul>
      </Card>
      <Card>
        <SectionTitle>{tr('importTitle')}</SectionTitle>
        <p style={{ ...mutedText, fontSize: 12, marginTop: 0 }}>{tr('importDesc')}</p>
        <input
          value={impTitle}
          onChange={(e) => setImpTitle(e.target.value)}
          placeholder={tr('importNamePlaceholder')}
          aria-label={tr('importNamePlaceholder')}
          style={{ ...field, marginBottom: 8 }}
        />
        <textarea
          value={impText}
          onChange={(e) => setImpText(e.target.value)}
          placeholder={tr('importTextPlaceholder')}
          aria-label={tr('importTextPlaceholder')}
          rows={5}
          style={{ ...field, width: '100%', boxSizing: 'border-box', marginBottom: 8 }}
        />
        <Button onClick={importPlaylist}>{tr('importAction')}</Button>
        {impMsg && <p style={{ color: 'var(--accent)', fontSize: 13, marginBottom: 0 }} role="status" aria-live="polite">{impMsg}</p>}
      </Card>
    </main>
  );
}
