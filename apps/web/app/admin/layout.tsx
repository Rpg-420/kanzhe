import './admin.css';
import { AdminProvider } from './admin-context';
import { AdminShell } from './AdminShell';

/**
 * Admin layout — the session/permission provider and the grouped sidebar shell
 * around every /admin route. Each route owns its own reads; the shell owns the
 * chrome and the `<main id="main">` skip-link target.
 */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <AdminProvider>
      <AdminShell>{children}</AdminShell>
    </AdminProvider>
  );
}
