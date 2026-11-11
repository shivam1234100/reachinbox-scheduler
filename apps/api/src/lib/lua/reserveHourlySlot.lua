-- reserveHourlySlot.lua
-- Atomically reserves one "seat" in the first window, starting from startWindow, where BOTH the
-- sender's counter and the campaign's counter are still under their limits. Because the whole
-- script runs inside Redis, any number of worker processes stay correct (no read-modify-write
-- from Node). numberOfKeys = 0: the keys are derived from ARGV, so this needs a standalone Redis.
--
-- ARGV: prefix, senderId, campaignId, startWindow, senderLimit, campaignLimit, windowSec, maxLookahead
-- Returns { window, seatIndex, filledFlag }
--   seatIndex  how many seats the SENDER had already used in that window (0-based), which is
--              what keeps deferred emails in order inside their new window
--   filledFlag 1 when this seat used up the sender's or the campaign's limit for that window
-- Returns { -1, 0, 0 } when nothing is free within maxLookahead windows.
local p, sid, cid = ARGV[1], ARGV[2], ARGV[3]
local w0, sLim, cLim = tonumber(ARGV[4]), tonumber(ARGV[5]), tonumber(ARGV[6])
local winSec, ahead = tonumber(ARGV[7]), tonumber(ARGV[8])

for w = w0, w0 + ahead do
  local sk = p .. ':s:' .. sid .. ':' .. w
  local ck = p .. ':c:' .. cid .. ':' .. w
  local s = tonumber(redis.call('GET', sk) or '0')
  local c = tonumber(redis.call('GET', ck) or '0')
  if s < sLim and c < cLim then
    redis.call('INCR', sk)
    redis.call('INCR', ck)
    -- Counters outlive their window by a day, then clean themselves up.
    local exp = (w + 2) * winSec + 86400
    redis.call('EXPIREAT', sk, exp)
    redis.call('EXPIREAT', ck, exp)
    local filled = 0
    if s + 1 >= sLim or c + 1 >= cLim then filled = 1 end
    return { w, s, filled }
  end
end
return { -1, 0, 0 }
