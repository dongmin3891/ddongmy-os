import { z } from 'zod'

const availableTrafficStatsSchema = z.object({
  status: z.literal('available'),
  todayVisits: z.number().int().nonnegative(),
  lastThirtyDaysVisits: z.number().int().nonnegative(),
  totalVisits: z.number().int().nonnegative().nullable(),
  totalSince: z.iso.date().nullable(),
  checkedAt: z.iso.datetime(),
}).refine(
  (stats) => (stats.totalVisits === null) === (stats.totalSince === null),
  { message: 'A cumulative visit count must include its first recorded date' },
)

const unavailableTrafficStatsSchema = z.object({
  status: z.literal('unavailable'),
  checkedAt: z.iso.datetime(),
})

export const publicTrafficStatsSchema = z.discriminatedUnion('status', [
  availableTrafficStatsSchema,
  unavailableTrafficStatsSchema,
])

export type PublicTrafficStats = z.infer<typeof publicTrafficStatsSchema>
