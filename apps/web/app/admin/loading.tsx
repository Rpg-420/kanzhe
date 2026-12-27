/**
 * Route-level first paint: card and table shapes instead of a bare "loading"
 * line, so the admin layout does not jump when the page resolves.
 */
export default function AdminLoading() {
  return (
    <div aria-busy="true" style={{ display: 'grid', gap: 14 }}>
      <div className="adm-skeleton" style={{ height: 24, width: '32%' }} />
      <div className="adm-kpis" style={{ marginBottom: 0 }}>
        {[0, 1, 2, 3].map((i) => <div key={i} className="adm-skeleton" style={{ height: 88, borderRadius: 16 }} />)}
      </div>
      <div className="adm-skeleton" style={{ height: 120, borderRadius: 18 }} />
      <div className="adm-skeleton" style={{ height: 240, borderRadius: 18 }} />
    </div>
  );
}
