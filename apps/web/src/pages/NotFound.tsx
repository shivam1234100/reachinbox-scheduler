import { Link } from 'react-router';
import { buttonStyles } from '../components/ui/Button';

export function NotFound() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 px-4 text-center">
      <p className="text-sm font-medium text-indigo-600">404</p>
      <h1 className="text-2xl font-semibold text-slate-900">Page not found</h1>
      <Link to="/scheduled" className={buttonStyles({ variant: 'secondary' })}>
        Back to the dashboard
      </Link>
    </main>
  );
}
