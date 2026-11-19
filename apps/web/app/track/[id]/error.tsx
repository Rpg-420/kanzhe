'use client';

import { RouteErrorView } from '../../error-view';

/** Any throw inside this route renders the translated retry screen. */
export default function Error({ error, reset }: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <RouteErrorView error={error} reset={reset} />;
}
