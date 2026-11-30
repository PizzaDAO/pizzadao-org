// app/lib/pfp-thread/load.ts
// Database side of the thread import: one batched read per source for the matcher, and each candidate's
// current PFP for the admin page.
import { prisma } from '@/app/lib/db'
import { hasStaticPfp, resolvePfpUrlsAsync } from '@/app/lib/pfp'
import { DEFAULT_PFP_URL } from '@/app/lib/pfp-default'
import { THREAD_MANIFEST, threadImageUrl, type ThreadCrop } from './manifest'
import { matchThreadEntries, type Candidate, type MatchData } from './match'

export type CurrentPfpKind = 'composed' | 'static' | 'dough' | 'default'
export interface CurrentPfp {
  kind: CurrentPfpKind
  url: string
}
export interface ThreadRow {
  name: string
  handle: string
  tweetId: string
  imageUrl: string
  defaultCrop: ThreadCrop
  /** Shows a weapon: no Set button, redraw gun-free in /admin/pfp-members. */
  redraw: boolean
  candidates: Array<Candidate & { currentPfp: CurrentPfp; hasThisImage: boolean }>
}

export async function loadMatchData(): Promise<MatchData> {
  const [members, xAccounts, socials] = await Promise.all([
    prisma.member.findMany({ where: { mergedInto: null }, select: { id: true, name: true, discordId: true } }),
    prisma.xAccount.findMany({ select: { xUsername: true, discordId: true, memberId: true } }),
    prisma.socialAccount.findMany({ where: { platform: 'TWITTER' }, select: { memberId: true, handle: true } }),
  ])
  return { members, xAccounts, socials }
}

export async function loadThreadRows(): Promise<ThreadRow[]> {
  const matched = matchThreadEntries(THREAD_MANIFEST, await loadMatchData())
  const ids = [...new Set(matched.flatMap((m) => m.candidates.map((c) => c.memberId)))]
  const [pfps, urls] = await Promise.all([
    prisma.memberPfp.findMany({ where: { memberId: { in: ids } }, select: { memberId: true, composedUrl: true, baseUrl: true } }),
    resolvePfpUrlsAsync(ids),
  ])
  const composed = new Map(pfps.map((p) => [p.memberId, p]))
  return matched.map(({ entry, candidates }) => ({
    name: entry.name,
    handle: entry.handle,
    tweetId: entry.tweetId,
    imageUrl: threadImageUrl(entry),
    defaultCrop: entry.crop,
    redraw: !!entry.redraw,
    candidates: candidates.map((c) => {
      const row = composed.get(c.memberId)
      const url = urls[c.memberId] ?? DEFAULT_PFP_URL
      const kind: CurrentPfpKind = row?.composedUrl ? 'composed' : hasStaticPfp(c.memberId) ? 'static' : url === DEFAULT_PFP_URL || url.startsWith('/pfp/default') ? 'default' : 'dough'
      return { ...c, currentPfp: { kind, url }, hasThisImage: !!row?.baseUrl?.includes(`xthread-${entry.tweetId}`) }
    }),
  }))
}
