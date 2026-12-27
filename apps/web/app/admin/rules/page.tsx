'use client';

/**
 * /admin/rules - the auto-playlist rule builder (Phase 6).
 *
 * One screen for the whole lifecycle: list the stored rules, run one now, create
 * or edit one, delete one. The form validates exactly what `parseRule` on the
 * server validates (integers in range, a required limit, and a real filter or an
 * explicit order), so a happy-path submit is never a 400 - the panel still
 * prints the server's own `{ error }` when it is one (a duplicate name is a 409).
 *
 * Two reads at most: the rule table, and nothing else - the item count comes
 * from the last run this screen did, because the list endpoint does not carry it.
 */
import { useCallback, useState } from 'react';
import Link from 'next/link';
import { localeTag } from '@kanzhe/core';
import { useConfirm } from '../../components/confirm-dialog';
import { useLocale } from '../../i18n';
import { relativeTime } from '../../relative-time';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import {
  AdminGate,
  AdminLoading,
  AdminSection,
  EmptyState,
  btn,
  btnGhost,
  formGrid,
  input,
  msgStyle,
  muted,
  srOnly,
  table,
  td,
  th,
} from '../admin-ui';
import type { PlaylistRuleRow } from '../types';

/** Mirrors `apps/api/src/playlist-rules.ts` - keep the two in step. */
const NAME_MIN = 2;
const NAME_MAX = 80;
const LIMIT_MIN = 1;
const LIMIT_MAX = 200;
const MIN_PLAYS_MAX = 100_000;
const DAYS_MIN = 1;
const DAYS_MAX = 3_650;
const ARTIST_MAX = 120;
/** The five ingest keys the API accepts, plus "any". */
const SOURCE_KEYS = ['tehranmusic', 'mifamusic', 'nex1music', 'irmusic', 'radiojavan'] as const;
const ANY_SOURCE = 'any';

type RuleSort = 'plays' | 'recent' | 'title';
type RuleSchedule = 'daily' | 'weekly' | 'manual';

interface RuleBody {
  source?: string;
  artistName?: string;
  minPlays?: number;
  days?: number;
  limit: number;
  sort?: RuleSort;
}

interface FormState {
  name: string;
  schedule: RuleSchedule;
  source: string;
  artistName: string;
  minPlays: string;
  days: string;
  limit: string;
  sort: '' | RuleSort;
}

/** Form state for the "new rule" mode; the limit starts at the common default. */
function emptyForm(): FormState {
  return { name: '', schedule: 'daily', source: ANY_SOURCE, artistName: '', minPlays: '', days: '', limit: '20', sort: '' };
}

function formFor(rule: PlaylistRuleRow): FormState {
  const spec = rule.rule ?? {};
  return {
    name: rule.name,
    schedule: rule.schedule,
    source: spec.source ?? ANY_SOURCE,
    artistName: spec.artistName ?? '',
    minPlays: spec.minPlays === undefined ? '' : String(spec.minPlays),
    days: spec.days === undefined ? '' : String(spec.days),
    limit: spec.limit === undefined ? '' : String(spec.limit),
    sort: spec.sort === 'plays' || spec.sort === 'recent' || spec.sort === 'title' ? spec.sort : '',
  };
}

type Validation = { ok: true; body: { name: string; schedule: RuleSchedule; rule: RuleBody } } | { ok: false; error: string };

/**
 * The client half of the server's validator. Deliberately strict in the same
 * places: an empty number is "not provided", a whole number out of range is an
 * error, and a rule with no filter *and* no explicit order is refused.
 */
function validate(form: FormState, t: (key: 'ruleErrName' | 'ruleErrLimit' | 'ruleErrMinPlays' | 'ruleErrDays' | 'ruleErrArtist' | 'ruleErrEmpty', params?: Record<string, string>) => string, num: (n: number) => string): Validation {
  const name = form.name.trim();
  if (name.length < NAME_MIN || name.length > NAME_MAX) {
    return { ok: false, error: t('ruleErrName', { min: num(NAME_MIN), max: num(NAME_MAX) }) };
  }

  const limitRaw = form.limit.trim();
  const limit = Number(limitRaw);
  if (limitRaw === '' || !Number.isInteger(limit) || limit < LIMIT_MIN || limit > LIMIT_MAX) {
    return { ok: false, error: t('ruleErrLimit', { min: num(LIMIT_MIN), max: num(LIMIT_MAX) }) };
  }

  const rule: RuleBody = { limit };

  const playsRaw = form.minPlays.trim();
  if (playsRaw !== '') {
    const minPlays = Number(playsRaw);
    if (!Number.isInteger(minPlays) || minPlays < 0 || minPlays > MIN_PLAYS_MAX) {
      return { ok: false, error: t('ruleErrMinPlays', { min: num(0), max: num(MIN_PLAYS_MAX) }) };
    }
    // `minPlays: 0` constrains nothing; the server treats it the same way, so
    // sending it would only add noise.
    if (minPlays > 0) rule.minPlays = minPlays;
  }

  const daysRaw = form.days.trim();
  if (daysRaw !== '') {
    const days = Number(daysRaw);
    if (!Number.isInteger(days) || days < DAYS_MIN || days > DAYS_MAX) {
      return { ok: false, error: t('ruleErrDays', { min: num(DAYS_MIN), max: num(DAYS_MAX) }) };
    }
    rule.days = days;
  }

  const artistName = form.artistName.trim();
  if (artistName.length > ARTIST_MAX) {
    return { ok: false, error: t('ruleErrArtist', { max: num(ARTIST_MAX) }) };
  }
  if (artistName) rule.artistName = artistName;

  if (form.source !== ANY_SOURCE && (SOURCE_KEYS as readonly string[]).includes(form.source)) {
    rule.source = form.source;
  }

  if (form.sort !== '') rule.sort = form.sort;

  const hasFilter = rule.source !== undefined || rule.artistName !== undefined
    || rule.minPlays !== undefined || rule.days !== undefined;
  if (!hasFilter && rule.sort === undefined) {
    return { ok: false, error: t('ruleErrEmpty') };
  }
  return { ok: true, body: { name, schedule: form.schedule, rule } };
}

/** The create/edit form. Module scope so its inputs never remount mid-typing. */
function RuleForm({ mode, ruleId, initial, onSaved, onCancel }: {
  mode: 'create' | 'edit';
  /** The row an edit PATCHes; ignored when creating. */
  ruleId: string | null;
  initial: FormState;
  onSaved: (name: string) => void;
  onCancel: () => void;
}) {
  const { t: tr, num } = useLocale();
  const { setMsg } = useAdmin();
  const [form, setForm] = useState<FormState>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<{ count: number; tracks: Array<{ id: string; title: string; artistName: string; source: string }> } | null>(null);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setPreview(null);
  };

  const runPreview = async () => {
    const parsed = validate({ ...form, name: form.name.trim() || 'preview' }, tr, num);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setPreviewing(true);
    setError(null);
    const res = await adminRequest<{ count: number; tracks: Array<{ id: string; title: string; artistName: string; source: string }> }>(
      '/admin/playlist-rules/preview',
      { method: 'POST', body: { rule: parsed.body.rule } },
    );
    setPreviewing(false);
    if (res.ok && res.data) {
      setPreview(res.data);
    } else {
      setError(res.error ?? tr('error'));
    }
  };

  const save = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    const parsed = validate(form, tr, num);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setBusy(true);
    setError(null);
    const res = await adminRequest<{ rule?: PlaylistRuleRow }>(
      mode === 'edit' && ruleId ? `/admin/playlist-rules/${ruleId}` : '/admin/playlist-rules',
      { method: mode === 'edit' && ruleId ? 'PATCH' : 'POST', body: parsed.body },
    );
    setBusy(false);
    if (!res.ok) {
      // The server's own sentence: `limit must be …`, `A rule with that name
      // already exists.`, …
      setError(res.error ?? tr('error'));
      return;
    }
    setMsg(mode === 'edit' ? tr('ruleUpdated', { name: parsed.body.name }) : tr('ruleCreated', { name: parsed.body.name }));
    onSaved(parsed.body.name);
  };

  return (
    <form onSubmit={(e) => void save(e)} style={formGrid}>
      <div className="jm-cols-2">
        <div>
          <label htmlFor="jm-rule-name" style={label}>{tr('ruleName')}</label>
          <input
            id="jm-rule-name"
            value={form.name}
            onChange={(e) => set('name', e.target.value)}
            placeholder={tr('ruleNamePlaceholder')}
            maxLength={NAME_MAX}
            style={input}
          />
        </div>
        <div>
          <label htmlFor="jm-rule-schedule" style={label}>{tr('ruleSchedule')}</label>
          <select
            id="jm-rule-schedule"
            value={form.schedule}
            onChange={(e) => set('schedule', e.target.value as RuleSchedule)}
            style={input}
          >
            <option value="daily">{tr('ruleScheduleDaily')}</option>
            <option value="weekly">{tr('ruleScheduleWeekly')}</option>
            <option value="manual">{tr('ruleScheduleManual')}</option>
          </select>
        </div>
      </div>

      <div className="jm-cols-2">
        <div>
          <label htmlFor="jm-rule-source" style={label}>{tr('ruleSource')}</label>
          <select
            id="jm-rule-source"
            value={form.source}
            onChange={(e) => set('source', e.target.value)}
            style={input}
            dir="ltr"
          >
            <option value={ANY_SOURCE}>{tr('ruleSourceAny')}</option>
            {SOURCE_KEYS.map((key) => <option key={key} value={key}>{key}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="jm-rule-artist" style={label}>{tr('ruleArtist')}</label>
          <input
            id="jm-rule-artist"
            value={form.artistName}
            onChange={(e) => set('artistName', e.target.value)}
            placeholder={tr('ruleArtistPlaceholder')}
            maxLength={ARTIST_MAX}
            style={input}
          />
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
        <div>
          <label htmlFor="jm-rule-minplays" style={label}>{tr('ruleMinPlays')}</label>
          <input
            id="jm-rule-minplays"
            type="number"
            min={0}
            max={MIN_PLAYS_MAX}
            step={1}
            value={form.minPlays}
            onChange={(e) => set('minPlays', e.target.value)}
            style={input}
            dir="ltr"
          />
        </div>
        <div>
          <label htmlFor="jm-rule-days" style={label}>{tr('ruleDays')}</label>
          <input
            id="jm-rule-days"
            type="number"
            min={DAYS_MIN}
            max={DAYS_MAX}
            step={1}
            value={form.days}
            onChange={(e) => set('days', e.target.value)}
            style={input}
            dir="ltr"
          />
        </div>
        <div>
          <label htmlFor="jm-rule-limit" style={label}>{tr('ruleLimit')}</label>
          <input
            id="jm-rule-limit"
            type="number"
            min={LIMIT_MIN}
            max={LIMIT_MAX}
            step={1}
            value={form.limit}
            onChange={(e) => set('limit', e.target.value)}
            style={input}
            dir="ltr"
            required
          />
        </div>
      </div>

      <div>
        <label htmlFor="jm-rule-sort" style={label}>{tr('ruleSort')}</label>
        <select
          id="jm-rule-sort"
          value={form.sort}
          onChange={(e) => set('sort', e.target.value as '' | RuleSort)}
          style={{ ...input, maxWidth: 260 }}
        >
          <option value="">{tr('ruleSortDefault')}</option>
          <option value="plays">{tr('ruleSortPlays')}</option>
          <option value="recent">{tr('ruleSortRecent')}</option>
          <option value="title">{tr('ruleSortTitle')}</option>
        </select>
      </div>

      {error && <p role="alert" style={{ margin: 0, color: 'var(--danger-fg)', fontSize: 12 }} dir="auto">{error}</p>}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button style={btn} disabled={busy}>
          {mode === 'edit' ? tr('ruleSave') : tr('ruleCreate')}
        </button>
        <button type="button" style={btnGhost} disabled={previewing} onClick={() => void runPreview()}>
          {previewing ? tr('loading') : tr('adminRulePreview')}
        </button>
        {mode === 'edit' && <button type="button" style={btnGhost} onClick={onCancel}>{tr('cancel')}</button>}
      </div>
      {preview && (
        <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 10, padding: '10px 12px', fontSize: 13 }}>
          <div style={{ fontWeight: 700, marginBottom: 6 }}>
            {tr('adminRulePreviewCount', { n: num(preview.count) })}
          </div>
          {preview.tracks.length > 0 && (
            <ul style={{ margin: 0, paddingInlineStart: 18, color: 'var(--muted)' }}>
              {preview.tracks.map((t) => (
                <li key={t.id}>{t.title} · {t.artistName} ({t.source})</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </form>
  );
}

export default function RulesPage() {
  const { t: tr, num, dateTime, locale } = useLocale();
  const { canWrite, busy, setBusy, setMsg } = useAdmin();
  const { confirm, dialog } = useConfirm();
  // Every /admin/playlist-rules route is gated with tracks:write on the API.
  const allowed = canWrite('tracks');
  const writable = canWrite('tracks');

  const res = useResource<{ rules?: PlaylistRuleRow[] }>(allowed ? '/admin/playlist-rules' : null);
  const rules = res.data?.rules ?? [];

  const [editing, setEditing] = useState<PlaylistRuleRow | null>(null);
  /** Form identity, so switching between "new" and a row remounts with fresh state. */
  const [formKey, setFormKey] = useState(0);
  const [runs, setRuns] = useState<Record<string, { tracks: number; playlistId: string }>>({});
  const [lastRun, setLastRun] = useState<{ name: string; tracks: number; playlistId: string } | null>(null);

  const startCreate = useCallback(() => {
    setEditing(null);
    setFormKey((k) => k + 1);
  }, []);

  const startEdit = useCallback((rule: PlaylistRuleRow) => {
    setEditing(rule);
    setFormKey((k) => k + 1);
  }, []);

  const run = async (rule: PlaylistRuleRow) => {
    if (busy) return;
    setBusy(rule.id);
    setMsg('');
    const out = await adminRequest<{ playlistId?: string; tracks?: number }>(
      `/admin/playlist-rules/${rule.id}/run`,
      { method: 'POST' },
    );
    setBusy('');
    if (!out.ok) {
      setMsg(out.error ?? tr('error'), 'error');
      return;
    }
    const tracks = out.data?.tracks ?? 0;
    const playlistId = out.data?.playlistId ?? '';
    setRuns((prev) => ({ ...prev, [rule.id]: { tracks, playlistId } }));
    setLastRun({ name: rule.name, tracks, playlistId });
    setMsg(tracks > 0
      ? tr('ruleRunOk', { name: rule.name, n: num(tracks) })
      : tr('ruleRunEmpty', { name: rule.name }));
    res.retry();
  };

  const remove = async (rule: PlaylistRuleRow) => {
    if (busy) return;
    if (!(await confirm(tr('ruleDeleteConfirm', { name: rule.name })))) return;
    setBusy(rule.id);
    setMsg('');
    const out = await adminRequest(`/admin/playlist-rules/${rule.id}`, { method: 'DELETE' });
    setBusy('');
    if (!out.ok) {
      setMsg(out.error ?? tr('error'), 'error');
      return;
    }
    setMsg(tr('ruleDeleted', { name: rule.name }), 'ok');
    if (editing?.id === rule.id) startCreate();
    res.retry();
  };

  const toggleEnabled = async (rule: PlaylistRuleRow) => {
    if (busy) return;
    setBusy(rule.id);
    setMsg('');
    const out = await adminRequest(`/admin/playlist-rules/${rule.id}`, {
      method: 'PATCH',
      body: { enabled: !rule.enabled },
    });
    setBusy('');
    if (!out.ok) {
      setMsg(out.error ?? tr('error'), 'error');
      return;
    }
    setMsg(
      rule.enabled ? tr('ruleDisabledMsg', { name: rule.name }) : tr('ruleEnabledMsg', { name: rule.name }),
      'ok',
    );
    res.retry();
  };

  const now = Date.now();
  const tag = localeTag(locale);

  return (
    <AdminGate allow={allowed}>
      {dialog}
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />

      {res.data !== null && (
        <AdminSection title={tr('rulePlaylistsTitle')}>
          <p style={{ ...muted, marginTop: 0 }}>{tr('rulePlaylistsDesc')}</p>
                    <div className="adm-table-wrap">
<table style={table} aria-labelledby="rules-caption">
            <caption id="rules-caption" style={srOnly}>{tr('rulePlaylistsTitle')}</caption>
            <thead>
              <tr>
                <th scope="col" style={th}>{tr('colName')}</th>
                <th scope="col" style={th}>{tr('ruleSchedule')}</th>
                <th scope="col" style={th}>{tr('enabled')}</th>
                <th scope="col" style={th}>{tr('colLastRun')}</th>
                <th scope="col" style={th}>{tr('colItems')}</th>
                <th scope="col" style={th}>{tr('colActions')}</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((rule) => {
                const last = runs[rule.id];
                const when = rule.lastRunAt ? relativeTime(rule.lastRunAt, tag, now) : null;
                return (
                  <tr key={rule.id}>
                    <td style={td}>{rule.name}</td>
                    <td style={td}>
                      {rule.schedule === 'daily' ? tr('ruleScheduleDaily')
                        : rule.schedule === 'weekly' ? tr('ruleScheduleWeekly')
                          : tr('ruleScheduleManual')}
                    </td>
                    <td style={{ ...td, color: rule.enabled ? 'var(--accent)' : 'var(--muted)' }}>
                      {rule.enabled ? tr('enabled') : tr('disabled')}
                    </td>
                    <td style={td} title={rule.lastRunAt ? dateTime(rule.lastRunAt) : undefined}>
                      {when ?? tr('dash')}
                    </td>
                    <td style={td} title={last ? tr('ruleLastItems', { n: num(last.tracks) }) : undefined}>
                      {last ? num(last.tracks) : tr('dash')}
                    </td>
                    <td style={td}>
                      {writable && (
                        <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
                          <button type="button" style={btnGhost} disabled={busy !== ''} onClick={() => void toggleEnabled(rule)}>
                            {rule.enabled ? tr('disableSource') : tr('enableSource')}
                          </button>
                          <button type="button" style={btnGhost} disabled={busy !== ''} onClick={() => void run(rule)}>
                            {busy === rule.id ? tr('runningAction') : tr('ruleRunNow')}
                          </button>
                          <button type="button" style={btnGhost} disabled={busy !== ''} onClick={() => startEdit(rule)}>{tr('edit')}</button>
                          <button type="button" style={btnGhost} disabled={busy !== ''} onClick={() => void remove(rule)}>
                            {tr('deleteAction')}
                          </button>
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
          {rules.length === 0 && <EmptyState title={tr('ruleNoRules')} />}

          {/* The last run is kept on screen: an operator needs to see how many
              tracks a rule actually produced, and open the playlist it built. */}
          {lastRun && (
            <p style={{ ...msgStyle, marginTop: 12, marginBottom: 0 }} role="status">
              {lastRun.tracks > 0
                ? tr('ruleRunOk', { name: lastRun.name, n: num(lastRun.tracks) })
                : tr('ruleRunEmpty', { name: lastRun.name })}
              {lastRun.playlistId && (
                <>
                  {' '}
                  <Link href={`/playlist/${lastRun.playlistId}`} style={{ color: 'var(--accent)' }}>
                    {tr('ruleOpenPlaylist')}
                  </Link>
                </>
              )}
            </p>
          )}
        </AdminSection>
      )}

      {writable && res.data !== null && (
        <AdminSection
          title={editing ? tr('ruleEditTitle') : tr('ruleNewTitle')}
          actions={editing ? <button type="button" style={btnGhost} disabled={busy !== ''} onClick={startCreate}>{tr('cancel')}</button> : undefined}
        >
          <RuleForm
            key={`${editing?.id ?? 'new'}:${formKey}`}
            mode={editing ? 'edit' : 'create'}
            ruleId={editing?.id ?? null}
            initial={editing ? formFor(editing) : emptyForm()}
            onSaved={() => {
              startCreate();
              res.retry();
            }}
            onCancel={startCreate}
          />
        </AdminSection>
      )}
    </AdminGate>
  );
}

const label: React.CSSProperties = { display: 'block', color: 'var(--muted)', fontSize: 12, marginBottom: 4 };
