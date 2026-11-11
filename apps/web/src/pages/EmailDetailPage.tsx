import { ArrowLeft } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiRequestError } from '../api/client';
import { Avatar } from '../components/ui/Avatar';
import { buttonStyles } from '../components/ui/Button';
import { ErrorState } from '../components/ui/ErrorState';
import { Spinner } from '../components/ui/Spinner';
import { useCurrentUser } from '../features/auth/useMe';
import { EmailDetail } from '../features/emails/EmailDetail';
import { useEmail } from '../features/emails/queries';

/** One email: the subject as the page title, the message, and how its delivery went. */
export function EmailDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const user = useCurrentUser();
  const email = useEmail(id);

  const notFound = email.error instanceof ApiRequestError && email.error.status === 404;

  return (
    <div className="min-h-screen bg-white">
      <header className="flex h-[62px] items-center gap-3 px-5">
        <Link
          to="/scheduled"
          aria-label="Back"
          onClick={(event) => {
            if (window.history.length > 1) {
              event.preventDefault();
              navigate(-1);
            }
          }}
          className="rounded-full p-1 text-ink hover:bg-field"
        >
          <ArrowLeft className="size-6" aria-hidden />
        </Link>
        <h1 className="min-w-0 flex-1 truncate text-2xl font-normal text-ink">
          {email.data?.subject ?? (notFound ? 'Email not found' : '')}
        </h1>
        <Avatar name={user.name} src={user.avatarUrl} size="sm" />
      </header>

      {email.isPending && (
        <div className="flex justify-center py-24">
          <Spinner className="size-6 text-faint" label="Loading the email" />
        </div>
      )}
      {notFound && (
        <div className="flex flex-col items-center gap-4 py-24 text-center">
          <p className="text-sm text-muted">
            This email does not exist, or it belongs to another account.
          </p>
          <Link to="/scheduled" className={buttonStyles({ variant: 'outline' })}>
            Back to the dashboard
          </Link>
        </div>
      )}
      {email.isError && !notFound && (
        <ErrorState message={email.error.message} onRetry={() => void email.refetch()} />
      )}
      {email.data && <EmailDetail email={email.data} />}
    </div>
  );
}
