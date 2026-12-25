'use client';

/**
 * Live radio — Kanzhe Pro.
 *
 * Five editorial stations, each with its own curated pool (see
 * apps/api/src/live-radio.ts). The page polls only the light station list;
 * pressing play fetches that station's queue and joins the broadcast at the
 * second it is really on air. Listener counts come from the shared heartbeat
 * in `useLiveRadio`, and `?play=<slug>` / `?station=<slug>` opens a link
 * straight into a station.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  DAYPART_LABEL_FA,
  resolveStationLive,
  tehranDaypart,
  useLiveRadio,
} from '../components/use-live-radio';
import { Cover } from '../components/kanzhe-cover';
import { faDigits, fmtTime } from '../components/kanzhe-ui';
import { EqualizerBars, IconHeadphones, IconPause, IconPlay, IconRadio } from '../components/Icons';

function listenersFa(count: number): string {
  return count > 0 ? `${faDigits(count)} نفر در حال شنیدن` : 'اولین شنونده باش';
}

function percentOf(elapsed: number, duration: number): number {
  if (!(duration > 0)) return 0;
  return Math.max(0, Math.min(100, (elapsed / duration) * 100));
}

export default function RadioIndexPage() {
  const {
    stations,
    status,
    error,
    retry,
    busySlug,
    nowMs,
    elapsedAt,
    isStationTuned,
    isStationPlaying,
    tuneIn,
    toggleStation,
  } = useLiveRadio({ tick: true });

  const [tag, setTag] = useState<string | null>(null);
  const deepLinkDone = useRef(false);

  const daypart = useMemo(() => tehranDaypart(nowMs), [nowMs]);

  // Every station resolved against the live clock between polls.
  const views = useMemo(
    () =>
      stations.map((station) => {
        const elapsed = elapsedAt(station, nowMs);
        const live = resolveStationLive(station, elapsed);
        const duration = Number(live.track?.duration) || 0;
        return {
          station,
          live,
          duration,
          percent: percentOf(live.elapsed, duration),
        };
      }),
    [stations, nowMs, elapsedAt],
  );

  // Mood / language chips come from the stations' own metadata.
  const tags = useMemo(() => {
    const out: string[] = [];
    for (const station of stations) {
      for (const t of station.tagsFa ?? []) if (!out.includes(t)) out.push(t);
    }
    return out;
  }, [stations]);

  const activeStation = stations.find((s) => isStationTuned(s.slug)) ?? null;
  const recommended =
    stations.find((s) => (s.dayparts ?? []).includes(daypart)) ?? stations[0] ?? null;
  const featuredSlug = activeStation?.slug ?? recommended?.slug ?? null;
  const featuredView = views.find((v) => v.station.slug === featuredSlug) ?? null;
  const featuredPlaying = featuredSlug ? isStationPlaying(featuredSlug) : false;

  const visibleViews = tag
    ? views.filter((v) => (v.station.tagsFa ?? []).includes(tag))
    : views;

  // `?play=<slug>` or `?station=<slug>`: one automatic tune-in once, after the
  // list tells us the station exists and has something to play.
  useEffect(() => {
    if (deepLinkDone.current || status !== 'ok' || stations.length === 0) return;
    deepLinkDone.current = true;
    let slug = '';
    try {
      const params = new URLSearchParams(window.location.search);
      slug = params.get('play') || params.get('station') || '';
    } catch { /* ignore */ }
    if (!slug) return;
    const match = stations.find((s) => s.slug === slug);
    if (match?.currentTrack) void tuneIn(slug);
  }, [status, stations, tuneIn]);

  const loading = status === 'loading' || status === 'idle';
  const failed = status === 'error';

  return (
    <div className="kr-page">
      <header className="greet-row kr-head">
        <div>
          <h1 className="kr-title">
            <IconRadio size={24} /> رادیو زنده
          </h1>
          <p className="kr-lede">
            پنج ایستگاه ۲۴ ساعته با صف‌های دست‌چین‌شده؛ همه هم‌زمان یک آهنگ را می‌شنوند و تو از همان ثانیهٔ زنده همراهشان می‌شوی.
          </p>
        </div>
        <span className="kr-daypart" title="وقت روز در تهران، برای پیشنهاد ایستگاه مناسب">
          <i aria-hidden="true" />
          الان در تهران: <b>{DAYPART_LABEL_FA[daypart]}</b>
        </span>
      </header>

      {loading && (
        <div role="status" aria-live="polite" aria-label="در حال بارگذاری ایستگاه‌های رادیو">
          <div className="kr-hero kr-skeleton" aria-hidden="true">
            <span className="kr-sk-art" />
            <div className="kr-sk-body">
              <span className="kr-sk-line" style={{ width: '28%' }} />
              <span className="kr-sk-line kr-sk-wide" style={{ width: '62%' }} />
              <span className="kr-sk-line" style={{ width: '44%' }} />
              <span className="kr-sk-line" style={{ width: '34%' }} />
            </div>
          </div>
          <div className="kr-grid" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => (
              <div className="kr-station kr-skeleton" key={i}>
                <span className="kr-sk-line" style={{ width: '38%' }} />
                <div className="kr-sk-row">
                  <span className="kr-sk-art kr-sk-art-sm" />
                  <div className="kr-sk-body">
                    <span className="kr-sk-line" style={{ width: '76%' }} />
                    <span className="kr-sk-line" style={{ width: '52%' }} />
                  </div>
                </div>
                <span className="kr-sk-line" style={{ width: '88%' }} />
                <span className="kr-sk-line kr-sk-bar" style={{ width: '100%' }} />
              </div>
            ))}
          </div>
        </div>
      )}

      {failed && (
        <div className="empty-state" role="alert">
          <IconRadio size={30} />
          <b>ایستگاه‌ها بارگذاری نشدند</b>
          <span>{error || 'اتصال به سرور برقرار نشد. اتصال خود را بررسی کن و دوباره تلاش کن.'}</span>
          <button type="button" className="btn-ghost" onClick={retry}>تلاش دوباره</button>
        </div>
      )}

      {status === 'ok' && stations.length === 0 && (
        <div className="empty-state">
          <IconRadio size={30} />
          <b>هنوز ایستگاهی روی آنتن نیست</b>
          <span>به‌زودی ایستگاه‌های زندهٔ کانژه اینجا ظاهر می‌شوند.</span>
        </div>
      )}

      {status === 'ok' && featuredView && (
        <section
          className={`kr-hero${featuredPlaying ? ' is-live' : ''}`}
          aria-label={activeStation ? 'ایستگاه در حال پخش' : 'ایستگاه پیشنهادی'}
        >
          <div className="kr-hero-art">
            <Cover
              src={featuredView.live.track?.coverUrl}
              alt=""
              seed={`${featuredView.station.slug}-${featuredView.live.track?.title ?? featuredView.station.nameFa}`}
            />
          </div>
          <div className="kr-hero-body">
            <span className="kr-kicker">
              {featuredPlaying ? (
                <>
                  <EqualizerBars active /> در حال پخش
                </>
              ) : (
                <>پیشنهاد الان · {DAYPART_LABEL_FA[daypart]}</>
              )}
            </span>
            <h2>{featuredView.station.nameFa}</h2>
            <p className="kr-hero-sub">{featuredView.station.subtitleFa}</p>

            {featuredView.live.track ? (
              <>
                <p className="kr-hero-track">
                  <b>{featuredView.live.track.title}</b>
                  <span>{featuredView.live.track.artistName}</span>
                </p>
                <div className="kr-hero-progress">
                  <div
                    className="kr-progress"
                    role="progressbar"
                    aria-label={`پیشرفت پخش ${featuredView.station.nameFa}`}
                    aria-valuemin={0}
                    aria-valuemax={Math.round(featuredView.duration)}
                    aria-valuenow={Math.round(featuredView.live.elapsed)}
                  >
                    <span style={{ width: `${featuredView.percent}%` }} />
                  </div>
                  <span className="kr-time tnum">
                    {fmtTime(featuredView.live.elapsed)} / {fmtTime(featuredView.duration)}
                  </span>
                </div>
              </>
            ) : (
              <p className="kr-hero-track">
                <span>این ایستگاه هنوز آهنگی برای پخش ندارد.</span>
              </p>
            )}

            <div className="kr-hero-actions">
              <button
                type="button"
                className="btn-primary"
                onClick={() => void toggleStation(featuredView.station.slug)}
                disabled={busySlug === featuredView.station.slug || !featuredView.live.track}
                aria-label={
                  featuredPlaying
                    ? `توقف پخش ${featuredView.station.nameFa}`
                    : `پخش زندهٔ ${featuredView.station.nameFa}`
                }
              >
                {busySlug === featuredView.station.slug ? (
                  'در حال اتصال…'
                ) : featuredPlaying ? (
                  <>
                    <IconPause size={18} /> توقف پخش
                  </>
                ) : (
                  <>
                    <IconPlay size={18} /> پخش زنده
                  </>
                )}
              </button>
              <span className="kr-hero-listeners">
                <IconHeadphones size={16} /> {listenersFa(featuredView.station.listeners)}
              </span>
            </div>
          </div>
        </section>
      )}

      {status === 'ok' && stations.length > 0 && (
        <>
          <section aria-label="فیلتر حال‌وهوای ایستگاه‌ها">
            <div className="section-head">
              <div>
                <h2>
                  ایستگاه‌ها <span className="sub">{faDigits(visibleViews.length)} از {faDigits(stations.length)} ایستگاه</span>
                </h2>
              </div>
            </div>
            <div className="chips" role="tablist" aria-label="حال‌وهوای ایستگاه">
              <button
                type="button"
                role="tab"
                aria-selected={tag === null}
                className={`chip${tag === null ? ' active' : ''}`}
                onClick={() => setTag(null)}
              >
                همه
              </button>
              {tags.map((t) => (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  aria-selected={tag === t}
                  className={`chip${tag === t ? ' active' : ''}`}
                  onClick={() => setTag(t)}
                >
                  {t}
                </button>
              ))}
            </div>
          </section>

          {visibleViews.length === 0 ? (
            <p className="kr-empty-filter">برای این حال‌وهوا هنوز ایستگاهی نداریم؛ «همه» را بزن.</p>
          ) : (
            <div className="kr-grid">
              {visibleViews.map(({ station: s, live, duration, percent }) => {
                const tuned = isStationTuned(s.slug);
                const playing = isStationPlaying(s.slug);
                const busy = busySlug === s.slug;
                const isPick = (s.dayparts ?? []).includes(daypart);
                const upNext = live.next[0] ?? null;
                return (
                  <article
                    key={s.slug}
                    className={`kr-station${tuned ? ' is-tuned' : ''}${playing ? ' is-playing' : ''}`}
                  >
                    <div className="kr-top">
                      <span className="kr-live"><i aria-hidden="true" /> زنده روی آنتن</span>
                      {isPick && <span className="kr-pick">پیشنهاد الان</span>}
                    </div>

                    <div className="kr-main">
                      <span className="kr-art">
                        <Cover
                          src={live.track?.coverUrl}
                          alt=""
                          seed={`${s.slug}-${live.track?.title ?? s.nameFa}`}
                        />
                      </span>
                      <div className="kr-info">
                        <b className="kr-name">{s.nameFa}</b>
                        <span className="kr-sub">{s.subtitleFa}</span>
                      </div>
                    </div>

                    <div className="kr-now">
                      {live.track ? (
                        <>
                          <b>{live.track.title}</b>
                          <span>{live.track.artistName}</span>
                        </>
                      ) : (
                        <span>هنوز آهنگی برای پخش ندارد</span>
                      )}
                    </div>

                    <div
                      className="kr-progress"
                      role="progressbar"
                      aria-label={`پیشرفت پخش ${s.nameFa}`}
                      aria-valuemin={0}
                      aria-valuemax={duration > 0 ? Math.round(duration) : 0}
                      aria-valuenow={duration > 0 ? Math.round(live.elapsed) : 0}
                    >
                      <span style={{ width: `${percent}%` }} />
                    </div>

                    <div className="kr-meta">
                      <span className="kr-time tnum">
                        {duration > 0 ? `${fmtTime(live.elapsed)} / ${fmtTime(duration)}` : 'بدون زمان'}
                      </span>
                      <span className="kr-listeners">
                        <IconHeadphones size={14} /> {listenersFa(s.listeners)}
                      </span>
                    </div>

                    <div className="kr-foot">
                      <button
                        type="button"
                        className="kr-play"
                        onClick={() => void toggleStation(s.slug)}
                        disabled={busy || !live.track}
                        aria-label={playing ? `توقف پخش ${s.nameFa}` : `پخش زندهٔ ${s.nameFa}`}
                        aria-pressed={playing}
                      >
                        {busy ? (
                          <span className="kr-busy" aria-hidden="true" />
                        ) : playing ? (
                          <IconPause size={18} />
                        ) : (
                          <IconPlay size={18} />
                        )}
                      </button>
                      <span className="kr-play-label">
                        {busy ? 'در حال اتصال…' : playing ? 'در حال پخش' : tuned ? 'ادامه از زنده' : 'پخش زنده'}
                      </span>
                      <div className="kr-tags">
                        {(s.tagsFa ?? []).map((t) => (
                          <span className="kr-tag" key={t}>{t}</span>
                        ))}
                      </div>
                    </div>

                    {upNext && (
                      <div className="kr-next">
                        <span>بعدی:</span>
                        <b>{upNext.title}</b>
                        <span>{upNext.artistName}</span>
                      </div>
                    )}

                    <span className="kr-strip" style={{ background: s.color }} aria-hidden="true" />
                  </article>
                );
              })}
            </div>
          )}

          <p className="kr-note">
            هر ایستگاه یک چرخهٔ زندهٔ دست‌چین‌شده دارد؛ همهٔ شنونده‌ها هم‌زمان یک آهنگ را می‌شنوند و با هر بار زدن «پخش زنده» از همان ثانیهٔ آنتن همراه می‌شوی.
            {' '}
            <Link href="/podcasts">پادکست‌ها را هم ببین</Link>
          </p>
        </>
      )}
    </div>
  );
}
