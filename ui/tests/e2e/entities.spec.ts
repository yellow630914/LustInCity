// M1-entities-ui 的驗收：別名、同名的兩個人、沒有年齡的人、新建的地點、世界書的別名（劇本模式）。
import { test, expect, startGame, sendTurn, useScript, saveAndReload, statusPanel, inspectBrief, tab, shot, openHero } from './fixtures'
import type { Page } from '@playwright/test'

const NONE = '{"commands":[]}'
const lines = (page: Page) => page.getByTestId('change-line')
const undoBtn = (line: ReturnType<Page['locator']>) => line.getByRole('button', { name: '撤銷', exact: true })
const recordTitle = (page: Page) => page.locator('footer.meta .record').first().getAttribute('title')
const dlg = (page: Page) => page.locator('dialog')
const people = (page: Page) => dlg(page).locator('.people li')

/** 工具列「人物」（桌機與手機都在） */
async function openPeople(page: Page) {
  await page.getByRole('button', { name: '人物', exact: true }).click()
  await expect(dlg(page)).toBeVisible()
}
async function closeDialog(page: Page) {
  await dlg(page).getByRole('button', { name: '關閉' }).click()
  await expect(dlg(page)).toHaveCount(0)
}

const scriptA = {
  intent: [NONE],
  narration: ['蘇曼端著酒杯走過來，笑著叫你小林。', '曼姐在吧台邊坐下。', '曼姐把名片推給你。'],
  extraction: [
    '{"narrativeLine":"遇見蘇曼","characters":[{"new":true,"name":"蘇曼","age":31,"description":"穿套裝的女人","role":"present"},{"id":"pc","aliases":["小林"]}]}',
    '{"narrativeLine":"聊天","characters":[{"name":"蘇曼","role":"present","aliases":["曼姐"]}]}',
    '{"narrativeLine":"遞名片","characters":[{"name":"曼姐","role":"present"}]}',
  ],
}

test('A 同一個人換了稱呼；主角的稱呼', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, scriptA)
  await startGame(page, { name: '林夏' })

  await sendTurn(page, '去喝一杯')
  await expect(lines(page).filter({ hasText: '新人物：蘇曼（31 歲）' })).toHaveCount(1)
  await expect(undoBtn(lines(page).filter({ hasText: '新人物：蘇曼（31 歲）' }))).toBeVisible()
  const pcAlias = lines(page).filter({ hasText: '林夏又叫「小林」' })
  await expect(pcAlias).toHaveCount(1)
  await expect(undoBtn(pcAlias)).toBeVisible()
  await expect(statusPanel(page).locator('.person', { hasText: '蘇曼' })).toHaveCount(1)

  await sendTurn(page, '和她聊聊')
  const alias = lines(page).filter({ hasText: '蘇曼又叫「曼姐」' })
  await expect(alias).toHaveCount(1)
  await expect(undoBtn(alias)).toBeVisible()

  await sendTurn(page, '收下名片')
  await expect(statusPanel(page).locator('.person', { hasText: '蘇曼' })).toHaveCount(1)
  await expect(statusPanel(page).locator('.person', { hasText: '曼姐' })).toHaveCount(0)
  const title = await recordTitle(page)
  expect(title).toContain('蘇曼')
  expect(title).not.toContain('曼姐')

  const check = async () => {
    await openPeople(page)
    await expect(people(page).filter({ hasText: '蘇曼' })).toHaveCount(1)
    await expect(people(page).filter({ hasText: '曼姐' })).toHaveCount(0)
    await people(page).filter({ hasText: '蘇曼' }).click()
    await expect(dlg(page).getByTestId('person-aliases')).toHaveText('又叫：曼姐')
    await shot(page, `entities-A-${proj}`)
    await expect(people(page).filter({ hasText: '林夏' })).toHaveCount(0)
    await closeDialog(page)
    await openHero(page)
    await expect(dlg(page).getByTestId('person-aliases')).toHaveText('又叫：小林')
    await closeDialog(page)
  }
  await check()
  await saveAndReload(page)
  await check()
})

test('B 撤銷別名', async ({ page }) => {
  await useScript(page, scriptA)
  await startGame(page, { name: '林夏' })
  await sendTurn(page, '去喝一杯')
  await sendTurn(page, '和她聊聊')
  const alias = lines(page).filter({ hasText: '蘇曼又叫「曼姐」' })
  await undoBtn(alias).click()
  await expect(alias).toContainText('已撤銷')
  await openPeople(page)
  await people(page).filter({ hasText: '蘇曼' }).click()
  await expect(dlg(page).locator('.text h3')).toContainText('蘇曼')
  await expect(dlg(page).getByTestId('person-aliases')).toHaveCount(0)
})

test('C 同名的兩個人', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, {
    intent: [NONE],
    narration: ['咖啡店的小雅替你做了拿鐵。', '房東小雅打電話來催房租。'],
    extraction: [
      '{"narrativeLine":"買咖啡","characters":[{"new":true,"name":"小雅","age":25,"description":"咖啡店店員","role":"present"}]}',
      '{"narrativeLine":"房東來電","characters":[{"new":true,"name":"小雅","age":40,"description":"房東太太","role":"remote"}]}',
    ],
  })
  await startGame(page, { name: '林夏' })
  await sendTurn(page, '買咖啡')
  await sendTurn(page, '接電話')
  await expect(lines(page).filter({ hasText: '新人物：小雅（40 歲）' })).toHaveCount(1)
  const shared = lines(page).filter({ hasText: '新人物「小雅」和既有人物同名' })
  await expect(shared).toHaveCount(1)
  await expect(undoBtn(shared)).toHaveCount(0)
  await expect(undoBtn(lines(page).filter({ hasText: '新人物：小雅（40 歲）' }))).toBeVisible()

  await openPeople(page)
  await expect(people(page).filter({ hasText: '小雅（25 歲，咖啡店店員）' })).toHaveCount(1)
  await expect(people(page).filter({ hasText: '小雅（40 歲，房東太太）' })).toHaveCount(1)
  await people(page).filter({ hasText: '小雅（40 歲，房東太太）' }).click()
  await expect(dlg(page).locator('.text h3')).toContainText('小雅')
  await expect(dlg(page).locator('.text h3')).toContainText('40 歲')
  await expect(dlg(page).locator('.text h3')).not.toContainText('房東')
  await expect(dlg(page).locator('.desc')).toHaveText('房東太太')
  await shot(page, `entities-C-${proj}`)
  await closeDialog(page)

  const chip = page.locator('footer.meta .chip', { hasText: '#小雅' }).last()
  await expect(chip).toHaveAttribute('title', '小雅（40 歲，房東太太）')
})

test('D 正文寫了沒有年齡的人：照 18 歲建立', async ({ page }) => {
  await useScript(page, {
    intent: [NONE],
    narration: ['保全攔住你，問你找誰。'],
    extraction: ['{"narrativeLine":"被攔下","characters":[{"name":"保全","role":"present"}]}'],
  })
  await startGame(page, { name: '林夏' })
  await sendTurn(page, '走進大樓')
  const line = lines(page).filter({ hasText: '新人物：保全（18 歲）' })
  await expect(line).toHaveCount(1)
  await expect(undoBtn(line)).toBeVisible()
  await expect(lines(page).filter({ hasText: '缺少年齡' })).toHaveCount(0)
  await openPeople(page)
  await expect(people(page).filter({ hasText: '保全' })).toHaveCount(1)
  await people(page).filter({ hasText: '保全' }).click()
  await expect(dlg(page).locator('.text h3')).toContainText('18 歲')
  await closeDialog(page)
  await undoBtn(line).click()
  await expect(line).toContainText('已撤銷')
  await openPeople(page)
  await expect(people(page).filter({ hasText: '保全' })).toHaveCount(0)
})

test('E 玩家要去世界裡沒有的地方；地點的別名', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, {
    intent: ['{"commands":[{"type":"create_location","params":{"name":"街角的便利店","description":"二十四小時營業","minutes":6}},{"type":"move","params":{"to":"街角的便利店"}}]}', NONE],
    narration: ['你走進街角的便利店，買了一瓶水。', '你在便利店門口站了一會兒。'],
    extraction: ['{"narrativeLine":"買水","scene":{"location":"街角的便利店","aliases":["便利店"]}}', '{}'],
  })
  await startGame(page, { name: '林夏' })
  await sendTurn(page, '去街角的便利店買水')
  const where = statusPanel(page).locator('.where')
  await expect(where).toContainText('街角的便利店')
  await expect(where).not.toContainText('loc_n')
  await expect(where).toHaveAttribute('title', '又叫：便利店')
  await expect(statusPanel(page)).toContainText('2025 年 9 月 1 日（週一）09:06')
  const brief = await inspectBrief(page)
  expect(brief.facts.join('\n')).toContain('新地點：街角的便利店')
  expect(brief.facts.join('\n')).toContain('主角從老小區合租房來到街角的便利店（約 6 分鐘）')

  const created = lines(page).filter({ hasText: '新地點：街角的便利店' })
  await expect(created).toHaveCount(1)
  await expect(undoBtn(created)).toHaveCount(0)
  const arrive = lines(page).filter({ hasText: '來到街角的便利店' })
  await expect(arrive).toHaveCount(1)
  await expect(undoBtn(arrive)).toBeVisible()
  const alias = lines(page).filter({ hasText: '街角的便利店又叫「便利店」' })
  await expect(alias).toHaveCount(1)
  await expect(undoBtn(alias)).toBeVisible()
  await shot(page, `entities-E-${proj}`)

  await saveAndReload(page)
  await expect(statusPanel(page).locator('.where')).toContainText('街角的便利店')
  await expect(statusPanel(page).locator('.where')).toHaveAttribute('title', '又叫：便利店')
})

test('F 世界書的別名', async ({ page }) => {
  await page.goto('/')
  await page.locator('nav.tools button', { hasText: '世界書' }).click()
  await page.locator('nav.pages button', { hasText: '角色' }).click()
  const row = page.locator('.list li', { hasText: '周以寧' })
  await row.click()
  const input = page.getByTestId('char-aliases')
  const orig = await input.inputValue()
  await input.fill('小周、以寧')
  await page.getByRole('button', { name: '儲存' }).click()
  await row.click()
  await expect(input).toHaveValue('小周、以寧')
  await page.getByRole('button', { name: '還原' }).click()
  await row.click()
  await expect(input).toHaveValue(orig)
  await expect(tab(page, '世界書')).toHaveClass(/active/)

  // 地點頁：世界包有地點別名時才有東西可驗
  await page.locator('nav.pages button', { hasText: '地點' }).click()
  const withAlias = page.getByTestId('loc-aliases')
  if ((await withAlias.count()) === 0) {
    test.info().annotations.push({ type: 'skip-part', description: '世界包還沒有地點別名，略過地點清單的檢查' })
    return
  }
  await expect(withAlias.first()).toContainText('又叫：')
})
