import { useQuery } from '@tanstack/react-query';
import { api } from '../api/endpoints';
import { ErrorState } from '../components/ui/ErrorState';
import { Spinner } from '../components/ui/Spinner';
import { ComposeForm } from '../features/compose/ComposeForm';
import { useConfig } from '../features/config/useConfig';

/** Compose New Email: waits for the limits and senders, then shows the form. */
export function ComposePage() {
  const config = useConfig();
  const senders = useQuery({ queryKey: ['senders'], queryFn: api.senders });

  if (config.isPending || senders.isPending) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner className="size-6 text-faint" label="Loading the compose form" />
      </div>
    );
  }
  const failed = config.error ?? senders.error;
  if (failed || !config.data || !senders.data) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <ErrorState
          message={failed?.message ?? 'Could not load the compose form.'}
          onRetry={() => {
            void config.refetch();
            void senders.refetch();
          }}
        />
      </div>
    );
  }
  return <ComposeForm config={config.data} senders={senders.data} />;
}
