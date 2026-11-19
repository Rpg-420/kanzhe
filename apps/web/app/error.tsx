'use client';

import { RouteErrorView } from './error-view';

/** Errors thrown under any route (renders inside the root layout, so i18n works). */
export default function Error({ error, reset }: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <RouteErrorView error={error} reset={reset} />;
}
