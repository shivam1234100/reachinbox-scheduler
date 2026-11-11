import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { isUnauthorized } from '../../api/client';
import { api } from '../../api/endpoints';
import { meQueryKey } from './meQuery';

/** POST logout, clear the query cache, go to /login. */
export function useLogout() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const signedOut = () => {
    queryClient.clear();
    queryClient.setQueryData(meQueryKey, null);
    navigate('/login', { replace: true });
  };

  return useMutation({
    mutationFn: api.logout,
    onSuccess: signedOut,
    onError: (error) => {
      // A 401 means the session was already gone, which is what logging out wanted anyway.
      if (isUnauthorized(error)) signedOut();
      else toast.error('Could not log out. Please try again.');
    },
  });
}
