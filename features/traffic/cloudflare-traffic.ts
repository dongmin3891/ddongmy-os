import { z } from 'zod'

const SEOUL_UTC_OFFSET_MS = 9 * 60 * 60 * 1_000
const DAY_MS = 24 * 60 * 60 * 1_000
const BACKFILL_MONTHS = 6

const visitGroupSchema = z.object({
  sum: z.object({
    visits: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  }),
})

const graphqlErrorsSchema = z.object({
  errors: z.array(z.unknown()).nullable().optional(),
})

const cloudflareVisitsResponseSchema = z.object({
  data: z.object({
    viewer: z.object({
      accounts: z.array(z.object({ visits: z.array(visitGroupSchema) })).length(1),
    }),
  }),
})

const cloudflareTrafficDatasetSettingsResponseSchema = z.object({
  data: z.object({
    viewer: z.object({
      accounts: z
        .array(
          z.object({
            settings: z.object({
              rumPageloadEventsAdaptiveGroups: z.object({
                enabled: z.boolean(),
                notOlderThan: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
                maxDuration: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
              }),
            }),
          }),
        )
        .length(1),
    }),
  }),
})

export type TrafficQueryWindow = {
  todayStartsAt: string
  lastThirtyDaysStartAt: string
  endsAt: string
}

export type CloudflareTrafficCounts = {
  todayVisits: number
  lastThirtyDaysVisits: number
}

export type TrafficTimeRange = {
  startsAt: string
  endsAt: string
}

export type CompletedDayTrafficQueryWindow = TrafficTimeRange & {
  visitDate: string
}

export type CloudflareTrafficDatasetSettings = {
  enabled: true
  notOlderThanSeconds: number
  maxDurationSeconds: number
}

function getSeoulDayStartsAtMs(now: Date) {
  if (!Number.isFinite(now.getTime())) throw new Error('Traffic query time must be valid')

  const seoulNow = new Date(now.getTime() + SEOUL_UTC_OFFSET_MS)
  return (
    Date.UTC(seoulNow.getUTCFullYear(), seoulNow.getUTCMonth(), seoulNow.getUTCDate()) -
    SEOUL_UTC_OFFSET_MS
  )
}

function requirePositiveSeconds(value: number, name: string) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive safe integer`)
  }
}

export function getSeoulVisitDate(now: Date) {
  if (!Number.isFinite(now.getTime())) throw new Error('Traffic query time must be valid')

  return new Date(now.getTime() + SEOUL_UTC_OFFSET_MS).toISOString().slice(0, 10)
}

export function getSeoulTrafficQueryWindow(now: Date): TrafficQueryWindow {
  const todayStartsAtMs = getSeoulDayStartsAtMs(now)

  return {
    todayStartsAt: new Date(todayStartsAtMs).toISOString(),
    lastThirtyDaysStartAt: new Date(todayStartsAtMs - 29 * DAY_MS).toISOString(),
    endsAt: now.toISOString(),
  }
}

export function getSeoulYesterdayTrafficQueryWindow(
  now: Date,
): CompletedDayTrafficQueryWindow {
  const todayStartsAtMs = getSeoulDayStartsAtMs(now)
  const yesterdayStartsAtMs = todayStartsAtMs - DAY_MS

  return {
    visitDate: getSeoulVisitDate(new Date(yesterdayStartsAtMs)),
    startsAt: new Date(yesterdayStartsAtMs).toISOString(),
    endsAt: new Date(todayStartsAtMs).toISOString(),
  }
}

export function getSeoulCompletedDayTrafficQueryWindows({
  now,
  notOlderThanSeconds,
}: {
  now: Date
  notOlderThanSeconds: number
}): CompletedDayTrafficQueryWindow[] {
  const todayStartsAtMs = getSeoulDayStartsAtMs(now)
  requirePositiveSeconds(notOlderThanSeconds, 'Cloudflare retention')

  const seoulToday = new Date(todayStartsAtMs + SEOUL_UTC_OFFSET_MS)
  const targetMonth = seoulToday.getUTCMonth() - BACKFILL_MONTHS
  const lastDayOfTargetMonth = new Date(
    Date.UTC(seoulToday.getUTCFullYear(), targetMonth + 1, 0),
  ).getUTCDate()
  const requestedStartsAtMs =
    Date.UTC(
      seoulToday.getUTCFullYear(),
      targetMonth,
      Math.min(seoulToday.getUTCDate(), lastDayOfTargetMonth),
    ) - SEOUL_UTC_OFFSET_MS
  const oldestAllowedAtMs = now.getTime() - notOlderThanSeconds * 1_000
  const windows: CompletedDayTrafficQueryWindow[] = []

  for (let startsAtMs = requestedStartsAtMs; startsAtMs < todayStartsAtMs; startsAtMs += DAY_MS) {
    // A partial first day must not be stored as a completed day's total.
    if (startsAtMs < oldestAllowedAtMs) continue

    windows.push({
      visitDate: getSeoulVisitDate(new Date(startsAtMs)),
      startsAt: new Date(startsAtMs).toISOString(),
      endsAt: new Date(startsAtMs + DAY_MS).toISOString(),
    })
  }

  return windows
}

export function assertTrafficWindowWithinRetention({
  queryWindow,
  observedAt,
  notOlderThanSeconds,
}: {
  queryWindow: TrafficTimeRange
  observedAt: Date
  notOlderThanSeconds: number
}) {
  requirePositiveSeconds(notOlderThanSeconds, 'Cloudflare retention')
  const observedAtMs = observedAt.getTime()
  const startsAtMs = Date.parse(queryWindow.startsAt)
  const endsAtMs = Date.parse(queryWindow.endsAt)

  if (
    !Number.isFinite(observedAtMs) ||
    !Number.isFinite(startsAtMs) ||
    !Number.isFinite(endsAtMs) ||
    startsAtMs > endsAtMs ||
    endsAtMs > observedAtMs
  ) {
    throw new Error('Cloudflare traffic query must have a valid past time range')
  }

  if (startsAtMs < observedAtMs - notOlderThanSeconds * 1_000) {
    throw new Error('Cloudflare Web Analytics retention does not cover the requested time range')
  }
}

export function splitTrafficQueryWindow({
  queryWindow,
  maxDurationSeconds,
}: {
  queryWindow: TrafficTimeRange
  maxDurationSeconds: number
}): TrafficTimeRange[] {
  requirePositiveSeconds(maxDurationSeconds, 'Cloudflare maximum query duration')
  const startsAtMs = Date.parse(queryWindow.startsAt)
  const endsAtMs = Date.parse(queryWindow.endsAt)
  if (!Number.isFinite(startsAtMs) || !Number.isFinite(endsAtMs) || startsAtMs > endsAtMs) {
    throw new Error('Traffic query must have a valid time range')
  }

  const windows: TrafficTimeRange[] = []
  for (let cursor = startsAtMs; cursor < endsAtMs; ) {
    const chunkEndsAtMs = Math.min(cursor + maxDurationSeconds * 1_000, endsAtMs)
    windows.push({
      startsAt: new Date(cursor).toISOString(),
      endsAt: new Date(chunkEndsAtMs).toISOString(),
    })
    cursor = chunkEndsAtMs
  }

  return windows
}

function assertNoGraphqlErrors(body: unknown) {
  const result = graphqlErrorsSchema.safeParse(body)
  if (!result.success) throw new Error('Cloudflare Web Analytics returned an invalid response')
  if (result.data.errors?.length) {
    // The provider's message can contain query input; never include it in logs or public errors.
    throw new Error('Cloudflare Web Analytics returned GraphQL errors')
  }
}

export function sumVisitCounts(counts: readonly number[]) {
  const total = counts.reduce((sum, visits) => sum + visits, 0)
  if (!Number.isSafeInteger(total) || total < 0) {
    throw new Error('Cloudflare visits exceed the nonnegative safe integer range')
  }

  return total
}

export function parseCloudflareVisits(body: unknown) {
  assertNoGraphqlErrors(body)
  const result = cloudflareVisitsResponseSchema.safeParse(body)
  if (!result.success) {
    throw new Error('Cloudflare Web Analytics must return valid visits for exactly one account')
  }

  // Adaptive aggregates are already estimated; do not multiply by sampleInterval.
  return sumVisitCounts(result.data.data.viewer.accounts[0].visits.map((group) => group.sum.visits))
}

export function parseCloudflareTrafficDatasetSettings(
  body: unknown,
): CloudflareTrafficDatasetSettings {
  assertNoGraphqlErrors(body)
  const result = cloudflareTrafficDatasetSettingsResponseSchema.safeParse(body)
  if (!result.success) {
    throw new Error('Cloudflare Web Analytics must return valid settings for exactly one account')
  }

  const settings = result.data.data.viewer.accounts[0].settings.rumPageloadEventsAdaptiveGroups
  if (!settings.enabled) {
    throw new Error('Cloudflare Web Analytics dataset is unavailable for this account')
  }

  return {
    enabled: true,
    notOlderThanSeconds: settings.notOlderThan,
    maxDurationSeconds: settings.maxDuration,
  }
}
