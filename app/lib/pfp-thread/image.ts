// app/lib/pfp-thread/image.ts
// Fetch one thread image (pbs.twimg.com only) and turn it into the square, tan-flattened 1024px PNG that
// becomes a member's PFP base.
import sharp from 'sharp'
import { sniffImageType } from '@/app/lib/image-sniff'
import { ValidationError } from '@/app/lib/errors/api-errors'
import { PORTRAIT_BG_HEX } from '@/app/lib/mafia-portrait/prompt'
import type { ThreadCrop } from './manifest'

const MAX_BYTES = 10 * 1024 * 1024
const MAX_PIXELS = 4096 * 4096
export const THREAD_IMAGE_HOST = 'pbs.twimg.com'

/** Exact host, https, no credentials, no port. */
export function isThreadImageUrl(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && u.hostname === THREAD_IMAGE_HOST && !u.username && !u.password && !u.port
  } catch {
    return false
  }
}

export async function fetchThreadImage(url: string, fetchImpl: typeof fetch = fetch): Promise<Buffer> {
  if (!isThreadImageUrl(url)) throw new ValidationError('Image host not allowed', 'tweetId')
  const res = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(15_000) })
  if (!res.ok) throw new ValidationError('Could not load the thread image', 'tweetId')
  if (Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) throw new ValidationError('Image too large', 'tweetId')
  // Stream with a hard cap: a missing or lying content-length cannot make us buffer more.
  const reader = res.body?.getReader()
  if (!reader) throw new ValidationError('Could not load the thread image', 'tweetId')
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > MAX_BYTES) {
      await reader.cancel().catch(() => undefined)
      throw new ValidationError('Image too large', 'tweetId')
    }
    chunks.push(value)
  }
  const buf = Buffer.concat(chunks)
  if (buf.length === 0) throw new ValidationError('Could not load the thread image', 'tweetId')
  if (!sniffImageType(new Uint8Array(buf.subarray(0, 12)))) throw new ValidationError('Unsupported image type', 'tweetId')
  return buf
}

/** Where the square starts, as a share of the free vertical range (taller than wide). */
export const CROP_SHARE: Record<ThreadCrop, number> = { top: 0, 'below-title': 0.7, center: 0.5, bottom: 1 }

/** Square crop at the chosen anchor, flattened onto the tan paper color, 1024x1024 PNG. */
export async function cropThreadImage(bytes: Buffer, crop: ThreadCrop): Promise<Buffer> {
  const upright = await sharp(bytes, { limitInputPixels: MAX_PIXELS }).rotate().toBuffer()
  const { width, height } = await sharp(upright).metadata()
  if (!width || !height) throw new ValidationError('Unreadable image', 'tweetId')
  const side = Math.min(width, height)
  const left = Math.round((width - side) / 2)
  const top = Math.round((height - side) * CROP_SHARE[crop])
  return sharp(upright)
    .extract({ left, top, width: side, height: side })
    .flatten({ background: PORTRAIT_BG_HEX })
    .resize(1024, 1024)
    .png()
    .toBuffer()
}
