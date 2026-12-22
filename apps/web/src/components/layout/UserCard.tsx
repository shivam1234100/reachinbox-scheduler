import { ChevronDown, LogOut, MonitorX } from 'lucide-react';
import { useLogout } from '../../features/auth/useLogout';
import { useCurrentUser } from '../../features/auth/useMe';
import { Avatar } from '../ui/Avatar';
import { Dropdown, DropdownItem } from '../ui/Dropdown';

/** Avatar, name and email from /me. The menu holds Logout and Log out of all devices. */
export function UserCard() {
  const user = useCurrentUser();
  const logout = useLogout();

  return (
    <Dropdown
      align="left"
      className="w-full"
      ariaLabel={`Account menu for ${user.name}`}
      triggerClassName="flex w-full items-center gap-2.5 rounded-2xl bg-field px-3 py-2.5 text-left"
      chevron={<ChevronDown className="size-4 shrink-0 text-faint" aria-hidden />}
      label={
        <>
          <Avatar name={user.name} src={user.avatarUrl} size="sm" />
          <span className="flex min-w-0 flex-1 flex-col leading-tight">
            <span className="truncate text-sm text-ink">{user.name}</span>
            <span className="truncate text-[11px] text-muted">{user.email}</span>
          </span>
        </>
      }
    >
      <DropdownItem disabled={logout.isPending} onClick={() => logout.mutate()}>
        <LogOut className="size-4" aria-hidden />
        Logout
      </DropdownItem>
      <DropdownItem disabled={logout.isPending} onClick={() => logout.mutate(true)}>
        <MonitorX className="size-4" aria-hidden />
        Log out of all devices
      </DropdownItem>
    </Dropdown>
  );
}
