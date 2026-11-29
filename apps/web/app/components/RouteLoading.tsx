/**
 * Shared first-paint state for route segments. Server-safe on purpose (no hooks)
 * so it can be used both from `loading.tsx` files and from a Suspense fallback
 * in the root layout, with the label supplied by the caller's locale.
 */
import { mutedText, pageWrap, surface } from '@jamiomusic/ui';

export function RouteLoading({ label, landmark = true }: { label: string; landmark?: boolean }) {
  const body = (
    <div style={{ ...surface, display: 'grid', gap: 14 }} role="status" aria-live="polite" aria-label={label}>
      <div className="jm-skeleton" style={{ height: 28, width: '42%' }} />
      <div className="jm-skeleton" style={{ height: 16, width: '70%' }} />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 12 }}>
        <div className="jm-skeleton" style={{ height: 150 }} />
        <div className="jm-skeleton" style={{ height: 150 }} />
        <div className="jm-skeleton" style={{ height: 150 }} />
        <div className="jm-skeleton" style={{ height: 150 }} />
      </div>
      <p style={{ ...mutedText, margin: 0, fontSize: 12 }}>{label}</p>
    </div>
  );
  // Routes with their own layout already own `<main id="main">`; a second
  // landmark there would duplicate the id, so let that caller opt out.
  return landmark ? <main id="main" style={pageWrap}>{body}</main> : <div style={pageWrap}>{body}</div>;
}
