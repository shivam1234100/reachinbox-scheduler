import nodemailer from 'nodemailer';
import { countSenders, insertSender } from './repo.js';

/** The fields of an Ethereal test account that we use (nodemailer.createTestAccount()). */
export interface EtherealAccount {
  user: string;
  pass: string;
  smtp: { host: string; port: number; secure: boolean };
  web: string;
}

export interface ProvisionedSender {
  id: string;
  label: string;
  email: string;
  /** Shown once so you can log in at ethereal.email and watch the mail arrive. */
  password: string;
  loginUrl: string;
}

export interface ProvisionDeps {
  /** Calls the real Ethereal API by default. Tests pass a local stand-in for it. */
  createTestAccount?: () => Promise<EtherealAccount>;
}

/**
 * nodemailer remembers the FIRST test account in memory and hands that same account back on
 * every later createTestAccount() call (ETHEREAL_CACHE, on by default). We need a different
 * mailbox each time, so the cache is switched off before every call.
 */
export function freshEtherealAccount(
  create: () => Promise<EtherealAccount> = () => nodemailer.createTestAccount(),
): Promise<EtherealAccount> {
  process.env.ETHEREAL_CACHE = 'false';
  return create();
}

/**
 * Creates `count` Ethereal accounts and stores them as senders with the password encrypted
 * (R6). Ethereal needs no signup: createTestAccount() hands out a throwaway mailbox.
 */
export async function provisionEtherealSenders(
  count: number,
  { createTestAccount = () => freshEtherealAccount() }: ProvisionDeps = {},
): Promise<ProvisionedSender[]> {
  const existing = await countSenders();
  const created: ProvisionedSender[] = [];

  for (let i = 0; i < count; i += 1) {
    const account = await createTestAccount();
    const sender = await insertSender({
      label: `Ethereal ${existing + i + 1}`,
      email: account.user,
      smtpHost: account.smtp.host,
      smtpPort: account.smtp.port,
      smtpSecure: account.smtp.secure,
      smtpUser: account.user,
      password: account.pass,
    });
    created.push({
      id: sender.id,
      label: sender.label,
      email: sender.email,
      password: account.pass,
      loginUrl: account.web,
    });
  }
  return created;
}
