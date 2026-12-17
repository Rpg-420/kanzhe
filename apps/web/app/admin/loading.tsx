/**
 * Route-level first paint: card and table shapes instead of a bare "loading"
 * line, so the admin layout does not jump when the page resolves.
 */
export default function AdminLoading() {
  return (
    <div aria-busy="true" style={{ display: 'grid', gap: 10 }}>
      <div className="adm-skeleton" style={{ height: 22, width: '35%' }} />
      <div className="adm-skeleton" style={{ height: 120, borderRadius: 16 }} />
      <div className="adm-skeleton" style={{ height: 240, borderRadius: 16 }} />
    </div>
  );
}
