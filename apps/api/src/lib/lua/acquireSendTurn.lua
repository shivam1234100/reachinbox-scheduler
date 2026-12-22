-- acquireSendTurn.lua
-- Decides, atomically inside Redis, whether one email may go to SMTP right now. Because the whole
-- decision is one script, any number of worker processes stay correct together.
--
-- It enforces, at the moment of the ACTUAL send (not when the job was planned):
--   1. order    among this sender's emails that are waiting right now, the earliest planned goes
--               first (a waiter that stopped polling for staleMs is dropped from the line)
--   2. one at a time per sender, via a lock that expires on its own if a worker dies
--   3. the gap  at least gapMs since this sender's previous SMTP exchange FINISHED
--   4. the limit a SLIDING window: no span of windowMs may ever hold more than the sender's limit
--               of sends, nor more than the campaign's limit. Future reservations (emails already
--               deferred) count too, so a later email can never take an earlier email's place.
--
-- KEYS (all but the last are per sender; the {s:<id>} hash tag keeps them in one cluster slot)
--   1 lock       string  token of the worker currently sending for this sender
--   2 last       string  epoch ms when this sender's last SMTP exchange finished
--   3 line       zset    emails waiting for a turn, scored by planned time
--   4 seen       hash    email id -> last time that waiter polled
--   5 senderWin  zset    email id -> send (or reserved) time, for the sender limit
--   6 campWin    zset    email id -> send (or reserved) time, for the campaign limit
-- ARGV
--   1 emailId  2 token  3 now  4 gapMs  5 lockTtlMs  6 windowMs  7 senderLimit  8 campaignLimit
--   9 horizonMs  10 plannedAt (line score)  11 staleMs  12 pollMs
-- Returns { code, value, detail }
--   1, filled(0/1), kind  turn acquired: send now. filled = this send used up a limit
--                         ('sender' or 'campaign') for the window ending now
--   2, waitMs, reason     not yet: poll again after waitMs ('line', 'lock' or 'gap')
--   3, runAt, kind        the limit is reached: the email is deferred to runAt (reserved already)
--   4, 0, kind            nothing free within horizonMs: try again later
local lockKey, lastKey, lineKey, seenKey, sWinKey, cWinKey =
  KEYS[1], KEYS[2], KEYS[3], KEYS[4], KEYS[5], KEYS[6]
local id, token = ARGV[1], ARGV[2]
local now, gap, lockTtl = tonumber(ARGV[3]), tonumber(ARGV[4]), tonumber(ARGV[5])
local W, sLim, cLim = tonumber(ARGV[6]), tonumber(ARGV[7]), tonumber(ARGV[8])
local horizon, planned = tonumber(ARGV[9]), tonumber(ARGV[10])
local stale, poll = tonumber(ARGV[11]), tonumber(ARGV[12])

local function leaveLine()
  redis.call('ZREM', lineKey, id)
  redis.call('HDEL', seenKey, id)
end

-- 1. Order. Join the line (keeping the first score) and look at its head.
redis.call('ZADD', lineKey, 'NX', planned, id)
redis.call('HSET', seenKey, id, now)
redis.call('PEXPIRE', lineKey, stale * 10)
redis.call('PEXPIRE', seenKey, stale * 10)
while true do
  local head = redis.call('ZRANGE', lineKey, 0, 0)[1]
  if head == nil or head == id then break end
  local seen = tonumber(redis.call('HGET', seenKey, head) or '0')
  if now - seen <= stale then return { 2, poll, 'line' } end
  -- That waiter stopped polling (its worker died or it gave up): it loses its place.
  redis.call('ZREM', lineKey, head)
  redis.call('HDEL', seenKey, head)
end

-- 2. One send at a time per sender.
local holder = redis.call('GET', lockKey)
if holder and holder ~= token then
  return { 2, poll, 'lock' }
end

-- 3. The gap, measured from when the previous exchange actually finished.
local last = tonumber(redis.call('GET', lastKey) or '0')
if now < last + gap then
  return { 2, last + gap - now, 'gap' }
end

-- 4. The sliding window. Entries older than one window can no longer matter.
redis.call('ZREMRANGEBYSCORE', sWinKey, '-inf', now - W)
redis.call('ZREMRANGEBYSCORE', cWinKey, '-inf', now - W)

-- Placing a send at time t breaks a limit L exactly when some L entries plus t would fit inside
-- one window, i.e. when t falls in [last - W + 1, first + W) for some run of L consecutive
-- entries (first..last) that already spans less than W. Collect those forbidden intervals.
local function forbidden(key, limit, out, tag)
  local raw = redis.call('ZRANGEBYSCORE', key, now - W, now + horizon + W, 'WITHSCORES')
  local e = {}
  for i = 1, #raw, 2 do
    if raw[i] ~= id then e[#e + 1] = tonumber(raw[i + 1]) end
  end
  for i = 1, #e - limit + 1 do
    local first, lastE = e[i], e[i + limit - 1]
    if lastE - first < W then out[#out + 1] = { lastE - W + 1, first + W, tag } end
  end
end

-- The earliest t >= now that no interval forbids (intervals sorted by start, one sweep).
local function earliest(intervals)
  table.sort(intervals, function(a, b) return a[1] < b[1] end)
  local t, kind = now, nil
  for _, iv in ipairs(intervals) do
    if iv[1] > t then break end
    if iv[2] > t then
      t = iv[2]
      kind = iv[3]
    end
  end
  return t, kind
end

local intervals = {}
forbidden(sWinKey, sLim, intervals, 'sender')
forbidden(cWinKey, cLim, intervals, 'campaign')
local t, kind = earliest(intervals)

local keep = horizon + 2 * W
if t > now then
  leaveLine()
  if t - now > horizon then return { 4, 0, kind } end
  -- Reserve the future seat now, so emails behind this one queue up after it.
  redis.call('ZADD', sWinKey, t, id)
  redis.call('ZADD', cWinKey, t, id)
  redis.call('PEXPIRE', sWinKey, keep)
  redis.call('PEXPIRE', cWinKey, keep)
  return { 3, t, kind }
end

-- The turn is ours: take the lock, record the send in both windows, leave the line.
redis.call('SET', lockKey, token, 'PX', lockTtl)
redis.call('ZADD', sWinKey, now, id)
redis.call('ZADD', cWinKey, now, id)
redis.call('PEXPIRE', sWinKey, keep)
redis.call('PEXPIRE', cWinKey, keep)
leaveLine()

-- Did this send use up a limit for the window that ends now?
local sCount = redis.call('ZCOUNT', sWinKey, now - W + 1, now)
local cCount = redis.call('ZCOUNT', cWinKey, now - W + 1, now)
if sCount >= sLim then return { 1, 1, 'sender' } end
if cCount >= cLim then return { 1, 1, 'campaign' } end
return { 1, 0, '' }
