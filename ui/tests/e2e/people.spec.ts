// M2-entity-ui 的驗收：人物事實（記得的事、已經不成立的）、存讀檔、手機版換行（劇本模式）。
import { test, expect, startGame, sendTurn, useScript, saveAndReload, shot } from './fixtures'

const dlg = (page: import('@playwright/test').Page) => page.locator('dialog')

async function openZhou(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: '人物', exact: true }).click()
  await dlg(page).locator('.people li', { hasText: '周以寧' }).click()
  await expect(dlg(page).getByTestId('npc-facts')).toBeVisible()
}
async function close(page: import('@playwright/test').Page) {
  await dlg(page).getByRole('button', { name: '關閉' }).click()
  await expect(dlg(page)).toHaveCount(0)
}

test('人物事實：重要度排序、被取代的收起來、存讀檔、手機換行', async ({ page }) => {
  const proj = test.info().project.name
  const long = '已經和房東談好月底退租，並且約好下週三一起去看新的房子、順便把舊房子的押金與水電費一次結清'
  const mk = (replaces: string) => ({
    intent: ['{"commands":[]}'],
    narration: ['（正文）'],
    extraction: [
      '{"narrativeLine":"周以寧說她下個月要搬走","characters":[{"id":"roommate_zhou","name":"周以寧","role":"present"}],"npcNotes":[{"id":"roommate_zhou","name":"周以寧","note":"下個月要搬去濱江金融區附近","importance":4},{"id":"roommate_zhou","name":"周以寧","note":"喜歡半夜敷面膜追劇","importance":1}],"facts":[]}',
      `{"narrativeLine":"周以寧說房東同意她提早退租","characters":[{"id":"roommate_zhou","name":"周以寧","role":"present"}],"npcNotes":[{"id":"roommate_zhou","name":"周以寧","note":"${long}","importance":4,"replaces":"${replaces}"}],"facts":[]}`,
    ],
  })
  await useScript(page, mk('{{id:下個月要搬去濱江金融區附近}}'))
  await startGame(page)
  await sendTurn(page, '和周以寧聊天')
  await openZhou(page)
  const facts = dlg(page).getByTestId('npc-fact')
  await expect(facts).toHaveCount(2)
  await expect(facts.nth(0)).toContainText('下個月要搬去濱江金融區附近')
  await expect(facts.nth(0)).toContainText(/第 \d+ 天|\d/)
  await expect(facts.nth(1)).toContainText('喜歡半夜敷面膜追劇')
  await shot(page, `people-2-${proj}`)
  await close(page)

  await sendTurn(page, '問她退租的事')
  await openZhou(page)
  await expect(dlg(page).getByTestId('npc-fact').first()).toContainText('已經和房東談好月底退租')
  const past = dlg(page).getByTestId('npc-facts-past')
  await expect(past.locator('summary')).toContainText('已經不成立的（1）')
  await past.locator('summary').click()
  await expect(past).toContainText('下個月要搬去濱江金融區附近')
  await shot(page, `people-4-${proj}`)
  await close(page)

  await saveAndReload(page)
  await openZhou(page)
  await expect(dlg(page).getByTestId('npc-fact').first()).toContainText('已經和房東談好月底退租')
  await expect(dlg(page).getByTestId('npc-facts-past').locator('summary')).toContainText('已經不成立的（1）')
  // 不溢出
  const overflow = await dlg(page).evaluate((d) => d.scrollWidth > d.clientWidth + 1)
  expect(overflow).toBe(false)
  await shot(page, `people-6-${proj}`)
})

test('主角不知道的筆記：人物頁標出來，編輯時可以取消與勾回', async ({ page }) => {
  await useScript(page, {
    intent: ['{"commands":[]}'],
    narration: ['（正文）'],
    extraction: ['{"narrativeLine":"聊天","characters":[{"id":"roommate_zhou","role":"present"}],"npcNotes":[{"id":"roommate_zhou","note":"其實是房東的姪女","importance":4,"secret":true}]}'],
  })
  await startGame(page)
  await sendTurn(page, '和周以寧聊天')
  await openZhou(page)
  const tag = dlg(page).getByTestId('note-secret')
  await expect(tag).toHaveText('主角不知道')
  await shot(page, `people-secret-${test.info().project.name}`)
  await dlg(page).getByRole('button', { name: '編輯' }).click()
  const box = dlg(page).getByTestId('note-secret-edit')
  await expect(box).toBeChecked()
  await box.uncheck()
  await expect(box).not.toBeChecked()
  await box.check()
  await shot(page, `people-secret-edit-${test.info().project.name}`)
  expect(await dlg(page).evaluate((d) => d.scrollWidth > d.clientWidth + 1)).toBe(false)
})

test('工具列「紀要」打開回合紀要', async ({ page }) => {
  await useScript(page, { intent: ['{"commands":[]}'], narration: ['（正文）'] })
  await startGame(page)
  await page.getByRole('button', { name: '紀要', exact: true }).click()
  await expect(dlg(page).getByRole('button', { name: '回合紀要' })).toBeVisible()
  await close(page)
})

test('世界編輯器：條目可標「只給敘事」', async ({ page }) => {
  await page.goto('/')
  await page.locator('nav.tools button', { hasText: '世界書' }).click()
  await page.getByRole('button', { name: '條目', exact: true }).click()
  await page.getByTitle('新增條目').click()
  const box = page.getByTestId('lore-audience')
  await expect(box).not.toBeChecked()
  await box.check()
  await expect(box).toBeChecked()
  await page.getByRole('button', { name: '儲存' }).click()
  await expect(box).toBeChecked()
  await box.uncheck()
  await expect(box).not.toBeChecked()
})
