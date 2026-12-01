import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { bootExperience, gotoCapture, trackPageErrors } from './harness'

const baseline = process.env.KASWISE_SCAN_BASELINE === '1'
const screenshots = process.env.KASWISE_SCAN_SCREENSHOTS
const receipt = join(__dirname, 'fixtures', 'scan-receipt.png')

// Both exports run in the same premium Capture mode. Hold the OCR response
// until the screenshot has captured a real in-flight scan, not a timed guess.
test('photo scan shows real pending state and opens review on completion', async ({ page }) => {
  const errors = trackPageErrors(page)
  const appOrigin = new URL(test.info().project.use.baseURL!).origin
  await page.route('http*/**', (route) => {
    const origin = new URL(route.request().url()).origin
    return origin === appOrigin ? route.continue() : route.abort()
  })
  await bootExperience(page, { simplePremiumExperience: true })
  let requests = 0
  let finishScan!: () => void
  const pending = new Promise<void>((resolve) => { finishScan = resolve })
  await page.route('**/api.kaswise.com/api/v1/ai/receipt', async (route) => {
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-allow-methods': 'POST, OPTIONS',
    }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    requests += 1
    await pending
    await route.fulfill({ headers, json: {
      total_amount: 25000,
      merchant: 'Kedai Contoh',
      date: '2026-11-28',
      category: 'Food & Beverage',
      items: [{ name: 'Kopi Susu', qty: 1, total_price: 25000 }],
      confidence: 0.9,
      readable: true,
    } })
  })

  await gotoCapture(page)
  await page.getByTestId('capture-composer-receipt').click()
  const chooserPromise = page.waitForEvent('filechooser')
  await page.getByTestId('capture-receipt-pick').click()
  await (await chooserPromise).setFiles(receipt)

  try {
    await expect.poll(() => requests).toBe(1)
    const card = page.getByTestId('capture-receipt-scan-card')
    if (baseline) {
      await expect(card).toHaveCount(0)
      await expect(page.getByTestId('capture-receipt-pick')).toBeVisible()
    } else {
      await expect(card).toBeInViewport()
      await expect(page.getByTestId('capture-receipt-scan-status')).toContainText('Memindai struk…')
      await expect(page.getByTestId('capture-receipt-scan-cancel')).toBeInViewport()
      await expect(page.getByTestId('capture-receipt-scan-change')).toBeInViewport()
    }
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    if (screenshots) await page.screenshot({ path: join(screenshots, `capture-scan-progress-${baseline ? 'baseline' : 'candidate'}.png`) })
    if (!baseline) await expect(page.getByTestId('capture-receipt-scan-status')).toContainText('Menyusun transaksi')
  } finally {
    finishScan()
  }
  await expect(page.getByTestId('transaction-review')).toBeVisible()
  const amount = page.getByTestId('review-summary-single-amount')
  await expect(amount).toContainText(/25[.,]000/)
  await amount.scrollIntoViewIfNeeded()
  await expect(amount).toBeInViewport()
  await expect.poll(() => amount.evaluate((element) => {
    let node: Element | null = element
    while (node) {
      if (Number(getComputedStyle(node).opacity) < 0.95) return false
      node = node.parentElement
    }
    return true
  })).toBe(true)
  await expect(page.getByTestId('capture-receipt-scan-card')).toHaveCount(0)
  if (screenshots && !baseline) await page.screenshot({ path: join(screenshots, 'capture-scan-progress-completed.png') })
  expect(requests).toBe(1)
  expect(errors).toEqual([])
})

test('changing photo while scanning only reviews the replacement', async ({ page }) => {
  test.skip(baseline, 'The baseline does not provide in-scan photo replacement')
  const errors = trackPageErrors(page)
  const appOrigin = new URL(test.info().project.use.baseURL!).origin
  await page.route('http*/**', (route) => new URL(route.request().url()).origin === appOrigin
    ? route.continue() : route.abort())
  await bootExperience(page, { simplePremiumExperience: true })
  const finish: Array<() => void> = []
  const delivered: Promise<void>[] = []
  let writes = 0
  await page.route('**/rest/v1/transactions*', (route) => {
    if (route.request().method() === 'POST') writes += 1
    return route.fallback()
  })
  await page.route('**/api.kaswise.com/api/v1/ai/receipt', async (route) => {
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-allow-methods': 'POST, OPTIONS',
    }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const amount = finish.length === 0 ? 11111 : 25000
    const pending = new Promise<void>((resolve) => finish.push(resolve))
    const response = pending.then(() => route.fulfill({ headers, json: {
      total_amount: amount, merchant: 'Kedai Contoh', date: '2026-11-28',
      category: 'Food & Beverage', confidence: 0.9, readable: true,
    } }))
    delivered.push(response)
    await response
  })

  const choose = async (id: string) => {
    const chooserPromise = page.waitForEvent('filechooser')
    await page.getByTestId(id).click()
    await (await chooserPromise).setFiles(receipt)
  }
  await gotoCapture(page)
  await page.getByTestId('capture-composer-receipt').click()
  try {
    await choose('capture-receipt-pick')
    await expect.poll(() => finish.length).toBe(1)
    await choose('capture-receipt-scan-change')
    await expect.poll(() => finish.length).toBe(2)
    finish[0]()
    await delivered[0]
    await expect(page.getByTestId('capture-receipt-scan-card')).toBeVisible()
    await expect(page.getByTestId('transaction-review')).toHaveCount(0)
    finish[1]()
    await expect(page.getByTestId('review-summary-single-amount')).toContainText(/25[.,]000/)
    await expect(page.getByTestId('capture-receipt-scan-card')).toHaveCount(0)
    expect(finish).toHaveLength(2)
    expect(writes).toBe(0)
    expect(errors).toEqual([])
  } finally {
    for (const complete of finish) complete()
  }
})
