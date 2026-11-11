import { Check, Hash, Send, Unplug } from 'lucide-react';
import { SLACK_INSTALL_URL } from '../../api/endpoints';
import { buttonStyles } from '../../components/ui/Button';
import { Dropdown, DropdownItem } from '../../components/ui/Dropdown';
import { Spinner } from '../../components/ui/Spinner';
import { useSlackDisconnect, useSlackStatus, useSlackTest } from './useSlackStatus';

/** Connect Slack, or (once connected) the channel with a menu to test or disconnect. */
export function SlackConnectButton() {
  const status = useSlackStatus();
  const test = useSlackTest();
  const disconnect = useSlackDisconnect();

  if (status.isPending) {
    return (
      <span className="inline-flex h-9 items-center gap-2 px-3 text-sm text-faint">
        <Spinner className="size-4" label="Checking Slack" />
        Slack
      </span>
    );
  }
  if (status.isError) {
    return (
      <span className="text-sm text-faint" title={status.error.message}>
        Slack unavailable
      </span>
    );
  }

  const slack = status.data;
  if (!slack.configured) {
    return (
      <span
        className={buttonStyles({ variant: 'secondary', size: 'sm', className: 'opacity-60' })}
        title="Add the Slack app's client ID, secret and redirect URL to .env. See the README."
        aria-disabled="true"
      >
        <Hash className="size-4" aria-hidden />
        Slack not configured
      </span>
    );
  }

  if (!slack.connected) {
    // A real link, not a button: the browser has to navigate so Slack can take over the page.
    return (
      <a href={SLACK_INSTALL_URL} className={buttonStyles({ variant: 'secondary', size: 'sm' })}>
        <Hash className="size-4" aria-hidden />
        Connect Slack
      </a>
    );
  }

  return (
    <Dropdown
      align="left"
      ariaLabel={`Slack connected to ${slack.channel}`}
      label={
        <>
          <Check className="size-4 text-primary" aria-hidden />
          <span>{slack.channel}</span>
        </>
      }
    >
      <p className="px-3 py-2 text-xs text-muted">
        Alerts go to {slack.channel} in {slack.teamName}
      </p>
      <DropdownItem disabled={test.isPending} onClick={() => test.mutate()}>
        <Send className="size-4" aria-hidden />
        Send test message
      </DropdownItem>
      <DropdownItem
        disabled={disconnect.isPending}
        onClick={() => disconnect.mutate()}
        className="text-red-600 hover:bg-red-50"
      >
        <Unplug className="size-4" aria-hidden />
        Disconnect
      </DropdownItem>
    </Dropdown>
  );
}
