import { Mail } from 'lucide-react';
import { useEffect } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { GOOGLE_LOGIN_URL } from '../../api/endpoints';
import { buttonStyles } from '../../components/ui/Button';
import { GoogleIcon } from '../../components/ui/GoogleIcon';
import { Spinner } from '../../components/ui/Spinner';
import { LOGIN_ERROR_MESSAGES, parseLoginError } from './loginErrors';
import { useMe } from './useMe';

export function LoginPage() {
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const error = parseLoginError(params.get('error'));

  // The API sends failed logins back here as /login?error=<code>. Show it once, then tidy the URL.
  useEffect(() => {
    if (!error) return;
    toast.error(LOGIN_ERROR_MESSAGES[error], { id: 'login-error' });
    setParams({}, { replace: true });
  }, [error, setParams]);

  if (me.data) return <Navigate to="/scheduled" replace />;
  if (me.isPending) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner className="size-6 text-slate-400" label="Checking your session" />
      </div>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
      <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <span className="mx-auto flex size-12 items-center justify-center rounded-xl bg-indigo-600 text-white">
          <Mail className="size-6" aria-hidden />
        </span>
        <h1 className="mt-5 text-xl font-semibold text-slate-900">ReachInbox Scheduler</h1>
        <p className="mt-1 text-sm text-slate-500">Sign in to schedule and track your emails.</p>
        {/* A real link, not a button: the browser has to navigate so Google can take over. */}
        <a
          href={GOOGLE_LOGIN_URL}
          className={buttonStyles({ variant: 'secondary', size: 'lg', className: 'mt-6 w-full' })}
        >
          <GoogleIcon className="size-5" />
          Login with Google
        </a>
      </div>
    </main>
  );
}
