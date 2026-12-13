import 'server-only'
import { cache } from 'react'
import type { z } from 'zod'
import {
  getDevelopmentLogCategoryLabel,
  type DevelopmentLogCategory,
  type DevelopmentLogDraft,
} from './development-log'
import { developmentLogs, findDevelopmentLog } from './development-logs'
import {
  legacyRetrospectiveName,
  notionDevelopmentLogQuerySchema,
  notionPageMarkdownSchema,
  toPublishedDevelopmentLog,
  type PublishedDevelopmentLog,
} from './notion-development-log'

const NOTION_API_BASE_URL = 'https://api.notion.com/v1/'
const NOTION_API_VERSION = '2026-03-11'

type NotionConfig = {
  token: string
  dataSourceId: string
}

export type PublishedDevelopmentLogEntry = PublishedDevelopmentLog & {
  markdown: string
}

export type DevelopmentLogListEntry = DevelopmentLogDraft | PublishedDevelopmentLog
export type DevelopmentLogEntry = DevelopmentLogDraft | PublishedDevelopmentLogEntry

export class NotionResponseError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
  ) {
    super(`Notion request failed with status ${status}`)
  }
}

function getNotionConfig(): NotionConfig | undefined {
  const token = process.env.NOTION_TOKEN
  const dataSourceId = process.env.NOTION_DATA_SOURCE_ID

  if (!token && !dataSourceId) return undefined
  if (!token || !dataSourceId) {
    throw new Error('NOTION_TOKEN and NOTION_DATA_SOURCE_ID must be configured together')
  }

  return { token, dataSourceId }
}

async function readNotionJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch (cause) {
    throw new Error('Notion returned an invalid JSON response', { cause })
  }
}

type QueryPublishedLogsOptions = {
  category?: DevelopmentLogCategory
  slug?: string
  startCursor?: string
}

function getCategoryFilter(category: DevelopmentLogCategory) {
  const names: string[] = [getDevelopmentLogCategoryLabel(category)]
  if (category === 'retrospective') names.push(legacyRetrospectiveName)

  return {
    or: [
      ...names.map((name) => ({ property: 'Category', select: { equals: name } })),
      // Category가 비어 있는 기존 글은 Series로 분류한 뒤 거른다.
      { property: 'Category', select: { is_empty: true } },
    ],
  }
}

async function queryPublishedPage(
  config: NotionConfig,
  { category, slug, startCursor }: QueryPublishedLogsOptions = {},
): Promise<z.infer<typeof notionDevelopmentLogQuerySchema>> {
  const url = new URL(`data_sources/${config.dataSourceId}/query`, NOTION_API_BASE_URL)
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${config.token}`,
      'Content-Type': 'application/json',
      'Notion-Version': NOTION_API_VERSION,
    },
    body: JSON.stringify({
      filter: {
        and: [
          { property: 'Published', checkbox: { equals: true } },
          ...(category ? [getCategoryFilter(category)] : []),
          ...(slug ? [{ property: 'Slug', rich_text: { equals: slug } }] : []),
        ],
      },
      sorts: [
        { property: 'PublishedAt', direction: 'descending' },
        { property: 'Order', direction: 'ascending' },
      ],
      page_size: 100,
      start_cursor: startCursor,
      result_type: 'page',
    }),
    cache: 'no-store',
  })
  const body = await readNotionJson(response)

  if (!response.ok) {
    const error = body as { code?: unknown }
    throw new NotionResponseError(
      response.status,
      typeof error.code === 'string' ? error.code : undefined,
    )
  }

  return notionDevelopmentLogQuerySchema.parse(body)
}

async function getPublishedDevelopmentLogs(
  config: NotionConfig,
  category?: DevelopmentLogCategory,
) {
  const logs: PublishedDevelopmentLog[] = []
  let cursor: string | undefined

  do {
    const page = await queryPublishedPage(config, { category, startCursor: cursor })
    logs.push(...page.results.map(toPublishedDevelopmentLog))
    cursor = page.has_more ? (page.next_cursor ?? undefined) : undefined
  } while (cursor)

  return logs
}

async function getPublishedDevelopmentLog(config: NotionConfig, slug: string) {
  const page = await queryPublishedPage(config, { slug })

  if (page.results.length === 0) return undefined
  if (page.results.length > 1) {
    throw new Error(`Published Notion slug must be unique: ${slug}`)
  }

  return toPublishedDevelopmentLog(page.results[0])
}

async function getNotionPageMarkdown(config: NotionConfig, pageId: string) {
  const url = new URL(`pages/${pageId}/markdown`, NOTION_API_BASE_URL)
  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${config.token}`,
      'Notion-Version': NOTION_API_VERSION,
    },
    next: { revalidate: 300, tags: [`development-log:${pageId}`] },
  })
  const body = await readNotionJson(response)

  if (!response.ok) {
    const error = body as { code?: unknown }
    throw new NotionResponseError(
      response.status,
      typeof error.code === 'string' ? error.code : undefined,
    )
  }

  const page = notionPageMarkdownSchema.parse(body)
  if (page.truncated || page.unknown_block_ids.length > 0) {
    throw new Error(`Notion page ${pageId} could not be read completely`)
  }

  return page.markdown
}

async function readDevelopmentLogSummaries(
  category?: DevelopmentLogCategory,
): Promise<readonly DevelopmentLogListEntry[]> {
  const config = getNotionConfig()
  const logs = config ? await getPublishedDevelopmentLogs(config, category) : developmentLogs
  return category ? logs.filter((log) => log.category === category) : logs
}

async function readDevelopmentLogSummary(slug: string) {
  const config = getNotionConfig()
  if (!config) return findDevelopmentLog(slug)

  return getPublishedDevelopmentLog(config, slug)
}

async function readDevelopmentLog(slug: string): Promise<DevelopmentLogEntry | undefined> {
  const config = getNotionConfig()
  if (!config) return findDevelopmentLog(slug)

  const log = await getPublishedDevelopmentLog(config, slug)
  if (!log) return undefined

  return {
    ...log,
    markdown: await getNotionPageMarkdown(config, log.notionPageId),
  }
}

export const getDevelopmentLogSummaries = cache(readDevelopmentLogSummaries)
export const getDevelopmentLogSummary = cache(readDevelopmentLogSummary)
export const getDevelopmentLog = cache(readDevelopmentLog)
