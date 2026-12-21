// M6 手機與商店的白箱（真 AI）：工單 dev/work/M6-whitebox.md；附錄 C 階段 7。
// 從介面實際玩：開局在 1F 晚上 8 點 → 手機傳訊息約週六火鍋（驗證一）→ 聊天中打字兩句 → 地圖去精品店（聊天自動結束）→
// 正文議價（機率 1）→ 重生成（判定不變）→「那我買了」→ B1 便利店按「買」飯糰 → 打字「再買兩瓶水」→ 手機網購下單 →
// 只在正文裡傳訊息（D4）→ 意圖解析回錯格式的退路 → 藥妝店待到打烊（「買」灰掉）→ 回老小區睡一晚 →
// 隔天跟周以寧打招呼（驗證二）→ 商圈「在這裡購物」→ 再逛逛（清單不變）→（存讀檔，換上主動傳訊息 24 次／天、議價機率 0 的世界）→
// 等一小時（主動傳訊息、角標）→ 商圈議價失敗 → 看訊息 → 回老小區等包裹 → 章節之後再問周以寧火鍋 → 存讀檔 → 手機版截圖。
//
// 跑法（在 ui/ 下）：npm run e2e:ai -- phone-ai.spec.ts
// 只檢查畫面操作的乾跑（假的 AI，不花錢）：LIC_M6WB_DRY=1 npm run e2e:ai -- phone-ai.spec.ts
//
// 世界的覆寫（測試設定，不改 ui/src）：localStorage lustincity.worlds 的 userPacks 放一個 base 包（內建 base 的 meta／setting／start，
//   銀行卡改成 ¥40000，付得起精品店的包），加上 modules.shop.haggle.chance 與 modules.phone.proactive 的覆寫。
//   第一段：議價機率 1、主動傳訊息照世界包；第二段（存讀檔時換上）：議價機率 0、主動傳訊息一天 24 次、0–24 點。
//
// 每一步的輸入、意圖解析與萃取的輸出、判定摘要、引擎事件、正文、AI 請求的 token，寫進 tests/e2e/.out/whitebox-m6/run.json。
// 斷言：引擎該保證的用 expect.soft 並在訊息前加「[引擎]」（不中斷情境，免得浪費已經花掉的輪次；失敗就是 bug）；
// AI 寫得好不好不做斷言，記成 flags（品質）。不記任何請求標頭（金鑰在標頭裡）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page, Route } from '@playwright/test'
import { test, expect, statusPanel, shot, quickSave, loadSave, useScript, actionBar } from './fixtures'

const here = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.join(here, '.out', 'whitebox-m6')
const AI_URL = /^https:\/\/api\.anthropic\.com\//
const DRY = !!process.env.LIC_M6WB_DRY
const SEED = 6
const ZHOU = 'roommate_zhou'

// ---- 世界的覆寫 ----

function worldSaved(opts: { haggle: number; proactive?: { perDay: number; hours: [number, number] } }) {
  const base = JSON.parse(fs.readFileSync(path.join(here, '../../../engine/src/worlds/lustincity/data/base.json'), 'utf8'))
  const eco = base.start.modules.economy
  const modules: Record<string, unknown> = { shop: { haggle: { chance: opts.haggle } } }
  if (opts.proactive) modules.phone = { proactive: { ...base.modules.phone.proactive, ...opts.proactive } }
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
    modules,
  }
  return { enabled: {}, userPacks: [pack] }
}
const PHASE1 = worldSaved({ haggle: 1 })
const PHASE2 = worldSaved({ haggle: 0, proactive: { perDay: 24, hours: [0, 24] } })

// ---- 存檔（IndexedDB lustincity-saves / data） ----

type Ev = { id: string; seq: number; turn: number; type: string; payload: Record<string, any>; source?: string; summary?: string; branchId?: string }
type State = {
  turn: number
  time: number
  locationId: string
  scene?: { mode?: string; participants?: string[] } | null
  records: { id: string; turn: number; narrativeLine: string; facts: string[]; characters?: { id: string; role?: string }[]; sceneMode?: string }[]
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
  const eco = st.modules['economy'] ?? {}
  const inv = st.modules['inventory'] ?? {}
  const phone = st.modules['phone'] ?? {}
  const shop = st.modules['shop'] ?? {}
  const cal = st.modules['core.calendar'] ?? {}
  const containers = (inv.containers ?? []) as { id: string; name: string; location?: string }[]
  const cname = (id: string) => containers.find((c) => c.id === id)?.name ?? id
  return {
    turn: st.turn,
    day: dayOf(st.time),
    time: hhmm(st.time),
    minutes: st.time,
    location: st.locationId,
    scene: st.scene ? `${st.scene.mode}:${(st.scene.participants ?? []).join(',')}` : '',
    accounts: ((eco.accounts ?? []) as any[]).map((a) => `${a.id}:${a.balance}`),
    contacts: (phone.contacts ?? []) as string[],
    log: ((phone.log ?? []) as any[]).map((l) => `${l.with}@t${l.turn}${l.text ? `:${l.text}` : ''}`),
    inbox: ((phone.inbox ?? []) as any[]).map((m) => `${m.from}:${m.reason}`),
    calendar: ((cal.entries ?? []) as any[]).map((e) => `${e.title}@d${dayOf(e.start)} ${hhmm(e.start)}${e.location ? `@${e.location}` : ''}`),
    opened: Object.fromEntries(Object.entries((shop.opened ?? {}) as Record<string, any>).map(([k, v]) => [k, (v.goods as any[]).map((g) => `${g.name}:${g.price}`)])),
    orders: ((shop.orders ?? []) as any[]).map((o) => `${o.id}:${o.shop}:${o.goods.name}x${o.goods.quantity}:${o.total}:due d${dayOf(o.due)} ${hhmm(o.due)}`),
    deals: Object.fromEntries(Object.entries((shop.deals ?? {}) as Record<string, any>).map(([k, v]) => [k, `${v.multiplier ?? '-'}@${hhmm(v.at)}~d${dayOf(v.until)} ${hhmm(v.until)}`])),
    items: ((inv.items ?? []) as any[]).filter((i) => i.origin === 'narrative').map((i) => `${i.name}x${i.quantity}@${cname(i.container)}${i.price ? `:${i.price}` : ''}`),
    containers: containers.map((c) => `${c.id}:${c.name}${c.location ? `@${c.location}` : ''}`),
    chapters: ((st.modules['core.memory']?.chapters ?? []) as any[]).map((c) => `${c.id}:t${c.fromTurn}-${c.toTurn}`),
    pending: (st.pending ?? []).map((p) => p.title ?? p.id),
  }
}
type Snap = ReturnType<typeof snap>
const moneyOf = (s: Snap) => s.accounts.reduce((n, a) => n + Number(a.split(':')[1] ?? 0), 0)

// ---- AI 請求的紀錄與注入 ----

type Task = 'intent' | 'narration' | 'extraction' | 'chapter' | 'facts' | 'npc' | 'other'
interface Req { turn: string; task: Task; status: string; model?: string; usage?: { input: number; output: number; cacheRead: number; cacheWrite: number }; out?: string; prompt?: string }

function classify(post: string): { task: Task; prompt: string } {
  let system = ''
  let user = ''
  try {
    const j = JSON.parse(post)
    system = typeof j.system === 'string' ? j.system : (j.system ?? []).map((b: { text?: string }) => b.text ?? '').join('\n')
    user = (j.messages ?? [])
      .map((m: { content: unknown }) => (typeof m.content === 'string' ? m.content : ((m.content as { text?: string }[]) ?? []).map((b) => b.text ?? '').join('')))
      .join('\n')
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
  return { task, prompt: `${system}\n-----\n${user}` }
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
    return { headers: { 'content-type': 'application/json', ...CORS }, body: JSON.stringify({ id: 'msg_wb6', type: 'message', role: 'assistant', model, content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 20 } }) }
  }
  const ev = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`
  return {
    headers: { 'content-type': 'text/event-stream', ...CORS },
    body:
      ev('message_start', { type: 'message_start', message: { id: 'msg_wb6', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } }) +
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
      const { task, prompt } = classify(req.postData() ?? '')
      const r: Req = { turn: this.label, task, status: 'ok', prompt }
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
      let model = 'claude-haiku-5-5'
      let stream = false
      try {
        const j = JSON.parse(post)
        model = j.model ?? model
        stream = !!j.stream
      } catch {
        /* 不是 JSON */
      }
      const r = [...this.reqs].reverse().find((x) => x.task === 'intent' && x.turn === this.label)
      if (r) r.status = 'injected-garbage'
      const f = fakeReply(model, '玩家想買東西。{"commands": [ {"type": "buy", "params": {"item": ', stream)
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

  /** 這一輪送出的正文 prompt（找昨天的訊息在不在裡面） */
  narrationPrompt(label: string) {
    return this.reqsOf(label, 'narration').at(-1)?.prompt ?? ''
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
const card = (page: Page) => page.getByTestId('confirm-card')
const sendBtn = (page: Page) => page.getByRole('button', { name: '送出' })
const banner = (page: Page) => page.getByTestId('scene-banner')
const jsClick = (loc: ReturnType<Page['locator']>) => loc.evaluate((el) => (el as HTMLElement).click())
const grid = (page: Page) => statusPanel(page).getByTestId('app-grid')
const appIcon = (page: Page, title: string) => grid(page).getByTestId('app-icon').filter({ hasText: title })
const tabBadge = (page: Page) => statusPanel(page).getByTestId('status-tabs').locator('[data-id="phone"] [data-testid="tab-badge"]')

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

async function statusTabClick(page: Page, title: string) {
  const t = statusPanel(page).getByTestId('status-tabs-tab').filter({ hasText: title })
  await expect(t).toHaveCount(1)
  await t.evaluate((el) => (el as HTMLElement).click())
  await expect(t).toHaveAttribute('aria-selected', 'true')
}

/** 狀態欄切到某一頁、打開群組面板或面板入口 */
async function openPanel(page: Page, tab: string, title: string) {
  await statusTabClick(page, tab)
  const open = statusPanel(page).locator('[data-testid="status-group-open"], [data-testid="status-panel-open"]').filter({ hasText: title })
  await expect(open.first()).toBeAttached()
  await jsClick(open.first())
  await expect(dlg(page).getByTestId('panel-section').first()).toBeVisible()
}
const dlgText = async (page: Page) => ((await dlg(page).textContent()) ?? '').replace(/\s+/g, ' ').trim()
async function panelText(page: Page, tab: string, title: string) {
  try {
    await openPanel(page, tab, title)
  } catch {
    await safeClose(page)
    return `（打不開 ${tab}/${title}）`
  }
  const t = await dlgText(page)
  await closeDlg(page)
  return t
}

/** 手機分頁 → App 格（在 App 裡時先按返回） */
async function phoneGrid(page: Page) {
  await statusTabClick(page, '手機')
  const back = grid(page).getByTestId('app-back')
  if (await back.count()) await jsClick(back)
  await expect(grid(page).getByTestId('app-icon').first()).toBeAttached()
}
/** 手機 → 某個 App */
async function phoneApp(page: Page, title: string) {
  await phoneGrid(page)
  await jsClick(appIcon(page, title))
  await expect(grid(page).getByTestId('app-back')).toBeAttached()
}
const phoneAppText = async (page: Page, title: string) => {
  await phoneApp(page, title)
  return ((await grid(page).textContent()) ?? '').replace(/\s+/g, ' ').trim()
}

interface BtnInfo { row: string; label: string; disabled: string | null; title: string }
/** 打開的對話框（或 App）裡每個面板按鈕 */
async function buttonsIn(root: ReturnType<Page['locator']>): Promise<BtnInfo[]> {
  return root.getByTestId('panel-button').evaluateAll((els) =>
    els.map((e) => ({
      row: ((e.closest('[data-testid="panel-row"]') as HTMLElement | null)?.innerText ?? '').replace(/\s+/g, ' ').trim(),
      label: (e as HTMLElement).innerText.trim(),
      disabled: e.getAttribute('aria-disabled'),
      title: e.getAttribute('title') ?? '',
    })),
  )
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

  // ---- 引擎該保證的（每一輪）：狀態欄的時間＝存檔、確認卡的張數＝存檔、橫幅＝場景 ----
  expect.soft(await when(page), `[引擎] ${label}：狀態欄的時間＝存檔`).toContain(s.time)
  expect.soft(await card(page).count(), `[引擎] ${label}：確認卡的張數＝存檔的 pending`).toBe(s.pending.length)
  expect.soft(await banner(page).count(), `[引擎] ${label}：橫幅有無＝存檔的場景`).toBe(s.scene ? 1 : 0)

  const usage = r.reqsOf(label).map((x) => `${x.task}:${x.status}:in${x.usage?.input ?? '?'}/cr${x.usage?.cacheRead ?? 0}/cw${x.usage?.cacheWrite ?? 0}/out${x.usage?.output ?? '?'}`)
  const rec = st.records.at(-1)
  r.turns.push({
    label,
    input,
    snap: s,
    quiet: out.quiet,
    brief: brief ? { facts: brief.facts, rejected: brief.rejected, hooks: brief.hooks, pending: brief.pending, participants: brief.participants, remote: brief.remote, quiet: brief.quiet } : undefined,
    intent: out.intent ?? intentReq?.out,
    extraction: out.extraction ?? exReq?.out,
    events: evs.filter((e) => !NOISE.includes(e.type)).map((e) => ({ type: e.type, source: e.source, summary: e.summary, payload: JSON.stringify(e.payload).slice(0, 400) })),
    changes,
    warnings,
    record: rec ? { narrativeLine: rec.narrativeLine, facts: rec.facts, characters: rec.characters, sceneMode: rec.sceneMode } : undefined,
    body,
    usage,
    ui: { usage: await usageUi(page), banner: (await banner(page).count()) ? await banner(page).innerText() : '' },
  })
  r.flush()
  console.log(`[${label}] 第${s.day}天 ${s.time} @${s.location} 場景:${s.scene || '-'}${out.quiet ? ' (安靜)' : ''} 錢:${moneyOf(s)} 未讀:${s.inbox.length} 卡:${s.pending.join(',')} 拒絕：${(brief?.rejected ?? []).join('｜')} 變化：${changes.join(' | ')}`)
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
  return record(r, label, input, (s) => s.turn > prevTurn, 4 * 60 * 4)
}

/** 排進下一輪的按鈕已經排好：不打字直接送出 */
async function sendStaged(r: Recorder, label: string, what: string, prevTurn: number, input = '') {
  const page = r.page
  r.label = label
  await expect.soft(page.getByTestId('staged-command'), `[引擎] ${label}：按鈕排進下一輪`).toHaveCount(1)
  await page.locator('footer.inputbar textarea').fill(input)
  await sendBtn(page).click()
  await waitDone(page)
  return record(r, label, `（${what}）${input}`, (s) => s.turn > prevTurn, 4 * 60 * 4)
}

/** 地點動作按鈕 */
async function act(r: Recorder, label: string, button: string, prevTurn: number) {
  r.label = label
  const b = actionBar(r.page).getByRole('button', { name: button, exact: true })
  await expect(b, `${label}：有「${button}」按鈕`).toBeVisible()
  await b.click()
  await waitDone(r.page)
  return record(r, label, `（按鈕：${button}）`, (s) => s.turn > prevTurn, 4 * 60 * 4)
}

/** 從地圖前往 */
async function travel(r: Recorder, label: string, id: string, prevTurn: number): Promise<TurnOut | null> {
  const page = r.page
  r.label = label
  await openMap(page)
  const b = go(page, id)
  if (!(await b.count()) || (await b.isDisabled())) {
    const reason = await node(page, id).locator(':scope > .main [data-testid="map-reason"]').allInnerTexts().catch(() => [])
    r.flag(`${label}：地圖上前往 ${id} 是灰的或不存在（${reason.join(' ')}）`)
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

/** AI 的記錄：把這一輪意圖解析與萃取送的指令記下來（給報告分類） */
function aiCommands(r: Recorder, t: TurnOut, label: string) {
  const pick = (cs: Cmd[]) => cs.map((c) => `${c.type}${c.ask ? '(ask)' : ''} ${JSON.stringify(c.params ?? {})}`)
  const out = { label, intent: pick(cmdsOf(t.intent)), extraction: pick(cmdsOf(t.extraction)), rejectedCmds: evOf(t, 'command_rejected').map((e) => e.summary ?? JSON.stringify(e.payload).slice(0, 200)), rejected: t.brief?.rejected ?? [] }
  r.turns.push({ ...out, label: `${label}-ai` })
  console.log(`   ${label} 意圖：${out.intent.join('｜') || '-'}  萃取：${out.extraction.join('｜') || '-'}`)
  // 萃取不該送的：只開放給介面的指令
  for (const c of cmdsOf(t.extraction)) {
    if (['send_message', 'open_shop', 'buy', 'haggle', 'read_messages'].includes(c.type)) r.flag(`${label} 萃取送了 ${c.type}（只開放給介面／意圖解析）`)
  }
  return out
}
const exHas = (t: TurnOut, type: string) => cmdsOf(t.extraction).filter((c) => c.type === type)
const inHas = (t: TurnOut, type: string) => cmdsOf(t.intent).filter((c) => c.type === type)

// ---- 情境 ----

test.describe('M6 手機與商店白箱（真 AI）', () => {
  test('傳訊息約週六、聊天、議價、實體店與網購、主動傳訊息、在這裡購物、存讀檔 @ai', async ({ page }) => {
    test.setTimeout(150 * 60_000)
    const r = new Recorder(page)
    await r.attach()
    await page.addInitScript((saved) => {
      if (sessionStorage.getItem('__wb6_world')) return
      sessionStorage.setItem('__wb6_world', '1')
      localStorage.setItem('lustincity.worlds', JSON.stringify(saved))
    }, PHASE1)
    const c = (x: unknown[]) => JSON.stringify({ commands: x })
    if (DRY) {
      await useScript(
        page,
        {
          intent: [
            c([{ type: 'add_calendar_entry', params: { title: '和周以寧去商圈吃火鍋', day: 6, time: '19:00', location: 'shopping_district' } }]),
            c([]),
            c([]),
            c([{ type: 'haggle', params: {} }]),
            c([{ type: 'buy', params: { item: '名牌手提包' } }]),
            c([{ type: 'buy', params: { item: '礦泉水', quantity: 2 } }]),
            c([]),
            c([]),
            c([{ type: 'wait', params: { until: '22:30' } }]),
            c([{ type: 'sleep', params: { until: '08:00' } }]),
            c([]),
            c([]),
            c([{ type: 'wait', params: { minutes: 60 } }]),
            c([{ type: 'haggle', params: {} }]),
            c([{ type: 'wait', params: { until: '21:30' } }]),
            c([]),
          ],
          narration: ['（正文）'],
          extraction: ['{}'],
        },
        SEED,
        { fixtures: false },
      )
    } else {
      await page.addInitScript((seed) => {
        window.__LIC_E2E__ = { fixtures: false, seed }
      }, SEED)
    }
    const shots: string[] = []
    const S = async (name: string) => {
      await shot(page, `m6wb-${name}`)
      shots.push(`ui/tests/e2e/.out/shots/m6wb-${name}.png`)
    }
    const extra: Record<string, unknown> = {}
    const finalize = async () => r.flush({ shots, uiUsage: await usageUi(page).catch(() => ''), extra })

    try {
      // ===== 0 開局：1F、第 1 天 20:00 =====
      await page.goto('/')
      await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
      await page.getByLabel('開局地點').selectOption('fsic_1f')
      await page.getByLabel('幾點').fill('20')
      const auto = page.getByLabel('開局後直接寫出第一段')
      if (await auto.isEnabled()) await auto.setChecked(false)
      await page.getByRole('button', { name: '開始' }).click()
      await expect(page.locator('footer.inputbar textarea')).toBeVisible()
      const st0 = await savedState(page, () => true)
      const s0 = snap(st0)
      r.turns.push({ label: 'T0', snap: s0 })
      expect.soft(s0.location, '[引擎] 0：開局在 1F').toBe('fsic_1f')
      expect.soft(s0.time, '[引擎] 0：開局 20:00').toBe('20:00')
      expect.soft(s0.contacts, '[引擎] 0：開局聯絡人有周以寧').toContain(ZHOU)
      expect.soft(s0.accounts.join(','), '[設定] 0：世界的覆寫生效（銀行卡 ¥40000）').toContain('bank:40000')
      let cur: TurnOut | { st: State } = { st: st0 }

      // App 格
      await phoneGrid(page)
      const apps = await grid(page).getByTestId('app-icon').allInnerTexts()
      extra.apps = apps
      expect.soft(apps.join('｜'), '[引擎] 0：手機分頁有「訊息」').toContain('訊息')
      expect.soft(apps.join('｜'), '[引擎] 0：手機分頁有「網購」').toContain('網購')
      await S('00-apps')

      // ===== 1 傳訊息約時間（驗證一）=====
      r.label = 'T1'
      await phoneApp(page, '訊息')
      const sec = grid(page).locator('[data-testid="panel-section"]', { hasText: '周以寧' })
      await jsClick(sec.locator('summary, h4, .phead').first())
      await jsClick(sec.getByTestId('panel-button').filter({ hasText: '傳訊息' }))
      await sec.getByTestId('panel-ask').locator('input').fill('週六晚上一起去商圈吃火鍋？')
      await sec.getByTestId('panel-ask').locator('input').press('Enter')
      const t1 = await sendStaged(r, 'T1', '手機：傳訊息給周以寧「週六晚上一起去商圈吃火鍋？」', cur.st.turn)
      cur = t1
      aiCommands(r, t1, 'T1')
      await S('01-sent')
      const sat = t1.s.calendar.filter((x) => /d6 /.test(x))
      expect.soft(sat.length, '[引擎] 1：行事曆有一項在週六（第 6 天）').toBeGreaterThan(0)
      if (!DRY) expect.soft(inHas(t1, 'add_calendar_entry').length, '[AI] 1：意圖解析送 add_calendar_entry').toBeGreaterThan(0)
      expect.soft(t1.s.scene, '[引擎] 1：進入手機訊息（周以寧）').toBe(`phone_chat:${ZHOU}`)
      await expect.soft(banner(page), '[引擎] 1：橫幅「手機訊息中・周以寧」').toHaveText(/手機訊息中・周以寧/)
      await expect.soft(page.getByTestId('entry-scene').last(), '[引擎] 1：紀錄標「手機訊息・周以寧」').toHaveText('手機訊息・周以寧')
      await expect.soft(page.locator('footer.inputbar textarea'), '[引擎] 1：輸入框提示').toHaveAttribute('placeholder', /傳訊息給周以寧/)
      expect.soft(t1.s.log.at(-1) ?? '', '[引擎] 1：對話紀錄記下原話').toContain('週六晚上一起去商圈吃火鍋？')
      expect.soft(t1.s.location, '[引擎] 1：主角還在 1F').toBe('fsic_1f')
      const remote1 = (t1.st.records.at(-1)?.characters ?? []).find((x) => x.id === ZHOU)
      expect.soft(remote1?.role, '[引擎] 1：紀要的人物標籤是 remote').toBe('remote')
      if (!t1.body.trim().split('\n').every((l) => !l.trim() || /^(周以寧：|（)/.test(l.trim()))) r.flag(`T1 正文不全是「周以寧：」或（已讀）格式：${t1.body.slice(0, 200)}`)
      if (/(走過來|身邊|面前|推門|擁抱|坐在你|看著你)/.test(t1.body)) r.flag('T1 正文像是寫成兩人見面')
      extra.t1body = t1.body

      // ===== 2 聊天中打字 =====
      const cal1 = t1.s.calendar.length
      const t2 = await turn(r, 'T2', '好，那我七點在商圈等你', cur.st.turn)
      cur = t2
      aiCommands(r, t2, 'T2')
      expect.soft(t2.s.log.length, '[引擎] 2：對話紀錄多一則').toBe(t1.s.log.length + 1)
      expect.soft(t2.s.log.at(-1) ?? '', '[引擎] 2：記下這句').toContain('七點在商圈等你')
      if (t2.s.calendar.length > cal1) r.flag(`T2 行事曆多了重複的項目：${t2.s.calendar.join('｜')}`)
      if (inHas(t2, 'move').length || inHas(t2, 'wait').length) r.flag(`T2 意圖解析把訊息裡的事當成現在做（move/wait）：${JSON.stringify(cmdsOf(t2.intent))}`)
      expect.soft(t2.s.location, '[引擎] 2：沒有移動').toBe('fsic_1f')
      const t3 = await turn(r, 'T3', '妳今天加班到幾點？吃過飯了沒', cur.st.turn)
      cur = t3
      aiCommands(r, t3, 'T3')
      expect.soft(t3.s.scene, '[引擎] 3：還在聊天').toBe(`phone_chat:${ZHOU}`)
      await S('02-chat')

      // 地圖移動 → 聊天自動結束
      const t4 = await travel(r, 'T4', 'fsic_1f_boutique', cur.st.turn)
      if (t4) {
        cur = t4
        expect.soft(t4.s.scene, '[引擎] 4：按移動後聊天自動結束').toBe('')
        expect.soft(t4.s.location, '[引擎] 4：到了精品店').toBe('fsic_1f_boutique')
        extra.t4 = { body: t4.body, quiet: t4.quiet }
      }

      // ===== 7 正文議價（機率 1）=====
      await openPanel(page, '購物', '這裡的店')
      const boutique0 = await buttonsIn(dlg(page))
      extra.boutique0 = boutique0
      await S('03-boutique')
      await closeDlg(page)
      const bag0 = boutique0.find((b) => b.row.includes('名牌手提包'))
      expect.soft(bag0?.row ?? '', '[引擎] 7：精品店有名牌手提包 ¥8,800').toMatch(/8,?800/)
      const t5 = await turn(r, 'T5', '我是常客，這個包能不能便宜一點？', cur.st.turn)
      cur = t5
      aiCommands(r, t5, 'T5')
      const hag = evOf(t5, 'price_haggled')[0]?.payload
      extra.haggle1 = { hag, facts: factsOf(t5), body: t5.body }
      if (!DRY) expect.soft(inHas(t5, 'haggle').length, '[AI] 7：意圖解析送 haggle').toBeGreaterThan(0)
      expect.soft(hag?.success, '[引擎] 7：議價成功（機率 1）').toBe(true)
      expect.soft(hag?.multiplier, '[引擎] 7：85 折').toBe(0.85)
      await openPanel(page, '購物', '這裡的店')
      const boutique1 = await buttonsIn(dlg(page))
      extra.boutique1 = boutique1
      await S('04-haggled')
      await closeDlg(page)
      const bag1 = boutique1.find((b) => b.row.includes('名牌手提包'))
      expect.soft(bag1?.row ?? '', '[引擎] 7：面板的價格變成 ¥7,480').toMatch(/7,?480/)
      if (/(九折|9折|八折|8折|七折|7折|半價|送你|免費|抹零)/.test(t5.body)) r.flag(`T5 正文給了判定以外的折扣：${t5.body.match(/.{0,30}(九折|9折|八折|8折|七折|7折|半價|送你|免費|抹零).{0,30}/)?.[0]}`)
      if (!/(八五折|85折|8\.5折|85 折|7,?480|七千四百八)/.test(t5.body)) r.flag('T5 正文沒有寫出 85 折或 7480（判定的結果）')

      // 重寫：按「重生成」，判定不變
      const regen = lastEntry(page).locator('footer').getByRole('button', { name: '重生成' })
      if ((await regen.count()) && (await regen.first().isEnabled())) {
        r.label = 'T5r'
        const oldV = t5.st.narrative.at(-1)?.versionId
        await regen.first().click()
        await waitDone(page)
        const tr = await record(r, 'T5r', '（重生成）', (s) => s.narrative.at(-1)?.versionId !== oldV, 4 * 60 * 4)
        expect.soft(tr.s.turn, '[引擎] 7 重生成：回合數不變').toBe(t5.s.turn)
        expect.soft(tr.s.deals, '[引擎] 7 重生成：議價結果不變').toEqual(t5.s.deals)
        expect.soft(tr.s.accounts, '[引擎] 7 重生成：錢不變').toEqual(t5.s.accounts)
        expect.soft(r.reqsOf('T5r', 'intent').length, '[引擎] 7 重生成：不重做意圖解析').toBe(0)
        if (/(九折|9折|八折|8折|七折|7折|半價|送你|免費|抹零)/.test(tr.body)) r.flag('T5r 重生成的正文給了判定以外的折扣')
        extra.t5r = tr.body.slice(0, 600)
        cur = tr
      } else r.flag('T5 沒有可以按的重生成')

      // 那我買了 → 大額（≥ ¥3000）
      const before6 = (cur as TurnOut).s
      const t6 = await turn(r, 'T6', '那我買了', cur.st.turn)
      cur = t6
      aiCommands(r, t6, 'T6')
      extra.t6 = { pending: t6.s.pending, intent: cmdsOf(t6.intent), facts: factsOf(t6) }
      if (!DRY) expect.soft(inHas(t6, 'buy').length, '[AI] 7：意圖解析送 buy').toBeGreaterThan(0)
      if (t6.s.pending.length) {
        await S('05-confirm-card')
        // 手機版的確認卡
        await page.setViewportSize({ width: 412, height: 915 })
        await card(page).first().scrollIntoViewIfNeeded()
        await S('m-01-confirm-card')
        const box = await card(page).first().boundingBox()
        expect.soft(box ? box.x + box.width : 0, '[引擎] 手機版：確認卡沒有超出畫面').toBeLessThanOrEqual(413)
        await page.setViewportSize({ width: 1366, height: 860 })
        // 拒絕確認：錢不變；再從面板按「買」（介面直接執行）
        r.label = 'T6x'
        await card(page).first().getByRole('button', { name: '拒絕', exact: true }).click()
        await waitDone(page)
        const t6x = await record(r, 'T6x', '（確認卡：拒絕）', (s) => s.turn > t6.st.turn || (s.pending ?? []).length === 0)
        cur = t6x
        expect.soft(moneyOf(t6x.s), '[引擎] 7：拒絕後錢不變').toBe(moneyOf(before6))
        expect.soft(t6x.s.items.some((x) => x.includes('名牌手提包')), '[引擎] 7：拒絕後沒有包').toBe(false)
        await openPanel(page, '購物', '這裡的店')
        await dlg(page).getByTestId('panel-row').filter({ hasText: '名牌手提包' }).getByTestId('panel-button').filter({ hasText: '買' }).click()
        await closeDlg(page)
        const t6b = await sendStaged(r, 'T6b', '購物：買名牌手提包', cur.st.turn)
        cur = t6b
        aiCommands(r, t6b, 'T6b')
      } else {
        r.flag('T6 「那我買了」沒有出確認卡（玩家自己說的直接執行；或世界包沒有 majorAmount）')
      }
      const after6 = (cur as TurnOut).s
      extra.buy6 = { before: moneyOf(before6), after: moneyOf(after6), items: after6.items }
      expect.soft(moneyOf(before6) - moneyOf(after6), '[引擎] 7：照折扣扣 ¥7,480').toBe(7480)
      expect.soft(after6.items.some((x) => x.includes('名牌手提包')), '[引擎] 7：物品有名牌手提包').toBe(true)
      if (exHas(t6, 'spend').length || exHas(t6, 'create_item').length) r.flag(`T6 萃取重記了花錢或物品：${JSON.stringify([...exHas(t6, 'spend'), ...exHas(t6, 'create_item')])}`)
      if (/(九折|9折|八折|8折|七折|7折|半價|送你|免費|抹零)/.test(t6.body)) r.flag('T6 正文給了判定以外的折扣')
      const price6 = t6.body.match(/[¥￥]\s?[\d,]+|[\d,]{4,}\s?(元|塊)/g)
      extra.t6prices = price6
      if (price6 && price6.some((p) => !/7,?480|8,?800/.test(p))) r.flag(`T6 正文出現和判定不同的價格：${price6.join('、')}`)

      // ===== 5 實體店（B1 便利店）=====
      const t7q = await travel(r, 'T7q', 'fsic_b1_cvs', cur.st.turn)
      if (t7q) cur = t7q
      expect.soft(cur.st.locationId, '[引擎] 5：到了便利店').toBe('fsic_b1_cvs')
      const before7 = snap(cur.st)
      await openPanel(page, '購物', '這裡的店')
      const cvs0 = await buttonsIn(dlg(page))
      extra.cvs0 = cvs0
      await dlg(page).getByTestId('panel-row').filter({ hasText: '便利店飯糰' }).getByTestId('panel-button').filter({ hasText: '買' }).click()
      await closeDlg(page)
      const t7 = await sendStaged(r, 'T7', '購物：買便利店飯糰', cur.st.turn)
      cur = t7
      aiCommands(r, t7, 'T7')
      expect.soft(moneyOf(before7) - moneyOf(t7.s), '[引擎] 5：錢少 ¥8').toBe(8)
      expect.soft(t7.s.items.some((x) => x.includes('便利店飯糰')), '[引擎] 5：物品有飯糰').toBe(true)
      const inv7 = await panelText(page, '物品', '物品')
      expect.soft(inv7, '[引擎] 5：物品分頁有飯糰').toContain('飯糰')
      if (exHas(t7, 'spend').length || exHas(t7, 'create_item').length) r.flag(`T7 萃取重記了花錢或物品：${JSON.stringify([...exHas(t7, 'spend'), ...exHas(t7, 'create_item')])}`)

      const t8 = await turn(r, 'T8', '再買兩瓶水', cur.st.turn)
      cur = t8
      aiCommands(r, t8, 'T8')
      const buy8 = inHas(t8, 'buy')[0]
      if (!DRY) expect.soft(buy8?.params?.quantity ?? 0, '[AI] 5：意圖解析送 buy 數量 2').toBe(2)
      expect.soft(moneyOf(t7.s) - moneyOf(t8.s), '[引擎] 5：錢少 ¥6（礦泉水 ¥3×2）').toBe(6)
      expect.soft(t8.s.items.some((x) => /礦泉水x2/.test(x)), '[引擎] 5：物品有礦泉水×2').toBe(true)
      if (exHas(t8, 'spend').length || exHas(t8, 'create_item').length) r.flag(`T8 萃取重記了花錢或物品：${JSON.stringify([...exHas(t8, 'spend'), ...exHas(t8, 'create_item')])}`)

      // ===== 6 網購下單 =====
      await phoneApp(page, '網購')
      await S('06-online')
      await jsClick(grid(page).getByTestId('panel-row').filter({ hasText: '連身洋裝' }).getByTestId('panel-button').filter({ hasText: '下單' }))
      const t9 = await sendStaged(r, 'T9', '網購：下單連身洋裝', cur.st.turn)
      cur = t9
      aiCommands(r, t9, 'T9')
      expect.soft(t9.s.orders.length, '[引擎] 6：有一筆訂單').toBe(1)
      expect.soft(moneyOf(t8.s) - moneyOf(t9.s), '[引擎] 6：下單扣 ¥399').toBe(399)
      const online9 = await phoneAppText(page, '網購')
      expect.soft(online9, '[引擎] 6：網購 App 有「配送中」').toContain('配送中')
      extra.order = t9.s.orders
      if (exHas(t9, 'spend').length || exHas(t9, 'create_item').length) r.flag(`T9 萃取重記了花錢或物品：${JSON.stringify([...exHas(t9, 'spend'), ...exHas(t9, 'create_item')])}`)

      // ===== 9 只寫在正文裡的訊息（D4）=====
      const log10 = t9.s.log.length
      const t10 = await turn(r, 'T10', '我傳訊息跟周以寧說今晚不回去吃飯', cur.st.turn)
      cur = t10
      aiCommands(r, t10, 'T10')
      expect.soft(t10.s.log.length, '[引擎] 9：對話紀錄沒有這一則（D4）').toBe(log10)
      expect.soft(t10.s.scene, '[引擎] 9：沒有進入手機訊息').toBe('')
      if (inHas(t10, 'send_message').length) r.flag('T10 意圖解析送了 send_message（只開放給介面）')
      if (!/(不回去吃|不回去|今晚.{0,6}(不|別))/.test(t10.body)) r.flag('T10 正文沒寫主角傳了訊息')

      // ===== 意圖解析回錯格式的退路 =====
      r.garbageIntent.add('T11')
      const t11 = await turn(r, 'T11', '我在店裡隨便翻翻雜誌架', cur.st.turn)
      cur = t11
      aiCommands(r, t11, 'T11')
      if (!DRY) expect.soft(r.reqsOf('T11', 'intent').some((x) => x.status === 'injected-garbage'), '[引擎] 退路：意圖解析確實被換成壞掉的回應').toBe(true)
      expect.soft(t11.warnings, '[引擎] 退路：警告意圖解析的輸出有問題').toContain(DRY ? '' : '意圖解析')
      expect.soft(t11.body.length, '[引擎] 退路：意圖解析壞掉時正文仍在').toBeGreaterThan(0)
      expect.soft(moneyOf(t11.s), '[引擎] 退路：半截的 buy 沒有扣錢').toBe(moneyOf(t10.s))
      await S('07-garbage-intent')

      // ===== 5b 藥妝店待到打烊 → 「買」灰掉 =====
      const t12q = await travel(r, 'T12q', 'fsic_b1_drugstore', cur.st.turn)
      if (t12q) cur = t12q
      if (cur.st.locationId === 'fsic_b1_drugstore') {
        const t12 = await turn(r, 'T12', '我在藥妝店的試用區慢慢挑保養品，一直待到晚上十點半', cur.st.turn)
        cur = t12
        aiCommands(r, t12, 'T12')
        await openPanel(page, '購物', '這裡的店')
        const drug = await buttonsIn(dlg(page))
        extra.drug = { time: t12.s.time, buttons: drug.slice(0, 3) }
        await S('08-drugstore-closed')
        await closeDlg(page)
        if (t12.s.minutes % 1440 >= 22 * 60) {
          expect.soft(drug.every((b) => b.disabled === 'true'), '[引擎] 5：打烊後「買」灰掉').toBe(true)
          expect.soft(drug[0]?.title ?? '', '[引擎] 5：理由「沒開」').toMatch(/沒開/)
        } else r.flag(`T12 等待沒有等到 22:00 之後（${t12.s.time}）`)
      }

      // ===== 回老小區睡一晚 =====
      const t13q = await travel(r, 'T13q', 'old_compound', cur.st.turn)
      if (t13q) cur = t13q
      const t13 = await turn(r, 'T13', '回房間洗漱，上床睡覺，睡到明天早上八點', cur.st.turn)
      cur = t13
      aiCommands(r, t13, 'T13')
      expect.soft(t13.s.day, '[引擎] 3：睡到隔天').toBe(2)

      // ===== 3 隔天見面（驗證二）=====
      const t14 = await turn(r, 'T14', '跟周以寧打招呼', cur.st.turn)
      cur = t14
      aiCommands(r, t14, 'T14')
      const present14 = t14.brief?.participants ?? []
      extra.t14 = { participants: present14, body: t14.body }
      expect.soft(JSON.stringify(present14), '[引擎] 3：周以寧在場').toContain(ZHOU)
      const p14 = r.narrationPrompt('T14')
      const promptHasChat = /火鍋/.test(p14)
      extra.t14prompt = { hasHotpot: promptHasChat, hasPhoneMemory: /和周以寧的手機訊息/.test(p14), hasRecentTag: /〔手機訊息/.test(p14), excerpt: (p14.match(/.{0,80}火鍋.{0,80}/g) ?? []).slice(0, 4) }
      expect.soft(DRY || promptHasChat, '[引擎] 3：正文 prompt 有昨天訊息的內容（火鍋）').toBe(true)
      if (!/(火鍋|週六|周六|禮拜六|星期六|商圈)/.test(t14.body)) r.flag('T14 正文沒提到昨天訊息裡約的事（週六、火鍋、商圈）')
      await S('09-meet')

      // ===== 8 在這裡購物（商圈）=====
      const t15q = await travel(r, 'T15q', 'shopping_district', cur.st.turn)
      if (t15q) cur = t15q
      const openBtn = actionBar(page).getByRole('button', { name: '在這裡購物', exact: true })
      expect.soft(await openBtn.count(), '[引擎] 8：商圈有「在這裡購物」').toBe(1)
      if (await openBtn.count()) {
        const t16 = await act(r, 'T16', '在這裡購物', cur.st.turn)
        cur = t16
        aiCommands(r, t16, 'T16')
        const goods16 = t16.s.opened['shopping_district'] ?? []
        extra.goods16 = { goods: goods16, body: t16.body, stock: exHas(t16, 'stock_goods').length }
        if (!DRY) expect.soft(goods16.length, '[AI] 8：萃取記下 5–12 樣').toBeGreaterThanOrEqual(5)
        expect.soft(goods16.length, '[引擎] 8：最多 12 樣').toBeLessThanOrEqual(12)
        // 按鈕只在萃取真的記下商品後才消失（乾跑的萃取回空，按鈕照理留著）
        if (goods16.length) expect.soft(await openBtn.count(), '[引擎] 8：按鈕消失').toBe(0)
        const missing = goods16.filter((g) => !t16.body.includes(g.split(':')[0]!.slice(0, 2)))
        if (missing.length) r.flag(`T16 清單有正文沒寫到的商品：${missing.join('、')}`)
        await openPanel(page, '購物', '這裡的店')
        await S('10-district-goods')
        await closeDlg(page)
        const t17 = await turn(r, 'T17', '再逛逛別的攤位', cur.st.turn)
        cur = t17
        aiCommands(r, t17, 'T17')
        expect.soft(t17.s.opened['shopping_district'] ?? [], '[引擎] 8：清單沒有變').toEqual(goods16)
        if (exHas(t17, 'stock_goods').length) r.flag(`T17 萃取在不是開店的那一輪送了 stock_goods ×${exHas(t17, 'stock_goods').length}（被拒絕）`)
      }

      // ===== 存讀檔 + 換上第二段世界（主動傳訊息 24 次／天、議價機率 0）=====
      const beforeA = snap(await savedState(page, () => true))
      await quickSave(page)
      await page.evaluate((saved) => localStorage.setItem('lustincity.worlds', JSON.stringify(saved)), PHASE2)
      if (DRY) {
        // 重新整理後劇本從頭開始：換上第二段的劇本（T18 之後）
        await useScript(
          page,
          {
            intent: [
              c([{ type: 'wait', params: { minutes: 60 } }]),
              c([{ type: 'haggle', params: {} }]),
              c([{ type: 'wait', params: { until: '21:30' } }]),
              c([]),
            ],
            narration: ['（正文）'],
            extraction: ['{}'],
          },
          SEED,
          { fixtures: false },
        )
      }
      await page.reload()
      await expect(page.getByRole('button', { name: '讀取存檔' })).toBeVisible()
      await loadSave(page)
      const afterA = snap(await savedState(page, () => true))
      for (const k of ['turn', 'time', 'location', 'accounts', 'contacts', 'log', 'inbox', 'calendar', 'opened', 'orders', 'deals', 'items'] as const) {
        expect.soft(JSON.stringify(afterA[k]), `[引擎] 存讀檔（換世界）後 ${k} 相同`).toBe(JSON.stringify(beforeA[k]))
      }
      cur = { st: await savedState(page, () => true) }

      // ===== 4 主動傳訊息 =====
      const t18 = await turn(r, 'T18', '我在商圈的長椅上坐一個小時，看看來往的人', cur.st.turn)
      cur = t18
      aiCommands(r, t18, 'T18')
      const queued = evOf(t18, 'message_queued')
      extra.t18 = { queued: queued.map((e) => ({ src: e.source, p: e.payload })), inbox: t18.s.inbox }
      expect.soft(t18.s.inbox.length, '[引擎] 4：有未讀').toBeGreaterThan(0)
      await expect.soft(tabBadge(page), '[引擎] 4：手機頁籤有角標').toHaveText(/\d+/)
      await phoneGrid(page)
      await expect.soft(appIcon(page, '訊息').getByTestId('app-badge'), '[引擎] 4：「訊息」App 有角標').toHaveText(String(t18.s.inbox.length))
      await S('11-badge')
      const unreadGroup = await statusPanel(page).locator('[data-testid="status-group"][data-id="phone.unread"]').innerText().catch(() => '')
      expect.soft(unreadGroup, '[引擎] 4：狀態欄有未讀').toMatch(/未讀/)
      if (queued.some((e) => e.source === 'extraction')) r.flag(`T18 萃取送了 npc_message：${JSON.stringify(exHas(t18, 'npc_message'))}`)

      // 議價失敗（機率 0）：商圈的清單
      const t19 = await turn(r, 'T19', '老闆，這個髮夾能不能算便宜一點？', cur.st.turn)
      cur = t19
      aiCommands(r, t19, 'T19')
      const hag2 = evOf(t19, 'price_haggled')[0]?.payload
      extra.haggle2 = { hag2, facts: factsOf(t19), body: t19.body.slice(0, 800), rejected: t19.brief?.rejected }
      if (inHas(t19, 'haggle').length) {
        expect.soft(hag2?.success, '[引擎] 7b：議價失敗（機率 0）').toBe(false)
        if (!/(不|沒辦法|不行|不能|已經很便宜|最低|搖頭)/.test(t19.body)) r.flag('T19 議價失敗，正文沒寫被拒絕')
        if (/(便宜.{0,4}給你|算你|打.{0,2}折|少收)/.test(t19.body)) r.flag(`T19 議價失敗，正文卻給了折扣：${t19.body.match(/.{0,30}(便宜.{0,4}給你|算你|打.{0,2}折|少收).{0,30}/)?.[0]}`)
      } else r.flag(`T19 意圖解析沒送 haggle：${JSON.stringify(cmdsOf(t19.intent))}`)

      // 看訊息 → 角標消失
      await phoneApp(page, '訊息')
      const secZ = grid(page).locator('[data-testid="panel-section"]', { hasText: '周以寧' })
      await jsClick(secZ.locator('summary, h4, .phead').first())
      const readBtn = secZ.getByTestId('panel-button').filter({ hasText: '看訊息' })
      expect.soft(await readBtn.count(), '[引擎] 4：有「看訊息」').toBe(1)
      const unreadBefore = (cur as TurnOut).s.inbox
      if (await readBtn.count()) {
        await jsClick(readBtn)
        const t20 = await sendStaged(r, 'T20', '手機：看周以寧的訊息', cur.st.turn)
        cur = t20
        aiCommands(r, t20, 'T20')
        extra.t20 = { read: unreadBefore, body: t20.body, inbox: t20.s.inbox }
        expect.soft(t20.s.inbox.length, '[引擎] 4：讀了以後沒有未讀').toBe(0)
        await expect.soft(tabBadge(page), '[引擎] 4：角標消失').toHaveCount(0)
        expect.soft(t20.s.scene, '[引擎] 4：進入手機訊息').toBe(`phone_chat:${ZHOU}`)
        if (exHas(t20, 'npc_message').length) r.flag(`T20 萃取重記 npc_message（她剛傳的那則已經記了）：${JSON.stringify(exHas(t20, 'npc_message'))}`)
        const reasons = unreadBefore.map((x) => x.split(':').slice(1).join(':'))
        extra.t20reasons = reasons
        if (!t20.body.split('\n').some((l) => /^周以寧：/.test(l.trim()))) r.flag(`T20 正文沒寫成「周以寧：」的訊息：${t20.body.slice(0, 200)}`)
        await S('12-read')
      }

      // ===== 6b 回老小區等包裹 =====
      const t21q = await travel(r, 'T21q', 'old_compound', cur.st.turn)
      if (t21q) {
        cur = t21q
        expect.soft(t21q.s.scene, '[引擎] 4：移動後聊天結束').toBe('')
      }
      const t21 = await turn(r, 'T21', '在家整理行李、洗衣服，一直待到晚上九點半', cur.st.turn)
      cur = t21
      aiCommands(r, t21, 'T21')
      const delivered = t21.st.events.filter((e) => e.type === 'order_delivered')
      extra.t21 = { delivered: delivered.map((e) => ({ turn: e.turn, p: e.payload })), items: t21.s.items, containers: t21.s.containers, facts: factsOf(t21), inbox: t21.s.inbox }
      expect.soft(t21.s.items.some((x) => /連身洋裝.*@待收包裹/.test(x)), '[引擎] 6：老小區的待收包裹有連身洋裝').toBe(true)
      expect.soft(t21.s.containers.some((x) => /待收包裹@old_compound/.test(x)), '[引擎] 6：待收包裹在老小區').toBe(true)
      expect.soft(t21.s.orders.length, '[引擎] 6：訂單送達後清掉').toBe(0)
      const inv21 = await panelText(page, '物品', '物品')
      expect.soft(inv21, '[引擎] 6：物品分頁有待收包裹').toContain('待收包裹')
      if (!/(包裹|快遞|洋裝)/.test(t21.body)) r.flag('T21 送達那一輪的正文沒提到包裹')
      await S('13-parcel')

      // ===== 3b 章節之後再問火鍋（記憶掛點）=====
      const t22 = await turn(r, 'T22', '敲敲周以寧的房門，問她週六的火鍋還算數嗎', cur.st.turn)
      cur = t22
      aiCommands(r, t22, 'T22')
      extra.t22 = { chapters: t22.s.chapters, participants: t22.brief?.participants, body: t22.body.slice(0, 1200) }
      const p22 = r.narrationPrompt('T22')
      extra.t22prompt = { hasHotpot: /火鍋/.test(p22), hasPhoneMemory: /和周以寧的手機訊息/.test(p22), excerpt: (p22.match(/.{0,80}(週六|火鍋).{0,80}/g) ?? []).slice(0, 6) }
      if (!t22.s.chapters.length) r.flag(`T22 還沒有章節（records ${t22.st.records.length}）`)
      if (!/(火鍋|週六|周六|商圈)/.test(t22.body)) r.flag('T22 正文好像不記得週六火鍋')

      // ===== 10 存讀檔 =====
      const before10 = snap(await savedState(page, () => true))
      const ui10 = { msgs: await phoneAppText(page, '訊息'), online: await phoneAppText(page, '網購'), inv: await panelText(page, '物品', '物品'), cal: await panelText(page, '行事曆', '行事曆').catch(() => '') }
      await quickSave(page)
      await page.getByRole('button', { name: '離開', exact: true }).click()
      await expect(page.getByRole('button', { name: '讀取存檔' })).toBeVisible()
      await loadSave(page)
      const after10 = snap(await savedState(page, () => true))
      for (const k of ['turn', 'time', 'location', 'scene', 'accounts', 'contacts', 'log', 'inbox', 'calendar', 'opened', 'orders', 'deals', 'items', 'chapters'] as const) {
        expect.soft(JSON.stringify(after10[k]), `[引擎] 10：存讀檔後 ${k} 相同`).toBe(JSON.stringify(before10[k]))
      }
      const ui10b = { msgs: await phoneAppText(page, '訊息'), online: await phoneAppText(page, '網購'), inv: await panelText(page, '物品', '物品'), cal: await panelText(page, '行事曆', '行事曆').catch(() => '') }
      for (const k of ['msgs', 'online', 'inv', 'cal'] as const) expect.soft(ui10b[k], `[引擎] 10：讀檔後畫面 ${k} 相同`).toBe(ui10[k])
      r.turns.push({ label: 'T10-reload', before: before10 })
      await S('14-after-reload')

      // ===== 11 手機版 =====
      await page.setViewportSize({ width: 412, height: 915 })
      await page.waitForTimeout(300)
      const openSide = async () => {
        const b = page.getByRole('button', { name: '狀態欄', exact: true })
        if (await b.isVisible()) await b.click()
      }
      const closeSide = async () => {
        const b = page.getByRole('button', { name: '收起側欄' })
        if (await b.isVisible()) await b.click()
      }
      await phoneGrid(page)
      await openSide()
      await S('m-02-apps')
      const noOverflow = async (root: ReturnType<Page['locator']>) =>
        root.evaluate((el) => Array.from(el.querySelectorAll('*')).every((x) => (x as HTMLElement).getBoundingClientRect().right <= window.innerWidth + 1))
      expect.soft(await noOverflow(grid(page)), '[引擎] 手機版：App 格沒有超出畫面').toBe(true)
      await jsClick(appIcon(page, '訊息'))
      await S('m-03-messages')
      await jsClick(grid(page).getByTestId('app-back'))
      await jsClick(appIcon(page, '網購'))
      await S('m-04-online')
      expect.soft(await noOverflow(grid(page)), '[引擎] 手機版：網購沒有超出畫面').toBe(true)
      await closeSide()
      await openPanel(page, '購物', '這裡的店').catch(async () => {
        await safeClose(page)
      })
      if (await dlg(page).count()) {
        await S('m-05-shop-here')
        expect.soft(await noOverflow(dlg(page)), '[引擎] 手機版：購物面板沒有超出畫面').toBe(true)
        await closeDlg(page)
      }
      // 聊天中的輸入框與橫幅（手機版）：打一句訊息
      await openSide()
      await phoneApp(page, '訊息')
      const secM = grid(page).locator('[data-testid="panel-section"]', { hasText: '周以寧' })
      await jsClick(secM.locator('summary, h4, .phead').first())
      await jsClick(secM.getByTestId('panel-button').filter({ hasText: '傳訊息' }))
      await secM.getByTestId('panel-ask').locator('input').fill('我在家，妳回來了嗎？')
      await secM.getByTestId('panel-ask').locator('input').press('Enter')
      await closeSide()
      const t23 = await sendStaged(r, 'T23', '手機版：傳訊息給周以寧「我在家，妳回來了嗎？」', cur.st.turn)
      cur = t23
      aiCommands(r, t23, 'T23')
      await S('m-06-chat')
      expect.soft(t23.s.scene, '[引擎] 手機版：進入手機訊息').toBe(`phone_chat:${ZHOU}`)
      const bannerBox = await banner(page).boundingBox()
      expect.soft(bannerBox ? bannerBox.x + bannerBox.width : 999, '[引擎] 手機版：橫幅沒有超出畫面').toBeLessThanOrEqual(413)
      await page.setViewportSize({ width: 1366, height: 860 })
    } finally {
      await finalize()
    }
  })
})
