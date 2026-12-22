import { Clock, ExternalLink, Send } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, NavLink } from 'react-router';
import { useCurrentUser } from '../../features/auth/useMe';
import { useEmailCounts } from '../../features/emails/queries';
import { useConfig } from '../../features/config/useConfig';
import { SlackConnectButton } from '../../features/slack/SlackConnectButton';
import { cn } from '../../lib/cn';
import { formatCount } from '../../lib/format';
import { buttonStyles } from '../ui/Button';
import { Logo } from '../ui/Logo';
import { UserCard } from './UserCard';

function SectionLabel({ children }: { children: ReactNode }) {
  return <p className="mb-1 px-4 text-[11px] tracking-wide text-section uppercase">{children}</p>;
}

interface NavItemProps {
  to: string;
  icon: ReactNode;
  label: string;
  count: number | undefined;
}

function NavItem({ to, icon, label, count }: NavItemProps) {
  return (
    <NavLink
      to={to}
      className={({ isActive }) =>
        cn(
          'flex h-9 items-center gap-3 rounded-[11px] px-4 text-sm text-ink hover:bg-field',
          isActive && 'bg-primary-tint font-semibold hover:bg-primary-tint',
        )
      }
    >
      <span className="text-ink [&_svg]:size-[18px]">{icon}</span>
      <span className="flex-1">{label}</span>
      {count !== undefined && (
        <span className="text-xs font-normal text-muted">{formatCount(count)}</span>
      )}
    </NavLink>
  );
}

/** Logo, account, Compose, the Scheduled/Sent nav with counts, and the integrations. */
export function Sidebar() {
  const counts = useEmailCounts();
  const config = useConfig();
  const user = useCurrentUser();

  return (
    <aside className="sticky top-0 flex h-screen w-[258px] shrink-0 flex-col gap-3 pt-[18px] pr-4 pl-1.5">
      <Link to="/scheduled" aria-label="Home" className="mb-[-3px] ml-2.5 self-start">
        <Logo />
      </Link>

      <UserCard />

      <Link to="/compose" className={buttonStyles({ variant: 'outline', className: 'w-full' })}>
        Compose
      </Link>

      <nav aria-label="Mailboxes" className="mt-2.5">
        <SectionLabel>Core</SectionLabel>
        <NavItem
          to="/scheduled"
          icon={<Clock />}
          label="Scheduled"
          count={counts.data?.scheduled}
        />
        <NavItem to="/sent" icon={<Send />} label="Sent" count={counts.data?.sent} />
      </nav>

      <div className="mt-auto flex flex-col gap-3 pb-5">
        <div>
          <SectionLabel>Integrations</SectionLabel>
          <div className="px-2">
            <SlackConnectButton />
          </div>
        </div>
        {/* Only admins can open the queue dashboard, so only they see the link. */}
        {config.data && user.role === 'admin' && (
          <a
            href={config.data.bullBoardPath}
            target="_blank"
            rel="noreferrer"
            className="flex h-9 items-center gap-3 rounded-[11px] px-4 text-sm text-muted hover:bg-field hover:text-ink"
          >
            <ExternalLink className="size-[18px]" aria-hidden />
            Queue dashboard
          </a>
        )}
      </div>
    </aside>
  );
}
