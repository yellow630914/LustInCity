// M7-ui：玩家直接改資料（ADR 0046）。事實、人物、移除與恢復；重生成不退回；生成中不能改（假 AI）。
import { test, expect, startGame, sendTurn, useScript, saveAndReload, statusPanel, shot, scriptCalls, type Page, type Script } from './fixtures'

const zhou = { id: 'roommate_zhou', name: '周以寧', role: 'present' }
// 每一輪的萃取都回一樣的東西：重生成時 AI 會把舊的說法再記一次，玩家改過的要蓋過去
const script: Script = {
  intent: ['{"commands":[]}'],
  narration: ['（正文）'],
  extraction: [
    JSON.stringify({
      narrativeLine: '和周以寧聊天',
      characters: [zhou],
      facts: ['主角欠周以寧兩百元', '周以寧下週要搬走'],
      npcNotes: [{ id: 'roommate_zhou', name: '周以寧', note: '喜歡半夜追劇', importance: 3 }],
    }),
  ],
}

const dlg = (page: Page) => page.locator('dialog')
const panel = (page: Page) => statusPanel(page)
const facts = (page: Page) => panel(page).getByTestId('known-facts')
const fact = (page: Page, text: string) => facts(page).getByTestId('known-fact').filter({ hasText: text })

const isMobile = (page: Page) => page.viewportSize()!.width < 700
async function sidePanel(page: Page, open: boolean) {
  if (!isMobile(page)) return
  const shown = await panel(page).evaluate((e) => e.getBoundingClientRect().width > 0 && getComputedStyle(e).visibility !== 'hidden')
  if (shown !== open) await page.getByRole('button', { name: '狀態欄', exact: true }).click()
}
async function openFacts(page: Page) {
  await sidePanel(page, true)
  const summary = panel(page).locator('summary', { hasText: '已知事實' })
  const open = await summary.evaluate((e) => (e.parentElement as HTMLDetailsElement).open)
  if (!open) await summary.click()
}
const factCount = (page: Page, n: number) => expect(panel(page).locator('summary', { hasText: `已知事實（${n}）` })).toHaveCount(1)

async function openPerson(page: Page, name?: string) {
  await sidePanel(page, false)
  await page.getByRole('button', { name: '人物', exact: true }).click()
  if (name) await dlg(page).locator('.people li', { hasText: name }).click()
}
async function closeDlg(page: Page) {
  await dlg(page).getByRole('button', { name: '關閉', exact: true }).click()
  await expect(dlg(page)).toHaveCount(0)
}
const toggle = (scope: ReturnType<Page['locator']>) => scope.getByTestId('edit-toggle')

/** 改、刪、補各一次 */
async function editThreeFacts(page: Page) {
  await openFacts(page)
  await toggle(panel(page)).click()
  await fact(page, '主角欠周以寧兩百元').getByTestId('line-edit').click()
  const box = facts(page).locator('textarea')
  await expect(box).toHaveValue('主角欠周以寧兩百元')
  await expect(box).toBeFocused()
  await box.fill('主角欠周以寧五百元')
  await box.press('Enter')
  await fact(page, '周以寧下週要搬走').getByTestId('line-delete').click()
  await facts(page).getByTestId('line-add').click()
  await facts(page).locator('textarea').fill('房東週五會來收租')
  await facts(page).getByRole('button', { name: '確定' }).click()
}
async function expectEdited(page: Page) {
  await factCount(page, 2)
  await expect(facts(page)).toContainText('主角欠周以寧五百元')
  await expect(facts(page)).toContainText('房東週五會來收租')
  await expect(facts(page)).not.toContainText('兩百元')
  await expect(facts(page)).not.toContainText('下週要搬走')
}

test('事實：改、刪、補立刻生效，不花一輪；存讀檔後還在', async ({ page }) => {
  await useScript(page, script)
  await startGame(page)
  await sendTurn(page, '和周以寧聊天')
  await openFacts(page)
  await factCount(page, 2)
  // 平常看不到改與刪
  await expect(panel(page).getByTestId('line-edit')).toHaveCount(0)
  await expect(panel(page).getByTestId('line-add')).toHaveCount(0)
  const calls = (await scriptCalls(page)).length

  await toggle(panel(page)).click()
  await fact(page, '兩百元').getByTestId('line-edit').click()
  // Esc 取消、不能改的理由寫在那一列
  await facts(page).locator('textarea').fill('別的')
  await facts(page).locator('textarea').press('Escape')
  await expect(facts(page).locator('textarea')).toHaveCount(0)
  await fact(page, '兩百元').getByTestId('line-edit').click()
  await facts(page).locator('textarea').fill('周以寧下週要搬走')
  await facts(page).locator('textarea').press('Enter')
  await expect(facts(page).getByTestId('line-error')).toHaveText('已經有一樣的一條')
  await facts(page).getByRole('button', { name: '取消' }).click()
  await toggle(panel(page)).click()

  await editThreeFacts(page)
  await expectEdited(page)
  await shot(page, `edit-facts-${test.info().project.name}`)
  if (isMobile(page)) expect(await panel(page).evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true)

  // 不花一輪：沒有呼叫 AI、正文還是一段、輸入框上方沒有小標籤
  await sidePanel(page, false)
  expect((await scriptCalls(page)).length).toBe(calls)
  await expect(page.locator('article.entry')).toHaveCount(1)
  await expect(page.getByTestId('staged-commands')).toHaveCount(0)

  await saveAndReload(page)
  await openFacts(page)
  await expectEdited(page)

  // 全部刪光之後卡片還在，補得了第一條
  if (!(await panel(page).getByTestId('line-add').count())) await toggle(panel(page)).click()
  await facts(page).getByTestId('line-delete').first().click()
  await facts(page).getByTestId('line-delete').first().click()
  await factCount(page, 0)
  await expect(panel(page).getByTestId('line-add')).toBeVisible()
})

test('不退回：重生成、切回上一版、回到這一輪之前都還是改過的', async ({ page }) => {
  // 重生成那一版的萃取沒有再寫舊的說法（AI 看得到「玩家更正過的資料」；它硬要再記一次時引擎不擋，ADR 0019）
  await useScript(page, { ...script, extraction: [script.extraction![0]!, JSON.stringify({ narrativeLine: '和周以寧聊天', characters: [zhou], facts: [] })] })
  await startGame(page)
  await sendTurn(page, '和周以寧聊天')
  await editThreeFacts(page)
  await sidePanel(page, false)

  const changes = page.getByTestId('change-line')
  const mine = changes.filter({ hasText: '主角欠周以寧五百元' })
  await expect(mine).toContainText('你改的')
  await expect(mine.getByRole('button', { name: '撤銷' })).toHaveCount(0)

  await page.getByRole('button', { name: '重生成', exact: true }).click()
  await expect(page.getByTestId('version-switch')).toContainText('2/2')
  await openFacts(page)
  await expectEdited(page)
  await sidePanel(page, false)
  await expect(mine).toContainText('你改的')

  await page.getByTestId('version-prev').click()
  await expect(page.getByTestId('version-switch')).toContainText('1/2')
  await openFacts(page)
  await expectEdited(page)

  await sidePanel(page, false)
  await expect(page.getByTestId('rewind')).toHaveAttribute('title', /你手動改過的資料會留著。/)
  await page.getByTestId('rewind').click()
  await expect(page.locator('article.entry')).toHaveCount(0)
  await openFacts(page)
  await expect(facts(page)).toContainText('主角欠周以寧五百元')
  await expect(facts(page)).toContainText('房東週五會來收租')
  await expect(facts(page)).not.toContainText('下週要搬走')
})

test('提示詞：下一輪的正文與萃取帶「玩家更正過的資料」', async ({ page }) => {
  await useScript(page, script)
  await startGame(page)
  await sendTurn(page, '和周以寧聊天')
  await editThreeFacts(page)
  await sidePanel(page, false)
  const before = (await scriptCalls(page)).length
  await sendTurn(page, '回房間')
  const calls = await page.evaluate((n) => window.__LIC_E2E__!.calls!.slice(n), before)
  for (const task of ['narration', 'extraction']) {
    const user = calls.find((c) => c.task === task)?.user ?? ''
    expect(user, task).toContain('玩家更正過的資料')
    expect(user, task).toContain('主角欠周以寧五百元')
  }
})

test('人物：改名字與描述、年齡不合格被擋、筆記', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, script)
  await startGame(page)
  await sendTurn(page, '和周以寧聊天')
  // 主角沒有名字、年齡的表單，也不能移除（主角的「編輯」改的是外貌，見 m8.spec.ts）
  await openPerson(page)
  await toggle(dlg(page)).click()
  await expect(dlg(page).getByTestId('person-form')).toHaveCount(0)
  await expect(dlg(page).getByTestId('person-remove')).toHaveCount(0)
  await toggle(dlg(page)).click()

  await dlg(page).locator('.people li', { hasText: '周以寧' }).click()
  await expect(dlg(page).getByTestId('person-form')).toHaveCount(0)
  await expect(dlg(page).getByTestId('line-edit')).toHaveCount(0)
  await expect(dlg(page).getByTestId('person-remove')).toHaveCount(0)
  await toggle(dlg(page)).click()
  const form = dlg(page).getByTestId('person-form')
  await expect(form).toContainText('改了立刻生效，不花一輪')
  const age = form.getByLabel('年齡')
  const oldAge = await age.inputValue()

  await age.fill('17')
  await form.getByRole('button', { name: '儲存' }).click()
  await expect(form.getByTestId('person-error')).toBeVisible()
  await expect(dlg(page).locator('h3')).toContainText(`${oldAge} 歲`)
  await age.fill(oldAge)

  await form.getByLabel('名字').fill('周小寧')
  await form.getByLabel('描述').fill('室友，在出版社上班。')
  await age.fill('29')
  await form.getByRole('button', { name: '儲存' }).click()
  await expect(form.getByTestId('person-error')).toHaveCount(0)
  await expect(dlg(page).locator('h3')).toContainText('周小寧')
  await expect(dlg(page).locator('h3')).toContainText('29 歲')
  await expect(dlg(page).locator('.people li', { hasText: '周小寧' })).toBeVisible()

  // 筆記：改、補、刪
  const notes = dlg(page).getByTestId('npc-facts')
  await notes.getByTestId('npc-fact').filter({ hasText: '追劇' }).getByTestId('line-edit').click()
  await notes.locator('textarea').fill('喜歡半夜看紀錄片')
  await notes.locator('textarea').press('Enter')
  await expect(notes).toContainText('喜歡半夜看紀錄片')
  await notes.getByTestId('line-add').click()
  await notes.locator('textarea').fill('對貓過敏')
  await notes.getByRole('button', { name: '確定' }).click()
  await expect(notes.getByTestId('npc-fact')).toHaveCount(2)
  await expect(dlg(page).getByTestId('person-remove')).toBeVisible()
  await shot(page, `edit-person-${proj}`)
  expect(await dlg(page).locator('.body').evaluate((d) => d.scrollWidth <= d.clientWidth + 1)).toBe(true)
  await dlg(page).getByTestId('person-remove').scrollIntoViewIfNeeded()
  await shot(page, `edit-person-bottom-${proj}`)
  await notes.getByTestId('npc-fact').filter({ hasText: '對貓過敏' }).getByTestId('line-delete').click()
  await expect(notes.getByTestId('npc-fact')).toHaveCount(1)

  // 完成之後回到檢視，舊名字在「又叫」
  await toggle(dlg(page)).click()
  await expect(dlg(page).getByTestId('person-form')).toHaveCount(0)
  await expect(dlg(page).getByTestId('person-aliases')).toContainText('周以寧')
  await expect(dlg(page).locator('.desc')).toHaveText('室友，在出版社上班。')
  // 換一個人再回來是檢視
  await toggle(dlg(page)).click()
  await dlg(page).locator('.people li').first().click()
  await dlg(page).locator('.people li', { hasText: '周小寧' }).click()
  await expect(dlg(page).getByTestId('person-form')).toHaveCount(0)

  // 重生成之後還是改過的
  await closeDlg(page)
  await page.getByRole('button', { name: '重生成', exact: true }).click()
  await expect(page.getByTestId('version-switch')).toContainText('2/2')
  await openPerson(page, '周小寧')
  await expect(dlg(page).locator('h3')).toContainText('29 歲')
  await expect(dlg(page).getByTestId('npc-facts')).toContainText('喜歡半夜看紀錄片')
})

test('移除與恢復人物', async ({ page }) => {
  await useScript(page, script)
  await startGame(page)
  await sendTurn(page, '和周以寧聊天')
  await openPerson(page, '周以寧')
  await toggle(dlg(page)).click()
  await dlg(page).getByTestId('person-remove').click()
  await expect(dlg(page)).toContainText('之後的故事不再有他。合約、欠款、紀要都留著，隨時可以恢復。')
  await dlg(page).getByTestId('person-remove-confirm').click()
  await expect(dlg(page).locator('.people li', { hasText: '周以寧' })).toHaveCount(0)
  // 恢復：人與筆記都回來
  await dlg(page).getByTestId('removed-people').locator('summary').click()
  await dlg(page).getByTestId('removed-people').getByRole('button', { name: '恢復' }).click()
  await dlg(page).locator('.people li', { hasText: '周以寧' }).click()
  await expect(dlg(page).getByTestId('npc-facts')).toContainText('喜歡半夜追劇')
  await toggle(dlg(page)).click()
  await dlg(page).getByTestId('person-remove').click()
  await dlg(page).getByTestId('person-remove-confirm').click()
  await expect(dlg(page).locator('.people li.active')).toHaveCount(1)
  // 回到主角：編輯是收起的
  await expect(toggle(dlg(page))).toHaveAttribute('aria-pressed', 'false')
  await expect(dlg(page).getByTestId('person-remove')).toHaveCount(0)
  const removed = dlg(page).getByTestId('removed-people')
  await removed.locator('summary', { hasText: '已移除（1）' }).click()
  await shot(page, `edit-removed-${test.info().project.name}`)
  await closeDlg(page)
  await expect(panel(page).locator('button.person', { hasText: '周以寧' })).toHaveCount(0)

  // 重生成（萃取又寫到她）還是移除的
  await sidePanel(page, false)
  await page.getByRole('button', { name: '重生成', exact: true }).click()
  await expect(page.getByTestId('version-switch')).toContainText('2/2')
  await openPerson(page)
  await expect(dlg(page).locator('.people li', { hasText: '周以寧' })).toHaveCount(0)

  await removed.locator('summary').click()
  await removed.getByRole('button', { name: '恢復' }).click()
  await expect(removed).toHaveCount(0)
  await expect(dlg(page).locator('.people li', { hasText: '周以寧' })).toBeVisible()
})

test('關係：好感直接改、態度可以清空', async ({ page }) => {
  await useScript(page, script)
  await startGame(page)
  await sendTurn(page, '和周以寧聊天')
  await openPerson(page, '周以寧')
  await dlg(page).getByTestId('person-tabs-tab').filter({ hasText: '人際' }).click()
  const rel = dlg(page).locator('[data-testid="person-panel"][data-id="relations.person"]')
  const row = (id: string) => rel.locator(`[data-testid="panel-row"][data-id="${id}"]`)
  const change = async (id: string, value: string) => {
    await row(id).getByRole('button', { name: '改' }).click()
    await row(id).getByTestId('panel-ask').locator('input').fill(value)
    await row(id).getByRole('button', { name: '確定' }).click()
    await expect(row(id).getByTestId('panel-ask')).toHaveCount(0)
  }
  // 平常看不到這三個按鈕
  await expect(rel.getByTestId('panel-button')).toHaveCount(0)
  await toggle(dlg(page)).click()
  await expect(rel.getByTestId('panel-button')).toHaveCount(3)

  await row('affinity').getByRole('button', { name: '改' }).click()
  await expect(row('affinity').getByTestId('panel-ask').locator('input')).toHaveValue('20')
  // 清空按確定：理由寫在那一列，欄位留著；取消後理由收掉
  await row('affinity').getByTestId('panel-ask').locator('input').fill('')
  await row('affinity').getByRole('button', { name: '確定' }).click()
  await expect(row('affinity').getByTestId('panel-refused')).toHaveText('要寫數字')
  await expect(row('affinity').getByTestId('panel-ask')).toHaveCount(1)
  await expect(row('affinity').locator('.num')).toHaveText('20')
  await shot(page, `edit-relation-empty-${test.info().project.name}`)
  await row('affinity').getByRole('button', { name: '取消' }).click()
  await expect(row('affinity').getByTestId('panel-refused')).toHaveCount(0)
  await change('affinity', '50')
  await expect(row('affinity').locator('.num')).toHaveText('50')
  await change('attitude', '覺得你是個可以信任、但花錢沒什麼分寸的室友')
  await expect(row('attitude')).toContainText('花錢沒什麼分寸')
  await row('attitude').getByRole('button', { name: '改' }).click()
  await row('attitude').scrollIntoViewIfNeeded()
  await shot(page, `edit-relation-${test.info().project.name}`)
  expect(await dlg(page).locator('.body').evaluate((d) => d.scrollWidth <= d.clientWidth + 1)).toBe(true)
  await row('attitude').getByTestId('panel-ask').locator('input').fill('')
  await row('attitude').getByRole('button', { name: '確定' }).click()
  await expect(row('attitude')).toContainText('還不清楚')

  // 沒有排進下一輪
  await toggle(dlg(page)).click()
  await expect(rel.getByTestId('panel-button')).toHaveCount(0)
  await closeDlg(page)
  await expect(page.getByTestId('staged-commands')).toHaveCount(0)
  await expect(page.getByTestId('change-line').filter({ hasText: '你改的' })).toHaveCount(3)
})

test('生成中不能改', async ({ page }) => {
  // 真的服務來源、請求掛著不回：畫面停在「生成中」
  await page.addInitScript(() => {
    localStorage.setItem('lustincity.settings', JSON.stringify({
      sources: [{ name: '來源 1', provider: 'anthropic', configs: { anthropic: { apiKey: 'e2e-fake', model: 'e2e' } } }],
      routes: { narration: 0, intent: 0, extraction: 0, summarization: 0, tags: 0 },
    }))
  })
  await page.route(/api\.anthropic\.com/, () => {})
  await startGame(page)
  await page.locator('footer.inputbar textarea').fill('和周以寧聊天')
  await page.getByRole('button', { name: '送出' }).click()
  await expect(page.getByRole('button', { name: '停止' })).toBeVisible()
  await openFacts(page)
  await toggle(panel(page)).click()
  await expect(panel(page).getByTestId('line-add')).toBeDisabled()
  await openPerson(page, '周以寧')
  await toggle(dlg(page)).click()
  await expect(dlg(page).getByTestId('person-form').getByRole('button', { name: '儲存' })).toBeDisabled()
  await expect(dlg(page).getByTestId('person-remove')).toBeDisabled()
  await expect(dlg(page).getByTestId('line-add')).toBeDisabled()
  await closeDlg(page)
  await page.getByRole('button', { name: '停止' }).click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible()
})
