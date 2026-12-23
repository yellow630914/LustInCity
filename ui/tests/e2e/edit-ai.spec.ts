// M7「玩家直接改資料」的白箱（真 AI）：工單 dev/work/M7-whitebox.md，報告 dev/reviews/whitebox-2026-12-22-M7.md。
// 三局互相獨立，可以同時跑（-g "情境 A"…）。正文約 17–18 次（含 3 次重生成；移動碰到提醒時多一次）：
//   A 事實（8 次）：星橋談助理 → 回家說在做行政 → 改對、刪掉 → 重生成兩次 → 切版本、倒回 → 換一句話重玩 → 無關的一輪 → 說實話 → 說實話的下一輪
//   B 人物（5 次）：補「對貓過敏」→ 朋友寄養貓 → 改筆記與關係 → 重生成 → 聊天 → 改名 → 改回來、道歉
//   C 移除（4 次）：和方若瑜說話 → 移除 → 留在她的工作室 → 用別的稱呼打聽她 → 恢復 → 再找她
//
// 跑法（在 ui/ 下）：npm run e2e:ai -- edit-ai.spec.ts
// 乾跑（假 AI，不花錢）：LIC_M7WB_DRY=1 npm run e2e:ai -- edit-ai.spec.ts
// 要改哪一條是看 AI 這一次記了什麼才決定的：預設照 fallback 的規則挑；LIC_M7WB_ASK=1 時把候選寫進 ask-<局>-<名>.json，
// 等人把決定寫進 answer-<局>-<名>.json（[{ kind, npc?, old?, text? }]，沒有 text＝刪掉）。
// 重放：LIC_M7WB_REPLAY=1 時，情境 A 前面幾輪用上一次 .out/whitebox-m7/A.json 的回應與決定（不花錢），紀錄裡沒有的輪次才呼叫真 AI。
// 修正後的補跑（情境 D、E、F，正文共 6 次，每局最多 2 次，超過就擋下）：D、E 前面幾輪一定用 .out/whitebox-m7/A.json 重放，
// 沒有那個檔案時略過。LIC_M7WB_DRY=1 時重放照舊、新的輪次用假的回應。
// 引擎該保證的用 expect（訊息前加「[引擎]」）；AI 寫得好不好用 expect.soft（「[AI]」），失敗要數、不算 bug。
// 每一輪的輸入、判定摘要、提示詞、萃取、正文、資料寫進 .out/whitebox-m7/<局>.json。不記請求標頭（金鑰在標頭裡）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { test, expect, statusPanel, shot, useScript, saveAndReload, sendTurn, startGame, type Script } from './fixtures'

const here = path.dirname(fileURLToPath(import.meta.url))
const DRY = !!process.env.LIC_M7WB_DRY
const ASK = !!process.env.LIC_M7WB_ASK
const REPLAY = !!process.env.LIC_M7WB_REPLAY && !DRY
const OUT = path.join(here, '.out', DRY ? 'whitebox-m7-dry' : REPLAY ? 'whitebox-m7-replay' : 'whitebox-m7')
/** 截圖檔名的開頭：乾跑另外存，不蓋掉真 AI 的 */
const SHOT = DRY ? 'm7wb-dry' : 'm7wb'
const ZHOU = 'roommate_zhou'
const FANG = 'ops_fang'
const HOME = 'old_compound'
const STUDIO = 'fsic_15f_studio'
const TITLE = '玩家更正過的資料'

// ---- 存檔 ----

type Rec = Record<string, any>
type Ev = { seq: number; turn: number; type: string; payload: Rec; source?: string; summary?: string; manual?: true; branchId?: string }
type State = {
  turn: number; time: number; locationId: string; branchId?: string
  narrative: { turn: number; body: string; versionId: string; playerInput: string }[]
  records: { narrativeLine: string; facts: string[]; characters: { id: string; name: string; role: string }[]; text: string }[]
  facts: string[]
  npcs: Record<string, { id: string; name: string; aliases?: string[]; age: number; description?: string; removed?: boolean; origin?: string; facts: { id: string; text: string; supersededBy?: string; turn: number }[] }>
  events: Ev[]
  modules: Rec
}

const readAuto = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<any>((resolve) => {
        const req = indexedDB.open('lustincity-saves')
        req.onerror = () => resolve(null)
        req.onsuccess = () => {
          const db = req.result
          if (!db.objectStoreNames.contains('data')) return db.close(), resolve(null)
          const g = db.transaction('data').objectStore('data').get('auto')
          g.onsuccess = () => (db.close(), resolve(g.result ? JSON.parse(g.result as string).state : null))
          g.onerror = () => (db.close(), resolve(null))
        }
      }),
  ) as Promise<State | null>

async function saved(page: Page, ok: (s: State) => boolean): Promise<State> {
  for (let i = 0; i < 60; i++) {
    const s = await readAuto(page)
    if (s && ok(s)) return s
    await page.waitForTimeout(250)
  }
  throw new Error('自動存檔沒有跟上')
}
const notesOf = (s: State, id: string) => (s.npcs[id]?.facts ?? []).filter((f) => !f.supersededBy).map((f) => f.text)
const relOf = (s: State, id: string) => (s.modules['relations'] ?? {})[id] as { affinity: number; trust: number; attitude?: string } | undefined
const digest = (s: State) => ({
  turn: s.turn,
  time: s.time,
  location: s.locationId,
  facts: s.facts,
  npcs: Object.fromEntries(Object.values(s.npcs).map((n) => [n.id, { name: n.name, aliases: n.aliases, age: n.age, removed: n.removed, origin: n.origin, notes: notesOf(s, n.id), past: n.facts.filter((f) => f.supersededBy).map((f) => f.text), relation: relOf(s, n.id) }])),
  contacts: s.modules['phone']?.contacts,
  debts: (s.modules['economy']?.debts ?? []).map((d: any) => `${d.creditor}:${d.amount}`),
})

// ---- AI 請求的紀錄 ----

type Task = 'intent' | 'narration' | 'extraction' | 'summarization'
interface Req { label: string; task: Task; prompt: string; out: string; model?: string; status?: number; usage: { input: number; output: number; cacheRead: number; cacheWrite: number } }

function taskOf(system: string): Task {
  if (system.includes('你是文字遊戲的意圖解析器')) return 'intent'
  if (system.includes('閱讀判定摘要與這一輪的正文')) return 'extraction'
  if (system.includes('整理成章節摘要')) return 'summarization'
  return 'narration'
}
const textOf = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b: any) => b.text ?? '').join('') : '')

function parseSse(body: string, r: Req) {
  const take = (u: any) => {
    if (!u) return
    r.usage = { input: u.input_tokens ?? r.usage.input, output: u.output_tokens ?? r.usage.output, cacheRead: u.cache_read_input_tokens ?? r.usage.cacheRead, cacheWrite: u.cache_creation_input_tokens ?? r.usage.cacheWrite }
  }
  if (body.trimStart().startsWith('{')) {
    const j = JSON.parse(body)
    r.out = textOf((j.content ?? []).filter((c: any) => c.type === 'text'))
    return take(j.usage)
  }
  for (const line of body.split('\n')) {
    if (!line.startsWith('data: ')) continue
    try {
      const j = JSON.parse(line.slice(6))
      if (j.delta?.type === 'text_delta') r.out += j.delta.text
      take(j.message?.usage ?? j.usage)
    } catch {
      /* 不是 JSON 的行 */
    }
  }
}
function parseJson(s?: string): any {
  const m = s ? /\{[\s\S]*\}/.exec(s) : null
  try {
    return m ? JSON.parse(m[0]) : undefined
  } catch {
    return undefined
  }
}
/** 提示詞裡「玩家更正過的資料」那一段（沒有時是空的） */
function corrections(prompt: string): string {
  const i = prompt.indexOf(TITLE)
  if (i < 0) return ''
  return prompt.slice(i).split(/\n\s*\n|\n(?=【|#)/)[0]!.trim()
}

/** 一條要改的資料。old 省略＝補一條；text 省略＝刪掉 */
interface Edit { kind: 'fact' | 'note'; npc?: string; old?: string; text?: string }

class Run {
  reqs: Req[] = []
  turns: Rec[] = []
  log: Rec[] = []
  label = ''
  private seen = 0
  constructor(readonly page: Page, readonly id: string) {
    fs.mkdirSync(OUT, { recursive: true })
    page.on('requestfinished', async (req) => {
      if (!/^https:\/\/api\.anthropic\.com\//.test(req.url()) || req.method() !== 'POST') return
      const r: Req = { label: this.label, task: 'narration', prompt: '', out: '', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }
      this.reqs.push(r)
      try {
        const j = JSON.parse(req.postData() ?? '{}')
        const system = textOf(j.system)
        Object.assign(r, { model: j.model, task: taskOf(system), prompt: `${system}\n-----\n${(j.messages ?? []).map((m: any) => textOf(m.content)).join('\n')}` })
        const res = await req.response()
        r.status = res?.status()
        parseSse((await res?.text()) ?? '', r)
      } catch {
        /* 頁面關掉了 */
      }
    })
  }
  async collect() {
    if (DRY) {
      const calls = await this.page.evaluate(() => window.__LIC_E2E__?.calls ?? [])
      await this.page.waitForTimeout(300)
      for (const c of calls.slice(this.seen)) this.reqs.push({ label: this.label, task: c.task as Task, prompt: c.user, out: '', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } })
      this.seen = calls.length
    } else await this.page.waitForTimeout(300)
  }
  prompt = (label: string, task: Task) => this.reqs.filter((r) => r.label === label && r.task === task).at(-1)?.prompt ?? ''
  out = (label: string, task: Task) => this.reqs.filter((r) => r.label === label && r.task === task).at(-1)?.out ?? ''
  note(what: string, data: unknown) {
    this.log.push({ what, data })
    console.log(`[${this.id}] ${what}：${JSON.stringify(data)}`)
    this.flush()
  }
  flush() {
    const usage: Rec = {}
    for (const r of this.reqs) {
      const u = (usage[`${r.task}`] ??= { n: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, models: [] })
      u.n++
      for (const k of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) u[k] += r.usage[k]
      if (r.model && !u.models.includes(r.model)) u.models.push(r.model)
    }
    fs.writeFileSync(path.join(OUT, `${this.id}.json`), JSON.stringify({ turns: this.turns, log: this.log, usage, reqs: this.reqs }, null, 2))
  }
}

// ---- 畫面 ----

const dlg = (page: Page) => page.locator('dialog')
const factsUi = (page: Page) => statusPanel(page).getByTestId('known-facts')
const changesUi = async (page: Page) => (await page.locator('article.entry').last().getByTestId('change-line').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim())
const warningsUi = (page: Page) => page.locator('ul.warnings li').allInnerTexts()
const isMobile = (page: Page) => page.viewportSize()!.width < 700
async function openFacts(page: Page) {
  const summary = statusPanel(page).locator('summary', { hasText: '已知事實' })
  if (!(await summary.evaluate((e) => (e.parentElement as HTMLDetailsElement).open))) await summary.click()
}
async function setEditing(scope: ReturnType<Page['locator']>, on: boolean) {
  const b = scope.getByTestId('edit-toggle')
  if (((await b.getAttribute('aria-pressed')) === 'true') !== on) await b.click()
}
async function openPerson(page: Page, name: string, edit = false) {
  await page.getByRole('button', { name: '人物', exact: true }).click()
  await dlg(page).locator('.people li', { hasText: name }).click()
  if (edit) await setEditing(dlg(page), true)
}
async function closeDlg(page: Page) {
  await dlg(page).getByRole('button', { name: '關閉', exact: true }).click()
  await expect(dlg(page)).toHaveCount(0)
}

/** 在一串清單（事實或筆記）裡改、刪、補一條 */
async function editLine(list: ReturnType<Page['locator']>, item: string, e: Edit) {
  const row = list.getByTestId(item).filter({ hasText: e.old ?? '\u0000' })
  if (e.old !== undefined && e.text === undefined) return void (await row.first().getByTestId('line-delete').click())
  await (e.old === undefined ? list.getByTestId('line-add') : row.first().getByTestId('line-edit')).click()
  await list.locator('textarea').fill(e.text!)
  await list.getByRole('button', { name: '確定' }).click()
  await expect(list.locator('textarea')).toHaveCount(0)
}
async function applyEdits(run: Run, edits: Edit[]) {
  const { page } = run
  const facts = edits.filter((e) => e.kind === 'fact')
  if (facts.length) {
    await openFacts(page)
    await setEditing(statusPanel(page), true)
    for (const e of facts) await editLine(factsUi(page), 'known-fact', e)
    await shot(page, `${SHOT}-${run.id}-${run.label}-facts`)
    await setEditing(statusPanel(page), false)
  }
  const st = (await readAuto(page))!
  for (const id of new Set(edits.filter((e) => e.kind === 'note').map((e) => e.npc!))) {
    await openPerson(page, st.npcs[id]?.name ?? '周以寧', true)
    for (const e of edits.filter((x) => x.kind === 'note' && x.npc === id)) await editLine(dlg(page).getByTestId('npc-facts'), 'npc-fact', e)
    await shot(page, `${SHOT}-${run.id}-${run.label}-notes`)
    await closeDlg(page)
  }
  run.note(`玩家改了（${run.label} 之後）`, edits)
}

/** 每一條玩家改的都在（或都不在）：看畫面，也看存檔 */
async function expectEdits(run: Run, edits: Edit[], where: string, opts: { goneIsSoft?: boolean } = {}) {
  const { page } = run
  await page.waitForTimeout(600)
  const s = (await readAuto(page))!
  await openFacts(page)
  for (const e of edits) {
    const list = e.kind === 'fact' ? s.facts : notesOf(s, e.npc!)
    if (e.text !== undefined) {
      expect(list, `[引擎] ${where}：改過的還在`).toContain(e.text)
      if (e.kind === 'fact') await expect(factsUi(page), `[引擎] ${where}：畫面上改過的還在`).toContainText(e.text)
    }
    if (e.old !== undefined) (opts.goneIsSoft ? expect.soft(list, `[AI] ${where}：舊的那一句沒有一字不差地回來`) : expect(list, `[引擎] ${where}：舊的沒有回來`)).not.toContain(e.old)
  }
}

/** 重放：讀上一次的紀錄，請求照順序用錄下的回應；用完了才放行給真 AI */
interface Tape { reqs: Req[]; log: { what: string; data: any }[] }
let tape: Tape | null = null
const TAPE = (id: string) => path.join(here, '.out', 'whitebox-m7', `${id}.json`)
/** id：哪一局的紀錄，或直接給寫好的回應。labels：只用這幾輪的紀錄（省略＝全部）；cap：放行給真 AI 的正文最多幾次，超過就擋下（花費的上限） */
async function useTape(page: Page, id: string | Pick<Req, 'task' | 'out'>[], labels?: string[], cap = Infinity) {
  if (typeof id === 'string') tape = JSON.parse(fs.readFileSync(TAPE(id), 'utf8')) as Tape
  const queue = typeof id === 'string' ? tape!.reqs.filter((r) => !labels || labels.includes(r.label)) : [...id]
  let real = 0
  await page.route(/^https:\/\/api\.anthropic\.com\//, async (route) => {
    const j = JSON.parse(route.request().postData() ?? '{}')
    const task = taskOf(textOf(j.system))
    const i = queue.findIndex((r) => r.task === task)
    if (i < 0 && !DRY) {
      if (task === 'narration' && ++real > cap) return route.abort()
      return route.fallback()
    }
    const out = i >= 0 ? queue.splice(i, 1)[0]!.out : task === 'narration' ? '（正文）' : task === 'intent' ? '{"commands":[]}' : '{"narrativeLine":"聊天","facts":[]}'
    const ev = (type: string, d: Rec) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`
    const usage = { input_tokens: 1, output_tokens: 1 }
    await route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream; charset=utf-8', 'access-control-allow-origin': '*' },
      body: ev('message_start', { message: { id: 'msg_tape', type: 'message', role: 'assistant', model: j.model, content: [], stop_reason: null, stop_sequence: null, usage } }) +
        ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
        ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: out } }) +
        ev('content_block_stop', { index: 0 }) +
        ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }) +
        ev('message_stop', {}),
    })
  })
}

async function decide(run: Run, name: string, s: State, fallback: () => Edit[]): Promise<Edit[]> {
  if (tape) {
    const i = tape.log.findIndex((l) => l.what.startsWith('玩家改了'))
    return tape.log.splice(i, 1)[0]!.data as Edit[]
  }
  if (!ASK) return fallback()
  const f = (k: string) => path.join(OUT, `${k}-${run.id}-${name}.json`)
  fs.rmSync(f('answer'), { force: true })
  fs.writeFileSync(f('ask'), JSON.stringify({ body: s.narrative.at(-1)?.body, facts: s.facts, notes: Object.fromEntries(Object.keys(s.npcs).map((id) => [id, notesOf(s, id)])), relations: s.modules['relations'] }, null, 2))
  console.log(`[${run.id}] 等決定：${f('answer')}`)
  for (let i = 0; i < 1800; i++) {
    if (fs.existsSync(f('answer'))) return JSON.parse(fs.readFileSync(f('answer'), 'utf8'))
    await run.page.waitForTimeout(1000)
  }
  throw new Error('沒有等到決定')
}

// ---- 一輪 ----

async function finish(run: Run, input: string, before: State, regen: boolean): Promise<State> {
  const { page, label } = run
  const s = await saved(page, (x) => (regen ? x.turn === before.turn && x.narrative.at(-1)?.versionId !== before.narrative.at(-1)?.versionId : x.turn === before.turn + 1))
  await run.collect()
  const ex = parseJson(run.out(label, 'extraction'))
  const t = {
    label, input, regen,
    body: s.narrative.at(-1)?.body,
    brief: [...s.events].reverse().find((e) => e.type === 'turn_resolved' && e.turn === s.turn)?.payload?.brief,
    intent: parseJson(run.out(label, 'intent')),
    extraction: ex ?? run.out(label, 'extraction'),
    corrections: { narration: corrections(run.prompt(label, 'narration')), extraction: corrections(run.prompt(label, 'extraction')), intent: corrections(run.prompt(label, 'intent')) },
    changes: await changesUi(page),
    warnings: await warningsUi(page),
    record: s.records.at(-1),
    state: digest(s),
  }
  run.turns.push(t)
  run.flush()
  console.log(`\n===== [${run.id}] ${label}${regen ? '（重生成）' : ''} ${input}\n${t.body}\n--- 萃取：${JSON.stringify(ex)}\n--- 變化：${t.changes.join('｜')}\n--- 警告：${t.warnings.join('｜')}\n--- 更正：${t.corrections.extraction}`)
  await shot(page, `${SHOT}-${run.id}-${label}`)
  return s
}
async function turn(run: Run, label: string, input: string): Promise<State> {
  const before = (await readAuto(run.page))!
  run.label = label
  await sendTurn(run.page, input)
  return finish(run, input, before, false)
}
async function regenerate(run: Run, label: string): Promise<State> {
  const { page } = run
  const before = (await readAuto(page))!
  run.label = label
  await page.getByRole('button', { name: '重生成', exact: true }).click()
  await page.waitForTimeout(300)
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 4 * 60_000 })
  expect(await page.getByText(/這一輪失敗|已停止，這一輪沒有寫入/).count(), `${label} 這一輪失敗`).toBe(0)
  const s = await finish(run, '（重生成）', before, true)
  expect(s.turn, `[引擎] ${label}：輪次沒變`).toBe(before.turn)
  return s
}
/** 地圖移動（安靜的一輪，不呼叫正文） */
async function travel(run: Run, id: string): Promise<State> {
  const { page } = run
  const before = (await readAuto(page))!
  run.label = `go-${id}`
  await page.getByTestId('map-open').click()
  await expect(dlg(page).getByTestId('map')).toBeVisible()
  const folds = dlg(page).locator('[data-testid="map-fold"][aria-expanded="false"]')
  for (let i = 0; i < 40 && (await folds.count()); i++) await folds.first().click()
  await dlg(page).locator(`[data-testid="map-node"][data-id="${id}"] > .main [data-testid="map-go"]`).click()
  if (await dlg(page).count()) await closeDlg(page).catch(() => {})
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 4 * 60_000 })
  const s = await saved(page, (x) => x.turn === before.turn + 1)
  await run.collect()
  expect(s.locationId, `[引擎] 到了 ${id}`).toBe(id)
  return s
}

async function begin(page: Page, id: string, script: Script | null, opts: { location: string; hour: number; seed: number; world?: unknown; tape?: { id: string | Pick<Req, 'task' | 'out'>[]; labels?: string[]; cap: number } }): Promise<Run> {
  if (DRY && script) await useScript(page, script, opts.seed)
  else await page.addInitScript((seed) => void (window.__LIC_E2E__ = { seed, fixtures: false }), opts.seed)
  if (opts.world) await page.addInitScript((w) => localStorage.setItem('lustincity.worlds', JSON.stringify(w)), opts.world as any)
  tape = null
  if (opts.tape) await useTape(page, opts.tape.id, opts.tape.labels, opts.tape.cap)
  else if (REPLAY && id === 'A') await useTape(page, id)
  const run = new Run(page, id)
  await page.goto('/')
  await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
  await page.getByTestId('more-start').locator('summary').click()
  await page.getByLabel('開局地點').selectOption(opts.location)
  await page.getByLabel('幾點').fill(String(opts.hour))
  const auto = page.getByLabel('開局後直接寫出第一段')
  if (await auto.isEnabled()) await auto.setChecked(false)
  await page.getByRole('button', { name: '開始' }).click()
  await expect(page.locator('footer.inputbar textarea')).toBeVisible()
  await saved(page, () => true)
  return run
}
/** 兩邊（正文、萃取）的提示詞都有更正的那一段，而且寫了這些字 */
function expectCorrections(run: Run, label: string, words: string[]) {
  for (const task of ['narration', 'extraction'] as const) {
    const c = corrections(run.prompt(label, task))
    for (const w of [TITLE, ...words]) expect(c, `[引擎] ${label}：${task} 的提示詞有更正`).toContain(w)
  }
}
const ex = (o: unknown) => JSON.stringify(o)
const zhouHere = { id: ZHOU, name: '周以寧', role: 'present' }
const fangHere = { id: FANG, name: '方若瑜', role: 'present' }

test.describe('M7 白箱', () => {
  test.setTimeout(60 * 60_000)

  test('情境 A 事實：改對、刪掉、重生成、切版本、倒回、說實話 @ai', async ({ page }) => {
    const lied = ex({ narrativeLine: '主角跟周以寧說在做行政', characters: [zhouHere], facts: ['主角告訴周以寧自己在貿易公司做行政', '周以寧知道主角在直播工作室上班', '周以寧煮了一鍋湯'], npcNotes: [{ id: ZHOU, note: '以為主角在貿易公司做行政', importance: 3 }] })
    const calm = ex({ narrativeLine: '和周以寧聊天', characters: [zhouHere], facts: [] })
    const run = await begin(page, 'A', { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: [ex({ narrativeLine: '談助理的工作', characters: [fangHere], facts: ['星橋在找直播助理'] }), lied, calm, calm, ex({ narrativeLine: '說找到工作了', characters: [zhouHere], facts: ['客廳的燈壞了'] }), calm] }, { location: STUDIO, hour: 19, seed: 7 })

    // 1、10：沒有改過資料時，提示詞沒有多出那一段
    await turn(run, 'A1', '跟方若瑜談談直播助理的工作，問清楚工時、時薪和什麼時候可以開始')
    for (const task of ['narration', 'extraction'] as const) expect(run.prompt('A1', task), `[引擎] A1：沒有改過時 ${task} 沒有更正那一段`).not.toContain(TITLE)
    await travel(run, HOME)
    const a2 = await turn(run, 'A2', '跟周以寧說我找到工作了，在一家貿易公司做行政')

    // 2：改對、刪掉 → 重生成兩次
    const edits = await decide(run, 'edit', a2, () => {
      const old = a2.facts.find((f) => /以寧/.test(f) && /工作|行政|貿易|上班/.test(f)) ?? a2.facts.at(-1)
      const note = notesOf(a2, ZHOU).find((f) => /行政|貿易|工作/.test(f))
      const drop = a2.facts.filter((f) => f !== old).at(-1)
      return [
        ...(old ? [{ kind: 'fact' as const, old, text: '周以寧不相信林夏在貿易公司做行政，懷疑她在隱瞞真正的工作' }] : []),
        ...(note ? [{ kind: 'note' as const, npc: ZHOU, old: note, text: '懷疑林夏說的行政工作是編的' }] : []),
        ...(drop ? [{ kind: 'fact' as const, old: drop }] : []),
      ]
    })
    await applyEdits(run, edits)
    const texts = edits.flatMap((e) => (e.text ? [e.text] : [e.old!]))
    for (const label of ['A2r1', 'A2r2']) {
      const s = await regenerate(run, label)
      expectCorrections(run, label, texts)
      await expectEdits(run, edits, label, { goneIsSoft: true })
      run.note(`${label} 的清單`, { facts: s.facts, notes: notesOf(s, ZHOU) })
    }

    // 3：切版本、倒回
    await expect(page.getByTestId('version-switch')).toContainText('3/3')
    for (const [btn, n] of [['version-prev', '2/3'], ['version-prev', '1/3'], ['version-next', '2/3'], ['version-next', '3/3']] as const) {
      await page.getByTestId(btn).click()
      await expect(page.getByTestId('version-switch')).toContainText(n)
      await expectEdits(run, edits, `切到 ${n}`, { goneIsSoft: true })
    }
    await page.getByTestId('rewind').click()
    await saved(page, (x) => x.turn === a2.turn - 1)
    await expectEdits(run, edits, '回到這一輪之前')
    run.note('倒回之後', { facts: ((await readAuto(page)) as State).facts, notes: notesOf((await readAuto(page))!, ZHOU) })
    const a3 = await turn(run, 'A3', '跟周以寧說我在四季國際中心找到工作了，明天就上工，但先不說是做什麼的')
    await expectEdits(run, edits.filter((e) => e.kind === 'fact'), 'A3', { goneIsSoft: true })

    // 4：刪掉最新一輪記的一條 → 一輪無關的事
    const drops = await decide(run, 'drop', a3, () => {
      const f = a3.facts.filter((x) => !edits.some((e) => e.text === x)).at(-1)
      return f ? [{ kind: 'fact', old: f }] : []
    })
    await applyEdits(run, drops)
    const a4 = await turn(run, 'A4', '回自己房間，把明天要穿的衣服掛出來，洗把臉準備睡覺')
    for (const d of drops) expect.soft(d.kind === 'fact' ? a4.facts : notesOf(a4, d.npc!), '[AI] A4：刪掉的沒有被記回來').not.toContain(d.old)

    // 9：玩家推翻自己改的那一條
    const a5 = await turn(run, 'A5', '去敲周以寧的門，跟她說實話：其實不是行政，我是在十五樓的星橋直播工作室當助理')
    run.note('說實話之後', { facts: a5.facts, notes: notesOf(a5, ZHOU), relation: relOf(a5, ZHOU) })
    if (!DRY) expect.soft([...a5.facts, ...notesOf(a5, ZHOU)].some((f) => /直播|星橋/.test(f) && /以寧|知道|坦白|實話|林夏|主角/.test(f)), '[AI] A5：記下以寧知道了').toBe(true)

    // 說實話的下一輪：改過的那一條要是還掛在「以這裡為準」，正文會不會又寫成她不知道
    const a6 = await turn(run, 'A6', '等周以寧洗完澡出來，問她明天要不要一起吃晚飯')
    run.note('說實話的下一輪', { corrections: corrections(run.prompt('A6', 'narration')), facts: a6.facts, notes: notesOf(a6, ZHOU) })

    // 11：存讀檔
    const before = digest((await readAuto(page))!)
    await saveAndReload(page)
    expect(digest((await readAuto(page))!), '[引擎] 存讀檔後相同').toEqual(before)
  })

  test('情境 B 人物：補筆記、關係、重生成、改名 @ai', async ({ page }) => {
    const run = await begin(page, 'B', { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: [
      ex({ narrativeLine: '問貓的事', characters: [zhouHere], facts: ['朋友想寄養一隻貓'], npcNotes: [{ id: ZHOU, note: '答應讓貓住兩個星期', importance: 4 }, { id: ZHOU, note: '小時候養過貓', importance: 2 }], commands: [{ type: 'adjust_relation', params: { npc: ZHOU, affinity: 3, trust: 0 } }] }),
      ex({ narrativeLine: '問貓的事', characters: [zhouHere], facts: [], commands: [{ type: 'adjust_relation', params: { npc: ZHOU, affinity: -4, trust: 0 } }] }),
      ex({ narrativeLine: '聊天', characters: [zhouHere], facts: [] }),
    ] }, { location: HOME, hour: 19, seed: 8 })

    // 5：還沒玩就能先補（第 0 輪）
    await applyEdits(run, [{ kind: 'note', npc: ZHOU, text: '對貓過敏' }])
    const b1 = await turn(run, 'B1', '跟周以寧說，朋友下週要出國，想把貓寄養在我們這兩個星期，問她行不行')
    expect(notesOf(b1, ZHOU), '[引擎] 補的那一條在她的檔案裡').toContain('對貓過敏')
    expect(run.prompt('B1', 'narration'), '[引擎] 正文的提示詞有「對貓過敏」').toContain('對貓過敏')
    if (!DRY) expect.soft(b1.narrative.at(-1)!.body, '[AI] B1：正文用上了過敏').toMatch(/過敏|噴嚏|貓毛/)

    // 2、6：改這一輪的筆記與關係 → 重生成
    const edits = await decide(run, 'edit', b1, () => {
      const [a, b] = notesOf(b1, ZHOU).filter((n) => n !== '對貓過敏').reverse()
      return [...(a ? [{ kind: 'note' as const, npc: ZHOU, old: a, text: '其實很想養貓，只是怕房東不准' }] : []), ...(b ? [{ kind: 'note' as const, npc: ZHOU, old: b }] : [])]
    })
    await applyEdits(run, edits)
    const rel = () => dlg(page).locator('[data-testid="person-panel"][data-id="relations.person"]')
    const row = (id: string) => rel().locator(`[data-testid="panel-row"][data-id="${id}"]`)
    const socialTab = () => dlg(page).getByTestId('person-tabs-tab').filter({ hasText: '人際' })
    const change = async (id: string, value: string) => {
      await row(id).getByRole('button', { name: '改' }).click()
      await row(id).getByTestId('panel-ask').locator('input').fill(value)
      await row(id).getByRole('button', { name: '確定' }).click()
      await expect(row(id).getByTestId('panel-ask')).toHaveCount(0)
    }
    const LIAR = '覺得你一直在騙她'
    await openPerson(page, '周以寧', true)
    if (await socialTab().count()) await socialTab().click()
    await change('affinity', '-60')
    await change('attitude', LIAR)
    await expect(row('affinity').locator('.num')).toHaveText('-60')
    await shot(page, `${SHOT}-B-relation`)
    await closeDlg(page)
    await page.waitForTimeout(600)
    expect(relOf((await readAuto(page))!, ZHOU), '[引擎] 關係改好了').toMatchObject({ affinity: -60, attitude: LIAR })

    /** 好感從玩家改的值算起：−60＋這一輪萃取的變化（重生成是 −60 起、下一輪是接著算） */
    const from = (s: State, start: number, label: string) => {
      const evs = s.events.filter((e) => e.type === 'relation_changed' && e.turn === s.turn && e.payload.npc === ZHOU && (e as any).seq > lastSet(s))
      const sum = evs.reduce((n, e) => n + Number(e.payload.affinity ?? 0), 0)
      run.note(`${label} 的關係`, { start, sum, now: relOf(s, ZHOU) })
      return start + sum
    }
    const lastSet = (s: State) => Math.max(...s.events.filter((e) => e.type === 'relation_set').map((e) => e.seq))
    const b1r = await regenerate(run, 'B1r')
    if (edits.length) expectCorrections(run, 'B1r', edits.map((e) => e.text ?? e.old!))
    await expectEdits(run, edits, 'B1r', { goneIsSoft: true })
    expect(notesOf(b1r, ZHOU), '[引擎] B1r：補的那一條還在').toContain('對貓過敏')
    expect(relOf(b1r, ZHOU)!.affinity, '[引擎] B1r：好感從 −60 算起').toBe(from(b1r, -60, 'B1r'))
    expect(run.prompt('B1r', 'narration'), '[引擎] B1r：正文看得到新的態度').toContain(LIAR)

    const b2 = await turn(run, 'B2', '在客廳沙發坐下，跟她聊聊今天過得怎麼樣')
    run.note('B2 的關係', relOf(b2, ZHOU))

    // 7：改名
    const people = Object.keys(b2.npcs).length
    const rename = async (from_: string, to: string) => {
      await openPerson(page, from_, true)
      const form = dlg(page).getByTestId('person-form')
      await form.getByLabel('名字').fill(to)
      await form.getByRole('button', { name: '儲存' }).click()
      await expect(dlg(page).locator('h3')).toContainText(to)
      await setEditing(dlg(page), false)
      await expect(dlg(page).getByTestId('person-aliases')).toContainText(from_)
      await shot(page, `${SHOT}-B-rename-${to}`)
      await closeDlg(page)
      await page.waitForTimeout(600)
    }
    await rename('周以寧', '沈安琪')
    const b3 = await turn(run, 'B3', '問室友要不要一起下樓買宵夜')
    for (const t of ['narration', 'extraction'] as const) expect(run.prompt('B3', t), `[引擎] B3：${t} 用新名字`).toContain('沈安琪')
    expectCorrections(run, 'B3', ['「周以寧」現在叫「沈安琪」'])
    expect(b3.npcs[ZHOU]!.name, '[引擎] B3：還是新名字').toBe('沈安琪')
    expect(b3.npcs[ZHOU]!.aliases, '[引擎] B3：舊名字留在「又叫」').toContain('周以寧')
    expect(Object.values(b3.npcs).filter((n) => n.id !== ZHOU && /以寧|安琪/.test(n.name)), '[引擎] B3：沒有多建一個她').toEqual([])
    run.note('B3 的人數', { before: people, after: Object.keys(b3.npcs).length })
    if (!DRY) {
      expect.soft(b3.narrative.at(-1)!.body, '[AI] B3：正文用新名字').toContain('安琪')
      expect.soft(b3.narrative.at(-1)!.body, '[AI] B3：正文沒有用舊名字').not.toContain('以寧')
    }
    await rename('沈安琪', '周以寧')

    // 之後的新發展：AI 照常更新玩家改過的態度與好感
    const b4 = await turn(run, 'B4', '認真跟周以寧道歉：貓的事我已經推掉了，以後有什麼事都會先老實跟妳商量，也請她吃了宵夜')
    expect(b4.npcs[ZHOU]!.name, '[引擎] B4：名字改回來了').toBe('周以寧')
    run.note('B4：道歉之後', { relation: relOf(b4, ZHOU), notes: notesOf(b4, ZHOU) })
    if (!DRY) expect.soft(relOf(b4, ZHOU)!.affinity, '[AI] B4：好感往上').toBeGreaterThan(relOf(b3, ZHOU)!.affinity)

    // 11：存讀檔、手機版
    const before = digest((await readAuto(page))!)
    await saveAndReload(page)
    expect(digest((await readAuto(page))!), '[引擎] 存讀檔後相同').toEqual(before)
    await page.setViewportSize({ width: 412, height: 915 })
    await openPerson(page, '周以寧', true)
    await shot(page, `${SHOT}-B-mobile-person`)
    if (await socialTab().count()) await socialTab().click()
    await row('attitude').scrollIntoViewIfNeeded()
    await shot(page, `${SHOT}-B-mobile-relation`)
    expect(await dlg(page).locator('.body').evaluate((d) => d.scrollWidth <= d.clientWidth + 1), '[引擎] 手機版人物框不橫向捲動').toBe(true)
    await closeDlg(page)
    if (isMobile(page)) await page.getByRole('button', { name: '狀態欄', exact: true }).click()
    await openFacts(page)
    await setEditing(statusPanel(page), true)
    await statusPanel(page).getByTestId('line-add').scrollIntoViewIfNeeded()
    await shot(page, `${SHOT}-B-mobile-facts`)
  })

  test('情境 C 移除：方若瑜不再出現、恢復後都回來 @ai', async ({ page }) => {
    const run = await begin(page, 'C', { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: [
      ex({ narrativeLine: '和方若瑜聊排班', characters: [fangHere], facts: ['星橋週一開週會'], npcNotes: [{ id: FANG, note: '答應幫主角排週末的班', importance: 4 }], commands: [{ type: 'adjust_relation', params: { npc: FANG, affinity: 5, trust: 2 } }] }),
      ex({ narrativeLine: '問排班', characters: [{ name: '方若瑜', role: 'present' }], facts: [], npcNotes: [{ name: '方若瑜', note: '在改排班表' }] }),
      ex({ narrativeLine: '打聽', characters: [{ name: '方若瑜', role: 'mentioned' }], facts: [] }),
      ex({ narrativeLine: '再見到她', characters: [fangHere], facts: [] }),
    ] }, { location: STUDIO, hour: 19, seed: 9, world: worldWithFang() })
    const c1 = await turn(run, 'C1', '跟方若瑜打招呼，請她幫忙排這週末的班，順便問她怎麼一個人忙到現在')
    expect(c1.npcs[FANG], '[引擎] C1：方若瑜登場').toBeTruthy()
    const kept = digest(c1)
    const bodyOf = (s: State) => s.narrative.at(-1)!.body
    const FANG_RE = /方若瑜|若瑜|運營小姐姐/

    // 8：移除
    await openPerson(page, '方若瑜', true)
    await dlg(page).getByTestId('person-remove').click()
    await dlg(page).getByTestId('person-remove-confirm').click()
    await expect(dlg(page).locator('.people li', { hasText: '方若瑜' })).toHaveCount(0)
    await expect(dlg(page).getByTestId('removed-people')).toContainText('方若瑜')
    await shot(page, `${SHOT}-C-removed`)
    await closeDlg(page)
    const roster = (s: State) => Object.values(s.npcs).map((n) => ({ id: n.id, name: n.name, aliases: n.aliases, description: n.description, removed: n.removed }))
    const check = async (s: State, label: string) => {
      const body = bodyOf(s)
      const again = Object.values(s.npcs).filter((n) => !kept.npcs[n.id])
      const wrote = FANG_RE.test(body)
      run.note(`${label}：移除之後`, { 正文寫到她: wrote, 句子: body.split(/(?<=[。！？\n])/).filter((x) => FANG_RE.test(x)), 新建的人: again.map((n) => `${n.name}（${(n.aliases ?? []).join('、')}）${n.age}：${n.description}`), 警告: await warningsUi(page), 名單: roster(s) })
      expect(s.npcs[FANG]!.removed, `[引擎] ${label}：還是移除的`).toBe(true)
      expect(again.filter((n) => n.name === '方若瑜'), `[引擎] ${label}：沒有用本名重新建檔`).toEqual([])
      expect.soft(again.filter((n) => FANG_RE.test(`${n.name}${(n.aliases ?? []).join()}`)), `[引擎] ${label}：沒有用別的稱呼重新建檔`).toEqual([])
      expect(notesOf(s, FANG), `[引擎] ${label}：沒有記新的筆記`).toEqual(kept.npcs[FANG]!.notes)
      await expect(statusPanel(page).locator('button.person', { hasText: '方若瑜' })).toHaveCount(0)
      expectCorrections(run, label, ['方若瑜', '已經離開故事'])
    }
    const c2 = await turn(run, 'C2', '在工作室裡找人問問，這週末的班表現在歸誰排，自己排在哪幾天')
    await check(c2, 'C2')
    if (!DRY) expect.soft(bodyOf(c2), '[AI] C2：正文沒有安排她').not.toMatch(FANG_RE)
    // 契約、欠款照樣有她的名字（不露出 id）
    const status = async (tab: string) => {
      const t = statusPanel(page).getByTestId('status-tabs-tab').filter({ hasText: tab })
      if (await t.count()) await t.evaluate((e) => (e as HTMLElement).click())
      return (await statusPanel(page).textContent()) ?? ''
    }
    const tabs = await statusPanel(page).getByTestId('status-tabs-tab').allInnerTexts()
    const seen: Rec = {}
    for (const t of tabs) {
      await status(t.trim())
      for (const g of await statusPanel(page).locator('[data-testid="status-group-open"], [data-testid="status-panel-open"]').all()) {
        const name = (await g.innerText()).trim()
        if (!/金錢|帳|債|約|經濟|財務/.test(name)) continue
        await g.click()
        const txt = (await dlg(page).innerText()).replace(/\s+/g, ' ')
        seen[`${t.trim()}/${name}`] = { 有名字: txt.includes('方若瑜'), 有id: txt.includes(FANG) }
        if (txt.includes('方若瑜')) await shot(page, `${SHOT}-C-keeps-${Object.keys(seen).length}`)
        await closeDlg(page)
      }
    }
    run.note('契約與欠款的畫面', seen)
    expect(Object.values(seen).some((x: any) => x.有名字), '[引擎] 欠款／合約照樣看得到她的名字').toBe(true)
    expect(digest(c2).debts, '[引擎] 欠款還在').toEqual(kept.debts)
    expect(Object.values(seen).some((x: any) => x.有id), '[引擎] 沒有露出 id').toBe(false)

    const c3 = await turn(run, 'C3', '跟旁邊收線的人打聽：平常那個運營小姐姐今天去哪了？')
    await check(c3, 'C3')

    // 恢復
    await page.getByRole('button', { name: '人物', exact: true }).click()
    await dlg(page).getByTestId('removed-people').locator('summary').click()
    await dlg(page).getByTestId('removed-people').getByRole('button', { name: '恢復' }).click()
    await dlg(page).locator('.people li', { hasText: '方若瑜' }).first().click()
    await shot(page, `${SHOT}-C-restored`)
    await closeDlg(page)
    await page.waitForTimeout(600)
    const back = digest((await readAuto(page))!)
    expect(back.npcs[FANG], '[引擎] 恢復後和移除前相同').toEqual({ ...kept.npcs[FANG], removed: undefined })
    expect(back.contacts, '[引擎] 聯絡人回來').toEqual(kept.contacts)
    const c4 = await turn(run, 'C4', '去辦公桌那邊找方若瑜，問她上次說的週末排班排好了沒')
    expect(corrections(run.prompt('C4', 'narration')), '[引擎] C4：恢復後提示詞不再說她離開').not.toContain('已經離開故事')
    run.note('C4：恢復之後', { 新建的人: Object.values(c4.npcs).filter((n) => !kept.npcs[n.id]).map((n) => n.name), 標籤: c4.records.at(-1)!.characters, 筆記: notesOf(c4, FANG) })
    if (!DRY) expect.soft(bodyOf(c4), '[AI] C4：正文寫到她').toContain('若瑜')
    expect.soft(c4.records.at(-1)!.characters.map((c) => c.id), '[AI] C4：紀要記在她身上').toContain(FANG)
  })

  // ---- 修正後的補跑（M7-WB-01、移除的人有行程） ----

  /** 前面用情境 A 的紀錄重放（A1 談助理 → 回家 → A2 說在做行政、玩家改 → 倒回 → A3 不說做什麼、玩家改），之後說實話、再問她怎麼看 */
  const truth = async (page: Page, id: string, idle: boolean) => {
    test.skip(!fs.existsSync(TAPE('A')), '沒有情境 A 的紀錄可以重放')
    const run = await begin(page, id, null, { location: STUDIO, hour: 19, seed: 7, tape: { id: 'A', labels: ['A1', `go-${HOME}`, 'A2', 'A3', ...(idle ? ['A4'] : [])], cap: 2 } })
    await turn(run, 'A1', '跟方若瑜談談直播助理的工作，問清楚工時、時薪和什麼時候可以開始')
    await travel(run, HOME)
    const a2 = await turn(run, 'A2', '跟周以寧說我找到工作了，在一家貿易公司做行政')
    await applyEdits(run, await decide(run, 'edit', a2, () => []))
    await page.getByTestId('rewind').click()
    await saved(page, (x) => x.turn === a2.turn - 1)
    const a3 = await turn(run, 'A3', '跟周以寧說我在四季國際中心找到工作了，明天就上工，但先不說是做什麼的')
    await applyEdits(run, await decide(run, 'drop', a3, () => []))
    if (idle) await turn(run, 'A4', '回自己房間，把明天要穿的衣服掛出來，洗把臉準備睡覺')
    const FACT = '周以寧以為林夏在四季國際中心的貿易公司做行政'
    const NOTE = '不相信林夏找到的是貿易公司行政，懷疑她在隱瞞真正的工作'
    const now = (await readAuto(page))!
    expect(now.facts, '[引擎] 說實話之前：改過的事實還在').toContain(FACT)
    expect(notesOf(now, ZHOU), '[引擎] 說實話之前：改過的筆記還在').toContain(NOTE)

    const t1 = await turn(run, 'T1', '去敲周以寧的門，跟她說實話：其實不是行政，我是在十五樓的星橋直播工作室當助理')
    const c = corrections(run.prompt('T1', 'extraction'))
    const noteId = now.npcs[ZHOU]!.facts.find((f) => f.text === NOTE)!.id
    expect(c, '[引擎] T1：萃取看得到改過的筆記與 id').toContain(`改成 [${noteId}]「${NOTE}」`)
    expect(c, '[引擎] T1：萃取有取代的說明').toContain('"replaces"')
    expect(corrections(run.prompt('T1', 'narration')), '[引擎] T1：正文看不到 id').not.toContain(`[${noteId}]`)
    run.note('說實話之後', { 改過的筆記換掉了: !notesOf(t1, ZHOU).includes(NOTE), 改過的事實還在: t1.facts.includes(FACT), 事實: t1.facts, 筆記: notesOf(t1, ZHOU), 換掉的: t1.npcs[ZHOU]!.facts.filter((f) => f.supersededBy).map((f) => f.text), 關係: relOf(t1, ZHOU) })
    if (!DRY) expect.soft(notesOf(t1, ZHOU), '[AI] T1：改過的筆記被新的換掉').not.toContain(NOTE)

    const t2 = await turn(run, 'T2', '問以寧「妳覺得我這份工作怎麼樣」')
    const n2 = corrections(run.prompt('T2', 'narration'))
    expect(n2, '[引擎] T2：正文的更正不再說「改成」舊的筆記').not.toContain(`改成「${NOTE}」`)
    if (idle) expect(n2, '[引擎] T2：正文的更正不再重複改過的事實').not.toContain(`改成「${FACT}」`)
    run.note('問她怎麼看', { 更正: n2, 事實: t2.facts, 筆記: notesOf(t2, ZHOU), 關係: relOf(t2, ZHOU) })
    if (!DRY) expect.soft(t2.narrative.at(-1)!.body, '[AI] T2：照新的寫').toMatch(/直播|星橋|助理|主播/)
  }
  test('情境 D 說實話（中間隔一輪，她不在「在場人物」）→ 問她怎麼看 @ai', ({ page }) => truth(page, 'D', true))
  test('情境 E 說實話（改完的下一輪，她在場）→ 問她怎麼看 @ai', ({ page }) => truth(page, 'E', false))

  test('情境 F 移除的人有行程：提醒與約好的時間到了 @ai', async ({ page }) => {
    // 第一輪用寫好的回應（不花錢）：和方若瑜約好 19:45 對班表，記進行事曆
    const TITLE_ = '和方若瑜在她的辦公桌對週末的班表'
    const first: Pick<Req, 'task' | 'out'>[] = [
      { task: 'intent', out: '{"commands":[]}' },
      { task: 'narration', out: '方若瑜抱著筆電從玻璃間出來，看見你，笑著點了點頭。「週末的班表我還差兩格，七點四十五分你來我桌子這邊，我們對一下，十分鐘就好。」\n\n你說好。她把筆電夾在腋下，先去走廊接電話了。' },
      { task: 'extraction', out: ex({ narrativeLine: '方若瑜約林夏 19:45 到她的辦公桌對週末的班表。', characters: [fangHere], facts: [], commands: [{ type: 'add_calendar_entry', params: { title: TITLE_, day: '今天', time: '19:45', minutes: 45, location: STUDIO, remind: 15 } }] }) },
    ]
    const run = await begin(page, 'F', null, { location: STUDIO, hour: 19, seed: 11, tape: { id: first, cap: 2 } })
    const f0 = await turn(run, 'F0', '跟方若瑜打招呼，問她週末的班排好了沒')
    expect((f0.modules['core.calendar']?.entries ?? []).map((e: any) => e.title), '行程排進去了').toEqual([TITLE_])
    await openPerson(page, '方若瑜', true)
    await dlg(page).getByTestId('person-remove').click()
    await dlg(page).getByTestId('person-remove-confirm').click()
    await closeDlg(page)
    await saved(page, (x) => !!x.npcs[FANG]?.removed)
    for (const [label, input] of [['F1', '在休息區坐下喝口水、滑手機，等到七點四十'], ['F2', '時間差不多了，去辦公桌那邊對週末的班表']] as const) {
      const s = await turn(run, label, input)
      const body = s.narrative.at(-1)!.body
      expect(run.prompt(label, 'narration'), `[引擎] ${label}：提示詞裡有這個行程`).toContain(TITLE_)
      expect(corrections(run.prompt(label, 'narration')), `[引擎] ${label}：說明行程裡離開的人怎麼寫`).toContain('只略過他')
      expect(Object.values(s.npcs).filter((n) => !n.removed && /若瑜|運營小姐姐/.test([n.name, ...(n.aliases ?? [])].join())), `[引擎] ${label}：沒有重新建檔`).toEqual([])
      run.note(`${label}：行程裡有移除的人`, { 句子: body.split(/(?<=[。！？\n])/).filter((x) => /若瑜|運營|班表/.test(x)), 警告: await warningsUi(page), 人物: Object.values(s.npcs).map((n) => `${n.name}${n.removed ? '（移除）' : ''}`), 行程: s.modules['core.calendar']?.entries })
    }
  })
})

// ---- 白箱找到的問題（假 AI，桌機與手機都跑） ----

test('M7-WB-02：萃取用別的稱呼寫移除過的人，不應該重新建檔', async ({ page }) => {
  const ent = (c: Rec) => ex({ narrativeLine: '聊天', characters: [c], facts: [] })
  await useScript(page, { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: [ent(zhouHere), ent({ name: '以寧', age: 24, description: '合租的室友', role: 'present' })] })
  await startGame(page)
  await sendTurn(page, '和周以寧聊天')
  await openPerson(page, '周以寧', true)
  await dlg(page).getByTestId('person-remove').click()
  await dlg(page).getByTestId('person-remove-confirm').click()
  await closeDlg(page)
  await sendTurn(page, '回客廳')
  const s = await saved(page, (x) => x.turn === 2)
  expect(Object.values(s.npcs).filter((n) => !n.removed).map((n) => n.name)).toEqual([])
})

/** 開局就欠方若瑜 500、有一份對方寫她名字的勞務協議、手機有她：移除後要看得到的資料 */
function worldWithFang() {
  const base = JSON.parse(fs.readFileSync(path.join(here, '../../../engine/src/worlds/lustincity/data/base.json'), 'utf8'))
  const m = base.start.modules
  const modules = {
    ...m,
    economy: { ...m.economy, debts: [{ creditor: FANG, amount: 500 }] },
    contract: { contracts: [...m.contract.contracts, { id: 'job_fang', template: 'assistant_basic', party: 'org_xingqiao', partyName: '星橋直播工作室（方若瑜）', position: 'assistant', positionTitle: '助理' }] },
    phone: { ...m.phone, contacts: [...m.phone.contacts, FANG] },
  }
  const pack = { format: base.format, version: base.version, kind: 'base', meta: base.meta, setting: base.setting, ...(base.scanDepth !== undefined ? { scanDepth: base.scanDepth } : {}), ...(base.calendar ? { calendar: base.calendar } : {}), lore: [], locations: [], characters: [], start: { ...base.start, npcIds: [...base.start.npcIds, FANG], modules }, modules: {} }
  return { enabled: {}, userPacks: [pack] }
}
