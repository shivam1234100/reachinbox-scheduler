import { Outlet } from 'react-router';
import { Header } from './Header';

/** Layout for every signed-in page. Phase 6 adds the sidebar, tabs and Compose button. */
export function AppShell() {
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <Header />
      <main className="mx-auto w-full max-w-6xl px-4 py-8">
        <Outlet />
      </main>
    </div>
  );
}
