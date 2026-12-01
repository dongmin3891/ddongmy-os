import { z } from 'zod'

export const webAnalyticsSiteSchema = z.object({
  accountId: z.string().trim().min(1),
  siteTag: z.string().trim().min(1),
  hostname: z.string().trim().toLowerCase().min(1),
})

export type WebAnalyticsSite = z.infer<typeof webAnalyticsSiteSchema>

export const trafficSiteKeySchema = z.enum(['main', 'iwtc'])
export type TrafficSiteKey = z.infer<typeof trafficSiteKeySchema>

export const trafficSites = {
  main: {
    hostname: 'ddongmy.com',
    siteTagEnvironmentKey: 'CLOUDFLARE_WEB_ANALYTICS_SITE_TAG',
  },
  iwtc: {
    hostname: 'iwtc.ddongmy.com',
    siteTagEnvironmentKey: 'CLOUDFLARE_WEB_ANALYTICS_IWTC_SITE_TAG',
  },
} as const

export function parseTrafficSiteKey(value: unknown): TrafficSiteKey {
  const result = trafficSiteKeySchema.safeParse(value)
  if (!result.success) throw new Error('Traffic site must be main or iwtc')
  return result.data
}
