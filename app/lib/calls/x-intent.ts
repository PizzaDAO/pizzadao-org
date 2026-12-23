/**
 * "Post on X" intent links for the host checklist (no X API, no keys, no cost): a click opens X's own
 * composer with the text filled in, and the host presses Post. Pure apart from the settings read.
 */
import type { Settings } from '@/app/lib/settings'
import { normalizeStreamLink } from './stream-link'
import { streamLinkFor } from './live-state'
import { buildVars, renderTemplate } from './live-announce'

export interface XIntentLinks {
  /** Opens a prefilled post that carries the stream link. */
  post: string
  /** Opens a one-click repost of the stream tweet. Only for a /status/<id> stream link. */
  repost?: string
}

/** X's post length limit, used to trim the prefilled text (X would refuse a longer one). */
const MAX_TEXT = 260

/**
 * The intent links for a stream link, or null when there is no usable stream link. Only the output of
 * `normalizeStreamLink` is ever put in a link; any other URL is dropped.
 */
export function xIntentLinks(streamLink: string | null | undefined, text: string): XIntentLinks | null {
  const stream = normalizeStreamLink(streamLink)
  if (!stream) return null
  // Line breaks stay (a template can put the emoji on its own line); other whitespace runs collapse.
  const clean = text.replace(/[^\S\n]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_TEXT)
  const params = new URLSearchParams()
  if (clean) params.set('text', clean)
  params.set('url', stream)
  const status = /^\/[A-Za-z0-9_]{1,15}\/status\/(\d+)\/?$/.exec(new URL(stream).pathname)
  return {
    post: `https://x.com/intent/post?${params.toString()}`,
    ...(status ? { repost: `https://x.com/intent/retweet?tweet_id=${status[1]}` } : {}),
  }
}

interface XAmplifySession {
  eventId?: string | null
  channelId?: string | null
  startedAt: Date
  streamLink: string | null
  streamLinkOverride?: string | null
  crewId: string | null
}

/**
 * What the host checklist needs for the "Post on X" buttons: the post text (the live announcement's X
 * template, minus its own stream link, which goes in the link's `url` instead) and the intent links.
 * Null without a usable stream link.
 */
export function xAmplifyFor(s: XAmplifySession, settings: Settings, env: Record<string, string | undefined> = process.env): { text: string; post: string; repost: string | null } | null {
  const stream = normalizeStreamLink(streamLinkFor(s, settings))
  if (!stream) return null
  const text = renderTemplate(settings.get('calls.liveAnnounceXTemplate'), buildVars({ eventId: s.eventId ?? null, voiceChannelId: s.channelId ?? null, startedAt: s.startedAt, streamLink: null }, 'plain', env))
  const links = xIntentLinks(stream, text)
  return links ? { text, post: links.post, repost: links.repost ?? null } : null
}
