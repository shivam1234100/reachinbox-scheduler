import { Outlet } from 'react-router';
import { useSlackFlash } from '../../features/slack/useSlackFlash';
import { Sidebar } from './Sidebar';

/** The dashboard layout: sidebar on the left, the Scheduled or Sent list on the right. */
export function AppShell() {
  useSlackFlash(); // turns ?slack=connected|denied|error into a toast
  return (
    <div className="flex min-h-screen bg-white text-ink">
      <Sidebar />
      <main className="min-w-0 flex-1 pr-3 pl-4">
        <Outlet />
      </main>
    </div>
  );
}
