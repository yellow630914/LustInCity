// 每個存檔記住自己的角色名單（ADR 0073）：世界書改名、停用之後，舊存檔照舊、新遊戲用新的；沒有名單的舊存檔、匯出匯入。
import fs from 'node:fs'
import { test, expect, tab, sendTurn, useScript, startGame, quickSave, leaveGame, loadSave, shot, type Page } from './fixtures'

const MET = '{"narrativeLine":"遇到人","characters":[{"id":"startup_jiang","role":"present"}],"facts":[]}'
// 第一輪沒遇到她，之後每一輪都在場
const script = { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: ['{"narrativeLine":"在家","characters":[],"facts":[]}', MET] }

type Cast = { id: string; name: string; age: number }[]
type Saved = { characters?: Cast; [k: string]: unknown }
const db = (page: Page, slot: string, put?: string) =>
  page.evaluate(
    ([sl, text]) =>
      new Promise<string>((resolve, reject) => {
        const req = indexedDB.open('lustincity-saves')
        req.onerror = () => reject(req.error)
        req.onsuccess = () => {
          const store = req.result.transaction('data', 'readwrite').objectStore('data')
          const r = text === undefined ? store.get(sl!) : store.put(text, sl!)
          r.onsuccess = () => resolve(typeof r.result === 'string' ? r.result : '')
          r.onerror = () => reject(r.error)
        }
      }),
    [slot, put] as const,
  )
const castIn = async (page: Page, slot: string) => ((JSON.parse(await db(page, slot)) as Saved).characters ?? []).map((c) => c.name)

const list = (page: Page) => page.locator('section.split .list li')
const editor = (page: Page) => page.locator('section.split .editor')
const button = (page: Page, name: string) => editor(page).getByRole('button', { name, exact: true })
/** 世界書：蔣知予改名換描述、停用梁國棟 */
async function changeWorld(page: Page) {
  await tab(page, '世界書').click()
  await page.locator('nav.pages button', { hasText: '角色' }).click()
  await list(page).filter({ hasText: '蔣知予' }).click()
  await expect(editor(page)).toContainText('停用與修改只影響之後新開的遊戲。進行中的遊戲，人物登場後在人物框裡改或移除。')
  await editor(page).getByLabel('名字', { exact: true }).fill('換掉的人')
  await editor(page).locator('textarea').fill('全新的描述。')
  await shot(page, `saved-cast-world-${test.info().project.name}`)
  await button(page, '儲存').click()
  await expect(page.getByText('已儲存角色（之後新開的遊戲用新的）')).toBeVisible()
  await list(page).filter({ hasText: '梁國棟' }).click()
  await button(page, '停用').click()
}
/** 人物框裡有誰，以及她的描述 */
async function expectMet(page: Page, name: string, not: string) {
  await page.getByRole('button', { name: '人物', exact: true }).click()
  const dlg = page.locator('dialog')
  await expect(dlg.locator('.people')).not.toContainText(not)
  await dlg.locator('.people li', { hasText: name }).click()
  if (name === '換掉的人') await expect(dlg.locator('.desc')).toHaveText('全新的描述。')
  else await expect(dlg.locator('.desc')).not.toContainText('全新的描述')
  await shot(page, `saved-cast-${name}-${test.info().project.name}`)
  await dlg.getByRole('button', { name: '關閉', exact: true }).click()
  await expect(dlg).toHaveCount(0)
}

test('世界書改名、停用：進行中的、讀回來的、重新整理後繼續的都是舊名單；新開的遊戲用新的', async ({ page }) => {
  await useScript(page, script)
  await startGame(page)
  await sendTurn(page, '看看四周')
  await quickSave(page)
  await expect.poll(async () => (await castIn(page, 'quick')).length).toBeGreaterThan(20)
  const before = await castIn(page, 'quick')
  expect(before).toEqual(expect.arrayContaining(['蔣知予', '梁國棟']))

  await changeWorld(page)
  // 進行中的這一局（離開世界書畫面時會重建 session）
  await tab(page, '遊戲').click()
  await sendTurn(page, '去樓上走走')
  await expectMet(page, '蔣知予', '換掉的人')
  // 讀回還沒遇到她的存檔
  await leaveGame(page)
  await loadSave(page)
  await sendTurn(page, '去樓上走走')
  await expectMet(page, '蔣知予', '換掉的人')
  expect(await castIn(page, 'auto')).toEqual(before)
  // 重新整理 → 繼續遊戲
  await page.reload()
  await page.getByRole('button', { name: /繼續遊戲/ }).click()
  await expect(page.locator('footer.inputbar textarea')).toBeVisible()
  await expectMet(page, '蔣知予', '換掉的人')

  // 新開的遊戲：改過的人用新的，停用的不在（劇本從頭開始）
  await startGame(page)
  await sendTurn(page, '看看四周')
  await sendTurn(page, '去樓上走走')
  await expectMet(page, '換掉的人', '蔣知予')
  const after = await castIn(page, 'auto')
  expect(after).toEqual(before.filter((n) => n !== '梁國棟').map((n) => (n === '蔣知予' ? '換掉的人' : n)))
  // 舊的那個存檔沒有被動過
  expect(await castIn(page, 'quick')).toEqual(before)
})

test('沒有名單的舊存檔：讀進來用現在的世界，自動存檔就記下來，之後再改不影響', async ({ page }) => {
  await useScript(page, { ...script, extraction: [script.extraction[0]!] })
  await startGame(page)
  await sendTurn(page, '看看四周')
  await quickSave(page)
  await expect.poll(async () => (await castIn(page, 'quick')).length).toBeGreaterThan(20)
  const { characters: _, ...old } = JSON.parse(await db(page, 'quick')) as Saved
  await db(page, 'quick', JSON.stringify(old))
  expect(await castIn(page, 'quick')).toEqual([])
  await leaveGame(page)
  await loadSave(page)
  await sendTurn(page, '再看看')
  const kept = await castIn(page, 'auto')
  expect(kept).toEqual(expect.arrayContaining(['蔣知予', '梁國棟']))
  await changeWorld(page)
  await tab(page, '遊戲').click()
  await sendTurn(page, '再看看')
  expect(await castIn(page, 'auto')).toEqual(kept)
})

test('匯出帶著名單，匯入用存檔裡的；未滿 18 與壞掉的資料略過，存檔照樣打得開', async ({ page }) => {
  await useScript(page, script)
  await startGame(page)
  await sendTurn(page, '看看四周')
  await quickSave(page)
  await page.getByRole('button', { name: '存讀檔' }).click()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('dialog li.row', { hasText: '快速存檔' }).getByRole('button', { name: '匯出' }).click(),
  ])
  const data = JSON.parse(fs.readFileSync(await download.path(), 'utf8')) as Saved & { characters: Cast }
  expect(data.characters.map((c) => c.name)).toEqual(expect.arrayContaining(['蔣知予', '梁國棟']))
  await page.locator('dialog').getByRole('button', { name: '關閉' }).click()
  await changeWorld(page)
  await tab(page, '遊戲').click()
  await leaveGame(page)

  const upload = async (cast: unknown) => {
    await page.getByRole('button', { name: '讀取存檔' }).click()
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: '匯入存檔' }).click()])
    await chooser.setFiles({ name: 'save.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ...data, characters: cast })) })
    await expect(page.locator('footer.inputbar textarea')).toBeVisible()
  }
  await upload(data.characters)
  await sendTurn(page, '去樓上走走')
  await expectMet(page, '蔣知予', '換掉的人')
  expect(await castIn(page, 'auto')).toEqual(data.characters.map((c) => c.name))

  await leaveGame(page)
  await upload([...data.characters.map((c) => (c.name === '梁國棟' ? { ...c, age: 16 } : c)), { id: 'x', name: '沒寫年齡' }, null, 3])
  await sendTurn(page, '去樓上走走')
  expect(await castIn(page, 'auto')).toEqual(data.characters.map((c) => c.name).filter((n) => n !== '梁國棟'))
})
