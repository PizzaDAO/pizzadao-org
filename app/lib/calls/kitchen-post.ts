/** The text the kitchen button posts in the call chat. Pure. Never pings anyone (the post also sets allowed_mentions). */
import { SITE_URL } from '@/app/lib/site-url'
import { renderTemplate } from './live-announce'

/** null when no kitchen channel is set (nothing to link) or the template renders empty. */
export function kitchenPostText(template: string, kitchenChannelId: string, siteUrl: string = SITE_URL): string | null {
  const id = kitchenChannelId.trim()
  if (!/^\d{15,25}$/.test(id)) return null
  const text = renderTemplate(template, { kitchen: `<#${id}>`, missions: `${siteUrl.replace(/\/$/, '')}/missions` })
  return text ? text.slice(0, 1900) : null
}
