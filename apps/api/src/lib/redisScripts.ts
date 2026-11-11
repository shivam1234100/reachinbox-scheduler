import type { Redis } from 'ioredis';
import { readFileSync } from 'node:fs';

/** Lua lives next to this file (src/lib/lua). The build copies it into dist/lib/lua. */
const luaSource = (name: string): string =>
  readFileSync(new URL(`./lua/${name}.lua`, import.meta.url), 'utf8');

/** A client that has our Lua commands registered. */
export interface ScriptedRedis extends Redis {
  /** [window, seatIndex, filledFlag], or window -1 when nothing is free. */
  reserveHourlySlot(
    prefix: string,
    senderId: string,
    campaignId: string,
    startWindow: number,
    senderLimit: number,
    campaignLimit: number,
    windowSeconds: number,
    maxLookahead: number,
  ): Promise<[number, number, number]>;
  /** The reserved slot, in epoch ms. */
  reserveGapSlot(gapKey: string, nowMs: number, gapMs: number): Promise<number>;
}

const registered = new WeakSet<Redis>();

/**
 * Registers the scripts once per client with defineCommand (EVALSHA with an automatic fallback to
 * EVAL). Use a client for application commands, never BullMQ's own connection.
 */
export function withScripts(client: Redis): ScriptedRedis {
  if (!registered.has(client)) {
    client.defineCommand('reserveHourlySlot', {
      numberOfKeys: 0,
      lua: luaSource('reserveHourlySlot'),
    });
    client.defineCommand('reserveGapSlot', {
      numberOfKeys: 1,
      lua: luaSource('reserveGapSlot'),
    });
    registered.add(client);
  }
  return client as ScriptedRedis;
}
