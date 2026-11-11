import { Mail } from 'lucide-react';
import { SlackConnectButton } from '../../features/slack/SlackConnectButton';
import { UserMenu } from './UserMenu';

export function Header() {
  return (
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between px-4">
        <div className="flex items-center gap-2 font-semibold text-slate-900">
          <Mail className="size-5 text-indigo-600" aria-hidden />
          ReachInbox
        </div>
        <div className="flex items-center gap-4">
          <SlackConnectButton />
          <UserMenu />
        </div>
      </div>
    </header>
  );
}
