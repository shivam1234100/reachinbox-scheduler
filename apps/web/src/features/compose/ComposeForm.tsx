import type { ConfigResponse, CreateCampaignRequest, SenderSummary } from '@reachinbox/shared';
import { createCampaignSchema } from '@reachinbox/shared';
import { ArrowLeft, Clock } from 'lucide-react';
import { useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { Select } from '../../components/ui/Select';
import { cn } from '../../lib/cn';
import { formatSendLater } from '../../lib/format';
import { newIdempotencyKey } from '../../lib/idempotency';
import { useCurrentUser } from '../auth/useMe';
import { BodyEditor } from './BodyEditor';
import { RecipientsField, type RecipientStats } from './RecipientsField';
import { SendLaterPopover } from './SendLaterPopover';
import { useScheduleCampaign } from './useScheduleCampaign';

const ROTATE = 'rotate';
const DEFAULT_DELAY_SECONDS = 2;
const DEFAULT_HOURLY_LIMIT = 200;

const labelClass = 'text-sm text-ink';

/** A number typed into a text box. Empty or junk gives NaN, which the checks below reject. */
const toNumber = (text: string): number => (text.trim() === '' ? NaN : Number(text));

interface ComposeFormProps {
  config: ConfigResponse;
  senders: SenderSummary[];
}

/** Compose New Email (spec section 16.4, matching design/04-07). */
export function ComposeForm({ config, senders }: ComposeFormProps) {
  const user = useCurrentUser();
  const navigate = useNavigate();
  const schedule = useScheduleCampaign();

  const minDelaySeconds = config.minDelayBetweenSendsMs / 1000;
  const [from, setFrom] = useState(senders.length > 1 ? ROTATE : (senders[0]?.id ?? ROTATE));
  const [recipients, setRecipients] = useState<string[]>([]);
  const [stats, setStats] = useState<RecipientStats>({ duplicates: 0, invalid: 0 });
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [delay, setDelay] = useState(String(Math.max(DEFAULT_DELAY_SECONDS, minDelaySeconds)));
  const [hourly, setHourly] = useState(
    String(Math.min(DEFAULT_HOURLY_LIMIT, config.maxEmailsPerHour)),
  );
  const [startAt, setStartAt] = useState<Date | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  const delayNumber = toNumber(delay);
  const hourlyNumber = toNumber(hourly);
  const delayError =
    Number.isFinite(delayNumber) && delayNumber >= minDelaySeconds
      ? null
      : `At least ${minDelaySeconds} s`;
  const hourlyError =
    Number.isInteger(hourlyNumber) && hourlyNumber >= 1 && hourlyNumber <= config.maxEmailsPerHour
      ? null
      : `1 to ${config.maxEmailsPerHour}`;

  // The same rules the API applies, built from the same limits (GET /api/config).
  const schema = useMemo(
    () =>
      createCampaignSchema({
        maxRecipients: config.maxRecipients,
        maxHourlyLimit: config.maxEmailsPerHour,
      }),
    [config.maxRecipients, config.maxEmailsPerHour],
  );

  const payload: CreateCampaignRequest = {
    subject: subject.trim(),
    body,
    senderMode: from === ROTATE ? 'rotate' : 'single',
    senderId: from === ROTATE ? null : from,
    recipients,
    startAt: (startAt ?? new Date()).toISOString(),
    delayBetweenSeconds: delayNumber,
    hourlyLimit: hourlyNumber,
  };
  const valid =
    senders.length > 0 && !delayError && !hourlyError && schema.safeParse(payload).success;

  // One Idempotency-Key per distinct submission. Pressing Send again with the same content (a double
  // click, or a retry after a dropped connection) reuses the key, so it can only schedule once.
  const keyRef = useRef({ key: newIdempotencyKey(), signature: '' });

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!valid || schedule.isPending) return;
    if (startAt && startAt.getTime() <= Date.now()) {
      toast.error('The chosen time has passed. Pick a time in the future.');
      return;
    }
    const sending: CreateCampaignRequest = {
      ...payload,
      startAt: (startAt ?? new Date()).toISOString(),
    };
    const signature = JSON.stringify({ ...sending, startAt: startAt?.toISOString() ?? 'now' });
    if (keyRef.current.signature !== signature) {
      keyRef.current = { key: newIdempotencyKey(), signature };
    }
    schedule.mutate({ payload: sending, idempotencyKey: keyRef.current.key });
  }

  /** Enter in a single-line field must not send the email by accident. */
  const blockEnter = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === 'Enter' && (event.target as HTMLElement).tagName === 'INPUT') {
      event.preventDefault();
    }
  };

  return (
    <form onSubmit={onSubmit} onKeyDown={blockEnter} noValidate className="min-h-screen bg-white">
      <header className="relative flex h-[62px] items-center gap-3 px-5">
        <Link
          to="/scheduled"
          aria-label="Back"
          onClick={(event) => {
            // Back goes where the person came from, when they came from inside the app.
            if (window.history.length > 1) {
              event.preventDefault();
              navigate(-1);
            }
          }}
          className="rounded-full p-1 text-ink hover:bg-field"
        >
          <ArrowLeft className="size-6" aria-hidden />
        </Link>
        <h1 className="flex-1 text-2xl font-normal text-ink">Compose New Email</h1>

        <div className="relative flex items-center gap-4">
          <button
            type="button"
            aria-label="Send later"
            aria-expanded={pickerOpen}
            title={startAt ? `Scheduled for ${formatSendLater(startAt)}` : 'Send later'}
            onClick={() => setPickerOpen((open) => !open)}
            className={cn(
              'rounded-full p-1',
              startAt ? 'text-primary' : 'text-icon',
              'hover:text-primary',
            )}
          >
            <Clock className="size-[22px]" aria-hidden />
          </button>
          <Button
            type="submit"
            variant="outline"
            disabled={!valid}
            loading={schedule.isPending}
            title={startAt ? `Will start ${formatSendLater(startAt)}` : undefined}
            className="min-w-[100px]"
          >
            {startAt ? 'Send Later' : 'Send'}
          </Button>
          {pickerOpen && (
            <SendLaterPopover
              value={startAt}
              onClose={() => setPickerOpen(false)}
              onDone={(date) => {
                setStartAt(date);
                setPickerOpen(false);
              }}
            />
          )}
        </div>
      </header>

      <div className="mx-auto mt-4 w-full max-w-[1088px] px-6 pb-16">
        {senders.length === 0 && (
          <p role="alert" className="mb-4 rounded-lg bg-fail-bg px-4 py-3 text-sm text-fail-text">
            There are no active senders yet. Run <code>npm run senders:create</code> and reload.
          </p>
        )}

        <div className="grid grid-cols-[54px_1fr] items-center gap-x-0 gap-y-2">
          <label htmlFor="from" className={labelClass}>
            From
          </label>
          <div>
            <Select id="from" value={from} onChange={(event) => setFrom(event.target.value)}>
              {senders.length > 1 && <option value={ROTATE}>Rotate across all senders</option>}
              {senders.map((sender) => (
                <option key={sender.id} value={sender.id}>
                  {sender.email}
                </option>
              ))}
              {senders.length === 0 && <option value={ROTATE}>{user.email}</option>}
            </Select>
          </div>

          <span className={cn(labelClass, 'self-start pt-3')}>To</span>
          <RecipientsField
            recipients={recipients}
            stats={stats}
            maxRecipients={config.maxRecipients}
            onChange={(next, nextStats) => {
              setRecipients(next);
              setStats(nextStats);
            }}
          />

          <label htmlFor="subject" className={labelClass}>
            Subject
          </label>
          <Input
            id="subject"
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
            maxLength={255}
            placeholder="Subject"
            autoComplete="off"
          />
        </div>

        <div className="mt-4 flex flex-wrap items-start gap-x-4 gap-y-3">
          <div className="flex items-center gap-3">
            <label htmlFor="delay" className={labelClass}>
              Delay between 2 emails
            </label>
            <Input
              variant="box"
              id="delay"
              title="Seconds between two emails"
              inputMode="decimal"
              value={delay}
              onChange={(event) => setDelay(event.target.value)}
              placeholder="00"
              invalid={delayError !== null}
              aria-describedby={delayError ? 'delay-error' : undefined}
            />
          </div>
          <div className="flex items-center gap-3">
            <label htmlFor="hourly" className={labelClass}>
              Hourly Limit
            </label>
            <Input
              variant="box"
              id="hourly"
              inputMode="numeric"
              value={hourly}
              onChange={(event) => setHourly(event.target.value)}
              placeholder="00"
              invalid={hourlyError !== null}
              aria-describedby={hourlyError ? 'hourly-error' : undefined}
            />
          </div>
        </div>
        {(delayError || hourlyError) && (
          <p className="mt-1.5 text-xs text-fail-text">
            {delayError && <span id="delay-error">Delay: {delayError}. </span>}
            {hourlyError && <span id="hourly-error">Hourly limit: {hourlyError}.</span>}
          </p>
        )}

        <div className="mt-5">
          <BodyEditor value={body} onChange={setBody} />
        </div>
      </div>
    </form>
  );
}
