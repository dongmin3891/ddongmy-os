import { expect, test } from '@playwright/test'

test('회고 응답을 기다리는 동안 탭과 로딩 표시가 먼저 바뀐다', async ({ page }) => {
  await page.goto('/log')
  const categories = page.getByRole('navigation', { name: '개발 기록 분류' })
  const all = categories.getByRole('link', { name: '전체' })
  const retrospective = categories.getByRole('link', { name: '회고' })
  const cards = page.getByRole('article')
  await expect(all).toHaveAttribute('aria-current', 'page')
  await expect(cards.first()).toBeVisible()
  const initialCount = await cards.count()

  const gate = Promise.withResolvers<void>()
  await page.route(
    (url) => url.pathname === '/log' && url.searchParams.get('category') === 'retrospective',
    async (route) => {
      await gate.promise
      await route.continue()
    },
  )

  try {
    await retrospective.click()
    await expect(retrospective).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('status').filter({ hasText: '개발 기록을 불러오는 중' })).toBeAttached()
    await expect(cards).toHaveCount(0)
  } finally {
    gate.resolve()
  }

  await expect(page).toHaveURL('/log?category=retrospective')
  await expect(cards.first()).toBeVisible()
  expect(await cards.count()).toBeLessThan(initialCount)
  await page.goBack()
  await expect(all).toHaveAttribute('aria-current', 'page')
  await expect(cards).toHaveCount(initialCount)
})

test('카테고리와 정렬을 함께 유지하고 새로고침해도 같은 목록을 표시한다', async ({ page }) => {
  await page.goto('/log?category=operations')
  const categories = page.getByRole('navigation', { name: '개발 기록 분류' })
  const sorting = page.getByRole('navigation', { name: '개발 기록 정렬' })
  const total = sorting.getByRole('link', { name: '누적 조회순' })
  const retrospective = categories.getByRole('link', { name: '회고' })
  await total.press('Enter')
  await expect(page).toHaveURL('/log?category=operations&sort=total')
  await retrospective.click()
  await expect(page).toHaveURL('/log?category=retrospective&sort=total')
  await page.reload()
  await expect(retrospective).toHaveAttribute('aria-current', 'page')
  await expect(total).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('article').first()).toBeVisible()
})
