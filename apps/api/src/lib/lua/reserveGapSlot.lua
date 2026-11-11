-- reserveGapSlot.lua
-- Reserves the next free send slot for one sender, so that two sends from the same sender are
-- never closer than gapMs, however many workers or concurrent jobs there are. Each caller gets a
-- DISTINCT future slot, so there is no thundering herd: they simply sleep until their own slot.
--
-- KEYS[1] = gap key for the sender; ARGV: nowMs, gapMs
-- Returns the slot (epoch ms) at which the caller may send.
local now, gap = tonumber(ARGV[1]), tonumber(ARGV[2])
local last = tonumber(redis.call('GET', KEYS[1]) or '0')
local slot = math.max(now, last + gap)
redis.call('SET', KEYS[1], slot, 'PX', (slot - now) + gap + 60000)
return slot
