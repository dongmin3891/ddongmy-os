import { z } from 'zod'

export const webAnalyticsSiteSchema = z.object({
  accountId: z.string().trim().min(1),
  siteTag: z.string().trim().min(1),
  hostname: z.string().trim().toLowerCase().min(1),
})

export type WebAnalyticsSite = z.infer<typeof webAnalyticsSiteSchema>
