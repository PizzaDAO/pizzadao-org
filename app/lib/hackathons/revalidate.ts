import { revalidatePath } from 'next/cache'

/** Refresh the public pages after a decision. Never throws (outside a request there is nothing to refresh). */
export async function revalidateHackathons(): Promise<void> {
  try {
    revalidatePath('/hackathons')
    revalidatePath('/hackathons/[slug]', 'page')
  } catch {
    /* no request context (a script or a test) */
  }
}
