import { AdminShell } from './AdminShell';

/**
 * Admin layout — the grouped sidebar shell around the /admin surface. The
 * page itself keeps its own `<main id="main">` (the skip-link target).
 */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <AdminShell>{children}</AdminShell>;
}
