import type { CreateCampaignRequest } from '@reachinbox/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { api } from '../../api/endpoints';
import { emailKeys } from '../emails/queries';

interface ScheduleVariables {
  payload: CreateCampaignRequest;
  idempotencyKey: string;
}

/** POST /api/campaigns. On success: a toast, fresh lists, and back to the Scheduled tab. */
export function useScheduleCampaign() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  return useMutation({
    mutationFn: ({ payload, idempotencyKey }: ScheduleVariables) =>
      api.createCampaign(payload, idempotencyKey),
    onSuccess: (result) => {
      const count = result.totalScheduled.toLocaleString('en-US');
      const start = format(new Date(result.firstScheduledAt), 'h:mm a');
      toast.success(
        `Scheduled ${count} ${result.totalScheduled === 1 ? 'email' : 'emails'} starting ${start}`,
      );
      void queryClient.invalidateQueries({ queryKey: emailKeys.all });
      navigate('/scheduled');
    },
    // The API's own message ("At most 50 unique recipients are allowed…") is the useful one.
    onError: (error) => toast.error(error.message),
  });
}
