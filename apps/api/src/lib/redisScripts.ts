import type { Redis } from 'ioredis';
import { readFileSync } from 'node:fs';

/** Lua lives next to this file (src/lib/lua). The build copies it into dist/lib/lua. */
const luaSource = (name: string): string =>
  readFileSync(new URL(`./lua/${name}.lua`, import.meta.url), 'utf8');

/** What acquireSendTurn.lua returns: [code, value, detail]. */
export type AcquireReply = [number, number, string];

/** A client that has our Lua commands registered. */
export interface ScriptedRedis extends Redis {
  acquireSendTurn(
    lockKey: string,
    lastKey: string,
    lineKey: string,
    seenKey: string,
    senderWindowKey: string,
    campaignWindowKey: string,
    emailId: string,
    token: string,
    nowMs: number,
    gapMs: number,
    lockTtlMs: number,
    windowMs: number,
    senderLimit: number,
    campaignLimit: number,
    horizonMs: number,
    plannedAtMs: number,
    staleMs: number,
    pollMs: number,
  ): Promise<AcquireReply>;
  /** 1 when the lock was still ours and is now free. */
  releaseSendTurn(
    lockKey: string,
    lastKey: string,
    senderWindowKey: string,
    campaignWindowKey: string,
    token: string,
    emailId: string,
    finishedAtMs: number,
    gapMs: number,
    keep: 0 | 1,
  ): Promise<number>;
}

const registered = new WeakSet<Redis>();

/**
 * Registers the scripts once per client with defineCommand (EVALSHA with an automatic fallback to
 * EVAL). Every key a script touches is passed in KEYS, never built inside the script. Use a
 * client for application commands, never BullMQ's own connection.
 */
export function withScripts(client: Redis): ScriptedRedis {
  if (!registered.has(client)) {
    client.defineCommand('acquireSendTurn', {
      numberOfKeys: 6,
      lua: luaSource('acquireSendTurn'),
    });
    client.defineCommand('releaseSendTurn', {
      numberOfKeys: 4,
      lua: luaSource('releaseSendTurn'),
    });
    registered.add(client);
  }
  return client as ScriptedRedis;
}
