'use client';

/**
 * Per-track advanced tools: loudness/gain, audio fingerprint, MusicBrainz
 * metadata apply, credits and the multi-bitrate variant ladder.
 *
 * Every action calls an existing admin route; nothing here is simulated and
 * nothing claims success before the server answered 2xx.
 */
import { useCallback, useEffect, useState } from 'react';
import type { MessageKey } from '@kanzhe/core';
import { useConfirm } from '../components/confirm-dialog';
import { useLocale } from '../i18n';
import { IconChevronDown, IconChevronUp, IconClose } from '../components/Icons';
import { adminRequest } from './admin-fetch';
import { useAdmin } from './admin-context';
import { btnGhost, h3, input, muted } from './admin-ui';

export interface ToolTrack {
  id: string;
  title: string;
  artistName: string;
  albumTitle?: string | null;
  genre?: string | null;
  releaseYear?: number | null;
  coverUrl: string | null;
  isrc?: string | null;
  gainDb?: number | null;
  peak?: number | null;
}

export interface TrackMetaPatch {
  title?: string;
  artistName?: string;
  albumTitle?: string | null;
  genre?: string | null;
  releaseYear?: number | null;
  coverUrl?: string | null;
  isrc?: string | null;
  gainDb?: number | null;
  peak?: number | null;
}

interface CreditGroup {
  roles: string[];
  credits: Record<string, Array<{ id: string; name: string; source?: string | null }>>;
}

interface VariantRow {
  id: string;
  url: string;
  bitrate: number;
  format: string | null;
  source: string;
  isDefault: boolean;
}

interface MusicBrainzCandidate {
  score: number;
  recordingId: string;
  title: string;
  artist: string;
  release: string | null;
  year: number | null;
  isrc: string | null;
  coverUrl: string | null;
}

interface FingerprintResponse {
  matched?: boolean;
  fingerprint?: string;
  duration?: number;
  acoustidConfigured?: boolean;
  match?: { title?: string; artist?: string; album?: string };
  duplicateCandidate?: { id: string; qualityBitrate?: number } | null;
  track?: { title: string; artistName: string; albumTitle?: string | null };
}

interface MeasureResponse {
  measurement?: { integratedLufs: number; truePeakDb: number; gainDb: number; peak: number };
}

const ROLE_KEYS: Record<string, MessageKey> = {
  lyricist: 'trackToolsRoleLyricist',
  composer: 'trackToolsRoleComposer',
  arranger: 'trackToolsRoleArranger',
  producer: 'trackToolsRoleProducer',
  publisher: 'trackToolsRolePublisher',
  writer: 'trackToolsRoleWriter',
};

const FALLBACK_ROLES = ['lyricist', 'composer', 'arranger', 'producer', 'publisher', 'writer'];

export default function TrackTools({
  track,
  onMeta,
}: {
  track: ToolTrack;
  onMeta: (patch: TrackMetaPatch) => void;
}) {
  const { t: tr, num, dateTime } = useLocale();
  const { canWrite } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const writable = canWrite('tracks');
  const [open, setOpen] = useState(false);

  const [probeBusy, setProbeBusy] = useState(false);
  const [probeMsg, setProbeMsg] = useState('');
  const [probeTone, setProbeTone] = useState<'ok' | 'warn' | 'bad' | ''>('');
  const [probeAt, setProbeAt] = useState('');
  const [probeError, setProbeError] = useState('');

  const [credits, setCredits] = useState<CreditGroup | null>(null);
  const [creditError, setCreditError] = useState('');
  const [creditLoading, setCreditLoading] = useState(false);
  const [creditBusy, setCreditBusy] = useState(false);
  const [creditName, setCreditName] = useState('');
  const [creditRole, setCreditRole] = useState('lyricist');
  const [creditMsg, setCreditMsg] = useState('');

  const [variants, setVariants] = useState<VariantRow[] | null>(null);
  const [variantError, setVariantError] = useState('');
  const [variantLoading, setVariantLoading] = useState(false);
  const [variantBusy, setVariantBusy] = useState('');
  const [variantUrl, setVariantUrl] = useState('');
  const [variantBitrate, setVariantBitrate] = useState('320');
  const [variantSource, setVariantSource] = useState('');
  const [variantMsg, setVariantMsg] = useState('');

  const [gainInput, setGainInput] = useState(track.gainDb != null ? String(track.gainDb) : '');
  const [peakInput, setPeakInput] = useState(track.peak != null ? String(track.peak) : '');
  const [gainBusy, setGainBusy] = useState('');
  const [gainMsg, setGainMsg] = useState('');
  const [gainError, setGainError] = useState('');

  const [fpBusy, setFpBusy] = useState(false);
  const [fpMsg, setFpMsg] = useState('');
  const [fpError, setFpError] = useState('');
  const [fpNote, setFpNote] = useState('');
  const [fpDuplicate, setFpDuplicate] = useState('');

  const [mbTitle, setMbTitle] = useState(track.title);
  const [mbArtist, setMbArtist] = useState(track.artistName);
  const [mbBusy, setMbBusy] = useState(false);
  const [mbApplyBusy, setMbApplyBusy] = useState('');
  const [mbCandidates, setMbCandidates] = useState<MusicBrainzCandidate[] | null>(null);
  const [mbMsg, setMbMsg] = useState('');
  const [mbError, setMbError] = useState('');

  const loadCredits = useCallback(async () => {
    setCreditLoading(true);
    setCreditError('');
    const out = await adminRequest<CreditGroup>(`/tracks/${encodeURIComponent(track.id)}/credits`);
    setCreditLoading(false);
    if (!out.ok || !out.data) {
      setCreditError(out.error ?? tr('error'));
      return;
    }
    setCredits({ roles: out.data.roles ?? FALLBACK_ROLES, credits: out.data.credits ?? {} });
  }, [track.id, tr]);

  const loadVariants = useCallback(async () => {
    setVariantLoading(true);
    setVariantError('');
    const out = await adminRequest<{ variants?: VariantRow[] }>(`/tracks/${encodeURIComponent(track.id)}/variants`);
    setVariantLoading(false);
    if (!out.ok || !out.data) {
      setVariantError(out.error ?? tr('error'));
      return;
    }
    setVariants(out.data.variants ?? []);
  }, [track.id, tr]);

  useEffect(() => {
    if (!open) return;
    void loadCredits();
    void loadVariants();
  }, [open, loadCredits, loadVariants]);

  async function reprobeStream() {
    if (probeBusy) return;
    setProbeBusy(true);
    setProbeMsg('');
    setProbeError('');
    setProbeAt('');
    const out = await adminRequest<{
      probe?: { status: 'healthy' | 'dead' | 'unchecked'; hasMeasuredStream: boolean; lastProbedAt: string; duration: number | null };
    }>(`/admin/tracks/${encodeURIComponent(track.id)}/reprobe`, { method: 'POST' });
    setProbeBusy(false);
    const p = out.data?.probe;
    if (!out.ok || !p) {
      setProbeError(out.error ?? tr('error'));
      return;
    }
    setProbeTone(p.status === 'healthy' ? 'ok' : p.status === 'dead' ? 'bad' : 'warn');
    setProbeMsg(
      p.status === 'healthy'
        ? tr('trackToolsStreamProbeHealthy')
        : p.status === 'dead'
          ? tr('trackToolsStreamProbeDead')
          : tr('trackToolsStreamProbeUnchecked'),
    );
    setProbeAt(p.lastProbedAt);
  }

  async function saveGain() {
    if (gainBusy) return;
    setGainMsg('');
    setGainError('');
    const rawGain = gainInput.trim();
    const rawPeak = peakInput.trim();
    const gainDb = rawGain === '' ? null : Number(rawGain);
    const peak = rawPeak === '' ? null : Number(rawPeak);
    const gainOk = gainDb === null || (Number.isFinite(gainDb) && gainDb >= -30 && gainDb <= 30);
    const peakOk = peak === null || (Number.isFinite(peak) && peak > 0 && peak <= 4);
    if (!gainOk || !peakOk) {
      setGainError(tr('trackToolsGainInvalid'));
      return;
    }
    setGainBusy('save');
    const out = await adminRequest<{ track?: { gainDb?: number | null; peak?: number | null } }>(
      `/admin/tracks/${encodeURIComponent(track.id)}/gain`,
      { method: 'PATCH', body: { gainDb, peak } },
    );
    setGainBusy('');
    if (!out.ok) {
      setGainError(out.error ?? tr('error'));
      return;
    }
    onMeta({ gainDb: out.data?.track?.gainDb ?? gainDb, peak: out.data?.track?.peak ?? peak });
    setGainMsg(tr('trackToolsGainSaved'));
  }

  async function measureLoudness() {
    if (gainBusy) return;
    setGainMsg('');
    setGainError('');
    setGainBusy('measure');
    const out = await adminRequest<MeasureResponse>(
      `/admin/tracks/${encodeURIComponent(track.id)}/measure-loudness`,
      { method: 'POST' },
    );
    setGainBusy('');
    const m = out.data?.measurement;
    if (!out.ok || !m) {
      setGainError(out.error ?? tr('error'));
      return;
    }
    setGainInput(String(m.gainDb));
    setPeakInput(String(m.peak));
    onMeta({ gainDb: m.gainDb, peak: m.peak });
    setGainMsg(tr('trackToolsMeasured', {
      lufs: num(Math.round(m.integratedLufs * 10) / 10),
      peak: num(Math.round(m.truePeakDb * 10) / 10),
      gain: num(Math.round(m.gainDb * 10) / 10),
    }));
  }

  async function runFingerprint() {
    if (fpBusy) return;
    setFpBusy(true);
    setFpMsg('');
    setFpError('');
    setFpNote('');
    setFpDuplicate('');
    const out = await adminRequest<FingerprintResponse>(
      `/admin/tracks/${encodeURIComponent(track.id)}/fingerprint`,
      { method: 'POST' },
    );
    setFpBusy(false);
    if (!out.ok || !out.data) {
      setFpError(out.error ?? tr('error'));
      return;
    }
    const data = out.data;
    const seconds = num(Math.round(Number(data.duration ?? 0)));
    if (data.matched && data.track) {
      onMeta({
        title: data.track.title,
        artistName: data.track.artistName,
        albumTitle: data.track.albumTitle ?? null,
      });
      setFpMsg(tr('trackToolsFingerprintMatched', {
        title: data.match?.title ?? data.track.title,
        artist: data.match?.artist ?? data.track.artistName,
      }));
      if (data.duplicateCandidate?.id) {
        setFpDuplicate(tr('trackToolsFingerprintDuplicate', { id: data.duplicateCandidate.id }));
      }
    } else if (data.acoustidConfigured === false) {
      setFpMsg(tr('trackToolsFingerprintNoAcoustid', { duration: seconds }));
      if (data.fingerprint) setFpNote(`${data.fingerprint.slice(0, 40)}${data.fingerprint.length > 40 ? '…' : ''}`);
    } else {
      setFpMsg(tr('trackToolsFingerprintNoMatch', { duration: seconds }));
      if (data.fingerprint) setFpNote(`${data.fingerprint.slice(0, 40)}${data.fingerprint.length > 40 ? '…' : ''}`);
    }
  }

  async function searchMusicBrainz() {
    if (mbBusy) return;
    if (!mbTitle.trim()) {
      setMbError(tr('trackToolsMetadataTitle'));
      return;
    }
    setMbBusy(true);
    setMbError('');
    setMbMsg('');
    setMbCandidates(null);
    const params = new URLSearchParams({ title: mbTitle.trim(), artist: mbArtist.trim() });
    const out = await adminRequest<{ candidates?: MusicBrainzCandidate[] }>(`/metadata/musicbrainz?${params.toString()}`);
    setMbBusy(false);
    if (!out.ok || !out.data) {
      setMbError(out.error ?? tr('error'));
      return;
    }
    setMbCandidates(out.data.candidates ?? []);
  }

  async function applyMetadata(candidate: MusicBrainzCandidate) {
    if (mbApplyBusy) return;
    const body: Record<string, unknown> = {};
    if (candidate.year !== null) body.releaseYear = candidate.year;
    if (candidate.isrc) body.isrc = candidate.isrc;
    if (candidate.coverUrl) body.coverUrl = candidate.coverUrl;
    if (Object.keys(body).length === 0) return;
    setMbApplyBusy(candidate.recordingId);
    setMbError('');
    setMbMsg('');
    const out = await adminRequest<{
      track?: { releaseYear?: number | null; isrc?: string | null; coverUrl?: string | null };
    }>(`/admin/tracks/${encodeURIComponent(track.id)}/metadata`, { method: 'POST', body });
    setMbApplyBusy('');
    if (!out.ok) {
      setMbError(out.error ?? tr('error'));
      return;
    }
    onMeta({
      ...(candidate.year !== null ? { releaseYear: candidate.year } : {}),
      ...(candidate.isrc ? { isrc: candidate.isrc } : {}),
      ...(candidate.coverUrl ? { coverUrl: candidate.coverUrl } : {}),
    });
    setMbMsg(tr('trackToolsMetadataApplied'));
  }

  async function addCredit() {
    if (creditBusy) return;
    const name = creditName.trim();
    if (!name || !creditRole) {
      setCreditError(tr('trackToolsCreditRequired'));
      return;
    }
    setCreditBusy(true);
    setCreditError('');
    setCreditMsg('');
    const out = await adminRequest(`/admin/tracks/${encodeURIComponent(track.id)}/credits`, {
      method: 'POST',
      body: { name, role: creditRole },
    });
    setCreditBusy(false);
    if (!out.ok) {
      setCreditError(out.error ?? tr('error'));
      return;
    }
    setCreditName('');
    setCreditMsg(tr('trackToolsCreditAdded'));
    await loadCredits();
  }

  async function removeCredit(id: string) {
    if (creditBusy) return;
    if (!(await confirm(tr('trackToolsCreditDeleteConfirm')))) return;
    setCreditBusy(true);
    setCreditError('');
    setCreditMsg('');
    const out = await adminRequest(`/admin/credits/${encodeURIComponent(id)}`, { method: 'DELETE' });
    setCreditBusy(false);
    if (!out.ok) {
      setCreditError(out.error ?? tr('error'));
      return;
    }
    setCreditMsg(tr('trackToolsCreditDeleted'));
    await loadCredits();
  }

  async function addVariant() {
    if (variantBusy) return;
    const url = variantUrl.trim();
    const bitrate = Number(variantBitrate);
    if (!url || !Number.isFinite(bitrate) || bitrate <= 0) {
      setVariantError(`${tr('trackToolsVariantUrl')} / ${tr('trackToolsVariantBitrate')}`);
      return;
    }
    setVariantBusy('add');
    setVariantError('');
    setVariantMsg('');
    const out = await adminRequest(`/admin/tracks/${encodeURIComponent(track.id)}/variants`, {
      method: 'POST',
      body: { url, bitrate, ...(variantSource.trim() ? { source: variantSource.trim() } : {}) },
    });
    setVariantBusy('');
    if (!out.ok) {
      setVariantError(out.error ?? tr('error'));
      return;
    }
    setVariantUrl('');
    setVariantSource('');
    setVariantMsg(tr('trackToolsVariantAdded'));
    await loadVariants();
  }

  async function promoteVariant(id: string) {
    if (variantBusy) return;
    setVariantBusy(`promote:${id}`);
    setVariantError('');
    setVariantMsg('');
    const out = await adminRequest(`/admin/tracks/${encodeURIComponent(track.id)}/variants/${encodeURIComponent(id)}/promote`, {
      method: 'POST',
    });
    setVariantBusy('');
    if (!out.ok) {
      setVariantError(out.error ?? tr('error'));
      return;
    }
    setVariantMsg(tr('trackToolsVariantPromoted'));
    await loadVariants();
  }

  async function removeVariant(id: string) {
    if (variantBusy) return;
    if (!(await confirm(tr('trackToolsVariantDeleteConfirm')))) return;
    setVariantBusy(`delete:${id}`);
    setVariantError('');
    setVariantMsg('');
    const out = await adminRequest(`/admin/tracks/${encodeURIComponent(track.id)}/variants/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    setVariantBusy('');
    if (!out.ok) {
      setVariantError(out.error ?? tr('error'));
      return;
    }
    setVariantMsg(tr('trackToolsVariantDeleted'));
    await loadVariants();
  }

  const roles = credits?.roles?.length ? credits.roles : FALLBACK_ROLES;
  const grouped = credits?.credits ?? {};
  const creditRows = Object.entries(grouped).filter(([, list]) => list.length > 0);
  const roleLabel = (role: string) => {
    const key = ROLE_KEYS[role];
    return key ? tr(key) : role;
  };
  const isrcLabel = track.isrc?.trim() ? track.isrc : tr('trackToolsMetadataNoIsrc');

  return (
    <div style={{ display: 'grid', gap: 8 }}>
      {dialog}
      <div>
        <button
          type="button"
          style={{ ...btnGhost, display: 'inline-flex', alignItems: 'center', gap: 6 }}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? <IconChevronUp size={15} /> : <IconChevronDown size={15} />}
          {tr('trackToolsToggle')}
        </button>
      </div>

      {open && (
        <div style={{ display: 'grid', gap: 12, padding: 12, border: '1px solid var(--border)', borderRadius: 12, background: 'var(--card)' }}>
          {/* Stream re-probe */}
          <section style={{ display: 'grid', gap: 6 }}>
            <h4 style={h3}>{tr('trackToolsStreamProbe')}</h4>
            <p style={{ ...muted, margin: 0 }}>{tr('trackToolsStreamProbeNote')}</p>
            {writable && (
              <div>
                <button type="button" style={btnGhost} disabled={probeBusy} onClick={() => void reprobeStream()}>
                  {probeBusy ? tr('loading') : tr('trackToolsStreamProbeRun')}
                </button>
              </div>
            )}
            {probeMsg && (
              <span role="status" style={probeTone === 'bad' ? errNote : probeTone === 'warn' ? warnNote : okNote}>
                {probeMsg}
              </span>
            )}
            {probeAt && <span style={muted}>{tr('trackToolsStreamProbedAt', { time: dateTime(probeAt) })}</span>}
            {probeError && <span role="alert" style={errNote}>{probeError}</span>}
          </section>

          {/* Loudness / gain */}
          <section style={{ display: 'grid', gap: 6 }}>
            <h4 style={h3}>{tr('trackToolsLoudness')}</h4>
            <div className="adm-form-row" style={{ marginBottom: 0 }}>
              <input
                value={gainInput}
                onChange={(e) => setGainInput(e.target.value)}
                aria-label={tr('trackToolsGainDb')}
                placeholder={tr('trackToolsGainDb')}
                dir="ltr"
                inputMode="decimal"
                style={{ ...input, flex: '1 1 160px' }}
              />
              <input
                value={peakInput}
                onChange={(e) => setPeakInput(e.target.value)}
                aria-label={tr('trackToolsPeak')}
                placeholder={tr('trackToolsPeak')}
                dir="ltr"
                inputMode="decimal"
                style={{ ...input, flex: '1 1 160px' }}
              />
              <button type="button" style={btnGhost} disabled={gainBusy !== ''} onClick={() => void saveGain()}>
                {gainBusy === 'save' ? '…' : tr('trackToolsGainSave')}
              </button>
              <button type="button" style={btnGhost} disabled={gainBusy !== ''} onClick={() => void measureLoudness()}>
                {gainBusy === 'measure' ? tr('loading') : tr('trackToolsMeasure')}
              </button>
            </div>
            {gainMsg && <span role="status" style={okNote}>{gainMsg}</span>}
            {gainError && <span role="alert" style={errNote}>{gainError}</span>}
          </section>

          {/* Fingerprint */}
          <section style={{ display: 'grid', gap: 6 }}>
            <h4 style={h3}>{tr('trackToolsFingerprint')}</h4>
            <p style={{ ...muted, margin: 0 }}>{tr('trackToolsFingerprintDesc')}</p>
            <div>
              <button type="button" style={btnGhost} disabled={fpBusy} onClick={() => void runFingerprint()}>
                {fpBusy ? tr('loading') : tr('trackToolsFingerprintRun')}
              </button>
            </div>
            {fpMsg && <span role="status" style={okNote}>{fpMsg}</span>}
            {fpDuplicate && <span role="status" style={warnNote}>{fpDuplicate}</span>}
            {fpNote && <span className="adm-mono" dir="ltr" style={muted}>{fpNote}</span>}
            {fpError && <span role="alert" style={errNote}>{fpError}</span>}
          </section>

          {/* MusicBrainz */}
          <section style={{ display: 'grid', gap: 6 }}>
            <h4 style={h3}>{tr('trackToolsMetadata')}</h4>
            <p style={{ ...muted, margin: 0 }}>{tr('trackToolsMetadataNote')}</p>
            <p style={{ ...muted, margin: 0 }}>{tr('trackToolsMetadataCurrentIsrc', { isrc: isrcLabel })}</p>
            <div className="adm-form-row" style={{ marginBottom: 0 }}>
              <input
                value={mbTitle}
                onChange={(e) => setMbTitle(e.target.value)}
                aria-label={tr('trackToolsMetadataTitle')}
                placeholder={tr('trackToolsMetadataTitle')}
                style={{ ...input, flex: '1 1 180px' }}
              />
              <input
                value={mbArtist}
                onChange={(e) => setMbArtist(e.target.value)}
                aria-label={tr('trackToolsMetadataArtist')}
                placeholder={tr('trackToolsMetadataArtist')}
                style={{ ...input, flex: '1 1 180px' }}
              />
              <button type="button" style={btnGhost} disabled={mbBusy} onClick={() => void searchMusicBrainz()}>
                {mbBusy ? tr('trackToolsMetadataSearching') : tr('trackToolsMetadataSearch')}
              </button>
            </div>
            {mbCandidates !== null && mbCandidates.length === 0 && !mbBusy && (
              <span style={muted}>{tr('trackToolsMetadataEmpty')}</span>
            )}
            {mbCandidates !== null && mbCandidates.length > 0 && (
              <ul style={list}>
                {mbCandidates.map((c) => {
                  const canApply = c.year !== null || Boolean(c.isrc) || Boolean(c.coverUrl);
                  return (
                    <li key={c.recordingId} style={listRow}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 600 }}>{c.title} · {c.artist}</div>
                        <div style={muted}>
                          {[c.release, c.year !== null ? num(c.year) : null, c.isrc].filter(Boolean).join(' · ') || tr('dash')}
                          {` · ${num(c.score)}`}
                        </div>
                      </div>
                      {c.coverUrl && (
                        <img src={c.coverUrl} alt="" width={38} height={38} style={{ borderRadius: 6, objectFit: 'cover' }} />
                      )}
                      <button
                        type="button"
                        style={btnGhost}
                        disabled={!canApply || mbApplyBusy !== ''}
                        onClick={() => void applyMetadata(c)}
                      >
                        {mbApplyBusy === c.recordingId ? '…' : tr('trackToolsMetadataApply')}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {mbMsg && <span role="status" style={okNote}>{mbMsg}</span>}
            {mbError && <span role="alert" style={errNote}>{mbError}</span>}
          </section>

          {/* Credits */}
          <section style={{ display: 'grid', gap: 6 }}>
            <h4 style={h3}>{tr('trackToolsCredits')}</h4>
            {creditLoading && <span style={muted}>{tr('loading')}</span>}
            {!creditLoading && credits && creditRows.length === 0 && <span style={muted}>{tr('trackToolsCreditsEmpty')}</span>}
            {creditRows.length > 0 && (
              <ul style={list}>
                {creditRows.map(([role, entries]) => (
                  <li key={role} style={listRow}>
                    <b style={{ minWidth: 84 }}>{roleLabel(role)}</b>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, flex: 1 }}>
                      {entries.map((c) => (
                        <span key={c.id} style={chip}>
                          {c.name}
                          <button
                            type="button"
                            aria-label={`${tr('deleteAction')}: ${c.name}`}
                            style={chipDelete}
                            disabled={creditBusy}
                            onClick={() => void removeCredit(c.id)}
                          >
                            <IconClose size={12} />
                          </button>
                        </span>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <div className="adm-form-row" style={{ marginBottom: 0 }}>
              <select
                value={creditRole}
                onChange={(e) => setCreditRole(e.target.value)}
                aria-label={tr('trackToolsCreditRole')}
                style={{ ...input, flex: '0 1 180px' }}
              >
                {roles.map((role) => <option key={role} value={role}>{roleLabel(role)}</option>)}
              </select>
              <input
                value={creditName}
                onChange={(e) => setCreditName(e.target.value)}
                aria-label={tr('trackToolsCreditName')}
                placeholder={tr('trackToolsCreditName')}
                style={{ ...input, flex: '1 1 180px' }}
              />
              <button type="button" style={btnGhost} disabled={creditBusy} onClick={() => void addCredit()}>
                {tr('trackToolsCreditAdd')}
              </button>
            </div>
            {creditMsg && <span role="status" style={okNote}>{creditMsg}</span>}
            {creditError && <span role="alert" style={errNote}>{creditError}</span>}
          </section>

          {/* Variants */}
          <section style={{ display: 'grid', gap: 6 }}>
            <h4 style={h3}>{tr('trackToolsVariants')}</h4>
            <p style={{ ...muted, margin: 0 }}>{tr('trackToolsVariantNote')}</p>
            {variantLoading && <span style={muted}>{tr('loading')}</span>}
            {!variantLoading && variants && variants.length === 0 && <span style={muted}>{tr('trackToolsVariantsEmpty')}</span>}
            {variants && variants.length > 0 && (
              <ul style={list}>
                {variants.map((v) => (
                  <li key={v.id} style={listRow}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                        <span>{num(v.bitrate)} kbps</span>
                        <span style={muted}>{v.source}{v.format ? ` · ${v.format}` : ''}</span>
                        {v.isDefault && <span style={{ ...chip, color: 'var(--accent-text)' }}>{tr('trackToolsVariantDefault')}</span>}
                      </div>
                      <div className="adm-mono" dir="ltr" style={urlText}>{v.url}</div>
                    </div>
                    {!v.isDefault && v.id !== 'default' && (
                      <>
                        <button
                          type="button"
                          style={btnGhost}
                          disabled={variantBusy !== ''}
                          onClick={() => void promoteVariant(v.id)}
                        >
                          {variantBusy === `promote:${v.id}` ? '…' : tr('trackToolsVariantPromote')}
                        </button>
                        <button
                          type="button"
                          style={{ ...btnGhost, color: 'var(--danger-fg)' }}
                          disabled={variantBusy !== ''}
                          onClick={() => void removeVariant(v.id)}
                        >
                          {variantBusy === `delete:${v.id}` ? '…' : tr('deleteAction')}
                        </button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <div className="adm-form-row" style={{ marginBottom: 0 }}>
              <input
                value={variantUrl}
                onChange={(e) => setVariantUrl(e.target.value)}
                aria-label={tr('trackToolsVariantUrl')}
                placeholder={tr('trackToolsVariantUrl')}
                dir="ltr"
                style={{ ...input, flex: '2 1 240px' }}
              />
              <input
                value={variantBitrate}
                onChange={(e) => setVariantBitrate(e.target.value)}
                aria-label={tr('trackToolsVariantBitrate')}
                placeholder={tr('trackToolsVariantBitrate')}
                dir="ltr"
                inputMode="numeric"
                style={{ ...input, flex: '0 1 120px' }}
              />
              <input
                value={variantSource}
                onChange={(e) => setVariantSource(e.target.value)}
                aria-label={tr('trackToolsVariantSource')}
                placeholder={tr('trackToolsVariantSource')}
                dir="ltr"
                style={{ ...input, flex: '0 1 130px' }}
              />
              <button type="button" style={btnGhost} disabled={variantBusy !== ''} onClick={() => void addVariant()}>
                {variantBusy === 'add' ? tr('loading') : tr('trackToolsVariantAdd')}
              </button>
            </div>
            {variantMsg && <span role="status" style={okNote}>{variantMsg}</span>}
            {variantError && <span role="alert" style={errNote}>{variantError}</span>}
          </section>
        </div>
      )}
    </div>
  );
}

const list: React.CSSProperties = { listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 6 };
const listRow: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', padding: '6px 8px', border: '1px solid var(--border)', borderRadius: 8 };
const chip: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 4, padding: '5px 8px', borderRadius: 999, border: '1px solid var(--border)', background: 'var(--bg)', fontSize: 12 };
const chipDelete: React.CSSProperties = { background: 'transparent', border: 0, color: 'var(--danger-fg)', cursor: 'pointer', font: 'inherit', padding: '0 4px', minWidth: 24, minHeight: 24 };
const okNote: React.CSSProperties = { color: 'var(--accent-text)', fontSize: 12.5 };
const warnNote: React.CSSProperties = { color: 'var(--warning)', fontSize: 12.5 };
const errNote: React.CSSProperties = { color: 'var(--danger-fg)', fontSize: 12.5 };
const urlText: React.CSSProperties = { color: 'var(--muted)', fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
