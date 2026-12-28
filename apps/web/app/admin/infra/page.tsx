'use client';

/**
 * /admin/infra — operations health for the parts of the platform that live
 * outside the web request: the off-Iran archive workers (Altare sandbox),
 * archive queues per source, daily archive success age, stream-link health and
 * the search zero-hit signal. The same numbers are sent once a day to the admin
 * bot (Telegram + Bale) by runInfraDigest() on the API side.
 */
import { useLocale } from '../../i18n';
import { IconRefresh } from '../../components/Icons';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import {
  AdminGate,
  AdminLoading,
  AdminSection,
  btnGhost,
  srOnly,
  table,
  td,
  th,
  h3,
  statCard,
  statGrid,
  statValue,
} from '../admin-ui';

interface SourceRow { source: string; total: number; archived: number; skipped: number; pending: number }
interface Infra {
  at: string;
  tracks: { total: number; public: number; hidden: number; added24h: number };
  plays24h: number;
  sources: SourceRow[];
  media: { objects: number; audio: number; covers: number; audioSize: string; coverSize: string };
  lastArchivedAt: string | null;
  linkHealth: { at: string; checked: number; broken: number; samples?: Array<{ id: string; title?: string; url?: string }> } | null;
  zeroHitSearches7d: number;
}

const pageWrap: React.CSSProperties = { maxWidth: 1040, padding: '8px 0 40px' };
const card: React.CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 16, padding: 16 };

function ago(iso: string | null, num: (n: number) => string): string {
  if (!iso) return 'ثبت نشده';
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 120) return `${num(mins)} دقیقه پیش`;
  if (mins < 2880) return `${num(Math.round(mins / 60))} ساعت پیش`;
  return `${num(Math.round(mins / 1440))} روز پیش`;
}

export default function InfraHealthPage() {
  const { num } = useLocale();
  const { canRead } = useAdmin();
  const allowed = canRead('tracks');
  const res = useResource<{ ok: boolean; infra: Infra }>(allowed ? '/admin/infra' : null);
  const infra = res.data?.infra ?? null;

  const cards: Array<[string, string]> = infra
    ? [
        ['کل ترک‌ها', num(infra.tracks.total)],
        ['عمومی / مخفی', `${num(infra.tracks.public)} / ${num(infra.tracks.hidden)}`],
        ['افزوده‌شده ۲۴ ساعت اخیر', num(infra.tracks.added24h)],
        ['پخش ۲۴ ساعت اخیر', num(infra.plays24h)],
        ['فایل صوتی آرشیو', `${num(infra.media.audio)} (${infra.media.audioSize})`],
        ['کاور آرشیو', `${num(infra.media.covers)} (${infra.media.coverSize})`],
        ['آخرین آرشیو موفق', ago(infra.lastArchivedAt, num)],
        ['جستجوی بی‌نتیجه (۷ روز)', num(infra.zeroHitSearches7d)],
      ]
    : [];

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />

      {infra && (
        <div style={pageWrap}>
          <AdminSection
            title="سلامت زیرساخت"
            actions={
              <button type="button" onClick={res.retry} style={btnGhost} title="بروزرسانی">
                <IconRefresh size={14} /> بروزرسانی
              </button>
            }
          >
            <div style={{ ...statGrid, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
              {cards.map(([label, value]) => (
                <div key={label} style={statCard}>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>{label}</div>
                  <div style={statValue}>{value}</div>
                </div>
              ))}
            </div>
            <p style={{ margin: '10px 0 0', fontSize: 12, color: 'var(--muted)' }} dir="ltr">
              snapshot {infra.at.slice(0, 19).replace('T', ' ')} UTC
            </p>
          </AdminSection>

          <AdminSection title="صف آرشیو بر اساس منبع">
            <div style={card}>
              <h3 style={h3}>وضعیت آرشیو صدا</h3>
              <div className="adm-table-wrap">
                <table style={table}>
                  <caption style={srOnly}>صف آرشیو بر اساس منبع</caption>
                  <thead>
                    <tr>
                      <th scope="col" style={th}>منبع</th>
                      <th scope="col" style={th}>کل</th>
                      <th scope="col" style={th}>آرشیوشده</th>
                      <th scope="col" style={th}>مانده</th>
                      <th scope="col" style={th}>ردشده</th>
                    </tr>
                  </thead>
                  <tbody>
                    {infra.sources.map((row) => (
                      <tr key={row.source}>
                        <td style={td} dir="ltr"><code>{row.source}</code></td>
                        <td style={td}>{num(row.total)}</td>
                        <td style={td}>{num(row.archived)}</td>
                        <td style={td}>{num(row.pending)}</td>
                        <td style={td}>{num(row.skipped)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </AdminSection>

          <AdminSection title="سلامت لینک‌های استریم">
            <div style={card}>
              {infra.linkHealth ? (
                <>
                  <p style={{ margin: '0 0 8px', fontSize: 13 }}>
                    آخرین بررسی: <span dir="ltr">{infra.linkHealth.at.slice(0, 16).replace('T', ' ')}</span> ·
                    {' '}{num(infra.linkHealth.checked)} لینک · <strong style={{ color: infra.linkHealth.broken ? 'var(--danger-fg)' : undefined }}>{num(infra.linkHealth.broken)} خراب</strong>
                  </p>
                  {infra.linkHealth.samples && infra.linkHealth.samples.length > 0 && (
                    <div className="adm-table-wrap">
                      <table style={table}>
                        <thead>
                          <tr>
                            <th scope="col" style={th}>عنوان</th>
                            <th scope="col" style={th}>شناسه</th>
                          </tr>
                        </thead>
                        <tbody>
                          {infra.linkHealth.samples.map((s, i) => (
                            <tr key={`${s.id}-${i}`}>
                              <td style={td}>{(s.title ?? '').slice(0, 60)}</td>
                              <td style={td} dir="ltr"><code style={{ fontSize: 11 }}>{s.id.slice(0, 8)}</code></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              ) : (
                <p style={{ margin: 0, fontSize: 13, color: 'var(--muted)' }}>
                  هنوز گزارشی از جوب هفتگی سلامت لینک ثبت نشده است.
                </p>
              )}
            </div>
          </AdminSection>
        </div>
      )}
    </AdminGate>
  );
}
