import { cookies } from 'next/headers';
import { LOCALE_COOKIE, resolveLocale, t } from '@jamiomusic/core';
import { RouteLoading } from '../components/RouteLoading';

export default async function AdminLoading() {
  const locale = resolveLocale((await cookies()).get(LOCALE_COOKIE)?.value);
  // AdminShell already provides the page's <main> landmark.
  return <RouteLoading label={t(locale, 'loading')} landmark={false} />;
}
