import { LogOut } from 'lucide-react';
import { useCurrentUser } from '../../features/auth/useMe';
import { useLogout } from '../../features/auth/useLogout';
import { Avatar } from '../ui/Avatar';
import { Button } from '../ui/Button';

/** Avatar, name and email of the signed-in user, plus the Logout action. */
export function UserMenu() {
  const user = useCurrentUser();
  const logout = useLogout();

  return (
    <div className="flex items-center gap-3">
      <Avatar name={user.name} src={user.avatarUrl} />
      <div className="hidden min-w-0 flex-col leading-tight sm:flex">
        <span className="truncate text-sm font-medium text-slate-900">{user.name}</span>
        <span className="truncate text-xs text-slate-500">{user.email}</span>
      </div>
      <Button variant="ghost" size="sm" loading={logout.isPending} onClick={() => logout.mutate()}>
        <LogOut className="size-4" aria-hidden />
        Logout
      </Button>
    </div>
  );
}
