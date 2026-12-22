-- releaseSendTurn.lua
-- Ends a send turn. Records when the SMTP exchange finished (the next send from this sender waits
-- gapMs from here) and frees the lock if it is still ours. When the attempt definitely did NOT
-- reach the recipient (keep = 0), its entry leaves the windows so it does not use up the limit.
--
-- KEYS: 1 lock  2 last  3 senderWin  4 campWin
-- ARGV: 1 token  2 emailId  3 finishedAt  4 gapMs  5 keep (1 or 0)
local token, id = ARGV[1], ARGV[2]
local finished, gap, keep = tonumber(ARGV[3]), tonumber(ARGV[4]), ARGV[5]

local last = tonumber(redis.call('GET', KEYS[2]) or '0')
if finished > last then
  redis.call('SET', KEYS[2], finished, 'PX', gap + 60000)
end
if keep == '0' then
  redis.call('ZREM', KEYS[3], id)
  redis.call('ZREM', KEYS[4], id)
end
if redis.call('GET', KEYS[1]) == token then
  redis.call('DEL', KEYS[1])
  return 1
end
return 0
