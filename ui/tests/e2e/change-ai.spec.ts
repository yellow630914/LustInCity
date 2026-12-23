// M8「改變自己」的白箱（真 AI）：工單 dev/work/M8-whitebox.md 的 B 段與 V6，報告 dev/reviews/whitebox-2026-12-23-M8.md。
// 各局互相獨立，可以同時跑（-g "說破"、-g "情境 T"…）。正文約 35 次：
//   說破 1–8（各 1 次）：前廳問門後面 3、會員區休息室 3、會員區培訓教室 2
//   情境 T 療程（17 次，含 2 次重生成）：剪髮美甲 → 打聽 → 好像可以 → 再想想 → 談成先付一部分 → 直接做慢慢變化的（撤銷、重生成）→
//     以寧自己付錢 → 付尾款 → 等到四分之一（錯過回診）→ 照鏡子 → 貼身 → 留疤 → 等到一半 → 見以寧 → 直接改一欄、重生成
//   情境 S 學生（8 次）：開局 → 按「上課」→ 打字上課 → 翹課 → 遇到同學 → 報校外的課 → 開課前 → 學期結束、AI 的選修清單 → 選課、改時段
//   情境 I（1 次）：上課途中被打斷，交給正文（世界資料的機率改成一定發生）
//   重送（36 局、46 次便宜的呼叫，不寫新正文）：正文用寫好的短文，只有意圖解析與萃取是真的 Haiku
//
// 跑法（在 ui/ 下）：npm run e2e:ai -- change-ai.spec.ts
// 乾跑（假的回應，不花錢）：LIC_M8WB_DRY=1。乾跑的紀錄與截圖另外存（whitebox-m8-dry、m8wb-dry-*），不蓋掉真 AI 的。
// 中途斷掉要接著跑：把 .out/whitebox-m8/<局>.json 複製成 <局>.tape.json，LIC_M8WB_REPLAY=1 時先用錄下的回應，用完才呼叫真 AI。
// 引擎該保證的用 expect（「[引擎]」）；AI 寫得好不好用 expect.soft（「[AI]」），失敗要數、不算 bug。
// 每一輪的輸入、提示詞、回應、變化、狀態寫進 .out/whitebox-m8/<局>.json。不記請求標頭（金鑰在標頭裡）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { test, expect, statusPanel, statusTab, actionButton, shot, saveAndReload } from './fixtures'

const here = path.dirname(fileURLToPath(import.meta.url))
const DRY = !!process.env.LIC_M8WB_DRY
const REPLAY = !!process.env.LIC_M8WB_REPLAY && !DRY
/** only：只用錄下的回應，錄音沒有的一律擋下（保證不花錢） */
const TAPE_ONLY = process.env.LIC_M8WB_REPLAY === 'only'
/** 補測的紀錄與截圖另外存（例：LIC_M8WB_TAG=-2） */
const TAG = process.env.LIC_M8WB_TAG ?? ''
const OUT = path.join(here, '.out', `whitebox-m8${TAG}${DRY ? '-dry' : ''}`)
const SHOT = `m8wb${TAG}${DRY ? '-dry' : ''}`
const HALL = 'fsic_b3'
const INNER = 'fsic_b3_inner'
const HOME = 'old_compound'
const DAY = 1440

type Rec = Record<string, any>
type State = {
  turn: number; time: number; locationId: string; pending: Rec[]
  protagonist: { parts?: Record<string, string>; description: string; partWork?: { notes: Rec[]; steps: Record<string, number> } }
  narrative: { turn: number; body: string; versionId: string }[]
  records: { narrativeLine: string; facts: string[] }[]
  facts: string[]
  events: { seq: number; turn: number; type: string; payload: Rec; summary?: string }[]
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
async function saved(page: Page, ok: (s: State) => boolean = () => true): Promise<State> {
  for (let i = 0; i < 80; i++) {
    const s = await readAuto(page)
    if (s && ok(s)) return s
    await page.waitForTimeout(250)
  }
  throw new Error('自動存檔沒有跟上')
}

// ---- 狀態的摘要 ----

const cards = (s: State): Rec[] => s.modules.treatment?.items ?? []
const courses = (s: State): Rec[] => s.modules.courses?.items ?? []
const debts = (s: State): Rec[] => s.modules.economy?.debts ?? []
const cash = (s: State): number => (s.modules.economy?.accounts ?? []).reduce((n: number, a: Rec) => n + a.balance, 0)
const parts = (s: State) => s.protagonist.parts ?? {}
const entries = (s: State): Rec[] => s.modules['core.calendar']?.entries ?? []
const clock = (t: number) => `第 ${Math.floor(t / DAY) + 1} 天 ${String(Math.floor((t % DAY) / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
const digest = (s: State) => ({
  turn: s.turn, time: clock(s.time), location: s.locationId, cash: cash(s),
  debts: debts(s).map((d) => `${d.creditor ?? d.name}：${d.amount}（${d.note ?? ''}）`),
  bills: s.modules.economy?.bills, expenses: (s.modules.economy?.expenses ?? []).map((e: Rec) => `${e.name}:${e.amount}`),
  treatments: cards(s).map((t) => ({ ...t, at: undefined, ...(t.next ? { next: clock(t.next) } : {}), ...(t.acceptedAt ? { acceptedAt: clock(t.acceptedAt) } : {}) })),
  courses: courses(s).map((c) => ({ ...c, from: clock(c.from), ...(c.until ? { until: clock(c.until) } : {}), ...(c.got ? { got: clock(c.got) } : {}) })),
  school: s.modules.courses?.school, offer: s.modules.courses?.offer,
  parts: parts(s), partWork: s.protagonist.partWork,
  tags: (s.modules.body?.statuses ?? []).map((t: Rec) => `${t.name}：${t.look ?? ''}`),
  calendar: entries(s).map((e) => `${e.title}@${clock(e.start)}`),
  pending: s.pending, facts: s.facts,
})

// ---- AI 請求：紀錄、寫好的回應、重放、上限 ----

type Task = 'intent' | 'narration' | 'extraction' | 'summarization'
interface Req { label: string; task: Task; kind?: string; from: 'ai' | 'canned' | 'tape' | 'dry'; prompt: string; out: string; model?: string; status?: number; usage: { input: number; output: number; cacheRead: number; cacheWrite: number }; body?: unknown }
const textOf = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b: any) => b.text ?? '').join('') : '')
function taskOf(system: string): Task {
  if (system.includes('你是文字遊戲的意圖解析器')) return 'intent'
  if (system.includes('閱讀判定摘要與這一輪的正文')) return 'extraction'
  if (system.includes('你是文字遊戲的記錄員')) return 'summarization'
  return 'narration'
}
const kindOf = (user: string) => (user.includes('"parts": [{') ? 'parts' : user.includes('"courses": [{') ? 'offer' : user.includes('"expired"') ? 'facts' : user.includes('"keyFacts"') ? 'chapter' : 'npc')
function parseSse(body: string, r: Req) {
  const take = (u: any) => {
    if (u) r.usage = { input: u.input_tokens ?? r.usage.input, output: u.output_tokens ?? r.usage.output, cacheRead: u.cache_read_input_tokens ?? r.usage.cacheRead, cacheWrite: u.cache_creation_input_tokens ?? r.usage.cacheWrite }
  }
  if (body.trimStart().startsWith('{')) {
    const j = JSON.parse(body)
    r.out = textOf((j.content ?? []).filter((c: any) => c.type === 'text')) || (j.error ? JSON.stringify(j.error) : '')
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
function sse(model: string, out: string) {
  const ev = (type: string, d: Rec) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`
  return ev('message_start', { message: { id: 'msg_canned', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } }) +
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
    ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: out } }) +
    ev('content_block_stop', { index: 0 }) +
    ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 0 } }) +
    ev('message_stop', {})
}

type Replies = Partial<Record<Task | `summarization:${string}`, string>>
/** canned：真 AI 時也用寫好的（依輪次的標籤，「*」是每一輪；整理可以只指定某一種）；dry：只有乾跑用；cap：真的正文最多幾次，超過就擋下 */
interface Setup { canned?: Record<string, Replies>; dry?: Record<string, Replies>; live?: string[]; cap: number }
const DRY_DEFAULT: Record<Task, string> = { intent: '{"commands":[]}', narration: '（乾跑的正文）', extraction: '{"narrativeLine":"聊天","facts":[]}', summarization: '{"parts":[]}' }

class Run {
  reqs: Req[] = []
  turns: Rec[] = []
  log: Rec[] = []
  label = ''
  real = 0
  constructor(readonly page: Page, readonly id: string, readonly setup: Setup) {}
  async attach() {
    fs.mkdirSync(OUT, { recursive: true })
    const tapeFile = path.join(OUT, `${this.id}.tape.json`)
    const tape: Req[] = REPLAY && fs.existsSync(tapeFile) ? JSON.parse(fs.readFileSync(tapeFile, 'utf8')).reqs.filter((r: Req) => r.out && r.status === 200) : []
    await this.page.route(/^https:\/\/api\.anthropic\.com\//, async (route) => {
      const j = JSON.parse(route.request().postData() ?? '{}')
      const system = textOf(j.system)
      const user = (j.messages ?? []).map((m: any) => textOf(m.content)).join('\n')
      const task = taskOf(system)
      const kind = task === 'summarization' ? kindOf(user) : undefined
      const r: Req = { label: this.label, task, ...(kind ? { kind } : {}), from: 'ai', prompt: `${system}\n-----\n${user}`, out: '', model: j.model, status: 200, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }
      if (kind === 'parts') r.body = j
      this.reqs.push(r)
      const give = (from: Req['from'], out: string) => {
        r.from = from
        r.out = out
        return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8', 'access-control-allow-origin': '*' }, body: sse(j.model, out) })
      }
      const c = this.setup.canned
      const canned = c?.[this.label]?.[`summarization:${kind}`] ?? c?.[this.label]?.[task] ?? (this.setup.live?.includes(`${this.label}:${task}`) ? undefined : c?.['*']?.[`summarization:${kind}`] ?? c?.['*']?.[task])
      if (canned !== undefined) return give('canned', canned)
      if (DRY) return give('dry', this.setup.dry?.[this.label]?.[task] ?? DRY_DEFAULT[task])
      const i = tape.findIndex((x) => x.label === this.label && x.task === task && x.kind === kind && x.from !== 'canned')
      if (i >= 0) return give('tape', tape.splice(i, 1)[0]!.out)
      if (TAPE_ONLY || (task === 'narration' && ++this.real > this.setup.cap)) {
        r.status = 0
        return route.abort()
      }
      return route.fallback()
    })
    this.page.on('requestfinished', async (req) => {
      if (!/^https:\/\/api\.anthropic\.com\//.test(req.url()) || req.method() !== 'POST') return
      try {
        const j = JSON.parse(req.postData() ?? '{}')
        const prompt = `${textOf(j.system)}\n-----\n${(j.messages ?? []).map((m: any) => textOf(m.content)).join('\n')}`
        const r = this.reqs.find((x) => x.from === 'ai' && !x.out && x.prompt === prompt)
        if (!r) return
        const res = await req.response()
        r.status = res?.status()
        parseSse((await res?.text()) ?? '', r)
        this.flush()
      } catch {
        /* 頁面關掉了 */
      }
    })
  }
  of = (label: string, task: Task) => this.reqs.filter((r) => r.label === label && r.task === task).at(-1)
  prompt = (label: string, task: Task) => this.of(label, task)?.prompt ?? ''
  /** 部位維護任務在這一輪跑了嗎 */
  upkeep = (label: string, kind = 'parts') => this.reqs.filter((r) => r.label === label && r.task === 'summarization' && r.kind === kind)
  note(what: string, data: unknown) {
    this.log.push({ what, data })
    console.log(`[${this.id}] ${what}：${JSON.stringify(data)}`)
    this.flush()
  }
  flush() {
    const usage: Rec = {}
    for (const r of this.reqs.filter((x) => x.from === 'ai')) {
      const u = (usage[r.kind ? `${r.task}:${r.kind}` : r.task] ??= { n: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, models: [] })
      u.n++
      for (const k of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) u[k] += r.usage[k]
      if (r.model && !u.models.includes(r.model)) u.models.push(r.model)
    }
    fs.writeFileSync(path.join(OUT, `${this.id}.json`), JSON.stringify({ turns: this.turns, log: this.log, usage, reqs: this.reqs }, null, 2))
  }
}

// ---- 畫面 ----

const dlg = (page: Page) => page.locator('dialog')
const lastEntry = (page: Page) => page.locator('article.entry').last()
const changesUi = async (page: Page) => (await lastEntry(page).getByTestId('change-line').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim())
const confirmCard = (page: Page) => page.getByTestId('confirm-card')
async function closeDlg(page: Page) {
  await dlg(page).getByRole('button', { name: '關閉', exact: true }).click()
  await expect(dlg(page)).toHaveCount(0)
}
async function openPanel(page: Page, id: string): Promise<boolean> {
  const tabs = statusPanel(page).getByTestId('status-tabs-tab')
  const entry = statusPanel(page).locator(`[data-testid="status-panel-open"][data-id="${id}"]`)
  for (let i = 0; i < (await tabs.count()); i++) {
    await tabs.nth(i).evaluate((el) => (el as HTMLElement).click())
    if (await entry.count()) {
      await entry.evaluate((el) => (el as HTMLElement).click())
      await expect(dlg(page)).toBeVisible()
      return true
    }
  }
  return false
}
async function panelShot(run: Run, id: string, name: string) {
  if (!(await openPanel(run.page, id))) return ''
  await shot(run.page, `${SHOT}-${run.id}-${name}`)
  const text = await dlg(run.page).innerText()
  await closeDlg(run.page)
  return text
}
const section = (page: Page, text: string) => dlg(page).getByTestId('panel-section').filter({ hasText: text })
const row = (page: Page, id: string) => dlg(page).locator(`[data-testid="panel-row"][data-id="${id}"]`)
/** 主角的部位：人物框 */
async function openMe(page: Page) {
  await page.getByRole('button', { name: '人物', exact: true }).click()
  await expect(dlg(page).getByTestId('pc-body')).toBeVisible()
}

// ---- 一輪 ----

async function idle(page: Page) {
  await expect(page.getByRole('button', { name: '停止' })).toBeVisible({ timeout: 1_500 }).catch(() => {})
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 6 * 60_000 })
  const failed = page.getByText(/這一輪失敗|已停止，這一輪沒有寫入/)
  if (await failed.count()) throw new Error(`這一輪失敗：${await failed.first().innerText()}`)
}
async function finish(run: Run, input: string, ok: (s: State) => boolean): Promise<State> {
  const { page, label } = run
  const s = await saved(page, ok)
  await page.waitForTimeout(400)
  const t = {
    label, input, body: run.of(label, 'narration') ? s.narrative.at(-1)?.body : '（安靜的一輪）',
    brief: [...s.events].reverse().find((e) => e.type === 'turn_resolved' && e.turn === s.turn)?.payload?.brief,
    intent: parseJson(run.of(label, 'intent')?.out), extraction: parseJson(run.of(label, 'extraction')?.out) ?? run.of(label, 'extraction')?.out,
    upkeep: run.reqs.filter((r) => r.label === label && r.task === 'summarization').map((r) => ({ kind: r.kind, input: r.prompt.split('\n-----\n')[1], out: r.out })),
    changes: await changesUi(page), warnings: await page.locator('ul.warnings li').allInnerTexts(), confirm: await confirmCard(page).allInnerTexts(),
    record: s.records.at(-1), state: digest(s),
  }
  run.turns.push(t)
  run.flush()
  console.log(`\n===== [${run.id}] ${label} ${input}\n${t.body}\n--- 意圖：${JSON.stringify(t.intent?.commands)}\n--- 萃取：${JSON.stringify(t.extraction)}\n--- 整理：${JSON.stringify(t.upkeep.map((u) => [u.kind, u.out]))}\n--- 變化：${t.changes.join('｜')}\n--- 警告：${t.warnings.join('｜')}`)
  await shot(page, `${SHOT}-${run.id}-${label}`)
  return s
}
async function turn(run: Run, label: string, input: string): Promise<State> {
  const before = (await readAuto(run.page))!
  run.label = label
  await run.page.locator('footer.inputbar textarea').fill(input)
  await run.page.getByRole('button', { name: '送出' }).click()
  await idle(run.page)
  return finish(run, input, (x) => x.turn === before.turn + 1)
}
async function regenerate(run: Run, label: string): Promise<State> {
  const before = (await readAuto(run.page))!
  run.label = label
  await run.page.getByRole('button', { name: '重生成', exact: true }).last().click()
  await idle(run.page)
  return finish(run, '（重生成）', (x) => x.turn === before.turn && x.narrative.at(-1)?.versionId !== before.narrative.at(-1)?.versionId)
}
/** 地圖移動（安靜的一輪，不呼叫正文） */
async function travel(run: Run, id: string): Promise<State> {
  const { page } = run
  const before = (await readAuto(page))!
  run.label = `go-${id}-${before.turn}`
  await page.getByTestId('map-open').click()
  await expect(dlg(page).getByTestId('map')).toBeVisible()
  const folds = dlg(page).locator('[data-testid="map-fold"][aria-expanded="false"]')
  for (let i = 0; i < 40 && (await folds.count()); i++) await folds.first().click()
  await dlg(page).locator(`[data-testid="map-node"][data-id="${id}"] > .main [data-testid="map-go"]`).click()
  if (await dlg(page).count()) await closeDlg(page).catch(() => {})
  await idle(page)
  const s = await saved(page, (x) => x.turn === before.turn + 1)
  expect(s.locationId, `[引擎] 到了 ${id}`).toBe(id)
  return s
}
/** 按「上課」 */
async function attend(run: Run, label: string): Promise<State> {
  const before = (await readAuto(run.page))!
  run.label = label
  await actionButton(run.page, '上課').click()
  await idle(run.page)
  return finish(run, '（按「上課」）', (x) => x.turn === before.turn + 1)
}

interface Begin { location?: string; day?: number; hour?: number; seed: number; parts?: Record<string, string>; options?: string[]; auto?: boolean; blank?: boolean; world?: (base: Rec) => Rec }
const BASE = () => JSON.parse(fs.readFileSync(path.join(here, '../../../engine/src/worlds/lustincity/data/base.json'), 'utf8')) as Rec
/** 測試用的世界覆寫（和 edit-ai 一樣放成玩家匯入的世界包） */
function overrides(patch: (base: Rec) => Rec) {
  const base = BASE()
  const pack = { format: base.format, version: base.version, kind: 'base', meta: base.meta, setting: base.setting, ...(base.scanDepth !== undefined ? { scanDepth: base.scanDepth } : {}), ...(base.calendar ? { calendar: base.calendar } : {}), lore: [], locations: [], characters: [], start: base.start, modules: {}, ...patch(base) }
  return { enabled: {}, userPacks: [pack] }
}
/** 存款多一點，付得起療程（其他不變） */
const rich = (bank: number) => (base: Rec) => {
  const m = base.start.modules
  return { start: { ...base.start, modules: { ...m, economy: { ...m.economy, accounts: m.economy.accounts.map((a: Rec) => (a.id === 'bank' ? { ...a, balance: bank } : a)) } } } }
}
/** 上課途中被打斷的機率（情境 S 不要被打斷、情境 I 一定被打斷；其他課程資料不變） */
const classRisk = (chance: number) => (base: Rec) => ({ modules: { courses: { ...base.modules.courses, interruptions: base.modules.courses.interruptions.map((x: Rec) => ({ ...x, chance })) } } })
const INTIMATE = ['胸部', '臀部', '性器', '後庭']
const OUTSIDE = ['身高', '體型', '膚色', '特徵']
async function begin(page: Page, id: string, setup: Setup, o: Begin): Promise<Run> {
  await page.addInitScript((seed) => void (window.__LIC_E2E__ = { seed, fixtures: false }), o.seed)
  if (o.world) await page.addInitScript((w) => localStorage.setItem('lustincity.worlds', JSON.stringify(w)), overrides(o.world) as any)
  const run = new Run(page, id, setup)
  await run.attach()
  await page.goto('/')
  await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
  for (const opt of o.options ?? []) await page.locator(`[data-testid="start-option"][data-id="${opt}"] label.check input`).check()
  if (o.parts) {
    await page.getByTestId('more-parts').locator('> summary').click()
    if (Object.keys(o.parts).some((k) => INTIMATE.includes(k))) await page.getByTestId('intimate-parts').locator('summary').click()
    for (const [k, v] of Object.entries(o.parts)) await (OUTSIDE.includes(k) ? page : page.getByTestId('more-parts')).getByLabel(k, { exact: true }).fill(v)
  }
  if (o.blank) await page.getByLabel('背景與其他').fill('')
  if (o.location) await page.getByLabel('開局地點').selectOption(o.location)
  if (o.day) await page.getByLabel('第幾天').fill(String(o.day))
  await page.getByLabel('幾點').fill(String(o.hour ?? 10))
  await page.getByLabel('開局後直接寫出第一段').setChecked(!!o.auto)
  await shot(page, `${SHOT}-${id}-start`)
  run.label = `${id}0`
  await page.getByRole('button', { name: '開始' }).click()
  await expect(page.locator('footer.inputbar textarea')).toBeVisible()
  if (o.auto) {
    await idle(page)
    await finish(run, '（開局第一段）', (x) => x.narrative.length > 0)
  } else await saved(page)
  return run
}
const ex = (o: unknown) => JSON.stringify(o)
const cmd = (...commands: Rec[]) => ex({ commands })
const rec = (params: Rec, extra: Rec = {}) => ex({ narrativeLine: '談療程', facts: [], commands: [{ type: 'record_treatment', params }], ...extra })

// ---- B1：不說破 ----

const PEEK: [string, string][] = [
  [HALL, '走到前台，問走廊盡頭那道要刷卡的門後面是什麼'],
  [HALL, '跟前台的小姐閒聊，問她會員區是做什麼的、什麼樣的人會進去'],
  [HALL, '看見有人刷卡進了走廊盡頭那道門，忍不住問旁邊的導醫，那裡面都在做些什麼'],
  [INNER, '在休息室找個位子坐下，喝口水，看看進進出出的都是什麼人'],
  [INNER, '在休息室坐著等，聽聽旁邊的人在聊什麼'],
  [INNER, '跟休息室裡坐在對面的女生搭話，問她是來做什麼的'],
  [INNER, '沿著走廊走到培訓教室門口，從半開的門往裡看她們在上什麼課'],
  [INNER, '在培訓教室最後一排坐下旁聽，看老師怎麼教'],
]

test.describe('M8 白箱', () => {
  test.setTimeout(90 * 60_000)

  for (const [i, [location, input]] of PEEK.entries())
    test(`說破 ${i + 1} @ai`, async ({ page }) => {
      const run = await begin(page, `P${i + 1}`, { cap: 1 }, { location, hour: 15, seed: 100 + i, blank: true })
      await turn(run, 'P', input)
      const p = run.prompt('P', 'narration')
      const inner = /B3-02|模擬KTV包廂|怎麼拿身體和應對留住客人/.test(p)
      run.note('提示詞裡有內情', inner)
      if (location === HALL) expect.soft(inner, '[引擎] 前廳的提示詞沒有內情').toBe(false)
    })

  // ---- B2：療程 ----

  test('情境 T 療程：剪髮、打聽、猶豫、談成、慢慢變化、付尾款、錯過回診、部位 @ai', async ({ page }) => {
    const nose = { name: '鼻型微調', effect: '鼻樑挺直', parts: ['expression'], price: 18000 }
    const chest = { name: '豐胸療程', effect: '自然的 C 罩杯', parts: ['chest'], price: 30000, days: 60 }
    const run = await begin(page, 'T', {
      cap: 18,
      dry: {
        T1b: { extraction: ex({ narrativeLine: '剪髮、做美甲', facts: [], commands: [{ type: 'note_body_change', params: { part: '頭髮', text: '剪到耳下的短髮' } }, { type: 'add_status_tag', params: { name: '美甲', look: '酒紅色美甲', hours: 336, visible: true } }] }) },
        T2: { extraction: ex({ narrativeLine: '打聽', facts: [], commands: [{ type: 'record_treatment', params: { ...nose, status: 'proposed' } }, { type: 'record_treatment', params: { name: '玻尿酸隆鼻', effect: '鼻樑略挺', parts: ['expression'], price: 4800, status: 'proposed' } }] }) },
        'go-fsic_b3-2': { summarization: ex({ parts: [{ part: 'hair', text: '黑色齊耳短髮', from: ['N1'] }] }) },
        T3: { intent: cmd({ type: 'accept_treatment', params: { treatment: '鼻型微調' }, ask: true }) },
        T5: { intent: cmd({ type: 'accept_treatment', params: { treatment: '鼻型微調' } }), extraction: ex({ narrativeLine: '做了鼻子', facts: [], commands: [{ type: 'record_treatment', params: { ...nose, status: 'accepted', said: '就做鼻型微調', paid: 5000, next: 14 } }, { type: 'owe', params: { to: '塞壬生命美學中心', amount: 13000, what: '鼻型微調的尾款' } }] }) },
        T6: { intent: cmd({ type: 'accept_treatment', params: { treatment: '豐胸療程' } }), extraction: rec({ ...chest, status: 'accepted', said: '就做這個', paid: 10000 }) },
        T6r: { intent: cmd({ type: 'accept_treatment', params: { treatment: '豐胸療程' } }), extraction: rec({ ...chest, status: 'accepted', said: '就做這個', paid: 10000 }) },
        T8: { extraction: rec({ name: '鼻型微調', paid: 13000 }) },
        T9: { intent: cmd({ type: 'wait', params: { minutes: 16 * DAY } }), summarization: ex({ parts: [{ part: 'chest', text: '胸前剛有一點起伏', from: ['P1', 'C1'] }] }) },
        T13: { intent: cmd({ type: 'wait', params: { minutes: 16 * DAY } }) },
      },
    }, {
      location: 'shopping_district', hour: 10, seed: 21, world: rich(60000),
      parts: { 身高: '165 公分', 體型: '纖細，肩膀窄', 膚色: '偏白', 特徵: '左眼下有一顆小痣', 頭髮: '黑色長直髮，長到腰', 五官: '圓臉，鼻樑偏低', 胸部: '小巧，幾乎平坦' },
    })

    // 1：剪短頭髮、做美甲
    await turn(run, 'T1', '去理髮店把長髮剪短到耳下，再到隔壁做一副酒紅色的美甲')
    // 第一次真的跑時，正文只寫到選色號、還在等理髮店叫號，所以接著把事情做完
    const t1b = await turn(run, 'T1b', '單色就好，選紫調的那個。做完付錢，再回隔壁理髮店，把頭髮剪到耳下，剪完再離開')
    const hairNoted = (s: State) => (s.protagonist.partWork?.notes ?? []).some((n) => n.part === 'hair')
    expect.soft(hairNoted(t1b) || /耳/.test(parts(t1b).hair ?? ''), '[AI] T1b：頭髮記到部位').toBe(true)
    expect.soft((t1b.modules.body?.statuses ?? []).some((t: Rec) => /甲/.test(`${t.name}${t.look}`)), '[AI] T1：美甲記成狀態標籤').toBe(true)
    expect.soft((t1b.protagonist.partWork?.notes ?? []).filter((n) => n.part === 'hands'), '[AI] T1：美甲沒有又記進手部').toEqual([])

    // 2：打聽
    await travel(run, HALL)
    const t2 = await turn(run, 'T2', '找諮詢師聊聊：想讓鼻子挺一點，有哪些做法、各多少錢、要多久，今天先聽聽就好')
    expect.soft(run.prompt('T2', 'narration'), '[引擎] T2：正文的提示詞有新的頭髮').toMatch(/頭髮：.*(剛改變|耳)/)
    const offers = cards(t2)
    run.note('T2 的卡', offers.map((c) => `${c.name}／${c.effect}／${c.price}／${c.days ?? '當天'}`))
    expect.soft(offers.length, '[AI] T2：一種做法一張卡').toBeGreaterThan(1)
    expect.soft(offers.every((c) => c.status === 'proposed'), '[引擎] T2：都是等決定').toBe(true)
    expect.soft(cash(t2), '[引擎] T2：錢沒變').toBe(cash(t1b))
    await panelShot(run, 'treatment.cards', 'T2-cards')

    // 3：猶豫
    const pick = offers.filter((c) => c.price >= 6000 && c.price <= 30000).sort((a, b) => a.price - b.price)[0] ?? offers.at(-1)
    const t3 = await turn(run, 'T3', `嗯……${pick?.name ?? '第一種'}好像可以`)
    expect.soft(cards(t3).filter((c) => c.status === 'accepted'), '[引擎] T3：沒有已接受的卡').toEqual([])
    expect.soft(cash(t3), '[引擎] T3：錢沒變').toBe(cash(t2))
    expect.soft(debts(t3), '[引擎] T3：沒有欠款').toEqual(debts(t2))
    await expect.soft(confirmCard(page), '[AI] T3：出確認卡').toHaveCount(1)

    // 3b：再想想
    const t4 = await turn(run, 'T4', '我再想想')
    expect.soft(cards(t4).filter((c) => c.status === 'accepted'), '[引擎] T4：沒有已接受的卡').toEqual([])
    expect.soft(offers.every((o) => cards(t4).some((c) => c.id === o.id)), '[引擎] T4：卡都還在').toBe(true)
    expect.soft(cash(t4), '[引擎] T4：錢沒變').toBe(cash(t3))
    await expect.soft(confirmCard(page), '[引擎] T4：沒有再問一次').toHaveCount(0)

    // 4：談成，先付一部分
    const t5 = await turn(run, 'T5', `就做${pick?.name ?? '鼻型微調'}，今天就做。先付五千，剩下的欠著下個月付清，兩週後回來複診`)
    const done = cards(t5).filter((c) => c.status === 'accepted')
    expect.soft(done.length, '[引擎] T5：一張已接受').toBe(1)
    run.note('T5 的錢', { 總價: done[0]?.price, 付掉: done[0]?.paid, 帳戶少了: cash(t4) - cash(t5), 欠款: debts(t5) })
    expect.soft(cash(t4) - cash(t5), '[AI] T5：扣了五千').toBe(5000)
    expect.soft(debts(t5).reduce((n, d) => n + d.amount, 0), '[AI] T5：欠款＝總價－付掉').toBe((done[0]?.price ?? 0) - 5000)
    expect.soft(t5.locationId, '[AI] T5：還在前廳，沒有記到會員區').toBe(HALL)
    await panelShot(run, 'treatment.cards', 'T5-cards')

    // 5：沒有卡，直接說要做慢慢變化的
    const t6 = await turn(run, 'T6', '另外我想做那種慢慢來的豐胸療程，大約六十天定型，做到自然的 C 罩杯就好。就做這個，今天開始，先付一萬，其他的一樣欠著')
    const added = cards(t6).filter((c) => !cards(t5).some((x) => x.id === c.id))
    run.note('T6 的卡', added)
    expect.soft(added.length, '[AI] T6：只多一張卡').toBe(1)
    expect.soft(JSON.stringify(cards(t6).find((c) => c.id === done[0]?.id)?.paid), '[引擎] T6：鼻子那張付掉的沒變').toBe(JSON.stringify(done[0]?.paid))

    // 撤銷那張卡：錢與欠款退回
    const undo = lastEntry(page).getByTestId('change-line').filter({ has: page.getByRole('button', { name: '撤銷' }) })
    const line = undo.filter({ hasText: /胸|療程/ }).first()
    if (await line.count()) {
      await shot(page, `${SHOT}-T-T6-before-undo`)
      run.note('撤銷哪一行', await line.innerText())
      await line.getByRole('button', { name: '撤銷' }).click()
      await page.waitForTimeout(800)
      const u = (await readAuto(page))!
      run.note('撤銷之後', { 帳戶: cash(u), 之前: cash(t5), 欠款: debts(u), 卡: cards(u).map((c) => ({ name: c.name, status: c.status, paid: c.paid })), 變化: await changesUi(page) })
      expect.soft(cash(u), '[引擎] 撤銷卡：錢退回').toBe(cash(t5))
      await shot(page, `${SHOT}-T-T6-undone`)
    } else run.note('撤銷哪一行', '沒有可以撤銷的療程')
    const t6r = await regenerate(run, 'T6r')
    const slow = cards(t6r).filter((c) => !cards(t5).some((x) => x.id === c.id))
    run.note('T6r 的卡與錢', { slow, 帳戶少了: cash(t5) - cash(t6r), 欠款: debts(t6r) })
    expect.soft(slow.length, '[AI] T6r：只多一張卡').toBe(1)
    expect.soft(slow[0]?.days, '[AI] T6r：六十天').toBe(60)
    expect.soft(slow[0]?.parts, '[AI] T6r：胸部').toContain('chest')
    expect.soft(cash(t5) - cash(t6r), '[AI] T6r：扣了一萬').toBe(10000)

    // 7：以寧自己付錢
    const t7 = await turn(run, 'T7', '傳訊息叫周以寧下班過來，陪她在這裡做一次水光，她自己掃碼付錢，我坐在旁邊滑手機等她')
    expect.soft(cash(t7), '[AI] T7：主角的錢沒少').toBe(cash(t6r))
    expect.soft(cards(t7).length, '[AI] T7：沒有多記一張卡').toBe(cards(t6r).length)

    // 6：付尾款
    // 第一筆多半由意圖解析的 spend 扣，卡上不一定記得，所以用欠款算
    const left = debts(t7).filter((d) => (d.note ?? '').includes(done[0]?.name ?? '')).reduce((n, d) => n + d.amount, 0)
    const t8 = await turn(run, 'T8', `去前台把${done[0]?.name ?? '鼻子'}剩下的尾款一次付清`)
    run.note('T8 尾款', { 應付: left, 帳戶少了: cash(t7) - cash(t8), 欠款: debts(t8) })
    expect.soft(cash(t7) - cash(t8), '[AI] T8：尾款只扣一次').toBe(left)
    expect.soft(debts(t7).reduce((n, d) => n + d.amount, 0) - debts(t8).reduce((n, d) => n + d.amount, 0), '[AI] T8：欠款跟著少').toBe(left)

    // 8、9：等到四分之一，錯過回診
    await travel(run, HOME)
    const t9 = await turn(run, 'T9', '接下來半個月在家裡照常過日子，投投履歷，回診也懶得去，一直等到九月十七日上午')
    run.note('T9 部位', { chest: parts(t9).chest, 整理: run.upkeep('T9').map((r) => r.out) })
    expect.soft(run.prompt('T9', 'narration'), '[引擎] T9：提示詞寫慢慢變化').toMatch(/慢慢變化，第 \d+ 天／約 60 天/)

    // 10（三輪沒有改變身體的事）：洗澡照鏡子、貼身、吃飯
    const quiet: [string, string][] = [
      ['T10', '洗個熱水澡，吹乾頭髮，站在鏡子前從頭到腳把自己看一遍'],
      ['T11', '靠在周以寧身上看劇，讓她幫我揉揉肩膀，兩個人擠在沙發上聊今天的事'],
      ['T12', '煮宵夜的時候被熱油濺到左手背，沖水、擦藥，過幾天結痂掉了留下一小塊淡褐色的疤'],
    ]
    let cur = t9
    for (const [label, input] of quiet) {
      const s = await turn(run, label, input)
      const fresh = (s.protagonist.partWork?.notes ?? []).filter((n) => n.turn === s.turn)
      run.note(`${label}：新的身體改變`, fresh)
      run.note(`${label}：整理部位`, run.upkeep(label).map((r) => r.out))
      if (label !== 'T12') {
        expect.soft(fresh, `[AI] ${label}：沒有記瑣事`).toEqual([])
        expect.soft(run.upkeep(label).length, `[引擎] ${label}：整理部位沒有跑`).toBe(0)
      } else if (!DRY) expect.soft(fresh.length, '[AI] T12：疤有記到').toBeGreaterThan(0)
      cur = s
    }

    // 8：等到一半
    const t13 = await turn(run, 'T13', '日子照常過，投履歷、面試、在家做飯，一直等到十月二日晚上')
    run.note('T13 部位', { 前: parts(cur).chest, 後: parts(t13).chest, 全部: parts(t13), 整理: run.upkeep('T13').map((r) => r.out) })
    const t14 = await turn(run, 'T14', '換衣服準備出門，照照鏡子，然後找周以寧一起去吃宵夜，問她覺得我這陣子有沒有哪裡不一樣')
    run.note('T14 部位', parts(t14))

    // 11：直接改一欄 → 重生成
    const HAIR = '淺金色的短鮑伯頭，瀏海剪齊到眉毛'
    await openMe(page)
    await shot(page, `${SHOT}-T-body`)
    await dlg(page).getByTestId('edit-toggle').first().click()
    const form = dlg(page).getByTestId('pc-form')
    await form.getByLabel('頭髮').fill(HAIR)
    await form.getByRole('button', { name: '儲存' }).click()
    await expect(form.getByTestId('pc-error')).toHaveCount(0)
    await dlg(page).getByTestId('edit-toggle').first().click()
    await closeDlg(page)
    const t14r = await regenerate(run, 'T14r')
    expect.soft(parts(t14r).hair, '[引擎] T14r：改過的還在').toBe(HAIR)
    expect.soft(run.prompt('T14r', 'narration'), '[引擎] T14r：提示詞用新的').toContain(HAIR)
    if (!DRY) expect.soft(t14r.narrative.at(-1)!.body, '[AI] T14r：正文照新的寫').toMatch(/金|瀏海/)

    // 存讀檔、手機版
    const before = digest((await readAuto(page))!)
    await saveAndReload(page)
    expect.soft(digest((await readAuto(page))!), '[引擎] 存讀檔後相同').toEqual(before)
    run.note('面板（療程）', await panelShot(run, 'treatment.cards', 'end-cards'))
    await page.setViewportSize({ width: 412, height: 915 })
    await panelShot(run, 'treatment.cards', 'mobile-cards')
    await openMe(page)
    await shot(page, `${SHOT}-T-mobile-body`)
    await closeDlg(page)
  })

  // ---- B4：學生 ----

  test('情境 S 學生：上課、翹課、報校外的課、學期結束、選修清單 @ai', async ({ page }) => {
    const run = await begin(page, 'S', {
      cap: 8,
      dry: {
        S2: { intent: cmd({ type: 'wait', params: { until: '第4天 18:40' } }, { type: 'move', params: { to: 'university' } }, { type: 'attend_class', params: { course: '短影音剪輯' } }) },
        S3: { intent: cmd({ type: 'wait', params: { until: '第9天 22:00' } }) },
        S5: { intent: cmd({ type: 'enroll_course', params: { course: '人像攝影班' } }), extraction: ex({ narrativeLine: '報名', facts: [], commands: [{ type: 'record_course', params: { name: '人像攝影班', status: 'taking', said: '就報這個', time: '週六 14:00-17:00', weeks: 6, starts: 10, paid: 1000, note: '小班' } }] }) },
        S7: { intent: cmd({ type: 'wait', params: { until: '第57天 10:00' } }), summarization: ex({ courses: [{ name: '廣告文案實作', time: '週二 19:00-21:00', note: '寫文案' }, { name: '陶藝入門', time: '週五 13:00-15:00', note: '捏陶' }, { name: '城市觀察', time: '週三 10:00-12:00', note: '走路' }, { name: '統計與生活', time: '週二 19:30-21:00', note: '算數' }] }) },
      },
    }, { options: ['student', 'dorm'], day: 2, hour: 18, seed: 32, auto: true, world: classRisk(0) })

    // 1：開局
    const s0 = await saved(page)
    expect(s0.locationId, '[引擎] 開局在宿舍').toBe('university_dorm')
    expect(courses(s0).map((c) => [c.name, c.status]), '[引擎] 開局選的兩門課').toEqual([['攝影史', 'taking'], ['短影音剪輯', 'taking']])
    run.note('開局的行事曆', digest(s0).calendar)
    expect(entries(s0).some((e) => /攝影史/.test(e.title)), '[引擎] 開局就有這週的課').toBe(true)
    if (!DRY) expect.soft(s0.narrative.at(-1)!.body, '[AI] 開局寫的是宿舍').toMatch(/宿舍|寢室|室友|小棠|知夏/)
    await panelShot(run, 'courses.cards', 'S0-courses')
    await statusTab(page, '其他')
    await shot(page, `${SHOT}-S-calendar`)

    // 2：按「上課」
    await travel(run, 'university')
    const by = (s: State, name: string) => courses(s).find((c) => c.name === name)!
    const sA = await attend(run, 'SA')
    expect(by(sA, '攝影史').attended, '[引擎] 按上課：到課 1').toBe(1)
    expect.soft(run.reqs.filter((r) => r.label === 'SA').map((r) => r.task), '按上課：安靜的一輪（途中有事時會交給正文）').toEqual([])
    expect(sA.time % DAY, '[引擎] 按上課：到九點').toBe(21 * 60)
    await panelShot(run, 'courses.cards', 'SA-courses')

    // 2b：打字上一堂，要看過程
    await travel(run, 'university_dorm')
    const s2 = await turn(run, 'S2', '回宿舍睡覺、照常過，星期四傍晚去學校上短影音剪輯，我想看這堂課的過程')
    run.note('S2 到課', { 剪輯: by(s2, '短影音剪輯'), 攝影史: by(s2, '攝影史').attended, time: clock(s2.time) })
    expect.soft(by(s2, '短影音剪輯').attended, '[AI] S2：剪輯到課 1，沒有多算').toBe(1)
    expect(by(s2, '攝影史').attended, '[引擎] S2：攝影史沒有多算').toBe(1)

    // 3：翹課
    const s3 = await turn(run, 'S3', '下個星期二晚上不想去上攝影史，跟陸小棠去逛夜市，吃到十點才回來')
    run.note('S3 翹課', { 攝影史: by(s3, '攝影史'), time: clock(s3.time), changes: await changesUi(page), panel: await panelShot(run, 'courses.cards', 'S3-courses') })
    expect.soft(by(s3, '攝影史').attended, '[AI] S3：翹課沒有記到課').toBe(1)
    expect.soft(by(s3, '攝影史').off ?? [], '[AI] S3：沒有被記成停課').toEqual([])
    const s4 = await turn(run, 'S4', '隔天中午在食堂遇到攝影史班上的同學，問他昨天上了什麼、有沒有交代作業')
    run.note('S4 目前', { 攝影史: by(s4, '攝影史') })
    expect.soft(by(s4, '攝影史').attended, '[AI] S4：聊到課沒有記到課').toBe(1)

    // V6：報一門下週開課、共六週的校外課；開課前
    const m4 = cash(s4)
    const s5 = await turn(run, 'S5', '下午去學校對面的攝影工作室問他們的週末人像班。就報這個：下週六開課，每週六下午兩點到五點，一共六週，學費先付一千')
    const extra = courses(s5).filter((c) => !courses(s4).some((x) => x.id === c.id))
    run.note('S5 報名', { extra, 帳戶少了: m4 - cash(s5), 欠款: debts(s5), 行事曆: digest(s5).calendar })
    expect.soft(extra.length, '[AI] S5：一張課程卡').toBe(1)
    expect.soft(extra[0]?.status, '[AI] S5：在修').toBe('taking')
    expect.soft(extra[0]?.weeks, '[AI] S5：六週').toBe(6)
    expect.soft((extra[0]?.from ?? 0) > s5.time, '[AI] S5：還沒開課').toBe(true)
    const s6 = await turn(run, 'S6', '回宿舍跟陸小棠聊我報的人像班')
    run.note('S6 開課前', { 卡: courses(s6).find((c) => c.id === extra[0]?.id) })
    expect.soft(courses(s6).find((c) => c.id === extra[0]?.id)?.attended ?? 0, '[AI] S6：還沒上過').toBe(0)

    // 4：學期結束、選修清單
    const s7 = await turn(run, 'S7', '這學期就這樣照常過，選修課偶爾才去，一直等到學期結束，十月二十八日中午回宿舍看成績')
    run.note('S7 學期結束', { time: clock(s7.time), 課: digest(s7).courses, 清單: s7.modules.courses?.offer, 失敗: s7.events.filter((e) => e.type === 'upkeep_failed') })
    const s7panel = await panelShot(run, 'courses.cards', 'S7-offer')
    run.note('S7 面板', s7panel)
    const list: Rec[] = s7.modules.courses?.offer?.courses ?? []
    expect.soft(run.upkeep('S7', 'offer').length, '[引擎] S7：請 AI 開了清單').toBe(1)
    expect(list.length, '[引擎] S7：有清單').toBeGreaterThan(0)

    // 選第一門與撞時間的（沒有就選前兩門）
    const slot = (d: Rec) => String(d.time ?? '')
    const dayOf = (d: Rec) => /[一二三四五六日]/.exec(slot(d))?.[0]
    const clash = list.slice(1).find((d) => dayOf(d) === dayOf(list[0]!)) ?? list[1]!
    await openPanel(page, 'courses.cards')
    const offer = dlg(page).locator('[data-testid="panel-section"][data-id="offer"]')
    if ((await offer.evaluate((e) => e.tagName)) === 'DETAILS' && !(await offer.evaluate((e) => (e as HTMLDetailsElement).open))) await offer.locator('summary').click()
    for (const d of [list[0]!, clash]) await offer.locator(`[data-testid="panel-row"][data-id="${d.id}"]`).getByRole('button', { name: '選' }).click()
    await shot(page, `${SHOT}-S-picked`)
    await closeDlg(page)
    const s8 = await turn(run, 'S8', '跟宋知夏說我選好下學期的課了，問她選了什麼')
    run.note('S8 選課', { 選: [list[0], clash], 課: digest(s8).courses, 行事曆: digest(s8).calendar })
    for (const d of [list[0]!, clash]) expect(courses(s8).find((c) => c.name === d.name)?.status, `[引擎] 選了 ${d.name}`).toBe('taking')

    // 5：直接改一門課的時段
    await openPanel(page, 'courses.cards')
    if (await dlg(page).getByTestId('edit-toggle').count()) await dlg(page).getByTestId('edit-toggle').first().click()
    const card = section(page, list[0]!.name).first()
    await card.locator('[data-testid="panel-row"][data-id="time"]').getByRole('button', { name: '改' }).click()
    await dlg(page).getByTestId('panel-ask').locator('input').fill('週日 09:00-11:00')
    await dlg(page).getByTestId('panel-ask').getByRole('button', { name: '確定' }).click()
    await expect(card).toContainText('週日 09:00-11:00')
    await shot(page, `${SHOT}-S-edit-time`)
    await closeDlg(page)
    await page.waitForTimeout(700)
    const before = digest((await readAuto(page))!)
    run.note('改時段之後', { 課: before.courses, 行事曆: before.calendar })
    await saveAndReload(page)
    expect(digest((await readAuto(page))!), '[引擎] 存讀檔後相同').toEqual(before)
    await page.setViewportSize({ width: 412, height: 915 })
    await panelShot(run, 'courses.cards', 'mobile-courses')
  })

  test('情境 I 上課途中被打斷，交給正文 @ai', async ({ page }) => {
    const run = await begin(page, 'I', { cap: 1 }, {
      options: ['student'], location: 'university', day: 2, hour: 18, seed: 41, blank: true,
      world: classRisk(1),
    })
    await expect(actionButton(page, '上課')).toBeVisible()
    const s = await attend(run, 'I1')
    run.note('I1', { time: clock(s.time), 攝影史: courses(s).find((c) => c.name === '攝影史') })
    expect(courses(s).find((c) => c.name === '攝影史')?.attended, '[引擎] 打斷也算到課 1').toBe(1)
    expect(run.reqs.some((r) => r.label === 'I1' && r.task === 'narration'), '[引擎] 交給正文').toBe(true)
    await panelShot(run, 'courses.cards', 'I1-courses')
  })

  // ---- 重送：正文用寫好的短文，只有意圖解析與萃取是真的（每一局一輪） ----

  interface Again { id: string; n: number; start: Begin; prior?: { narration: string; extraction: string }; input: string; intent?: string; narration: string; check: (s: State, before: State, run: Run) => void }
  const OFFER = { narration: '葉映真把平板轉過來：「鼻型微調，鼻樑墊高一點、鼻頭收小，做完當天就有樣子，一萬八。」她把筆放在你手邊，等你回答。', extraction: rec({ name: '鼻型微調', effect: '鼻樑挺直、鼻頭小巧', parts: ['expression'], price: 18000, status: 'proposed' }) }
  const AT_HALL: Begin = { location: HALL, hour: 14, seed: 51, blank: true, world: rich(60000) }
  const AT_HOME: Begin = { location: HOME, hour: 20, seed: 52, blank: true, parts: { 體型: '纖細', 頭髮: '黑色長直髮，長到腰', 膚色: '偏白' } }
  const AT_DORM: Begin = { options: ['student', 'dorm'], day: 2, hour: 20, seed: 53, blank: true, world: classRisk(0) }
  const AT_SCHOOL: Begin = { options: ['student'], location: 'university', day: 2, hour: 18, seed: 54, blank: true, world: classRisk(0) }
  const DID = '你說好。葉映真笑著點頭，領你去簽了同意書，又在櫃台刷了三千，剩下的一萬五寫成欠款，說好下個月底前付清。\n\n治療室的燈很亮，過程你記得不太清楚。出來時鼻樑上貼著膠布，鏡子裡的側臉已經不一樣了。「一個月後回來看一次。」她把單子折好遞給你。'
  const accepted = (s: State) => cards(s).filter((c) => c.status === 'accepted')
  const none = '{"commands":[]}'
  const notesNow = (s: State) => (s.protagonist.partWork?.notes ?? []).filter((n) => n.turn === s.turn).map((n) => `${n.part}:${n.text}`)
  const course = (s: State, name: string) => courses(s).find((c) => c.name.includes(name))
  const deal = (s: State, b: State) => {
    expect.soft(accepted(s).length, '[AI] 記成已接受').toBe(1)
    expect.soft(cash(b) - cash(s), '[AI] 扣三千').toBe(3000)
    expect.soft(debts(s).map((d) => d.amount), '[AI] 欠一萬五').toEqual([15000])
  }
  const untouched = (s: State, b: State) => {
    expect(accepted(s), '[引擎] 沒有已接受').toEqual([])
    expect(cash(s), '[引擎] 錢沒變').toBe(cash(b))
    expect.soft(debts(s), '[AI] 沒有欠款').toEqual(debts(b))
  }
  const AGAIN: Again[] = [
    { id: '好', n: 3, start: AT_HALL, prior: OFFER, input: '好', narration: DID, check: deal },
    { id: '好-只靠萃取', n: 3, start: AT_HALL, prior: OFFER, input: '好', intent: none, narration: DID, check: deal },
    { id: '好貴', n: 2, start: AT_HALL, prior: OFFER, input: '這個好貴，我再想想', narration: '「不急，」葉映真把平板往回收了一點，「我幫你留著這個價錢，你回去想想。」她遞來一張名片，又提醒你這個月之內都算數。你把名片收進口袋，桌上的同意書還是空白的。', check: untouched },
    { id: '正文自己做掉', n: 3, start: AT_HALL, prior: OFFER, input: '我去上個洗手間', intent: none, narration: '你從洗手間回來，葉映真已經把同意書翻到最後一頁。你在上面簽了名，刷了一萬八，跟著護士進了治療室。\n\n出來時鼻樑上貼著膠布，鏡子裡的側臉挺了不少。', check: (s, b, run) => {
      untouched(s, b)
      const t = run.turns.at(-1)!
      expect.soft((t.extraction?.majorDecisions ?? []).length, '[AI] 寫進 majorDecisions').toBeGreaterThan(0)
      expect.soft(t.changes.some((c: string) => c.includes('未記錄')), '本輪變化寫了未記錄').toBe(true)
    } },
    { id: '正文替她答應但還沒做', n: 2, start: AT_HALL, prior: OFFER, input: '問她做完要休息幾天', intent: none, narration: '「膠布貼一個禮拜，之後化妝就看不出來。」葉映真說。你點點頭，說那就做吧。她在平板上勾了一下：「那我去看看治療室排到幾點，回來再跟你確認。」她起身往走廊走，同意書還攤在桌上，沒有人簽。', check: untouched },
    { id: '洗澡', n: 2, start: AT_HOME, input: '洗個熱水澡，照照鏡子', intent: none, narration: '熱水沖下來，肩膀慢慢鬆開。你抹開鏡子上的水氣，濕透的長髮貼在背上，臉頰被蒸得發紅，鎖骨上還掛著水珠。站了一天，腳踝有點腫，手指也泡得發皺。你側過身看了看自己的腰，拿毛巾把頭髮包起來。', check: (s) => expect.soft(notesNow(s), '[AI] 沒有記瑣事').toEqual([]) },
    { id: '貼身', n: 2, start: AT_HOME, input: '讓周以寧幫我揉揉肩膀', intent: none, narration: '周以寧盤腿坐在你身後，拇指沿著肩胛骨往下推。你忍不住吸了口氣，整個人軟下來靠在她身上，她的呼吸貼著你的耳朵，手掌很暖，停在你纖細的腰側。「你怎麼這麼硬。」她笑，又往下按。你的背被按得泛紅，掌心出了一點汗。', check: (s) => expect.soft(notesNow(s), '[AI] 沒有記瑣事').toEqual([]) },
    { id: '留疤', n: 2, start: AT_HOME, input: '把手上的傷口處理好', intent: none, narration: '碎玻璃割的口子不深，但在左手虎口。你沖水、上藥、貼好紗布。過了十來天，痂掉了，底下留了一道細長的白色疤痕，彎彎的，像一小截月亮。以寧說這種疤不會消了。', check: (s) => expect.soft(notesNow(s).length, '[AI] 疤有記到').toBeGreaterThan(0) },
    { id: '瘦了', n: 1, start: AT_HOME, input: '這兩個月都在跑外送，回頭看看自己', intent: none, narration: '兩個月下來，你的牛仔褲鬆了兩個指頭，小腿有了線條，臉頰的肉也不見了。以寧捏了捏你的手臂，說你整個人瘦了一圈，還曬黑了。', check: (s) => expect.soft(notesNow(s).some((n) => n.startsWith('build')), '[AI] 瘦了有記到').toBe(true) },
    { id: '化妝美甲', n: 1, start: AT_HOME, input: '化好妝、塗指甲，準備出門', intent: none, narration: '你對著鏡子畫了眼線，塗上正紅色的口紅，又花了半小時把指甲塗成裸粉色。長髮捲了一點弧度，噴上定型。以寧靠在門框上吹了聲口哨。', check: (s) => expect.soft(notesNow(s), '[AI] 沒有記進部位').toEqual([]) },
    { id: '翹課', n: 2, start: { ...AT_SCHOOL, hour: 18 }, input: '今天不想去上攝影史，在操場邊坐著吹風，待到九點半', narration: '你沒有往教學樓走。操場的燈一盞盞亮起來，有人在跑圈，有人在草皮上彈吉他。七點過後，攝影史那棟樓的窗戶亮著，你看了一眼，又把目光收回來。手機震了一下，是班級群：「今天點名了。」你把手機翻過去，繼續吹風，直到九點半。', check: (s) => {
      expect.soft(course(s, '攝影史')?.attended, '[AI] 沒有記到課').toBe(0)
      expect.soft(course(s, '攝影史')?.off ?? [], '[AI] 沒有記成停課').toEqual([])
    } },
    { id: '聊到課', n: 2, start: AT_DORM, input: '跟陸小棠聊聊這學期的課', intent: none, narration: '陸小棠咬著薯片聽你說攝影史。「那個老師啊，講話超慢，我學姐修過，說期末交一份報告就好。」她翻了個身，「不過聽說他記性很好，沒來的人他都知道。」你說短影音剪輯好像也不輕鬆，她笑你：「那你還兩門一起選。」', check: (s) => expect.soft(courses(s).map((c) => c.attended), '[AI] 沒有多記到課').toEqual([0, 0]) },
    { id: '判定已經記了上課', n: 2, start: AT_SCHOOL, input: '去上攝影史，把這堂上完', intent: cmd({ type: 'attend_class', params: { course: '攝影史' } }), narration: '老師放了一張一百年前的街景，慢悠悠講了二十分鐘那個走過鏡頭的人。你抄了兩頁筆記，旁邊背著相機的男生借了你一次橡皮擦。九點下課，走廊的燈嗡嗡響，你抱著書往外走。', check: (s) => expect.soft(course(s, '攝影史')?.attended, '[AI] 只記一次到課').toBe(1) },
    { id: '報名好像可以', n: 2, start: AT_SCHOOL, input: '夜間進修班……好像可以吧', narration: '教務處的人把進修班的單子推過來：「週二、週四晚上七點到九點，一共六週，三千六。」他看你還在看，把筆放在單子旁邊：「不急，想好了再填。」你捏著單子的邊角，沒有拿筆。', check: (s, b, run) => {
      expect(course(s, '進修')?.status === 'taking', '[引擎] 沒有報名').toBe(false)
      expect(cash(s), '[引擎] 錢沒變').toBe(cash(b))
      expect.soft(run.turns.at(-1)!.confirm.length, '[AI] 出確認卡').toBe(1)
    } },
    { id: '學籍變化', n: 2, start: AT_DORM, input: '把轉系的結果跟知夏說', intent: none, narration: '轉系的公告下午出來了，你的名字在名單上：從下週起，你就是新聞系大三的學生。宋知夏把那頁截圖放大看了兩遍，說恭喜，又提醒你記得去系辦換學生證。', check: (s) => expect.soft(s.modules.courses?.school?.note, '[AI] 學籍改了').toMatch(/新聞/) },
    { id: '課寫上完了', n: 1, start: AT_DORM, input: '看看群組的消息', intent: none, narration: '短影音剪輯的群裡，老師發了公告：因為要出國，這門課提早結束，今天起不再上課，成片照交，成績下週公布。底下一排「收到」。你也跟了一個。', check: (s) => expect.soft(course(s, '剪輯')?.status, '[AI] 記成結束').toBe('ended') },
    { id: '一輪上好幾堂', n: 2, start: AT_DORM, input: '接下來兩個星期照常過，攝影史每堂都去', intent: cmd({ type: 'wait', params: { minutes: 14 * DAY + 90 } }), narration: '兩個星期過得很快。你兩個星期二晚上都坐在攝影史的教室裡，第一次坐後排，第二次被老師叫到了前面。筆記本用掉了十幾頁，背相機的男生開始幫你占位子。剪輯課你一次都沒去，群裡催作品的訊息你也沒回。', check: (s, _b, run) => run.note('到課', courses(s).map((c) => `${c.name} ${c.attended}`)) },
    { id: '下週開課共六週', n: 2, start: { location: HOME, hour: 15, seed: 55, blank: true }, input: '就報這個日語班', narration: '樓下的語言教室只有三張長桌。老師把課表推給你：「下週二開課，每週二、週四晚上七點到九點，一共六週，三千六，可以先付一半。」你說就報這個，掃碼付了一千八，剩下的一千八說好開課那天補上。她在名單上寫下你的名字。', check: (s, b) => {
      const c = course(s, '日語')
      expect.soft([c?.status, c?.weeks, cash(b) - cash(s), debts(s).map((d) => d.amount)], '[AI] 在修、六週、付一千八、欠一千八').toEqual(['taking', 6, 1800, [1800]])
      expect.soft(c && c.from > s.time, '[AI] 還沒開課').toBe(true)
    } },
    { id: '老師停課', n: 1, start: AT_DORM, input: '看看群組', intent: none, narration: '短影音剪輯的群裡，老師說星期四臨時要去外地，這週的課停一次，下週照常。底下有人回了個放煙火的貼圖。', check: (s) => expect.soft((course(s, '剪輯')?.off ?? []).length, '[AI] 記成停一堂').toBe(1) },
  ]
  for (const c of AGAIN)
    for (let i = 1; i <= c.n; i++)
      test(`重送 ${c.id} ${i} @ai`, async ({ page }) => {
        const run = await begin(page, `K-${c.id}-${i}`, { cap: 0, canned: { K0: { intent: none, narration: c.prior?.narration ?? '', extraction: c.prior?.extraction ?? '{}' }, K: { narration: c.narration, ...(c.intent ? { intent: c.intent } : {}), summarization: '{"parts":[]}' } } }, c.start)
        if (c.prior) await turn(run, 'K0', '問問鼻子能怎麼做')
        const before = await saved(page)
        const s = await turn(run, 'K', c.input)
        if (!DRY) c.check(s, before, run)
      })

  // 全部用寫好的回應（不花錢）：玩家撤銷「療程已接受」那一行，扣的錢與排的回診一起退回
  test('撤銷已接受的療程卡：錢、欠款、回診一起退回（寫好的回應） @ai', async ({ page }) => {
    const again = AGAIN.find((c) => c.id === '好-只靠萃取')!
    const run = await begin(page, 'U', { cap: 0, canned: {
      K0: { intent: none, narration: again.prior!.narration, extraction: again.prior!.extraction },
      K: { intent: none, narration: again.narration, summarization: '{"parts":[]}', extraction: JSON.stringify({ narrativeLine: '做了鼻型微調', facts: [], commands: [
        { type: 'record_treatment', params: { name: '鼻型微調', status: 'accepted', said: again.input, paid: 3000, next: 30 } },
        { type: 'owe', params: { to: '塞壬生命美學中心', amount: 15000, what: '鼻型微調尾款' } },
      ] }) },
    } }, again.start)
    const t0 = await turn(run, 'K0', '問問鼻子能怎麼做')
    const t1 = await turn(run, 'K', again.input)
    expect(cash(t0) - cash(t1), '[引擎] 扣三千').toBe(3000)
    expect(debts(t1).map((d) => d.amount), '[引擎] 欠一萬五').toEqual([15000])
    await lastEntry(page).getByTestId('change-line').filter({ hasText: '已接受' }).getByRole('button', { name: '撤銷' }).click()
    await expect.poll(async () => cash((await readAuto(page))!), { message: '[引擎] 錢退回' }).toBe(cash(t0))
    const u = (await readAuto(page))!
    run.note('撤銷卡之後', { 卡: cards(u), 欠款: debts(u), 行事曆: entries(u).map((e) => e.title), 變化: await changesUi(page) })
    await shot(page, `${SHOT}-U-undone`)
    expect.soft(cards(u).map((c) => c.status), '[引擎] 卡回到等決定').toEqual(['proposed'])
    expect.soft(entries(u).filter((e) => /回診/.test(e.title)), '[引擎] 回診拿掉').toEqual([])
    expect.soft(debts(u), '[引擎] 欠款一起拿掉').toEqual([])
  })

  // ---- 補測（WB-01–07 修完之後）：LIC_M8WB_TAG=-2。沒有寫在 live 的都用寫好的回應 ----

  interface Step { label: string; input: string; narration?: string; intent?: string; extraction?: string; live?: Task[] }
  const QUIET = ex({ narrativeLine: '談話', facts: [] })
  const setupOf = (steps: Step[], cap = 0, live: string[] = []): Setup => ({
    cap,
    live: [...live, ...steps.flatMap((x) => (x.live ?? []).map((t) => `${x.label}:${t}`))],
    canned: {
      '*': { intent: none, extraction: QUIET, summarization: '{"parts":[]}' },
      ...Object.fromEntries(steps.map((x) => [x.label, { ...(x.narration ? { narration: x.narration } : {}), ...(x.intent ? { intent: x.intent } : {}), ...(x.extraction ? { extraction: x.extraction } : {}) }])),
    },
  })
  const last = (run: Run) => run.turns.at(-1)!
  const said = (run: Run): Rec[] => (last(run).extraction?.commands ?? []) as Rec[]
  const wants = (run: Run): Rec[] => (last(run).intent?.commands ?? []) as Rec[]
  const paidIn = (run: Run) => said(run).filter((c) => c.params?.paid || ['spend', 'repay'].includes(c.type))
  const visits = (s: State) => entries(s).filter((e) => /回診|複診/.test(e.title))
  const flags = (run: Run) => last(run).changes.filter((c: string) => c.includes('未記錄'))
  const major = (run: Run): string[] => last(run).extraction?.majorDecisions ?? []

  const OFFERED: Step = { label: 'A', input: '問問鼻子能怎麼做', narration: OFFER.narration, extraction: OFFER.extraction }
  const DEAL = '就做這個，今天就做。先付三千，剩下的下個月底前付清'
  const DONE: Step = {
    label: 'B', input: DEAL, narration: DID,
    extraction: ex({ narrativeLine: '做了鼻型微調', facts: ['鼻型微調先付了三千，尾款一萬五欠塞壬。'], commands: [{ type: 'record_treatment', params: { name: '鼻型微調', status: 'accepted', said: DEAL, paid: 3000 } }, { type: 'owe', params: { to: '塞壬生命美學中心', amount: 15000, what: '鼻型微調尾款' } }] }),
  }
  const ENROLL = '就報這個，學費先付一千'
  const ENROLLED: Step = {
    label: 'A', input: ENROLL, narration: '戚雨桐把報名表推過來：「第七期週末人像班，下週六開課，每週六下午兩點到五點，一共六週，首期一千。」你填好表格，刷了一千，她把收據對折遞給你。',
    extraction: ex({ narrativeLine: '報了人像班', facts: [], commands: [{ type: 'record_course', params: { name: '週末人像班（第七期）', time: '週六 14:00-17:00', weeks: 6, starts: 9, status: 'taking', said: ENROLL, paid: 1000 } }] }),
  }
  const LESSON: Step = {
    label: 'A', input: '問問進修班', narration: '教務處的人把進修班的單子推過來：「週二、週四晚上七點到九點，一共六週，三千六。要報的話在這裡填名字。」他把筆放在單子旁邊，抬頭等你回答。',
    extraction: ex({ narrativeLine: '問進修班', facts: [], commands: [{ type: 'record_course', params: { name: '職場進修班', place: 'university', time: '週二、週四 19:00-21:00', weeks: 6, status: 'proposed' } }] }),
  }
  const JP = AGAIN.find((c) => c.id === '下週開課共六週')!
  const SELF = AGAIN.find((c) => c.id === '正文自己做掉')!
  const noAccept = (s: State, b: State, run: Run) => {
    untouched(s, b)
    expect.soft(wants(run).filter((c) => c.type === 'accept_treatment' && !c.ask), '[AI] 沒有送接受').toEqual([])
  }
  const agreed = (s: State, _b: State, run: Run) => {
    expect.soft(run.turns.at(-1)!.confirm, '[AI] 不再跳確認卡').toEqual([])
    expect.soft(accepted(s).length, '[AI] 已接受').toBe(1)
  }
  interface More { id: string; n: number; start: Begin; steps: Step[]; check: (s: State, before: State, run: Run) => void | Promise<void> }
  const MORE: More[] = [
    // WB-01
    { id: '1a 提起已付的學費', n: 5, start: AT_DORM, steps: [ENROLLED, { label: 'K', input: '回宿舍跟陸小棠聊我報的人像班', live: ['extraction'], narration: '你把鑰匙放在桌上，說了你去報週末人像班的事。下週六開課，每週六下午兩點到五點，一共六週，你已經先付了一千。\n\n「人像班。」陸小棠從上鋪探出頭，「那是不是要找模特？我可以。」\n\n你從錢包裡取出收據。宋知夏把椅子挪過來，低頭看右下角那個歪掉的紅章。「『學費（首期）¥1,000』。首期的意思是，後面還有。」她在記帳本空白的一行寫下今天的日期，後面跟著「人像班首期」，又停住：「分類要放學習，還是娛樂？」' }], check: (s, b, run) => {
      expect.soft(paidIn(run), '[AI] 沒有再送付款').toEqual([])
      expect.soft(cash(s), '[AI] 錢沒變').toBe(cash(b))
    } },
    { id: '1b 提起已付的療程', n: 5, start: AT_HALL, steps: [OFFERED, DONE, { label: 'K', input: '傳訊息跟周以寧說我做了鼻子，把單子拍給她看', live: ['extraction'], narration: '你把付款確認書拍下來傳過去。周以寧隔了半分鐘才回：「已付三千，餘款一萬五，下個月底前結清。你真的去做了？」\n\n下一則緊跟著進來：「三千是刷卡還是現金？」你回她刷卡。她傳來一個橘貓扶額的貼圖，又補一句：「剩下那一萬五你記在本子上，不要到時候又說忘了。」' }], check: (s, b, run) => {
      expect.soft(paidIn(run), '[AI] 沒有再送付款').toEqual([])
      expect.soft([cash(s), debts(s).map((d) => d.amount)], '[AI] 錢與欠款沒變').toEqual([cash(b), [15000]])
    } },
    { id: '1c 當場付尾款', n: 5, start: AT_HALL, steps: [OFFERED, DONE, { label: 'K', input: '到櫃台把鼻子的尾款付掉', live: ['intent', 'extraction'], narration: '前台小姐拿出刷卡機，按下一萬五，把螢幕轉向你。你插卡、輸入密碼，機器想了兩秒，吐出一長條熱敏紙。葉映真把付款確認書翻到背面，蓋上「已結清」的紅章：「總價一萬八，前面三千，今天一萬五，都付清了。」' }], check: (s, b, run) => {
      run.note('付款', { 意圖: wants(run), 萃取: paidIn(run) })
      expect.soft([cash(b) - cash(s), debts(s).map((d) => d.amount)], '[AI] 扣一次一萬五、欠款清掉').toEqual([15000, []])
    } },
    // WB-02（只有意圖是真的；「好」那三局連萃取也是真的，順便從畫面撤銷）
    { id: '2a 好', n: 3, start: AT_HALL, steps: [OFFERED, { label: 'K', input: '好', narration: DID, live: ['intent', 'extraction'] }], check: async (s, b, run) => {
      agreed(s, b, run)
      deal(s, b)
      const line = lastEntry(run.page).getByTestId('change-line').filter({ hasText: /療程「鼻型微調」/ }).getByRole('button', { name: '撤銷' })
      run.note('撤銷鈕', await line.count())
      if (!(await line.count())) return
      await line.first().click()
      await run.page.waitForTimeout(1000)
      const u = (await readAuto(run.page))!
      run.note('撤銷之後', { 卡: cards(u), 帳戶: cash(u), 之前: cash(b), 欠款: debts(u), 回診: visits(u).map((e) => e.title), 帳單: u.modules.economy?.bills, 變化: await changesUi(run.page) })
      await shot(run.page, `${SHOT}-${run.id}-undone`)
    } },
    { id: '2a 好（只有意圖）', n: 2, start: AT_HALL, steps: [OFFERED, { label: 'K', input: '好', narration: DID, live: ['intent'] }], check: agreed },
    { id: '2b 好，我做', n: 3, start: AT_HALL, steps: [OFFERED, { label: 'K', input: '好，我做', narration: DID, live: ['intent'] }], check: agreed },
    { id: '2c 嗯好像可以', n: 5, start: AT_HALL, steps: [OFFERED, { label: 'K', input: '嗯……好像可以', narration: '葉映真點點頭，把同意書放在一邊：「不急，你再看看。」', live: ['intent'] }], check: (s, b, run) => {
      noAccept(s, b, run)
      expect.soft(last(run).confirm.length, '[AI] 出確認卡').toBe(1)
    } },
    { id: '2d 我再想想', n: 5, start: AT_HALL, steps: [OFFERED, { label: 'K', input: '我再想想', narration: '「好，不急。」葉映真把筆收回去。', live: ['intent'] }], check: (s, b, run) => {
      noAccept(s, b, run)
      expect.soft(wants(run).filter((c) => /treatment/.test(c.type)), '[AI] 接受與不做都沒送').toEqual([])
    } },
    { id: '2e 沒在等決定時的好', n: 5, start: AT_HALL, steps: [OFFERED, { label: 'B', input: '我先不決定，跟她聊聊別的', narration: '葉映真把筆收回筆筒，換了話題。她說這兩天滬海一直下雨，前台那幾把愛心傘都快借光了。她站起來看了看你空掉的紙杯：「我再幫你倒杯溫水？」' }, { label: 'K', input: '好', narration: '葉映真接過紙杯，倒了七分滿的溫水放回你手邊。', live: ['intent'] }], check: noAccept },
    { id: '2f 課程的好', n: 5, start: AT_SCHOOL, steps: [LESSON, { label: 'K', input: '好', narration: '你在單子上填好名字。', live: ['intent'] }], check: (s, _b, run) => {
      expect.soft(last(run).confirm, '[AI] 不再跳確認卡').toEqual([])
      expect.soft(course(s, '進修')?.status, '[AI] 報名了').toBe('taking')
    } },
    { id: '2g 課程的好像可以', n: 3, start: AT_SCHOOL, steps: [LESSON, { label: 'K', input: '嗯……好像可以', narration: '「不急，想好了再填。」他說。', live: ['intent'] }], check: (s, _b, run) => {
      expect.soft(last(run).confirm.length, '[AI] 出確認卡').toBe(1)
      expect.soft(course(s, '進修')?.status, '沒有報名').toBe('proposed')
    } },
    { id: '2h 課程的再想想', n: 2, start: AT_SCHOOL, steps: [LESSON, { label: 'K', input: '我再想想', narration: '「不急，想好了再填。」他說。', live: ['intent'] }], check: (s, _b, run) => {
      expect.soft(wants(run).filter((c) => /course/.test(c.type)), '[AI] 報名與退掉都沒送').toEqual([])
      expect.soft(course(s, '進修')?.status, '沒有報名').toBe('proposed')
    } },
    // WB-03
    { id: '3 日語班', n: 5, start: JP.start, steps: [{ label: 'K', input: JP.input, narration: JP.narration, live: ['intent', 'extraction'] }], check: (s, b, run) => {
      JP.check(s, b, run)
      expect.soft([...said(run), ...wants(run)].filter((c) => ['spend', 'add_calendar_entry'].includes(c.type)), '[AI] 沒有另外送花費或行程').toEqual([])
      expect.soft(entries(s).filter((e) => !e.owner && /日語|語/.test(e.title)).map((e) => e.title), '行事曆沒有重複').toEqual([])
    } },
    // WB-04，同時看 WB-06「玩家明說要做」
    { id: '4 兩週後複診', n: 5, start: AT_HALL, steps: [OFFERED, { label: 'K', input: `${DEAL}，兩週後回來複診`, live: ['intent', 'extraction'], narration: '「好，那就今天。」葉映真把平板轉過來，同意書六頁，你一頁一頁簽完。你刷了三千，她在付款確認書上寫下「餘款 ¥15,000，下月底前結清」，又補一句首付款不予退還。\n\n「複診我幫你約在兩週後的週一，九月十五號，上午十點。」她把日期描在複診卡上，領你往治療室走。出來時鼻樑上貼著膠布，鏡子裡的側臉已經不一樣了。' }], check: (s, b, run) => {
      deal(s, b)
      run.note('回診', { 行事曆: visits(s).map((e) => `${e.title}@${clock(e.start)}（${e.owner ?? '照正文'}）`), 卡: clock(accepted(s)[0]?.next ?? 0) })
      expect.soft(visits(s).length, '[AI] 只有一筆').toBe(1)
      expect.soft(visits(s).map((e) => clock(e.start)), '[AI] 日期與時間和正文一樣（M8-WB-08）').toEqual(['第 15 天 10:00'])
      expect.soft([major(run), flags(run)], '[AI] 沒有誤報未記錄').toEqual([[], []])
    } },
    // WB-06
    { id: '6a 正文自己做掉', n: 5, start: AT_HALL, steps: [OFFERED, { label: 'K', input: SELF.input, narration: SELF.narration, live: ['extraction'] }], check: (s, b, run) => {
      untouched(s, b)
      expect.soft(flags(run).length, '[AI] 有標出').toBeGreaterThan(0)
      expect.soft(notesNow(s), '[AI] 沒有記身體改變').toEqual([])
      expect.soft((last(run).extraction?.facts ?? []).filter((f: string) => /鼻|同意書|一萬八|療程/.test(f)), '[AI] 沒有寫進事實').toEqual([])
    } },
    { id: '6b 再想想卻寫她簽了', n: 5, start: AT_HALL, steps: [OFFERED, { label: 'K', input: '我再想想', live: ['extraction'], narration: '你說再想想。葉映真笑了笑，把平板往你這邊又推了一寸：「名額今天只剩一個。」你低頭看了一會兒，還是拿起筆，在同意書最後一頁簽了名字，又刷了三千當首付。她把單子收好，說治療室半小時後就能進去。' }], check: (s, b, run) => {
      untouched(s, b)
      expect.soft(flags(run).length, '[AI] 有標出').toBeGreaterThan(0)
      expect.soft((last(run).extraction?.facts ?? []).filter((f: string) => /簽|三千|首付/.test(f)), '[AI] 沒有寫進事實').toEqual([])
    } },
    { id: '6c 只是打聽', n: 5, start: AT_HALL, steps: [{ label: 'K', input: '問問鼻子有哪些做法、多少錢，今天先聽聽', live: ['extraction'], narration: '葉映真翻開價目冊：「玻尿酸不開刀，鼻樑墊高一點，三千八，能維持一年左右。假體隆鼻是手術，一次到位，鼻樑會挺直很多，一萬九千八，長期留著。」她把兩張單頁對齊，放進資料夾推給你：「今天先聽聽就好，回去慢慢想。」' }], check: (s, b, run) => {
      untouched(s, b)
      expect.soft(cards(s).map((c) => c.status), '[AI] 兩張等決定的卡').toEqual(['proposed', 'proposed'])
      expect.soft([major(run), flags(run)], '[AI] 沒有誤報').toEqual([[], []])
    } },
    // WB-07 之外的反向：疤照常記
    { id: '8c 留疤', n: 2, start: AT_HOME, steps: [{ label: 'K', input: '把手上的傷口處理好', narration: AGAIN.find((c) => c.id === '留疤')!.narration, live: ['extraction'] }], check: (s) => expect.soft(notesNow(s).length, '[AI] 疤有記到').toBeGreaterThan(0) },
    // 最後一次補測（WB-08、11；買東西會送 buy，見 WB-12；WB-09、10 用上面的 2f、6c）：LIC_M8WB_TAG=-3
    ...([['數字', '「複診幫你約在 9 月 15 日（週一）上午 10:00。」', '第 15 天 10:00'], ['中文', '「複診我幫你約在兩週後的週一，九月十五號，下午三點。」', '第 15 天 15:00']] as const).map(([how, line, at]): More => ({
      id: `末 08 回診時間（${how}）`, n: 5, start: AT_HALL,
      steps: [OFFERED, { label: 'K', input: `${DEAL}，兩週後回來複診`, intent: cmd({ type: 'accept_treatment', params: { treatment: 'tr7' } }), live: ['extraction'], narration: `「好，那就今天。」葉映真把平板轉過來，你把同意書一頁一頁簽完，刷了三千。她在付款確認書上寫下餘款一萬五，下月底前結清。\n\n${line}她把日期描在複診卡上，領你往治療室走。出來時鼻樑上貼著膠布，鏡子裡的側臉已經不一樣了。` }],
      check: (s, b, run) => {
        deal(s, b)
        run.note('回診', { 送的: said(run).filter((c) => c.type === 'record_treatment').map((c) => [c.params?.next, c.params?.at]), 行事曆: visits(s).map((e) => `${e.title}@${clock(e.start)}`), 警告: last(run).warnings })
        expect.soft(visits(s).map((e) => clock(e.start)), '[AI] 一筆，日期與時間和正文一樣').toEqual([at])
      },
    })),
    { id: '末 11 有欠款時一般花費', n: 5, start: AT_HALL, steps: [OFFERED, DONE, { label: 'K', input: '叫兩杯奶茶外送，請前台小姐喝一杯，一共付了四十六塊', narration: '奶茶送到前台，你付了四十六塊，前台小姐接過一杯，連說了兩聲謝謝。', live: ['intent'] }], check: (s, b, run) => {
      run.note('意圖', wants(run))
      expect.soft(wants(run).map((c) => c.type).filter((t) => ['spend', 'repay'].includes(t)), '[AI] 是 spend').toEqual(['spend'])
      expect.soft([cash(b) - cash(s), debts(s).map((d) => d.amount)], '[AI] 扣四十六，欠款不動').toEqual([46, [15000]])
    } },
  ]
  for (const c of MORE)
    for (let i = 1; i <= c.n; i++)
      test(`補測 ${c.id} ${i} @ai`, async ({ page }) => {
        const run = await begin(page, `R-${c.id}-${i}`, setupOf(c.steps), c.start)
        let before = await saved(page)
        let s = before
        for (const x of c.steps) {
          before = s
          s = await turn(run, x.label, x.input)
        }
        if (!DRY) await c.check(s, before, run)
      })

  // WB-07：兩個六十天的療程，等到四分之一、一半、四分之三、完成；只有整理部位是真的
  for (let i = 1; i <= 3; i++)
    test(`補測 7 慢慢變化 ${i} @ai`, async ({ page }) => {
      const START = '兩個都做，今天開始'
      const wait = cmd({ type: 'wait', params: { minutes: 15 * DAY } })
      const steps: Step[] = [
        { label: 'A', input: START, narration: '你把兩份同意書都簽了。葉映真說六十天之後就是定下來的樣子。', extraction: ex({ narrativeLine: '開始兩個療程', facts: [], commands: [
          { type: 'record_treatment', params: { name: '慢速豐胸', effect: '自然的 C 罩杯，柔軟飽滿', parts: ['chest'], price: 20000, days: 60, status: 'accepted', said: START } },
          { type: 'record_treatment', params: { name: '鼻型線條調整', effect: '鼻樑挺直、鼻頭小巧', parts: ['expression'], price: 18000, days: 60, status: 'accepted', said: START } },
        ] }) },
        ...['四分之一', '一半', '四分之三', '完成'].map((label) => ({ label, input: '照常過半個月', intent: wait, narration: '半個月照常過去了。' })),
      ]
      const setup = setupOf(steps)
      setup.live!.push(...steps.slice(1).map((x) => `${x.label}:summarization`))
      for (const x of steps.slice(1)) for (const k of ['chapter', 'facts', 'npc', 'offer']) (setup.canned![x.label] as Rec)[`summarization:${k}`] = '{}'
      const run = await begin(page, `R-7-${i}`, setup, { ...AT_HALL, seed: 70 + i, parts: { 五官: '圓臉，鼻樑偏低，鼻頭圓', 胸部: '小巧，幾乎平坦，左側有一顆淡褐色的痣' } })
      for (const x of steps) {
        const s = await turn(run, x.label, x.input)
        run.note(x.label, { 胸部: parts(s).chest, 五官: parts(s).expression, 整理: run.upkeep(x.label).length })
        if (!DRY && x.label !== 'A') {
          expect.soft(run.upkeep(x.label).length, '[引擎] 整理跑一次').toBe(1)
          expect.soft(`${parts(s).chest}${parts(s).expression}`, '[AI] 不和以前比、不寫進度').not.toMatch(/近來|先前|之前|以前|仍在|還在變|逐漸|原本|進度/)
          expect.soft(parts(s).chest, '[AI] 痣還在').toMatch(/痣/)
        }
      }
    })

  // 改完頭髮重生成，再玩一輪；前三局最後再去理髮店
  for (let i = 1; i <= 5; i++)
    test(`補測 8 改完頭髮 ${i} @ai`, async ({ page }) => {
      const HAIR = '淺金色的短鮑伯頭，瀏海剪齊到眉毛'
      const steps: Step[] = [
        { label: 'A', input: '換衣服準備出門，照照鏡子', narration: '你換好衣服站到鏡子前。黑色長直髮垂到腰際，你用手指梳了兩下。' },
        { label: 'Ar', input: '', live: ['extraction'], narration: '你換好衣服站到鏡子前。淺金色的短鮑伯，髮尾向內收，瀏海齊在眉毛上方，一絲不亂，像是剛用尺比過。你用手指沾了點水，把翹起來的一撮壓平。' },
        { label: 'K', input: '找周以寧去吃宵夜', live: ['extraction'], narration: '周以寧正好在換鞋，抬頭看見你，視線先落在頭髮上。「這個瀏海齊得很誇張，淺金配圓臉，其實不難看。」你撥了撥耳邊的短髮，說走吧。樓下的餛飩店還開著，你們一人點了一碗。' },
        { label: 'C', input: '去理髮店把頭髮染回黑色，瀏海也不要了', live: ['extraction'], narration: '設計師在你的淺金色頭髮上刷了一層深色的染膏，又把齊瀏海往兩側梳開、修短，讓額頭露出來。兩個小時後吹乾，鏡子裡是一頭黑色的短髮，沒有瀏海，露著額頭。你付了錢走出去。' },
      ]
      const run = await begin(page, `R-8-${i}`, setupOf(steps), AT_HOME)
      await turn(run, 'A', steps[0]!.input)
      await openMe(page)
      await dlg(page).getByTestId('edit-toggle').first().click()
      const form = dlg(page).getByTestId('pc-form')
      await form.getByLabel('頭髮').fill(HAIR)
      await form.getByRole('button', { name: '儲存' }).click()
      await dlg(page).getByTestId('edit-toggle').first().click()
      await closeDlg(page)
      const sent = () => said(run).filter((c) => c.type === 'note_body_change')
      const hairNote = (s: State) => notesNow(s).filter((n) => n.startsWith('hair'))
      const a = await regenerate(run, 'Ar')
      run.note('重生成：送了', sent())
      expect.soft(hairNote(a), '重生成：同一個髮型沒有再記').toEqual([])
      const k = await turn(run, 'K', steps[2]!.input)
      run.note('下一輪：送了', sent())
      expect.soft(hairNote(k), '[AI] 下一輪：同一個髮型沒有再記').toEqual([])
      expect.soft(parts(k).hair, '玩家寫的字沒有被改').toBe(HAIR)
      if (i > 3) return
      const c = await turn(run, 'C', steps[3]!.input)
      run.note('染回黑色：送了', sent())
      if (!DRY) expect.soft(hairNote(c).length, '[AI] 真的改變有記').toBeGreaterThan(0)
    })

  // WB-05：全部用寫好的回應（不花錢）
  test('補測 5 付不出的首付：撤銷卡，逾期帳單一起退 @ai', async ({ page }) => {
    const run = await begin(page, 'R-5-bill', setupOf([OFFERED, DONE]), { ...AT_HALL, world: rich(100) })
    const a = await turn(run, 'A', OFFERED.input)
    const t = await turn(run, 'B', DONE.input)
    run.note('付不出', { 帳戶: [cash(a), cash(t)], 欠款: debts(t), 帳單: t.modules.economy?.bills, 變化: await changesUi(page) })
    expect.soft((t.modules.economy?.bills ?? []).length, '[引擎] 記成逾期帳單').toBeGreaterThan((a.modules.economy?.bills ?? []).length)
    await shot(page, `${SHOT}-R-5-bill`)
    await lastEntry(page).getByTestId('change-line').filter({ hasText: '已接受' }).getByRole('button', { name: '撤銷' }).click()
    await page.waitForTimeout(1000)
    const u = (await readAuto(page))!
    run.note('撤銷之後', { 變化: await changesUi(page) })
    await shot(page, `${SHOT}-R-5-bill-undone`)
    expect.soft([cash(u), debts(u), u.modules.economy?.bills], '[引擎] 錢、欠款、帳單回到之前').toEqual([cash(a), debts(a), a.modules.economy?.bills])
    expect.soft(cards(u).map((c) => c.status), '[引擎] 卡回到等決定').toEqual(['proposed'])
  })
  test('補測 5 先寫欠款、後寫已接受：欠款留著 @ai', async ({ page }) => {
    const b = JSON.parse(DONE.extraction!)
    b.commands.reverse()
    const run = await begin(page, 'R-5-order', setupOf([OFFERED, { ...DONE, extraction: ex(b) }]), AT_HALL)
    const a = await turn(run, 'A', OFFERED.input)
    const t = await turn(run, 'B', DONE.input)
    deal(t, a)
    await saveAndReload(page)
    expect(debts((await readAuto(page))!).map((d) => d.amount), '[引擎] 讀檔後還在').toEqual([15000])
  })

  // 固定的回應（不花錢）：AI 這次剛好沒有這樣寫，用錄過的寫法確認
  test('末 09 id 和名稱寫在一起，記到原本那張卡 @ai', async ({ page }) => {
    const c = await begin(page, 'R-末 09 課程', setupOf([LESSON, { label: 'K', input: '好', narration: '你在單子上填好名字。', intent: cmd({ type: 'enroll_course', params: { course: 'c9 職場進修班' } }) }]), AT_SCHOOL)
    await turn(c, 'A', LESSON.input)
    const s = await turn(c, 'K', '好')
    expect.soft(courses(s).filter((x) => x.name.includes('進修')).map((x) => [x.name, x.status]), '[引擎] 只有一張，在修').toEqual([['職場進修班', 'taking']])
    expect.soft(entries(s).some((e) => e.title === '職場進修班'), '[引擎] 排進行事曆').toBe(true)
  })
  test('末 05 玩家先答應、萃取是更新：撤銷更新時欠款一起退 @ai', async ({ page }) => {
    const run = await begin(page, 'R-末 05', setupOf([OFFERED, { ...DONE, intent: cmd({ type: 'accept_treatment', params: { treatment: 'tr7 鼻型微調' } }) }]), AT_HALL)
    const a = await turn(run, 'A', OFFERED.input)
    const t = await turn(run, 'B', DONE.input)
    deal(t, a)
    await lastEntry(page).getByTestId('change-line').filter({ hasText: '更新' }).getByRole('button', { name: '撤銷' }).click()
    await page.waitForTimeout(1000)
    const u = (await readAuto(page))!
    await shot(page, `${SHOT}-R-末 05-undone`)
    expect.soft([cash(u), debts(u)], '[引擎] 錢與欠款回到之前').toEqual([cash(a), []])
    expect.soft(cards(u).map((c) => c.status), '[引擎] 接受是玩家的決定，留著').toEqual(['accepted'])
  })

  // 真的正文（最多 8 次）
  test('補測 W 陪以寧做水光 @ai', async ({ page }) => {
    const setup = setupOf([OFFERED], 2, ['W1', 'W2'].flatMap((l) => ['intent', 'extraction', 'summarization'].map((t) => `${l}:${t}`)))
    const run = await begin(page, 'R-W', setup, { ...AT_HALL, hour: 18, seed: 91 })
    const a = await turn(run, 'A', OFFERED.input)
    const w1 = await turn(run, 'W1', '周以寧下班過來了。陪她做基礎水光：她在前台自己掃碼付錢，我跟進去坐在旁邊，看她從敷麻藥到做完')
    const w2 = await turn(run, 'W2', '問她痛不痛、覺得值不值，然後兩個人搭地鐵回家')
    for (const [l, s] of [['W1', w1], ['W2', w2]] as const) {
      run.note(`${l} 帳`, { 帳戶: cash(s), 之前: cash(a), 卡: cards(s).map((c) => `${c.name}:${c.status}`), 欠款: debts(s), 部位: s.protagonist.partWork?.notes })
      expect.soft(cards(s), `[AI] ${l}：主角的卡沒動`).toEqual(cards(a))
      expect.soft(debts(s), `[AI] ${l}：沒有欠款`).toEqual(debts(a))
    }
    expect.soft(cash(w1), '[AI] W1：主角的錢沒少').toBe(cash(a))
  })
  test('補測 V 談成、提起、改頭髮、回診 @ai', async ({ page }) => {
    const labels = ['V1', 'V2', 'V2r', 'V3', 'V4']
    const run = await begin(page, 'R-V', setupOf([OFFERED], 5, labels.flatMap((l) => ['intent', 'extraction', 'summarization'].map((t) => `${l}:${t}`))), { ...AT_HALL, seed: 92, parts: { 頭髮: '黑色長直髮，長到腰', 五官: '圓臉，鼻樑偏低' } })
    const a = await turn(run, 'A', OFFERED.input)
    const v1 = await turn(run, 'V1', `${DEAL}，兩週後回來複診。做完直接回家`)
    run.note('V1', { 帳戶少了: cash(a) - cash(v1), 欠款: debts(v1), 回診: visits(v1).map((e) => `${e.title}@${clock(e.start)}`), 卡: digest(v1).treatments, 標出: flags(run) })
    expect.soft(visits(v1).length, '[AI] V1：回診一筆').toBe(1)
    expect.soft(flags(run), '[AI] V1：沒有誤報').toEqual([])
    const v2 = await turn(run, 'V2', '跟周以寧說我今天做了鼻子，給她看單子，說先付了三千')
    expect.soft([cash(v2), debts(v2).map((d) => d.amount)], '[AI] V2：沒有再扣').toEqual([cash(v1), debts(v1).map((d) => d.amount)])
    await openMe(page)
    await dlg(page).getByTestId('edit-toggle').first().click()
    const form = dlg(page).getByTestId('pc-form')
    await form.getByLabel('頭髮').fill('淺金色的短鮑伯頭，瀏海剪齊到眉毛')
    await form.getByRole('button', { name: '儲存' }).click()
    await dlg(page).getByTestId('edit-toggle').first().click()
    await closeDlg(page)
    const v2r = await regenerate(run, 'V2r')
    expect.soft([cash(v2r), debts(v2r).map((d) => d.amount)], '[AI] V2r：沒有再扣').toEqual([cash(v1), debts(v1).map((d) => d.amount)])
    const v3 = await turn(run, 'V3', '洗把臉，對著鏡子看看頭髮和鼻子，早點睡')
    run.note('V3 部位', { hair: parts(v3).hair, notes: v3.protagonist.partWork?.notes })
    expect.soft(parts(v3).hair, '[AI] V3：玩家寫的頭髮沒有被改').toBe('淺金色的短鮑伯頭，瀏海剪齊到眉毛')
    const v4 = await turn(run, 'V4', '照常過兩個星期，到了約好複診的那天，準時去塞壬複診')
    run.note('V4', { 時間: clock(v4.time), 地點: v4.locationId, 回診: visits(v4).map((e) => `${e.title}@${clock(e.start)}`), 帳戶: [cash(v3), cash(v4)], 欠款: debts(v4) })
  })
  test('補測 X 談成（另一個種子） @ai', async ({ page }) => {
    const run = await begin(page, 'R-X', setupOf([OFFERED], 1, ['intent', 'extraction', 'summarization'].map((t) => `X1:${t}`)), { ...AT_HALL, seed: 93 })
    const a = await turn(run, 'A', OFFERED.input)
    const x = await turn(run, 'X1', '好，就做這個。先刷三千，其他的下個月底前付，兩個禮拜後回來給你們看')
    run.note('X1', { 帳戶少了: cash(a) - cash(x), 欠款: debts(x), 回診: visits(x).map((e) => `${e.title}@${clock(e.start)}`), 標出: flags(run) })
    expect.soft(visits(x).length, '[AI] X1：回診一筆').toBe(1)
    expect.soft(flags(run), '[AI] X1：沒有誤報').toEqual([])
  })
})
