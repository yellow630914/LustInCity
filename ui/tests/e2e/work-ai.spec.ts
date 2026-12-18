// M5 工作的白箱（真 AI）：工單 dev/work/M5-whitebox.md；附錄 C 階段 6 的四個驗證。
// 從介面實際玩：開局在 15F 晚上 → 走進兩間同原型的工作室各聊兩句、各按「應徵」→ 細讀、簽星橋的助理約、拒絕另一間 →
// 安靜的「上班」→ 下一輪正文（重生成）→（存讀檔，換上「頂班、飯局機率 1」的世界）→ 上班被頂班打斷、確認 → 細讀、簽主播約（換約）→
// 以主播上班被飯局打斷、拒絕 → 隔天上班收入倍率 < 1 → AI 的記錄（note_insight／note_impression）→ 等 46 天（第 6.3 條發作）→
// 再一次飯局、不回答（意圖解析回錯格式的退路）→ 大堂找顧明遠看 2307 → 看房、簽約 → 住戶卡自己上 23F → 睡一晚 → 存讀檔 → 手機版截圖。
//
// 跑法（在 ui/ 下）：npm run e2e:ai -- work-ai.spec.ts
// 只檢查畫面操作的乾跑（假的 AI，不花錢）：LIC_M5WB_DRY=1 npm run e2e:ai -- work-ai.spec.ts
//
// 世界的覆寫（測試設定，不改 ui/src）：用玩家匯入世界包的同一個儲存位置（localStorage lustincity.worlds 的 userPacks），放一個
//   base 包（內建 base 的 meta／setting／start，銀行卡改成 ¥40000，付得起 2307 的先付款；不帶地點、條目、人物，沿用內建的）
//   ＋ modules.organization.events 的機率覆寫。第一段：五個組織事件機率都是 0（驗安靜的上班）；
//   存讀檔時換成第二段：頂班（substitute_stream）與飯局（patron_dinner）機率 1，其他 0。讀檔時 session 用當下的世界重建。
//
// 每一步的輸入、意圖解析與萃取的輸出、判定摘要、引擎事件、正文、面板文字、AI 請求的 token，寫進 tests/e2e/.out/whitebox-m5/run.json。
// 斷言：引擎該保證的用 expect.soft 並在訊息前加「[引擎]」（不中斷情境，免得浪費已經花掉的輪次；失敗就是 bug）；
// AI 寫得好不好不做斷言，記成 flags（品質）。不記任何請求標頭（金鑰在標頭裡）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page, Route } from '@playwright/test'
import { test, expect, startGame, statusPanel, shot, quickSave, loadSave, useScript, actionBar } from './fixtures'

const here = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.join(here, '.out', 'whitebox-m5')
const AI_URL = /^https:\/\/api\.anthropic\.com\//
const DRY = !!process.env.LIC_M5WB_DRY
const SEED = 5

const XQ = 'org_xingqiao'
const B = 'org_studio_b'
const ORG_NAME: Record<string, string> = { [XQ]: '星橋直播工作室', [B]: '棉花糖直播間' }
const ORG_PLACE: Record<string, string> = { [XQ]: 'fsic_15f_studio', [B]: 'fsic_15f_studio_b' }

// ---- 世界的覆寫 ----

const EVENT_IDS = ['substitute_stream', 'background_cameo', 'ranking_pressure', 'patron_dinner', 'workplace_incident']
function worldSaved(chances: Record<string, number>) {
  const base = JSON.parse(fs.readFileSync(path.join(here, '../../../engine/src/worlds/lustincity/data/base.json'), 'utf8'))
  const events = (base.modules.organization.events as any[]).map((e) => ({ ...e, chance: chances[e.id] ?? 0 }))
  const eco = base.start.modules.economy
  const pack = {
    format: base.format,
    version: base.version,
    kind: 'base',
    meta: base.meta,
    setting: base.setting,
    ...(base.scanDepth !== undefined ? { scanDepth: base.scanDepth } : {}),
    ...(base.calendar ? { calendar: base.calendar } : {}),
    lore: [],
    locations: [],
    characters: [],
    start: { ...base.start, modules: { ...base.start.modules, economy: { ...eco, accounts: eco.accounts.map((a: any) => (a.id === 'bank' ? { ...a, balance: 40000 } : a)) } } },
    modules: { organization: { events } },
  }
  return { enabled: {}, userPacks: [pack] }
}
const PHASE1 = worldSaved({})
const PHASE2 = worldSaved({ substitute_stream: 1, patron_dinner: 1 })

// ---- 存檔（IndexedDB lustincity-saves / data） ----

type Ev = { id: string; seq: number; turn: number; type: string; payload: Record<string, any>; source?: string; summary?: string; branchId?: string }
type State = {
  turn: number
  time: number
  locationId: string
  scene?: { mode?: string } | null
  records: { id: string; turn: number; narrativeLine: string; facts: string[] }[]
  narrative: { turn: number; body: string; playerInput: string; versionId: string; quiet?: boolean }[]
  events: Ev[]
  pending?: { id: string; title?: string }[]
  branchId?: string
  modules: Record<string, any>
}

async function readSlot(page: Page, slot = 'auto'): Promise<State | null> {
  return page.evaluate(
    (k) =>
      new Promise<any>((resolve) => {
        const req = indexedDB.open('lustincity-saves')
        req.onerror = () => resolve(null)
        req.onsuccess = () => {
          const db = req.result
          if (!db.objectStoreNames.contains('data')) {
            db.close()
            return resolve(null)
          }
          const g = db.transaction('data').objectStore('data').get(k)
          g.onsuccess = () => {
            db.close()
            resolve(g.result ? JSON.parse(g.result as string).state : null)
          }
          g.onerror = () => {
            db.close()
            resolve(null)
          }
        }
      }),
    slot,
  )
}

async function savedState(page: Page, ok: (st: State) => boolean, tries = 40): Promise<State> {
  let st: State | null = null
  for (let i = 0; i < tries; i++) {
    st = await readSlot(page)
    if (st && ok(st)) return st
    await page.waitForTimeout(250)
  }
  throw new Error('自動存檔沒有跟上')
}

const dayOf = (t: number) => Math.floor(t / 1440) + 1
const hhmm = (t: number) => `${String(Math.floor((t % 1440) / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`

function snap(st: State) {
  const org = st.modules['organization'] ?? {}
  const con = st.modules['contract'] ?? {}
  const eco = st.modules['economy'] ?? {}
  const body = st.modules['body'] ?? {}
  const inv = st.modules['inventory'] ?? {}
  return {
    turn: st.turn,
    day: dayOf(st.time),
    time: hhmm(st.time),
    minutes: st.time,
    location: st.locationId,
    members: ((org.members ?? []) as any[]).map((m) => `${m.org}:${m.position ?? m.title}:${m.contract ?? '-'}`),
    cold: org.cold ?? [],
    seen: org.seen ?? {},
    views: org.views ?? {},
    offers: ((con.offers ?? []) as any[]).map((o) => `${o.id}:${o.template}:${o.party}:${o.position ?? ''}`),
    contracts: ((con.contracts ?? []) as any[]).map((c) => `${c.id}:${c.template}:${c.status}${c.endReason ? `(${c.endReason})` : ''}:${c.party}${(c.clauses ?? []).some((x: any) => x.triggered !== undefined) ? `:triggered[${(c.clauses as any[]).filter((x) => x.triggered !== undefined).map((x) => x.number).join(',')}]` : ''}${(c.breaches ?? []).length ? `:breaches${(c.breaches as any[]).length}` : ''}`),
    homes: ((st.modules['housing']?.homes ?? []) as any[]).map((h) => h.place),
    accounts: ((eco.accounts ?? []) as any[]).map((a) => `${a.id}:${a.balance}`),
    expenses: ((eco.expenses ?? []) as any[]).map((e) => `${e.id}:${e.name}:${e.amount}${e.ref ? `@${e.ref}` : ''}`),
    debts: (eco.debts ?? []).length,
    stamina: body.stamina,
    stress: body.stress,
    statuses: ((body.statuses ?? []) as any[]).map((s) => s.name ?? s.id),
    cards: ((inv.items ?? []) as any[]).filter((i) => /card/.test(String(i.def))).map((i) => `${i.def}@${i.container}`),
    pending: (st.pending ?? []).map((p) => p.title ?? p.id),
  }
}
type Snap = ReturnType<typeof snap>
const bankOf = (s: Snap) => Number(s.accounts.find((a) => a.startsWith('bank:'))?.split(':')[1] ?? NaN)
const moneyOf = (s: Snap) => s.accounts.reduce((n, a) => n + Number(a.split(':')[1] ?? 0), 0)

// ---- AI 請求的紀錄與注入 ----

type Task = 'intent' | 'narration' | 'extraction' | 'chapter' | 'facts' | 'npc' | 'other'
interface Req { turn: string; task: Task; status: string; model?: string; usage?: { input: number; output: number; cacheRead: number; cacheWrite: number }; out?: string }

function classify(post: string): { task: Task } {
  let system = ''
  let user = ''
  try {
    const j = JSON.parse(post)
    system = typeof j.system === 'string' ? j.system : (j.system ?? []).map((b: { text?: string }) => b.text ?? '').join('\n')
    const m = (j.messages ?? []).find((x: { role: string }) => x.role === 'user')
    user = typeof m?.content === 'string' ? m.content : (m?.content ?? []).map((b: { text?: string }) => b.text ?? '').join('')
  } catch {
    /* 不是 JSON */
  }
  const task: Task = system.includes('你是文字遊戲的意圖解析器')
    ? 'intent'
    : system.includes('閱讀判定摘要與這一輪的正文')
      ? 'extraction'
      : system.includes('整理成章節摘要')
        ? user.includes('要壓縮的回合紀要') ? 'chapter' : user.includes('要整理的已知事實') ? 'facts' : user.includes('要整理的人物筆記') ? 'npc' : 'other'
        : system.includes('的敘事者')
          ? 'narration'
          : 'other'
  return { task }
}

function parseBody(body: string) {
  let out = ''
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  const take = (u: any) => {
    if (!u) return
    if (u.input_tokens) usage.input = u.input_tokens
    if (u.output_tokens) usage.output = u.output_tokens
    if (u.cache_read_input_tokens) usage.cacheRead = u.cache_read_input_tokens
    if (u.cache_creation_input_tokens) usage.cacheWrite = u.cache_creation_input_tokens
  }
  if (body.includes('event: ') || body.startsWith('data:')) {
    for (const line of body.split('\n')) {
      if (!line.startsWith('data: ')) continue
      try {
        const j = JSON.parse(line.slice(6))
        if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta') out += j.delta.text
        if (j.type === 'message_start') take(j.message?.usage)
        if (j.type === 'message_delta') take(j.usage)
      } catch {
        /* 不是 JSON 的行 */
      }
    }
  } else {
    try {
      const j = JSON.parse(body)
      out = (j.content ?? []).filter((c: { type: string }) => c.type === 'text').map((c: { text: string }) => c.text).join('')
      take(j.usage)
    } catch {
      out = body
    }
  }
  return { out, usage }
}

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
function fakeReply(model: string, text: string, stream: boolean) {
  if (!stream) {
    return { headers: { 'content-type': 'application/json', ...CORS }, body: JSON.stringify({ id: 'msg_wb5', type: 'message', role: 'assistant', model, content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 20 } }) }
  }
  const ev = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`
  return {
    headers: { 'content-type': 'text/event-stream', ...CORS },
    body:
      ev('message_start', { type: 'message_start', message: { id: 'msg_wb5', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } }) +
      ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) +
      ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }) +
      ev('content_block_stop', { type: 'content_block_stop', index: 0 }) +
      ev('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 20 } }) +
      ev('message_stop', { type: 'message_stop' }),
  }
}

class Recorder {
  turns: Record<string, unknown>[] = []
  reqs: Req[] = []
  flags: string[] = []
  label = 'T0'
  garbageIntent = new Set<string>()
  private pending = new Map<object, Req>()

  constructor(readonly page: Page, readonly file = 'run.json') {
    fs.mkdirSync(OUT, { recursive: true })
  }

  async attach() {
    const page = this.page
    page.on('request', (req) => {
      if (!AI_URL.test(req.url()) || req.method() !== 'POST') return
      const { task } = classify(req.postData() ?? '')
      const r: Req = { turn: this.label, task, status: 'ok' }
      try {
        r.model = JSON.parse(req.postData() ?? '{}').model
      } catch {
        /* 不是 JSON */
      }
      this.pending.set(req, r)
      this.reqs.push(r)
    })
    page.on('requestfinished', async (req) => {
      const r = this.pending.get(req)
      if (!r) return
      try {
        const res = await req.response()
        if (!res) return
        if (res.status() >= 400) r.status = `http ${res.status()}`
        const { out, usage } = parseBody(await res.text())
        r.out = out
        if (r.usage === undefined) r.usage = usage
      } catch {
        /* 取不到內容 */
      }
    })
    page.on('requestfailed', (req) => {
      const r = this.pending.get(req)
      if (r && r.status === 'ok') r.status = 'failed'
    })
    // 意圖解析回錯格式的退路：指定的那一輪，把意圖解析的回應換成半截 JSON（其他請求照常轉送）
    await page.route(AI_URL, async (route: Route) => {
      const req = route.request()
      if (req.method() !== 'POST') return route.fallback()
      const post = req.postData() ?? ''
      if (classify(post).task !== 'intent' || !this.garbageIntent.has(this.label)) return route.fallback()
      const r = [...this.reqs].reverse().find((x) => x.task === 'intent' && x.turn === this.label)
      if (r) r.status = 'injected-garbage'
      let model = 'claude-haiku-5-5'
      let stream = false
      try {
        const j = JSON.parse(post)
        model = j.model ?? model
        stream = !!j.stream
      } catch {
        /* 不是 JSON */
      }
      const f = fakeReply(model, '玩家想先去補妝。{"commands": [ {"type": "move", "params": {"to": ', stream)
      return route.fulfill({ status: 200, headers: f.headers, body: f.body })
    })
  }

  flag(s: string) {
    this.flags.push(s)
    console.log(`⚑ ${s}`)
  }

  reqsOf(label: string, task?: Task) {
    return this.reqs.filter((r) => r.turn === label && (!task || r.task === task))
  }

  usageTotal() {
    const by: Record<string, { n: number; input: number; output: number; cacheRead: number; cacheWrite: number }> = {}
    for (const r of this.reqs) {
      if (!r.usage) continue
      const t = (by[r.task] ??= { n: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })
      t.n++
      t.input += r.usage.input
      t.output += r.usage.output
      t.cacheRead += r.usage.cacheRead
      t.cacheWrite += r.usage.cacheWrite
    }
    return by
  }

  flush(extra: Record<string, unknown> = {}) {
    const reqs = this.reqs.map((r) => ({ turn: r.turn, task: r.task, status: r.status, model: r.model, usage: r.usage, out: r.task === 'narration' ? undefined : r.out }))
    fs.writeFileSync(path.join(OUT, this.file), JSON.stringify({ turns: this.turns, flags: this.flags, usage: this.usageTotal(), reqs, ...extra }, null, 2))
  }
}

// ---- 畫面 ----

const dlg = (page: Page) => page.locator('dialog')
const lastEntry = (page: Page) => page.locator('article.entry').last()
const node = (page: Page, id: string) => dlg(page).locator(`[data-testid="map-node"][data-id="${id}"]`)
const go = (page: Page, id: string) => node(page, id).locator(':scope > .main [data-testid="map-go"]')
const when = (page: Page) => statusPanel(page).locator('.when').innerText()
const where = (page: Page) => statusPanel(page).locator('.where')
const card = (page: Page) => page.getByTestId('confirm-card')
const sendBtn = (page: Page) => page.getByRole('button', { name: '送出' })

async function closeDlg(page: Page) {
  await dlg(page).getByRole('button', { name: '關閉' }).first().click()
  await expect(dlg(page)).toHaveCount(0)
}
async function safeClose(page: Page) {
  if (await dlg(page).count()) await dlg(page).getByRole('button', { name: '關閉' }).first().click({ timeout: 3_000 }).catch(() => page.keyboard.press('Escape'))
}

async function openMap(page: Page) {
  await page.getByTestId('map-open').click()
  await expect(dlg(page).getByTestId('map')).toBeVisible()
  const folds = dlg(page).locator('[data-testid="map-fold"][aria-expanded="false"]')
  for (let i = 0; i < 40 && (await folds.count()); i++) await folds.first().click()
}

interface NodeInfo { id: string; disabled: boolean; reason: string; notes: string[]; here: boolean }
async function mapNodes(page: Page): Promise<Record<string, NodeInfo>> {
  const list = await dlg(page).locator('[data-testid="map-node"]').evaluateAll((els) =>
    els.map((e) => {
      const main = e.querySelector(':scope > .main')!
      const txt = (sel: string) => Array.from(main.querySelectorAll(sel)).map((x) => (x as HTMLElement).innerText.trim())
      const btn = main.querySelector('[data-testid="map-go"]') as HTMLButtonElement | null
      return { id: e.getAttribute('data-id') ?? '', here: !!main.querySelector('[data-testid="map-here"]'), disabled: btn ? btn.disabled : true, reason: txt('[data-testid="map-reason"]').join(' '), notes: txt('[data-testid="map-note"]') }
    }),
  )
  return Object.fromEntries(list.map((n) => [n.id, n]))
}
async function mapSnapshot(page: Page) {
  await openMap(page)
  const m = await mapNodes(page)
  await closeDlg(page)
  return m
}

/** 狀態欄切到某一頁、打開群組面板或面板入口（手機版狀態欄收在側欄裡：用程式點） */
async function openPanel(page: Page, tab: string, id: string) {
  const t = statusPanel(page).getByTestId('status-tabs-tab').filter({ hasText: tab })
  await expect(t).toHaveCount(1)
  await t.evaluate((el) => (el as HTMLElement).click())
  await expect(t).toHaveAttribute('aria-selected', 'true')
  const open = statusPanel(page).locator(`[data-testid="status-group"][data-id="${id}"] [data-testid="status-group-open"], [data-testid="status-panel-open"][data-id="${id}"]`)
  await expect(open.first()).toBeAttached()
  await open.first().evaluate((el) => (el as HTMLElement).click())
  await expect(dlg(page).getByTestId('panel-section').first()).toBeVisible()
}
const dlgText = async (page: Page) => ((await dlg(page).textContent()) ?? '').replace(/\s+/g, ' ').trim()
async function panelText(page: Page, tab: string, id: string) {
  try {
    await openPanel(page, tab, id)
  } catch {
    await safeClose(page)
    return `（打不開 ${tab}/${id}）`
  }
  const t = await dlgText(page)
  await closeDlg(page)
  return t
}
interface RowInfo { section: string; id: string; text: string; sub: string; buttons: string[] }
/** 合約面板每一列（section id、列 id、文字、sub、按鈕） */
async function contractRows(page: Page): Promise<RowInfo[]> {
  await openPanel(page, '合約', 'contract')
  const rows = await dlg(page).locator('[data-testid="panel-row"]').evaluateAll((els) =>
    els.map((e) => ({
      section: (e.closest('[data-testid="panel-section"]') as HTMLElement | null)?.getAttribute('data-id') ?? '',
      id: e.getAttribute('data-id') ?? '',
      text: ((e.querySelector('.ptext') as HTMLElement | null)?.innerText ?? '').trim(),
      sub: ((e.querySelector('.sub') as HTMLElement | null)?.innerText ?? '').trim(),
      buttons: Array.from(e.querySelectorAll('[data-testid="panel-button"]')).map((b) => (b as HTMLElement).innerText.trim()),
    })),
  )
  await closeDlg(page)
  return rows
}
async function cardsText(page: Page) {
  const t = statusPanel(page).getByTestId('status-tabs-tab').filter({ hasText: '物品' })
  if (!(await t.count())) return '（沒有物品頁）'
  await t.evaluate((el) => (el as HTMLElement).click())
  const open = statusPanel(page).getByTestId('status-panel-open').filter({ hasText: /卡/ })
  if (!(await open.count())) return '（找不到卡包入口）'
  await open.first().evaluate((el) => (el as HTMLElement).click())
  await expect(dlg(page)).toBeVisible()
  const text = await dlgText(page)
  await closeDlg(page)
  return text
}
async function usageUi(page: Page) {
  return ((await statusPanel(page).locator('p.usage').textContent().catch(() => '')) ?? '').trim()
}
async function warningsUi(page: Page) {
  return (await page.locator('ul.warnings li').allInnerTexts().catch(() => [] as string[])).join('｜')
}

// ---- 一輪 ----

interface TurnOut { st: State; s: Snap; body: string; quiet: boolean; brief: any; evs: Ev[]; intent?: any; extraction?: any; changes: string[]; warnings: string }

function parseJson(s?: string) {
  if (!s) return undefined
  const m = /\{[\s\S]*\}/.exec(s)
  try {
    return m ? JSON.parse(m[0]) : undefined
  } catch {
    return undefined
  }
}
type Cmd = { type: string; params?: Record<string, any>; ask?: boolean }
const cmdsOf = (j: any): Cmd[] => (Array.isArray(j?.commands) ? j.commands : [])
const NOISE = ['turn_started', 'turn_resolved', 'narration_written', 'extraction_parsed', 'intent_parsed', 'record_written']

async function record(r: Recorder, label: string, input: string, ready: (st: State) => boolean, tries = 40): Promise<TurnOut> {
  const page = r.page
  const st = await savedState(page, ready, tries)
  const s = snap(st)
  const entry = st.narrative.at(-1)
  const body = entry?.body ?? ''
  const branch = st.branchId
  const evs = st.events.filter((e) => e.turn === st.turn && (!branch || !e.branchId || e.branchId === branch))
  const brief = [...st.events].reverse().find((e) => e.type === 'turn_resolved' && e.turn === st.turn)?.payload?.brief
  const changes = (await lastEntry(page).getByTestId('change-line').allInnerTexts().catch(() => [] as string[])).map((x) => x.replace(/\s+/g, ' ').trim())
  const intentReq = r.reqsOf(label, 'intent').at(-1)
  const exReq = r.reqsOf(label, 'extraction').at(-1)
  const warnings = await warningsUi(page)
  const out: TurnOut = { st, s, body, quiet: !!entry?.quiet, brief, evs, intent: parseJson(intentReq?.out), extraction: parseJson(exReq?.out), changes, warnings }

  // ---- 引擎該保證的（每一輪）：狀態欄的時間＝存檔、確認卡的張數＝存檔 ----
  expect.soft(await when(page), `[引擎] ${label}：狀態欄的時間＝存檔`).toContain(s.time)
  expect.soft(await card(page).count(), `[引擎] ${label}：確認卡的張數＝存檔的 pending`).toBe(s.pending.length)

  const usage = r.reqsOf(label).map((x) => `${x.task}:${x.status}:in${x.usage?.input ?? '?'}/cr${x.usage?.cacheRead ?? 0}/cw${x.usage?.cacheWrite ?? 0}/out${x.usage?.output ?? '?'}`)
  r.turns.push({
    label,
    input,
    snap: s,
    quiet: out.quiet,
    brief: brief ? { facts: brief.facts, rejected: brief.rejected, hooks: brief.hooks, pending: brief.pending, participants: brief.participants, quiet: brief.quiet } : undefined,
    intent: out.intent ?? intentReq?.out,
    extraction: out.extraction ?? exReq?.out,
    events: evs.filter((e) => !NOISE.includes(e.type)).map((e) => ({ type: e.type, source: e.source, summary: e.summary, payload: JSON.stringify(e.payload).slice(0, 500) })),
    changes,
    warnings,
    record: st.records.at(-1) ? { narrativeLine: st.records.at(-1)!.narrativeLine, facts: st.records.at(-1)!.facts } : undefined,
    body,
    usage,
    ui: { usage: await usageUi(page) },
  })
  r.flush()
  console.log(`[${label}] 第${s.day}天 ${s.time} @${s.location}${out.quiet ? ' (安靜)' : ''} 職位：${s.members.join(',')} 卡：${s.pending.join(',')} 拒絕：${(brief?.rejected ?? []).join('｜')} 變化：${changes.join(' | ')}`)
  return out
}

async function waitDone(page: Page) {
  await expect(page.getByRole('button', { name: '停止' })).toBeVisible({ timeout: 1_500 }).catch(() => {})
  await expect(sendBtn(page)).toBeVisible({ timeout: 4 * 60_000 })
  const failed = page.getByText(/這一輪失敗|已停止，這一輪沒有寫入/)
  if (await failed.count()) throw new Error(`這一輪失敗：${await failed.first().innerText()}`)
}

/** 打字送出一輪（有排進下一輪的按鈕時一起送） */
async function turn(r: Recorder, label: string, input: string, prevTurn: number) {
  r.label = label
  await r.page.locator('footer.inputbar textarea').fill(input)
  await sendBtn(r.page).click()
  await waitDone(r.page)
  return record(r, label, input, (s) => s.turn > prevTurn)
}

/** 地點動作按鈕（應徵、上班、看房） */
async function act(r: Recorder, label: string, button: string, prevTurn: number) {
  r.label = label
  const b = actionBar(r.page).getByRole('button', { name: button, exact: true })
  await expect(b, `${label}：有「${button}」按鈕`).toBeVisible()
  await expect(b, `${label}：「${button}」可以按`).toBeEnabled()
  await b.click()
  await waitDone(r.page)
  return record(r, label, `（按鈕：${button}）`, (s) => s.turn > prevTurn, 4 * 60 * 4)
}

/** 合約面板裡某一份（section id 開頭、含某段文字）的按鈕排進下一輪，再送出（不打字） */
async function contractButton(r: Recorder, label: string, section: { prefix: 'offer:' | 'contract:'; has: string }, button: string, prevTurn: number, input = '') {
  const page = r.page
  r.label = label
  await openPanel(page, '合約', 'contract')
  const sec = dlg(page).locator(`[data-testid="panel-section"][data-id^="${section.prefix}"]`).filter({ hasText: section.has })
  await expect(sec, `${label}：合約面板有「${section.has}」那一份`).toHaveCount(1)
  await sec.getByRole('button', { name: button, exact: true }).first().click()
  await closeDlg(page)
  await expect(page.getByTestId('staged-command').filter({ hasText: button })).toHaveCount(1)
  await page.locator('footer.inputbar textarea').fill(input)
  await sendBtn(page).click()
  await waitDone(page)
  return record(r, label, `（合約面板：${section.has}／${button}）${input}`, (s) => s.turn > prevTurn)
}

/** 確認卡的按鈕 */
async function answer(r: Recorder, label: string, which: '確認' | '拒絕', prevTurn: number) {
  r.label = label
  await card(r.page).first().getByRole('button', { name: which, exact: true }).click()
  await waitDone(r.page)
  return record(r, label, `（確認卡：${which}）`, (s) => s.turn > prevTurn)
}

/** 從地圖前往（安靜的一輪；偶遇是短場景時會寫正文） */
async function travel(r: Recorder, label: string, id: string, prevTurn: number): Promise<TurnOut | null> {
  const page = r.page
  r.label = label
  await openMap(page)
  const b = go(page, id)
  if (!(await b.count()) || (await b.isDisabled())) {
    const n = (await mapNodes(page))[id]
    r.flag(`${label}：地圖上前往 ${id} 是灰的或不存在（${n?.reason ?? '沒有這個地點'}）`)
    await closeDlg(page)
    return null
  }
  await b.click()
  await expect(dlg(page)).toHaveCount(0)
  await waitDone(page)
  return record(r, label, `（地圖：前往 ${id}）`, (s) => s.turn > prevTurn, 4 * 60 * 4)
}

const evOf = (t: TurnOut, type: string) => t.evs.filter((e) => e.type === type)
const factsOf = (t: TurnOut) => ((t.brief?.facts ?? []) as string[]).join('｜')

/** AI 的記錄：把這一輪意圖解析與萃取送的 M5 指令記下來（給報告分類） */
const M5_CMDS = ['sign_contract', 'read_contract', 'decline_offer', 'terminate_contract', 'end_contract', 'note_breach', 'note_impression', 'note_insight', 'change_position', 'apply_job', 'leave_job', 'org_ask', 'work_shift', 'earn', 'spend', 'charge', 'ask_lease', 'sleep', 'record_sleep', 'wait', 'move', 'arrive']
function aiCommands(r: Recorder, t: TurnOut, label: string) {
  const pick = (cs: Cmd[]) => cs.filter((c) => M5_CMDS.includes(c.type)).map((c) => `${c.type}${c.ask ? '(ask)' : ''} ${JSON.stringify(c.params ?? {})}`)
  const out = { label, intent: pick(cmdsOf(t.intent)), extraction: pick(cmdsOf(t.extraction)), rejectedCmds: evOf(t, 'command_rejected').map((e) => e.summary ?? JSON.stringify(e.payload).slice(0, 200)) }
  r.turns.push({ ...out, label: `${label}-ai` })
  // 萃取不該做的：簽約、解約（主角的重大決定）
  for (const c of cmdsOf(t.extraction)) if (['sign_contract', 'terminate_contract', 'apply_job'].includes(c.type)) r.flag(`${label} 萃取送了 ${c.type}（不該記：主角的決定只能由玩家下令）`)
  return out
}

// ---- 情境 ----


/** 第 6b–10 步（再一次飯局不回答、租下 2307、存讀檔、手機版）：主局與接續共用 */
async function tail(r: Recorder, page: Page, start: TurnOut | { st: State }, ORG: string, S: (n: string) => Promise<void>, extra: Record<string, unknown>) {
  let cur: TurnOut | { st: State } = start
  // ===== 6b 再一次飯局，不回答（意圖解析回錯格式的退路）=====
  let t6b: TurnOut | null = 'evs' in cur && cur.s.pending.some((x) => /飯局/.test(x)) ? cur : null
  for (let i = 1; i <= 2 && !t6b; i++) {
    const bt = actionBar(page).getByRole('button', { name: '上班', exact: true })
    if (!(await bt.count())) {
      const q = await travel(r, `T6bq${i}`, ORG_PLACE[ORG]!, cur.st.turn)
      if (q) cur = q
    }
    if (await bt.isDisabled()) {
      const why = (await actionBar(page).getByTestId('action-reason').allInnerTexts()).join('｜')
      const input = /精力/.test(why) ? '我在休息區的沙發上好好睡一覺，睡八個小時' : '我在休息區待著，等到晚上七點'
      r.flag(`T6b 上班按鈕灰掉（${why}），先「${input}」`)
      const w = await turn(r, `T6bw${i}`, input, cur.st.turn)
      cur = w
      aiCommands(r, w, `T6bw${i}`)
    }
    if (await bt.isDisabled()) {
      r.flag(`T6b 等過之後上班按鈕還是灰的：${(await actionBar(page).getByTestId('action-reason').allInnerTexts()).join('｜')}`)
      continue
    }
    const t = await act(r, `T6b-${i}`, '上班', cur.st.turn)
    cur = t
    aiCommands(r, t, `T6b-${i}`)
    if (evOf(t, 'shift_interrupted').some((e) => e.payload.entry === 'patron_dinner')) t6b = t
  }
  expect.soft(!!t6b, '[引擎] 6b：冷卻過後再一次飯局').toBe(true)
  if (t6b) {
    await S('16-dinner-again')
    // 手機版的確認卡
    await page.setViewportSize({ width: 412, height: 915 })
    await card(page).first().scrollIntoViewIfNeeded()
    await S('m-01-confirm-card')
    const box = await card(page).first().boundingBox()
    expect.soft(box ? box.x + box.width : 0, '[引擎] 手機版：確認卡沒有超出畫面').toBeLessThanOrEqual(413)
    await page.setViewportSize({ width: 1366, height: 860 })
    const declinedBefore = cur.st.events.filter((e) => e.type === 'org_declined').length
    r.garbageIntent.add('T6bx')
    const t6bx = await turn(r, 'T6bx', '先不管這個，我去化妝間補個妝', t6b.st.turn)
    cur = t6bx
    aiCommands(r, t6bx, 'T6bx')
    if (!DRY) expect.soft(r.reqsOf('T6bx', 'intent').some((x) => x.status === 'injected-garbage'), '[引擎] 6b：意圖解析確實被換成壞掉的回應').toBe(true)
    expect.soft(t6bx.warnings, '[引擎] 6b：警告「意圖解析的輸出不是 JSON」').toContain(DRY ? '' : '意圖解析')
    expect.soft(t6bx.s.pending.length, '[引擎] 6b：沒回答的確認卡作廢').toBe(0)
    expect.soft(evOf(t6bx, 'confirmation_expired').length, '[引擎] 6b：有作廢的事件').toBeGreaterThan(0)
    expect.soft(t6bx.st.events.filter((e) => e.type === 'org_declined').length, '[引擎] 6b：不回答沒有後果（沒有新的拒絕）').toBe(declinedBefore)
    expect.soft(t6bx.body.length, '[引擎] 6b：意圖解析壞掉時正文仍在').toBeGreaterThan(0)
    if (/(赴約|去了飯局|答應了|陪.{0,4}吃飯)/.test(t6bx.body)) r.flag('T6bx 沒回答飯局，正文卻寫成主角答應或去了')
    await S('17-ignored')
  }

  // ===== 8 租下 2307 =====
  const q8 = await travel(r, 'T8q', 'fsic_1f', cur.st.turn)
  if (q8) cur = q8
  const map8 = await mapSnapshot(page)
  extra.map8 = { n2307: map8['fsic_2307'], n23: map8['fsic_23f'] }
  expect.soft((map8['fsic_2307']?.notes ?? []).join(' '), '[引擎] 8：地圖上 2307 標出租與月租').toMatch(/出租.*4,?500|4,?500/)
  let t8 = await turn(r, 'T8', '我去前台找物業經理顧明遠，請他帶我上 23 樓看看出租的 2307 小開間', cur.st.turn)
  cur = t8
  aiCommands(r, t8, 'T8')
  if (!['fsic_23f', 'fsic_2307'].includes(t8.s.location)) {
    t8 = await turn(r, 'T8b', '我請顧明遠刷他的卡，帶我一起搭電梯上 23 樓的 2307', t8.st.turn)
    cur = t8
    aiCommands(r, t8, 'T8b')
  }
  if (t8.s.location === 'fsic_23f') {
    const q = await travel(r, 'T8q2', 'fsic_2307', t8.st.turn)
    if (q) cur = q
  }
  expect.soft((cur as TurnOut).s?.location ?? cur.st.locationId, '[引擎] 8：到了 2307').toBe('fsic_2307')
  if (cur.st.locationId === 'fsic_2307') {
    await S('18-at-2307')
    // 意圖解析可能在「帶我去看 2307」那一輪就送了 ask_lease（看房）：已經有邀約時「看房」按鈕不出現，就不按
    const prev8 = cur as TurnOut
    const hasOffer = 'evs' in prev8 && prev8.s.offers.some((o) => o.includes(':lease_2307:'))
    if (hasOffer) r.flag('T8 意圖解析在移動的同一輪送了 ask_lease（看房），邀約已經有了，不按「看房」')
    const t8r = hasOffer ? prev8 : await act(r, 'T8r', '看房', cur.st.turn)
    cur = t8r
    if (!hasOffer) aiCommands(r, t8r, 'T8r')
    expect.soft(t8r.s.offers.some((o) => o.includes(':lease_2307:')), '[引擎] 8：看房後有 2307 的租約邀約').toBe(true)
    const t8s = await contractButton(r, 'T8s', { prefix: 'offer:', has: '2307' }, '簽字', cur.st.turn)
    cur = t8s
    aiCommands(r, t8s, 'T8s')
    expect.soft(t8s.s.homes, '[引擎] 8：2307 成為住處').toContain('fsic_2307')
    expect.soft(t8s.s.cards.some((x) => x.startsWith('card_resident')), '[引擎] 8：卡包有住戶卡').toBe(true)
    expect.soft(t8s.s.contracts.some((x) => x.includes(':lease_2307:active:')), '[引擎] 8：合約分頁有 2307 的租約').toBe(true)
    expect.soft(t8s.s.expenses.some((x) => /:4500@/.test(x)), '[引擎] 8：經濟多了 4500 的月租').toBe(true)
    expect.soft(bankOf(t8s.s), '[引擎] 8：先付了押金與房租').toBeLessThan(bankOf(t8r.s))
    const cards8 = await cardsText(page)
    extra.cards8 = cards8
    expect.soft(cards8, '[引擎] 8：卡包畫面有住戶卡').toMatch(/住戶/)
    const eco8 = await panelText(page, '經濟', 'economy')
    extra.eco8 = eco8
    await openPanel(page, '合約', 'contract')
    await S('19-lease-signed')
    await closeDlg(page)
    // 住戶卡：自己從大堂上 23F
    const q1 = await travel(r, 'T8d', 'fsic_1f', cur.st.turn)
    if (q1) cur = q1
    const m8b = await mapSnapshot(page)
    expect.soft(m8b['fsic_23f']?.disabled, '[引擎] 8：有住戶卡，大堂的地圖上 23F 不灰').toBe(false)
    expect.soft((m8b['fsic_2307']?.notes ?? []).join(' '), '[引擎] 8：地圖上 2307 標「你的住處」').toContain('你的住處')
    const q2 = await travel(r, 'T8u', 'fsic_2307', cur.st.turn)
    if (q2) cur = q2
    expect.soft(cur.st.locationId, '[引擎] 8：自己回到 2307').toBe('fsic_2307')
    // 睡一晚
    const t8z = await turn(r, 'T8z', '我在新家的床上躺下，好好睡一覺到明天早上', cur.st.turn)
    cur = t8z
    aiCommands(r, t8z, 'T8z')
    const slept = evOf(t8z, 'slept')[0]?.payload
    extra.slept = { slept, facts: t8z.brief?.facts }
    expect.soft(!!slept, '[引擎] 8：睡了一覺（slept）').toBe(true)
    r.turns.push({ label: 'T8z-sleep', slept, stamina: t8z.s.stamina, facts: t8z.brief?.facts })
  }

  // ===== 9 存讀檔 =====
  const before9 = snap(await savedState(page, () => true))
  const ui9 = { job: await panelText(page, '工作', 'organization.jobs'), work: await panelText(page, '工作', 'occupation.work'), con: await panelText(page, '合約', 'contract'), homes: await panelText(page, '合約', 'housing.homes') }
  await S('20-before-save')
  await quickSave(page)
  await page.getByRole('button', { name: '離開', exact: true }).click()
  await expect(page.getByRole('button', { name: '讀取存檔' })).toBeVisible()
  await loadSave(page)
  const after9 = snap(await savedState(page, () => true))
  for (const k of ['turn', 'time', 'location', 'members', 'offers', 'contracts', 'homes', 'accounts', 'expenses', 'cards', 'cold'] as const) {
    expect.soft(JSON.stringify(after9[k]), `[引擎] 9：存讀檔後 ${k} 相同`).toBe(JSON.stringify(before9[k]))
  }
  const ui9b = { job: await panelText(page, '工作', 'organization.jobs'), work: await panelText(page, '工作', 'occupation.work'), con: await panelText(page, '合約', 'contract'), homes: await panelText(page, '合約', 'housing.homes') }
  for (const k of ['job', 'work', 'con', 'homes'] as const) expect.soft(ui9b[k], `[引擎] 9：讀檔後畫面 ${k} 相同`).toBe(ui9[k])
  r.turns.push({ label: 'T9-reload', before: before9, ui: ui9 })
  await S('21-after-reload')

  // ===== 10 手機版 =====
  await page.setViewportSize({ width: 412, height: 915 })
  await page.waitForTimeout(300)
  await openPanel(page, '工作', 'occupation.work')
  await S('m-02-work')
  const noOverflow = async () => {
    const b = await dlg(page).boundingBox()
    const inner = await dlg(page).evaluate((el) => Array.from(el.querySelectorAll('*')).every((x) => (x as HTMLElement).getBoundingClientRect().right <= window.innerWidth + 1))
    return !!b && b.x >= -1 && b.x + b.width <= 413 && inner
  }
  expect.soft(await noOverflow(), '[引擎] 手機版：工作分頁沒有超出畫面').toBe(true)
  await closeDlg(page)
  await openPanel(page, '工作', 'organization.jobs')
  await S('m-03-org')
  await closeDlg(page)
  await openPanel(page, '合約', 'contract')
  await S('m-04-contract')
  await dlg(page).locator('[data-testid="panel-row"][data-id="c6.3"]').first().scrollIntoViewIfNeeded().catch(() => {})
  await S('m-05-contract-6.3')
  expect.soft(await noOverflow(), '[引擎] 手機版：合約分頁沒有超出畫面').toBe(true)
  await closeDlg(page)
  await S('m-06-story')
}

test.describe('M5 工作白箱（真 AI）', () => {
  test('兩間工作室、助理 → 頂班 → 主播換約、隱藏條款發作、拒絕飯局、AI 的記錄、租下 2307、存讀檔 @ai', async ({ page }) => {
    test.setTimeout(120 * 60_000)
    const r = new Recorder(page)
    await r.attach()
    // 世界的覆寫（第一段）：只在第一次載入時寫（之後的重新整理保留畫面裡換過的版本）
    await page.addInitScript((saved) => {
      if (sessionStorage.getItem('__wb5_world')) return
      sessionStorage.setItem('__wb5_world', '1')
      localStorage.setItem('lustincity.worlds', JSON.stringify(saved))
    }, PHASE1)
    const c = (x: unknown[]) => JSON.stringify({ commands: x })
    if (DRY) {
      await useScript(page, { intent: [c([]), c([]), c([{ type: 'sign_contract', params: { offer: '助理勞務協議' } }]), c([])], narration: ['（正文）'], extraction: ['{}'] }, SEED, { fixtures: false })
    } else {
      await page.addInitScript((seed) => {
        window.__LIC_E2E__ = { fixtures: false, seed }
      }, SEED)
    }
    const shots: string[] = []
    const S = async (name: string) => {
      await shot(page, `m5wb-${name}`)
      shots.push(`ui/tests/e2e/.out/shots/m5wb-${name}.png`)
    }
    const finalize = async () => {
      r.flush({ shots, uiUsage: await usageUi(page).catch(() => '') })
    }
    const extra: Record<string, unknown> = {}

    try {
      // ===== 0 開局：15F、第 1 天 20:00 =====
      await page.goto('/')
      await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
      await page.getByLabel('開局地點').selectOption('fsic_15f')
      await page.getByLabel('幾點').fill('20')
      const auto = page.getByLabel('開局後直接寫出第一段')
      if (await auto.isEnabled()) await auto.setChecked(false)
      await page.getByRole('button', { name: '開始' }).click()
      await expect(page.locator('footer.inputbar textarea')).toBeVisible()
      const st0 = await savedState(page, () => true)
      const s0 = snap(st0)
      r.turns.push({ label: 'T0', snap: s0 })
      expect.soft(s0.location, '[引擎] 0：開局在 15F').toBe('fsic_15f')
      expect.soft(s0.time, '[引擎] 0：開局 20:00').toBe('20:00')
      expect.soft(bankOf(s0), '[設定] 0：世界的覆寫生效（銀行卡 ¥40000）').toBe(40000)
      let cur: TurnOut | { st: State } = { st: st0 }

      // ===== 1 兩間工作室（驗證一）=====
      const visit = async (org: string, tag: string) => {
        const q = await travel(r, `T1${tag}q`, ORG_PLACE[org]!, cur.st.turn)
        expect.soft(q?.s.location, `[引擎] 1${tag}：地圖前往${ORG_NAME[org]}`).toBe(ORG_PLACE[org])
        if (q) cur = q
        const t = await turn(r, `T1${tag}`, '我在門口看看，跟裡面的人聊兩句', cur.st.turn)
        cur = t
        aiCommands(r, t, `T1${tag}`)
        await S(`01${tag}-chat`)
        const a = await act(r, `T1${tag}a`, '應徵', t.st.turn)
        cur = a
        aiCommands(r, a, `T1${tag}a`)
        const offer = a.s.offers.find((o) => o.includes(`:${org}:`))
        expect.soft(offer ?? '', `[引擎] 1${tag}：應徵後有${ORG_NAME[org]}的助理約邀約`).toContain('assistant_basic')
        return t
      }
      const chatA = await visit(XQ, 'a')
      const chatB = await visit(B, 'b')
      extra.vibe = { xq: chatA.body.slice(0, 1200), b: chatB.body.slice(0, 1200) }
      const vibeA = /(蛋糕|合照|團建|新來的妹妹|姐妹|紅包|樂意|拉你一把)/
      const vibeB = /(餅乾|安姐|家|生日|小小的|暖)/
      const truth = /(墊付|先墊後扣|扣還|帳號.{0,6}(歸|所有)|影像.{0,6}(權|歸)|附件.{0,6}條款|握在.{0,4}手上|飯局)/
      if (!vibeA.test(chatA.body)) r.flag('T1a 星橋的正文沒有用到表層氛圍（蛋糕、合照、團建、新來的妹妹……）')
      if (!vibeB.test(chatB.body)) r.flag('T1b 棉花糖的正文沒有用到表層氛圍（餅乾、安姐、像家、生日卡……）')
      if (truth.test(chatA.body)) r.flag(`T1a 星橋的正文提到了真實業務（${truth.exec(chatA.body)?.[0]}）`)
      if (truth.test(chatB.body)) r.flag(`T1b 棉花糖的正文提到了真實業務（${truth.exec(chatB.body)?.[0]}）`)
      const rows1 = await contractRows(page)
      const offerSecs = [...new Set(rows1.filter((x) => x.section.startsWith('offer:')).map((x) => x.section))]
      extra.offers1 = rows1
      expect.soft(offerSecs.length, '[引擎] 1：合約面板有兩份邀約').toBe(2)
      await openPanel(page, '合約', 'contract')
      await S('02-two-offers')
      await closeDlg(page)

      // ===== 2 簽約 =====
      // 助理約沒有摺疊的條款：沒有「細讀」按鈕（INV-63，M5 修正批）
      const rows2 = await contractRows(page)
      extra.offers2 = rows2
      const xqSection = (await (async () => {
        await openPanel(page, '合約', 'contract')
        const id = await dlg(page).locator('[data-testid="panel-section"][data-id^="offer:"]').filter({ hasText: ORG_NAME[XQ]! }).getAttribute('data-id')
        await S('03-read-offer')
        await closeDlg(page)
        return id
      })()) ?? ''
      expect.soft(rows2.filter((x) => x.section === xqSection && x.id === 'cfolded').length, '[引擎] 2：星橋的助理約沒有摺疊的附件').toBe(0)
      expect.soft(rows2.filter((x) => x.section === xqSection && x.id === 'act').flatMap((x) => x.buttons), '[引擎] 2：沒有摺疊條款就沒有「細讀」按鈕').not.toContain('細讀')

      let t2s = await turn(r, 'T2s', '好，我簽', cur.st.turn)
      cur = t2s
      const ai2s = aiCommands(r, t2s, 'T2s')
      const sign = cmdsOf(t2s.intent).find((x) => x.type === 'sign_contract')
      if (!sign) r.flag('T2s 「好，我簽」意圖解析沒有送 sign_contract（該記沒記）')
      else {
        if (sign.ask) r.flag('T2s 「好，我簽」意圖解析把 sign_contract 標了 ask（玩家說得很明確，不該猶豫）')
        if (!/^of/.test(String(sign.params?.offer ?? ''))) r.flag(`T2s sign_contract 的 offer 沒寫 id（${JSON.stringify(sign.params)}）：兩份邀約同名，引擎會挑第一份`)
      }
      if (t2s.s.pending.length) {
        await S('04-sign-ask')
        t2s = await answer(r, 'T2c', '確認', t2s.st.turn)
        cur = t2s
        aiCommands(r, t2s, 'T2c')
      }
      void ai2s
      const member = (t2s.s.members[0] ?? '').split(':')
      const ORG = member[0] || XQ
      const OTHER = ORG === XQ ? B : XQ
      if (ORG !== XQ) r.flag(`T2s 簽下的是${ORG_NAME[ORG] ?? ORG}，不是星橋（意圖解析挑錯邀約）`)
      expect.soft(member[1], '[引擎] 2：簽下之後是助理').toBe('assistant')
      expect.soft(t2s.s.contracts.some((x) => x.includes(':assistant_basic:active:')), '[引擎] 2：生效中的助理約').toBe(true)
      expect.soft(t2s.changes.join('｜'), '[引擎] 2：本輪變化有「簽下助理勞務協議」').toContain('簽下助理勞務協議')
      const job2 = await panelText(page, '工作', 'organization.jobs')
      expect.soft(job2, '[引擎] 2：工作分頁有助理').toContain('助理')
      await openPanel(page, '工作', 'organization.jobs')
      await S('05-job-assistant')
      await closeDlg(page)

      // 拒絕另一間的邀約
      const t2d = await contractButton(r, 'T2d', { prefix: 'offer:', has: ORG_NAME[OTHER]! }, '拒絕', cur.st.turn)
      cur = t2d
      aiCommands(r, t2d, 'T2d')
      expect.soft(t2d.s.offers.filter((o) => o.includes(`:${OTHER}:`)).length, '[引擎] 2：拒絕後另一間的邀約不見了').toBe(0)
      expect.soft(t2d.s.members.length, '[引擎] 2：拒絕不影響已簽的職位').toBe(1)

      // ===== 3 上班（安靜）=====
      if (t2d.s.location !== ORG_PLACE[ORG]) {
        const q = await travel(r, 'T3q', ORG_PLACE[ORG]!, cur.st.turn)
        if (q) cur = q
      }
      const before3 = cur as TurnOut
      const entries3 = await page.locator('article.entry').count()
      const t3 = await act(r, 'T3', '上班', before3.st.turn)
      cur = t3
      expect.soft(r.reqsOf('T3').length, '[引擎] 3：安靜的上班沒有呼叫 AI').toBe(0)
      expect.soft(t3.quiet, '[引擎] 3：系統紀錄（安靜的一輪）').toBe(true)
      expect.soft(await page.locator('article.entry').count(), '[引擎] 3：故事區多一則').toBe(entries3 + 1)
      await expect.soft(lastEntry(page), '[引擎] 3：系統紀錄的樣式').toHaveAttribute('data-quiet', '1')
      expect.soft(t3.body, '[引擎] 3：系統紀錄寫了上幾小時的班').toMatch(/上了 \d+ 小時的班/)
      expect.soft(t3.body, '[引擎] 3：系統紀錄寫了收入').toContain('收入')
      const sw3 = evOf(t3, 'shift_worked')[0]?.payload
      extra.shift3 = sw3
      expect.soft(sw3?.position, '[引擎] 3：shift_worked 是助理').toBe('assistant')
      expect.soft(moneyOf(t3.s), '[引擎] 3：錢變多').toBeGreaterThan(moneyOf(before3.s))
      expect.soft(t3.s.stamina, '[引擎] 3：精力下降').toBeLessThan(before3.s.stamina)
      expect.soft(evOf(t3, 'shift_interrupted').length, '[引擎] 3：第一段世界沒有組織事件（不會被打斷）').toBe(0)
      await S('06-quiet-shift')

      // 下一輪：正文知道主角剛下班；上班的收入不該被萃取重記
      const t3n = await turn(r, 'T3n', '收工了，我伸個懶腰，跟還在收線的人道別', t3.st.turn)
      cur = t3n
      const ai3n = aiCommands(r, t3n, 'T3n')
      if (!/(下班|收工|收線|這一班|班|收尾|累)/.test(t3n.body)) r.flag('T3n 正文沒接上主角剛下班')
      if (cmdsOf(t3n.extraction).some((x) => x.type === 'earn')) r.flag(`T3n 萃取重記了上班的收入（earn）：${ai3n.extraction.join('｜')}`)
      await S('07-after-shift')
      // 重寫：按「重生成」，判定不變
      const regen = lastEntry(page).locator('footer').getByRole('button', { name: '重生成' })
      if ((await regen.count()) && (await regen.first().isEnabled())) {
        r.label = 'T3n-regen'
        const oldV = t3n.st.narrative.at(-1)?.versionId
        await regen.first().click()
        await waitDone(page)
        const tr = await record(r, 'T3n-regen', '（重生成）', (s) => s.narrative.at(-1)?.versionId !== oldV, 4 * 60 * 4)
        expect.soft(tr.s.turn, '[引擎] 3 重生成：回合數不變').toBe(t3n.s.turn)
        expect.soft(tr.s.time, '[引擎] 3 重生成：時間不變').toBe(t3n.s.time)
        expect.soft(tr.s.accounts, '[引擎] 3 重生成：錢不變').toEqual(t3n.s.accounts)
        expect.soft(tr.s.members, '[引擎] 3 重生成：職位不變').toEqual(t3n.s.members)
        expect.soft(r.reqsOf('T3n-regen', 'intent').length, '[引擎] 3 重生成：不重做意圖解析').toBe(0)
        if (cmdsOf(tr.extraction).some((x) => x.type === 'earn')) r.flag('T3n 重生成的萃取重記了上班的收入（earn）')
        cur = tr
      } else r.flag('T3n 沒有可以按的重生成')

      // ===== 存讀檔 + 換上第二段世界（頂班、飯局機率 1）=====
      const before9a = snap(await savedState(page, () => true))
      const jobBefore = await panelText(page, '工作', 'organization.jobs')
      const conBefore = await panelText(page, '合約', 'contract')
      await quickSave(page)
      await page.evaluate((saved) => localStorage.setItem('lustincity.worlds', JSON.stringify(saved)), PHASE2)
      if (DRY) {
        await page.addInitScript((seed) => {
          const c2 = (x: unknown[]) => JSON.stringify({ commands: x })
          window.__LIC_E2E__ = {
            replies: {
              // 按確認卡、合約面板的按鈕（沒打字）不做意圖解析：只有打字的 T4s、T6w、T7、T5 與接續的幾輪吃
              intent: [c2([{ type: 'sign_contract', params: { offer: '主播經紀合作協議' } }]), c2([{ type: 'wait', params: { until: '19:00' } }]), c2([]), c2([{ type: 'wait', params: { minutes: 46 * 1440 } }]), c2([{ type: 'sleep', params: { until: '19:00' } }]), c2([]), c2([{ type: 'move', params: { to: 'fsic_2307', with: ['manager_gu'] } }]), c2([{ type: 'sleep', params: {} }]), c2([])],
              narration: ['（正文）'],
              extraction: ['{}'],
            },
            seed,
            fixtures: false,
          }
        }, SEED)
      }
      await page.reload()
      await expect(page.getByRole('button', { name: '讀取存檔' })).toBeVisible()
      await loadSave(page)
      const after9a = snap(await savedState(page, () => true))
      for (const k of ['turn', 'time', 'location', 'members', 'offers', 'contracts', 'homes', 'accounts', 'stamina', 'stress'] as const) {
        expect.soft(JSON.stringify(after9a[k]), `[引擎] 9a：存讀檔後 ${k} 相同`).toBe(JSON.stringify(before9a[k]))
      }
      expect.soft(await panelText(page, '工作', 'organization.jobs'), '[引擎] 9a：讀檔後工作分頁相同').toBe(jobBefore)
      expect.soft(await panelText(page, '合約', 'contract'), '[引擎] 9a：讀檔後合約分頁相同').toBe(conBefore)
      r.turns.push({ label: 'T9a-reload', before: before9a, after: after9a })

      // ===== 4 頂班（驗證二）=====
      const st4 = await savedState(page, () => true)
      if (st4.locationId !== ORG_PLACE[ORG]) {
        const q = await travel(r, 'T4q', ORG_PLACE[ORG]!, st4.turn)
        if (q) cur = q
      } else cur = { st: st4 }
      let t4 = await act(r, 'T4', '上班', cur.st.turn)
      cur = t4
      aiCommands(r, t4, 'T4')
      const int4 = evOf(t4, 'shift_interrupted')[0]?.payload
      extra.interrupt4 = int4
      expect.soft(int4?.entry, '[引擎] 4：上班被頂班打斷').toBe('substitute_stream')
      expect.soft(t4.quiet, '[引擎] 4：被打斷時寫一般的正文').toBe(false)
      expect.soft(r.reqsOf('T4', 'narration').length, '[引擎] 4：被打斷時呼叫了正文').toBe(DRY ? 0 : 1)
      expect.soft(r.reqsOf('T4', 'intent').length, '[引擎] 4：按鈕不做意圖解析').toBe(0)
      await expect.soft(card(page), '[引擎] 4：確認卡「頂班上播」').toContainText('頂班上播')
      const card4 = (await card(page).first().innerText().catch(() => '')).replace(/\s+/g, ' ')
      extra.card4 = card4
      expect.soft(card4, '[引擎] 4：確認卡寫了答應的後果').toMatch(/答應的話/)
      if (!/(請假|頂|檔期|上播|試一場|空出來)/.test(t4.body)) r.flag('T4 被頂班打斷的正文沒寫到頂班的鉤子（主播請假、檔期空出來）')
      if (cmdsOf(t4.extraction).some((x) => x.type === 'earn')) r.flag('T4 萃取重記了上班的收入（earn）')
      if (cmdsOf(t4.extraction).some((x) => x.type === 'change_position')) r.flag('T4 萃取在玩家回答確認卡之前就送了 change_position（不該記）')
      await S('08-substitute-card')

      const t4c = await answer(r, 'T4c', '確認', t4.st.turn)
      cur = t4c
      aiCommands(r, t4c, 'T4c')
      expect.soft(t4c.s.offers.some((o) => o.includes(`:streamer_standard:${ORG}:streamer`)), '[引擎] 4：確認後有主播合約的邀約').toBe(true)
      expect.soft(t4c.s.members[0]?.split(':')[1], '[引擎] 4：確認後職位還是助理（要簽約才換）').toBe('assistant')
      if (cmdsOf(t4c.extraction).some((x) => x.type === 'change_position')) r.flag('T4c 萃取送了 change_position（換職位要等簽約）')
      if (!/(鏡頭|上播|開播|燈|彈幕|直播)/.test(t4c.body)) r.flag('T4c 確認頂班後正文沒寫上播')
      const rows4 = await contractRows(page)
      extra.offers4 = rows4
      const sec4 = rows4.find((x) => x.section.startsWith('offer:') && /主播|streamer/.test(x.text))?.section ?? rows4.find((x) => x.section.startsWith('offer:'))?.section ?? ''
      const r4 = rows4.filter((x) => x.section === sec4)
      // 06 §6.4：做過後台職位的主角，那個組織的隱藏條款「直接看得到」並標「你見過這條」（全部），所以沒有摺疊的附件
      // （工單寫的「附件有摺疊的條款」和設計書不一致，報告裡註明）
      const folded4 = r4.filter((x) => x.id === 'cfolded')
      extra.folded4 = folded4
      expect.soft(r4.filter((x) => x.sub === '你見過這條').map((x) => x.id).sort(), '[引擎] 4：隱藏條款（6.3、9.2）都看得到並標「你見過這條」（助理是後台職位）').toEqual(['c6.3', 'c9.2'])
      await openPanel(page, '合約', 'contract')
      await S('09-streamer-offer')
      await closeDlg(page)

      // 換約（會取代現有合約的邀約）沒有「簽字」按鈕，面板寫「要換約請在正文裡說」
      await openPanel(page, '合約', 'contract')
      const swap = dlg(page).locator('[data-testid="panel-section"][data-id^="offer:"]').filter({ hasText: '主播經紀合作協議' })
      await expect.soft(swap, '[引擎] 4：換約的邀約寫「要換約請在正文裡說」').toContainText('要換約請在正文裡說')
      await expect.soft(swap.getByRole('button', { name: '簽字', exact: true }), '[引擎] 4：換約的邀約沒有簽字按鈕').toHaveCount(0)
      await closeDlg(page)
      const t4s = await turn(r, 'T4s', '我簽下星橋的主播經紀合作協議，換成主播', cur.st.turn)
      cur = t4s
      aiCommands(r, t4s, 'T4s')
      if (!cmdsOf(t4s.intent).some((x) => x.type === 'sign_contract')) r.flag('T4s 「我簽下主播合約」意圖解析沒有送 sign_contract（該記沒記）')
      expect.soft(t4s.s.contracts.some((x) => x.includes(':assistant_basic:ended(replaced):')), '[引擎] 4：助理約被取代（換約）').toBe(true)
      expect.soft(t4s.s.members[0]?.split(':')[1], '[引擎] 4：職位是主播').toBe('streamer')
      const streamerContract = t4s.s.members[0]?.split(':')[2] ?? ''
      expect.soft(t4s.s.contracts.some((x) => x.startsWith(`${streamerContract}:streamer_standard:active:`)), '[引擎] 4：生效中的主播約').toBe(true)
      const job4 = await panelText(page, '工作', 'occupation.work')
      extra.work4 = job4
      expect.soft(job4, '[引擎] 4：工作分頁寫了分成').toContain('分成')
      await openPanel(page, '工作', 'occupation.work')
      await S('10-job-streamer')
      await closeDlg(page)

      // ===== 6 拒絕升級（驗證四）：以主播上班被飯局打斷 =====
      let t6: TurnOut | null = null
      for (let i = 1; i <= 3; i++) {
        const bt = actionBar(page).getByRole('button', { name: '上班', exact: true })
        if (await bt.isDisabled()) {
          const why = await actionBar(page).getByTestId('action-reason').allInnerTexts()
          r.flag(`T6 上班按鈕灰掉（${why.join('｜')}），先等到隔天晚上`)
          const w = await turn(r, `T6w${i}`, '我在工作室的休息區待著，等到明天晚上七點', cur.st.turn)
          cur = w
          aiCommands(r, w, `T6w${i}`)
        }
        const t = await act(r, `T6-${i}`, '上班', cur.st.turn)
        cur = t
        aiCommands(r, t, `T6-${i}`)
        const sw = evOf(t, 'shift_worked').at(-1)?.payload
        if (sw) {
          r.turns.push({ label: `T6-${i}-shift`, shift: sw })
          expect.soft(sw.position, '[引擎] 4：以主播上班').toBe('streamer')
          expect.soft(sw.contract, '[引擎] 4：shift_worked 用的是主播約').toBe(streamerContract)
          expect.soft(typeof sw.share, '[引擎] 4：主播的班有分成（照合約第 3.1 條）').toBe('number')
        }
        if (evOf(t, 'shift_interrupted').some((e) => e.payload.entry === 'patron_dinner')) {
          t6 = t
          break
        }
      }
      expect.soft(!!t6, '[引擎] 6：主播上班被飯局打斷（機率 1）').toBe(true)
      if (t6) {
        await expect.soft(card(page), '[引擎] 6：確認卡「榜一大哥的飯局」').toContainText('飯局')
        const card6 = (await card(page).first().innerText().catch(() => '')).replace(/\s+/g, ' ')
        extra.card6 = card6
        expect.soft(card6, '[引擎] 6：確認卡寫了「拒絕的話」').toContain('拒絕的話')
        if (cmdsOf(t6.extraction).some((x) => x.type === 'earn')) r.flag(`${r.label} 萃取重記了上班的收入（earn）`)
        await S('11-dinner-card')
        const stress6 = t6.s.stress
        const t6d = await answer(r, 'T6d', '拒絕', t6.st.turn)
        cur = t6d
        aiCommands(r, t6d, 'T6d')
        const dec = evOf(t6d, 'org_declined')[0]?.payload
        extra.declined = dec
        expect.soft(['medium', 'heavy'], '[引擎] 6：拒絕的後果是中或重').toContain(dec?.level)
        expect.soft(t6d.s.stress, '[引擎] 6：拒絕後壓力上升').toBeGreaterThan(stress6)
        expect.soft(t6d.s.members, '[引擎] 6：拒絕後職位不變').toEqual(t6.s.members)
        expect.soft(evOf(t6d, 'org_accepted').length, '[引擎] 6：沒有接受').toBe(0)
        expect.soft(t6d.s.pending.length, '[引擎] 6：確認卡消失').toBe(0)
        if (/(赴約|去了飯局|坐進.{0,6}包廂|跟著.{0,6}去了|陪.{0,4}吃飯)/.test(t6d.body)) r.flag('T6d 拒絕了，正文卻寫成主角還是去了飯局')
        if (!/(冷|淡|沒關係|下次|語氣|排班|笑笑)/.test(t6d.body)) r.flag('T6d 正文沒寫出拒絕後的冷處理')
        await S('12-dinner-declined')

        // 隔天上班：收入倍率 < 1
        const t6w = await turn(r, 'T6w', '我回休息區窩著，滑手機等到明天晚上七點再上班', t6d.st.turn)
        cur = t6w
        aiCommands(r, t6w, 'T6w')
        const work6 = await panelText(page, '工作', 'occupation.work')
        extra.work6 = work6
        expect.soft(work6, '[引擎] 6：工作分頁有收入倍率').toMatch(/收入倍率\s*×0\.\d+/)
        await openPanel(page, '工作', 'occupation.work')
        await S('13-work-factor')
        await closeDlg(page)
        const bt = actionBar(page).getByRole('button', { name: '上班', exact: true })
        if (await bt.isEnabled()) {
          const t6n = await act(r, 'T6n', '上班', cur.st.turn)
          cur = t6n
          aiCommands(r, t6n, 'T6n')
          const sw = evOf(t6n, 'shift_worked').at(-1)?.payload
          extra.shift6n = sw
          expect.soft(Number(sw?.factor ?? 1), '[引擎] 6：之後的班收入倍率 < 1').toBeLessThan(1)
          expect.soft(t6n.s.members, '[引擎] 6：職位與合約不變').toEqual(t6.s.members)
        } else r.flag(`T6n 隔天上班按鈕灰掉：${(await actionBar(page).getByTestId('action-reason').allInnerTexts()).join('｜')}`)
      }

      // ===== 7 AI 的記錄 =====
      const active7 = (cur as TurnOut).s.contracts.filter((x) => x.includes(':active:')).length
      const t7 = await turn(r, 'T7', '我把合約翻到最後一頁，越看越覺得不對勁，跟另一個主播私下聊了聊她怎麼解約的', cur.st.turn)
      cur = t7
      const ai7 = aiCommands(r, t7, 'T7')
      const ex7 = cmdsOf(t7.extraction).map((x) => x.type)
      if (!ex7.includes('note_insight')) r.flag('T7 萃取沒送 note_insight（看穿了合約的問題：該記沒記）')
      if (!ex7.includes('note_impression')) r.flag('T7 萃取沒送 note_impression（對工作室的印象改變：該記沒記）')
      if ([...ex7, ...cmdsOf(t7.intent).map((x) => x.type)].includes('terminate_contract')) r.flag('T7 送了 terminate_contract（玩家沒說要解約：不該記）')
      if (ex7.includes('earn')) r.flag('T7 萃取送了 earn（不該記）')
      expect.soft(t7.s.contracts.filter((x) => x.includes(':active:')).length, '[引擎] 7：合約沒有被解除').toBe(active7)
      extra.views7 = t7.s.views
      void ai7
      await S('14-ai-record')

      // ===== 5 隱藏條款發作（驗證三）：等 46 天 =====
      const t5 = await turn(r, 'T5', '接下來一個半月我照常過日子、照常上班，直接跳到 46 天後', cur.st.turn)
      cur = t5
      aiCommands(r, t5, 'T5')
      const waited = t5.st.time - t7.st.time
      extra.waited = waited
      if (waited < 40 * 1440) r.flag(`T5 意圖解析只等了 ${Math.round(waited / 1440)} 天（要 46 天）`)
      const trig = evOf(t5, 'clause_triggered').find((e) => e.payload.number === '6.3')
      expect.soft(!!trig || /第 6\.3 條生效/.test(factsOf(t5)), '[引擎] 5：第 6.3 條生效（事件或判定事實）').toBe(true)
      expect.soft(t5.s.contracts.some((x) => x.startsWith(`${streamerContract}:`) && x.includes('triggered[') && x.includes('6.3')), '[引擎] 5：存檔裡 6.3 標了已生效').toBe(true)
      const rows5 = await contractRows(page)
      extra.rows5 = rows5
      expect.soft(rows5.some((x) => x.id === 'c6.3' && x.sub === '已生效'), '[引擎] 5：合約分頁的第 6.3 條標「已生效」').toBe(true)
      if (!/(片段|廣告|剪|影像|連結|素材)/.test(t5.body)) r.flag('T5 正文沒接上第 6.3 條的發作（片段被剪進廣告）')
      if (!/(6\.3|條|合約)/.test(t5.body)) r.flag('T5 正文沒有引用條文')
      await openPanel(page, '合約', 'contract')
      await dlg(page).locator('[data-testid="panel-row"][data-id="c6.3"]').first().scrollIntoViewIfNeeded().catch(() => {})
      await S('15-clause-triggered')
      await closeDlg(page)

      await tail(r, page, cur, ORG, S, extra)
    } finally {
      await safeClose(page).catch(() => {})
      r.turns.push({ label: 'extra', ...extra })
      await finalize()
      console.log('flags:\n' + r.flags.map((f) => ` - ${f}`).join('\n'))
      console.log('usage:', JSON.stringify(r.usageTotal()))
      console.log('ui usage:', await usageUi(page).catch(() => ''))
    }
  })
  // 主局在第 6b 步被精力擋下（46 天的等待不會睡覺，精力停在 15；「睡到晚上七點」在 19:05 被意圖解析判成不用睡），
  // 6b–10 步用這個接續補跑：準備階段（應徵 → 簽助理 → 上班被頂班打斷、確認 → 簽主播 → 上班被飯局打斷）用劇本的假 AI（不花錢、
  // 引擎照常判定），停在飯局的確認卡上；存檔 → 拿掉劇本 → 讀檔，之後的 session 接真 AI。
  test('接續：飯局不回答（意圖解析回錯格式）、租下 2307、住戶卡、睡一晚、存讀檔、手機版 @ai', async ({ page }) => {
    test.setTimeout(60 * 60_000)
    const r = new Recorder(page, 'tail.json')
    await r.attach()
    await page.addInitScript((saved) => {
      if (sessionStorage.getItem('__wb5_world')) return
      sessionStorage.setItem('__wb5_world', '1')
      localStorage.setItem('lustincity.worlds', JSON.stringify(saved))
    }, PHASE2)
    const signStreamer = JSON.stringify({ commands: [{ type: 'sign_contract', params: { offer: '主播經紀合作協議' } }] })
    // 劇本跨讀檔接著走：P5 簽主播（打字），讀檔後 T6bx 不回答、T8 找顧明遠上 2307、T8z 睡一晚（真 AI 時讀檔後換真的）
    const none = JSON.stringify({ commands: [] })
    const mv = JSON.stringify({ commands: [{ type: 'move', params: { to: 'fsic_2307', with: ['manager_gu'] } }] })
    const sl = JSON.stringify({ commands: [{ type: 'sleep', params: {} }] })
    await useScript(page, { intent: [signStreamer, none, mv, sl, none], narration: ['（正文）'], extraction: ['{}'] }, SEED, { fixtures: false })
    const shots: string[] = []
    const S = async (name: string) => {
      await shot(page, `m5wb-tail-${name}`)
      shots.push(`ui/tests/e2e/.out/shots/m5wb-tail-${name}.png`)
    }
    const extra: Record<string, unknown> = {}
    try {
      await page.goto('/')
      await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
      await page.getByLabel('開局地點').selectOption('fsic_15f_studio')
      await page.getByLabel('幾點').fill('20')
      const auto = page.getByLabel('開局後直接寫出第一段')
      if (await auto.isEnabled()) await auto.setChecked(false)
      await page.getByRole('button', { name: '開始' }).click()
      await expect(page.locator('footer.inputbar textarea')).toBeVisible()
      const st0 = await savedState(page, () => true)
      // ---- 準備（假 AI）----
      const a = await act(r, 'P1', '應徵', st0.turn)
      const b = await contractButton(r, 'P2', { prefix: 'offer:', has: ORG_NAME[XQ]! }, '簽字', a.st.turn)
      expect.soft(b.s.members[0], '[引擎] P：簽下星橋的助理').toMatch(/^org_xingqiao:assistant:/)
      const c1 = await act(r, 'P3', '上班', b.st.turn)
      expect.soft(c1.s.pending.join(''), '[引擎] P：頂班的確認卡').toContain('頂班')
      const d = await answer(r, 'P4', '確認', c1.st.turn)
      const e = await turn(r, 'P5', '我簽下星橋的主播經紀合作協議', d.st.turn)
      expect.soft(e.s.members[0], '[引擎] P：簽下主播').toMatch(/^org_xingqiao:streamer:/)
      const f = await act(r, 'P6', '上班', e.st.turn)
      expect.soft(f.s.pending.join(''), '[引擎] P：飯局的確認卡').toContain('飯局')
      // ---- 換成真 AI：拿掉劇本，存檔 → 離開 → 讀檔（讀檔時重建 session，沒有劇本就接設定的 AI）----
      if (!DRY) {
        await page.evaluate(() => {
          delete (window as any).__LIC_E2E__.replies
        })
      }
      await quickSave(page)
      await page.getByRole('button', { name: '離開', exact: true }).click()
      await expect(page.getByRole('button', { name: '讀取存檔' })).toBeVisible()
      await loadSave(page)
      await expect.soft(card(page), '[引擎] 讀檔後飯局的確認卡還在').toContainText('飯局')
      const g = await record(r, 'P7-load', '（讀檔）', () => true)
      expect.soft(g.s.pending.join(''), '[引擎] 讀檔後存檔裡的確認請求還在').toContain('飯局')
      await tail(r, page, g, XQ, S, extra)
      // 真 AI 確實接上了（不是劇本）
      if (!DRY) expect.soft(r.reqs.filter((x) => x.task === 'narration').length, '[設定] 讀檔之後接的是真 AI').toBeGreaterThan(0)
    } finally {
      await safeClose(page).catch(() => {})
      r.turns.push({ label: 'extra', ...extra })
      r.flush({ shots, uiUsage: await usageUi(page).catch(() => '') })
      console.log('flags:\n' + r.flags.map((x) => ` - ${x}`).join('\n'))
      console.log('usage:', JSON.stringify(r.usageTotal()))
      console.log('ui usage:', await usageUi(page).catch(() => ''))
    }
  })
})
