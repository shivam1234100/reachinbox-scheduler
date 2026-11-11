import { useEffect } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { GOOGLE_LOGIN_URL } from '../../api/endpoints';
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
        <Spinner className="size-6 text-faint" label="Checking your session" />
      </div>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-white px-4">
      <div className="w-full max-w-[496px] rounded-xl border border-line bg-white px-[58px] py-[58px] max-sm:px-6">
        <h1 className="text-center text-[38px] leading-tight font-semibold text-ink">Login</h1>
        {/* A real link, not a button: the browser has to navigate so Google can take over. */}
        <a
          href={GOOGLE_LOGIN_URL}
          className="mt-8 flex h-12 w-full items-center justify-center gap-2.5 rounded-xl bg-primary-tint text-base text-ink transition-colors hover:bg-[#dcefe1] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          <GoogleIcon className="size-[18px]" />
          Login with Google
        </a>
      </div>
    </main>
  );
}
