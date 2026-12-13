import assert from 'node:assert/strict'
import test from 'node:test'
import { getDevelopmentLogSummaries } from './notion-development-logs.server'

function legacyPost(slug: string, series: string) {
  const richText = (plain_text: string) => ({ type: 'rich_text', rich_text: [{ plain_text }] })
  return {
    object: 'page',
    id: slug,
    last_edited_time: '2026-01-01',
    properties: {
      Title: { type: 'title', title: [{ plain_text: slug }] },
      Slug: richText(slug),
      Summary: richText(slug),
      Category: { type: 'select', select: null },
      Series: richText(series),
      Tags: { type: 'multi_select', multi_select: [] },
      Published: { type: 'checkbox', checkbox: true },
      PublishedAt: { type: 'date', date: null },
      'SEO Title': richText(''),
      'SEO Description': richText(''),
    },
  }
}

test('회고 조회는 모든 페이지에 공개 및 분류 조건을 적용하고 기존 Series 분류도 보존한다', async (t) => {
  const originalEnv = process.env
  process.env = { ...originalEnv, NOTION_TOKEN: 'test', NOTION_DATA_SOURCE_ID: 'test' }
  t.after(() => {
    process.env = originalEnv
  })

  const requests: { filter: unknown; start_cursor?: string }[] = []
  t.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)))
    const firstPage = requests.length === 1
    return Response.json({
      object: 'list',
      results: firstPage
        ? [legacyPost('ops', '운영 분석')]
        : [legacyPost('home', '홈서버에서 Kubernetes까지')],
      has_more: firstPage,
      next_cursor: firstPage ? 'second' : null,
    })
  })

  const logs = await getDevelopmentLogSummaries('retrospective')
  assert.deepEqual(logs.map((log) => log.slug), ['home'])
  assert.deepEqual(requests.map((request) => request.start_cursor), [undefined, 'second'])
  const published = { property: 'Published', checkbox: { equals: true } }
  for (const request of requests) {
    assert.deepEqual(request.filter, {
      and: [
        published,
        {
          or: [
            { property: 'Category', select: { equals: '회고' } },
            { property: 'Category', select: { equals: '홈서버에서 Kubernetes까지' } },
            { property: 'Category', select: { is_empty: true } },
          ],
        },
      ],
    })
  }

  await getDevelopmentLogSummaries()
  assert.deepEqual(requests[2].filter, { and: [published] })
})
