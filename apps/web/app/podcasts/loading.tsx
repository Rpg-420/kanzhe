import { cookies } from 'next/headers';
import { LOCALE_COOKIE, resolveLocale, t } from '@jamiomusic/core';
import { RouteLoading } from '../components/RouteLoading';

export default async function PodcastsLoading() {
  const locale = resolveLocale((await cookies()).get(LOCALE_COOKIE)?.value);
  return <RouteLoading label={t(locale, 'loading')} />;
}
