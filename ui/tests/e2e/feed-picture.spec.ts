// 別人的貼文出圖：按了才畫、不順便打開貼文、畫過的同一篇直接顯示（含重新整理）、認識的人才帶外表。假的 AI、假的生圖服務。
import { test, expect, startGame, sendTurn, openApp, devicePage, saveAndReload, shot } from './fixtures'
import type { Page } from '@playwright/test'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkqPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const PAGE = Array.from({ length: 8 }, (_, i) => JSON.stringify({ n: i + 1, who: `網友${i + 1}號`, text: `第${i + 1}則`, pic: 'window', picText: '靠窗的自拍', me: true })).join('\n')
const WAIT = JSON.stringify({ commands: [{ type: 'wait', params: { minutes: 14400, activity: '過了十天' } }] })
const d = (page: Page) => devicePage(page)
const nav = (page: Page, id: string) => d(page).locator(`[data-testid="app-nav"][data-page="${id}"]`)
const card = (page: Page, text: string) => d(page).getByTestId('card').filter({ hasText: text }).first()

test('沒設定生圖就沒有按鈕', async ({ page }) => {
  await page.addInitScript(() => (window.__LIC_E2E__ = { replies: { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: ['{}'], crowd: [''] } }))
  await startGame(page)
  await openApp(page, 'platform.app:xiaohongshu')
  await expect(card(page, '通勤裙第十二天')).toBeVisible()
  await expect(d(page).getByTestId('pic-draw')).toHaveCount(0)
})

test('按了才畫；清單、單篇、重新整理後同一張；失敗照實寫；朋友圈帶認識的人的外表', async ({ page }) => {
  test.setTimeout(180_000)
  const proj = test.info().project.name
  await page.addInitScript(([p, w]) => {
    localStorage.setItem('lustincity.image', JSON.stringify({ service: 'openai', configs: { openai: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'fake', model: 'm', width: 1024, height: 1024, negative: '' } } }))
    window.__LIC_E2E__ = { replies: { intent: [w as string, '{"commands":[]}'], narration: ['（正文）'], extraction: ['{"narrativeLine":"過日子","facts":[]}'], crowd: [p as string] }, seed: 3 }
  }, [PAGE, WAIT] as const)
  const prompts: string[] = []
  let fail = false
  let release = () => {}
  const gate = new Promise<void>((r) => (release = r))
  await page.route('**/images/generations', async (r) => {
    prompts.push(r.request().postDataJSON().prompt)
    await gate
    const headers = { 'access-control-allow-origin': '*' }
    await (fail ? r.fulfill({ status: 400, json: { error: { message: '這張畫不出來' } }, headers }) : r.fulfill({ json: { data: [{ b64_json: PNG }] }, headers }))
  })
  await startGame(page)
  await openApp(page, 'platform.app:xiaohongshu')
  const one = card(page, '通勤裙第十二天')
  await expect(one.getByTestId('pic-draw')).toBeVisible()
  expect(prompts).toHaveLength(0)
  await shot(page, `feedpic-button-${proj}`)

  await one.getByTestId('pic-draw').click()
  // 沒有順便打開貼文
  await expect(d(page).getByTestId('post')).toHaveCount(0)
  await expect(one).toContainText('出圖中')
  await shot(page, `feedpic-busy-${proj}`)
  release()
  await expect(one.getByTestId('pic').locator('img')).toBeVisible()
  await expect(one.getByTestId('pic-draw')).toHaveCount(0)
  await shot(page, `feedpic-done-${proj}`)
  // 不認識的人：不帶任何角色
  expect(prompts[0]).toContain('試衣鏡裡的素色窄裙')
  expect(prompts[0]).not.toContain('登場角色')

  // 單篇是同一張
  await one.locator('.text').click()
  await expect(d(page).getByTestId('post').getByTestId('pic').locator('img')).toBeVisible()

  fail = true
  await page.getByTestId('device-up').click()
  const two = card(page, '租房看了四間')
  await two.getByTestId('pic-draw').click()
  await expect(two).toContainText('這張畫不出來')
  await shot(page, `feedpic-fail-${proj}`)
  fail = false

  // 重新整理：存下來的那一篇圖還在
  await page.getByTestId('device-close').click()
  await saveAndReload(page)
  await openApp(page, 'platform.app:xiaohongshu')
  await expect(card(page, '通勤裙第十二天').getByTestId('pic').locator('img')).toBeVisible()
  expect(prompts).toHaveLength(2)

  // 朋友圈：聯絡人拍自己的照片帶她的名字與外表
  await page.getByTestId('device-close').click()
  await sendTurn(page, '過十天')
  await openApp(page, 'phone.messages:main')
  await nav(page, 'circle').click()
  const friend = d(page).getByTestId('card').filter({ hasText: '周以寧' }).first()
  await friend.getByTestId('pic-draw').click()
  await expect(friend.getByTestId('pic').locator('img')).toBeVisible()
  expect(prompts[2]).toContain('周以寧（')
  expect(prompts[2]).toContain('成年人')
})
