/**
 * Members of a Discord thread (the hackathon team threads; the buddy intro threads use
 * app/lib/buddy/thread.ts createPrivateThread, which these complement). Adding needs the bot in the
 * thread (it made it) and Send Messages in Threads; removing from a private thread needs Manage Threads.
 * Never throws: a failure comes back as a reason.
 */
const API = 'https://discord.com/api/v10'
const TIMEOUT_MS = 8000
const SNOWFLAKE = /^\d{5,25}$/

export type ThreadMemberResult = { ok: true } | { ok: false; reason: string }

export interface ThreadMemberOpts {
  fetchImpl?: typeof fetch
  botToken?: string
}

async function call(method: 'PUT' | 'DELETE', threadId: string, userId: string, opts: ThreadMemberOpts): Promise<ThreadMemberResult> {
  const token = opts.botToken ?? process.env.DISCORD_BOT_TOKEN
  if (!token) return { ok: false, reason: 'discord_not_configured' }
  if (!SNOWFLAKE.test(threadId) || !SNOWFLAKE.test(userId)) return { ok: false, reason: 'bad_id' }
  try {
    const res = await (opts.fetchImpl ?? fetch)(`${API}/channels/${threadId}/thread-members/${userId}`, {
      method,
      headers: { Authorization: `Bot ${token}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    // Removing someone who is not in the thread (404) leaves the thread as wanted.
    if (res.ok || (method === 'DELETE' && res.status === 404)) return { ok: true }
    return { ok: false, reason: res.status === 429 ? 'rate_limited' : `${method === 'PUT' ? 'add' : 'remove'}_member_http_${res.status}` }
  } catch (e) {
    return { ok: false, reason: (e as Error)?.name === 'TimeoutError' ? 'timeout' : 'network_error' }
  }
}

/** PUT /channels/{thread}/thread-members/{user}. Idempotent on Discord's side. */
export function addThreadMember(threadId: string, userId: string, opts: ThreadMemberOpts = {}): Promise<ThreadMemberResult> {
  return call('PUT', threadId, userId, opts)
}

/** DELETE /channels/{thread}/thread-members/{user}. Not being in the thread counts as done. */
export function removeThreadMember(threadId: string, userId: string, opts: ThreadMemberOpts = {}): Promise<ThreadMemberResult> {
  return call('DELETE', threadId, userId, opts)
}
