import pino, { type DestinationStream, type Logger } from 'pino';
import { env } from '../config/env.js';

/** Keys that must never reach a log line. Matched at the top level and up to two levels deep. */
const SENSITIVE_KEYS = [
  'password',
  'pass',
  'secret',
  'token',
  'accessToken',
  'access_token',
  'refreshToken',
  'refresh_token',
  'idToken',
  'id_token',
  'clientSecret',
  'client_secret',
  'sessionSecret',
  'encryptionKey',
  'apiKey',
  'authorization',
  'cookie',
  'smtpPass',
  'smtp_pass',
  'smtpPassEnc',
  'smtp_pass_enc',
  'webhookUrl',
  'webhook_url',
  'webhookUrlEnc',
  'webhook_url_enc',
  'accessTokenEnc',
  'access_token_enc',
];

export const REDACT_PATHS = [
  ...SENSITIVE_KEYS.flatMap((key) => [key, `*.${key}`, `*.*.${key}`]),
  'req.headers.cookie',
  'req.headers.authorization',
  'res.headers["set-cookie"]',
];

export interface LoggerConfig {
  level: string;
  /** Human-readable output through pino-pretty. Only used when no destination is given. */
  pretty?: boolean;
}

export function createLogger(config: LoggerConfig, destination?: DestinationStream): Logger {
  const options = {
    level: config.level,
    redact: { paths: REDACT_PATHS, censor: '[redacted]' },
  };
  if (destination) return pino(options, destination);
  if (config.pretty) {
    return pino({
      ...options,
      transport: {
        target: 'pino-pretty',
        options: { colorize: true, translateTime: 'HH:MM:ss.l', ignore: 'pid,hostname' },
      },
    });
  }
  return pino(options);
}

export const logger = createLogger({
  level: env.LOG_LEVEL ?? (env.NODE_ENV === 'test' ? 'silent' : 'info'),
  pretty: env.NODE_ENV === 'development',
});
