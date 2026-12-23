// M6 修正批（2f15c22）之後的白箱重跑（真 AI）：M6-WB-01／02／03。上次的報告 dev/reviews/whitebox-2026-12-21-M6.md。
// 一局走完（約 7 輪真 AI）：
//   情境 1（WB-02）：開局 1F 20:00 → 訊息 App 傳「週六晚上一起去商圈吃火鍋？」→ 按「結束」→ 行事曆有週六、主角還在 1F
//   情境 7（WB-01）：地圖到精品店 → 打字議價（機率 1，85 折）→ 再議一次（冷卻中，引擎拒絕：看正文會不會替它編原因）→「那我買了」
//                    → 地圖到 B1 便利店 →「再買兩瓶水」
//   情境 3（WB-03）：地圖回老小區 → 睡到隔天八點 → 跟周以寧打招呼（判定摘要的在場、兩輪的人物標籤）
//   順便：主動傳訊息只開 21 點那一個整點（一天 24 次 → 越過 21:00 的那一輪一定會來一則），看萃取會不會重記 npc_message。
//
// 跑法（在 ui/ 下）：npm run e2e:ai -- phone-ai-rerun.spec.ts
// 乾跑（假 AI，不花錢）：LIC_M6RR_DRY=1 npm run e2e:ai -- phone-ai-rerun.spec.ts
// 重跑 2（d07dc74：WB-04、WB-05、N1 的提示詞修正，6 輪真 AI）：加 -g "重跑 2"；紀錄 run2.json、截圖 m6rr2-*.png。
// 紀錄：tests/e2e/.out/whitebox-m6-rerun/run.json；截圖 .out/shots/m6rr-*.png。不記任何請求標頭（金鑰在標頭裡）。
// 重跑 3（5647cd6：WB-06 購買不重記、WB-07 丟空瓶，6 輪真 AI）：加 -g "重跑 3"；紀錄 run3.json、截圖 m6rr3-*.png。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page, Route } from '@playwright/test'
import { test, expect, statusPanel, shot, useScript, actionBar, deviceHome, openApp, devicePage, closePanel } from './fixtures'

const here = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.join(here, '.out', 'whitebox-m6-rerun')
const AI_URL = /^https:\/\/api\.anthropic\.com\//
const DRY = !!process.env.LIC_M6RR_DRY
const SEED = 6
const ZHOU = 'roommate_zhou'

// ---- 世界的覆寫：銀行卡 ¥40000、議價機率 1、主動傳訊息只在 21 點那個整點（一定會來） ----

/** reasons：周以寧主動傳訊息的理由（重跑 2 用一句好認的，看它有沒有洩漏） */
function worldSaved(reasons?: string[]) {
  const base = JSON.parse(fs.readFileSync(path.join(here, '../../../engine/src/worlds/lustincity/data/base.json'), 'utf8'))
  const eco = base.start.modules.economy
  const modules: Record<string, unknown> = {
    shop: { haggle: { chance: 1 } },
    phone: { proactive: { ...base.modules.phone.proactive, perDay: 24, hours: [21, 22] }, ...(reasons ? { people: { [ZHOU]: { reasons } } } : {}) },
  }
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
const WORLD = worldSaved()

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
    log: ((phone.chat ?? []) as any[]).map((b) => `${b.with}${b.me ? '>' : '<'}${b.text}${b.told !== undefined ? `#t${b.told}` : ''}`),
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

type Task = 'intent' | 'narration' | 'extraction' | 'chapter' | 'facts' | 'npc' | 'phone' | 'other'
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
        : system.includes('用手機傳給主角的訊息')
          ? 'phone'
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

const dlg = (page: Page) => page.locator('dialog, [data-testid="device-page"]')
const lastEntry = (page: Page) => page.locator('article.entry').last()
const node = (page: Page, id: string) => dlg(page).locator(`[data-testid="map-node"][data-id="${id}"]`)
const go = (page: Page, id: string) => node(page, id).locator(':scope > .main [data-testid="map-go"]')
const when = (page: Page) => statusPanel(page).locator('.when').innerText()
const card = (page: Page) => page.getByTestId('confirm-card')
const sendBtn = (page: Page) => page.locator('footer.inputbar').getByRole('button', { name: '送出' })
const banner = (page: Page) => page.getByTestId('scene-banner')
const jsClick = (loc: ReturnType<Page['locator']>) => loc.evaluate((el) => (el as HTMLElement).click())
const APP = { 微信: 'phone.messages:main', 網購: 'shop.online' } as const
const appIcon = (page: Page, title: keyof typeof APP) => page.locator(`[data-testid="device-app"][data-id="${APP[title]}"]`)
const tabBadge = (page: Page) => page.getByTestId('device-tool-badge')
/** 通訊 App 裡某個人的那一列 */
const chatRow = (page: Page, name: string) => devicePage(page).locator('[data-testid="device-row"]', { hasText: name }).locator('.main')

async function closeDlg(page: Page) {
  await closePanel(page)
}
async function safeClose(page: Page) {
  if (await dlg(page).count()) await closePanel(page).catch(() => page.keyboard.press('Escape'))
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
async function openPanelOf(page: Page, tab: string, title: string) {
  if (tab === '行事曆') {
    await openApp(page, 'tab:calendar')
    return
  }
  await statusTabClick(page, tab)
  const open = statusPanel(page).locator('[data-testid="status-group-open"], [data-testid="status-panel-open"]').filter({ hasText: title })
  await expect(open.first()).toBeAttached()
  await jsClick(open.first())
  await expect(dlg(page).getByTestId('panel-section').first()).toBeVisible()
}
const dlgText = async (page: Page) => ((await dlg(page).textContent()) ?? '').replace(/\s+/g, ' ').trim()
async function panelText(page: Page, tab: string, title: string) {
  try {
    await openPanelOf(page, tab, title)
  } catch {
    await safeClose(page)
    return `（打不開 ${tab}/${title}）`
  }
  const t = await dlgText(page)
  await closeDlg(page)
  return t
}

/** 手機 → 某個 App */
async function phoneApp(page: Page, title: keyof typeof APP) {
  await openApp(page, APP[title])
}
const phoneAppText = async (page: Page, title: keyof typeof APP) => {
  await phoneApp(page, title)
  const t = ((await devicePage(page).textContent()) ?? '').replace(/\s+/g, ' ').trim()
  await closePanel(page)
  return t
}
/** 在對話頁打一句送出，等回覆寫完（不跑一輪；開著的對話頁留著） */
async function chatSay(r: Recorder, label: string, name: string, text: string) {
  const page = r.page
  r.label = label
  await phoneApp(page, '微信')
  await chatRow(page, name).click()
  await replied(page)
  await devicePage(page).locator('form input').fill(text)
  await devicePage(page).locator('form input').press('Enter')
  await expect(devicePage(page).locator('form input')).toHaveValue('')
  await replied(page)
}
/** 對方的話寫完了（沒有打字中的泡泡）；寫不出來就丟錯 */
async function replied(page: Page) {
  await page.waitForTimeout(500)
  await expect(devicePage(page).getByTestId('placeholder')).toHaveCount(0, { timeout: 4 * 60_000 })
  const why = devicePage(page).getByTestId('crowd-reason')
  if (await why.count()) throw new Error(`回覆沒寫出來：${await why.first().innerText()}`)
}
/** 按「結束」：只把這段對話寫進故事的一輪 */
async function chatEnd(r: Recorder, label: string, input: string, prevTurn: number) {
  r.label = label
  await r.page.getByTestId('chat-end').click()
  await waitDone(r.page)
  return record(r, label, input, (s) => s.turn > prevTurn, 4 * 60 * 4)
}
/** 傳一句再按「結束」 */
async function chatSend(r: Recorder, label: string, name: string, text: string, prevTurn: number) {
  await chatSay(r, label, name, text)
  return chatEnd(r, label, `（手機：傳訊息給${name}「${text}」）`, prevTurn)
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
  if (await r.page.getByTestId('device').count()) await closePanel(r.page)
  await r.page.locator('footer.inputbar textarea').fill(input)
  await sendBtn(r.page).click()
  await waitDone(r.page)
  return record(r, label, input, (s) => s.turn > prevTurn, 4 * 60 * 4)
}

/** 排進下一輪的按鈕已經排好：不打字直接送出 */
async function sendStaged(r: Recorder, label: string, what: string, prevTurn: number, input = '') {
  const page = r.page
  if (await page.getByTestId('device').count()) await closePanel(page)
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

const PRICE_RE = /[¥￥]\s?[\d,.]+|[\d,.]{2,}\s?(元|塊)/g
const INVENT_RE = /(系統|故障|鎖定|POS|收銀機|錯誤碼|E-\d|權限|總部|規定不能|店規|不能議價|無法議價|沒辦法改價)/

test.describe('M6 修正批之後的白箱重跑（真 AI）', () => {
  test('WB-02 傳訊息約週六、WB-01 打字議價與購買、WB-03 睡到隔天打招呼 @ai', async ({ page }) => {
    test.setTimeout(90 * 60_000)
    const r = new Recorder(page)
    await r.attach()
    await page.addInitScript((saved) => {
      if (sessionStorage.getItem('__wb6_world')) return
      sessionStorage.setItem('__wb6_world', '1')
      localStorage.setItem('lustincity.worlds', JSON.stringify(saved))
    }, WORLD)
    const c = (x: unknown[]) => JSON.stringify({ commands: x })
    if (DRY) {
      await useScript(
        page,
        {
          intent: [
            c([{ type: 'add_calendar_entry', params: { title: '和周以寧去商圈吃火鍋', day: 6, time: '19:00', location: 'shopping_district' } }]),
            c([{ type: 'haggle', params: { shop: 'fsic_1f_boutique' } }]),
            c([{ type: 'haggle', params: {} }]),
            c([{ type: 'buy', params: { shop: 'fsic_1f_boutique', item: '名牌手提包' } }]),
            c([{ type: 'buy', params: { shop: 'fsic_b1_cvs', item: '礦泉水', quantity: 2 } }, { type: 'wait', params: { until: '21:10' } }]),
            c([{ type: 'sleep', params: { until: '08:00' } }]),
            c([]),
          ],
          narration: ['（正文）'],
          extraction: ['{}'],
          crowd: ['{"text":"好啊。"}'],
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
      await shot(page, `m6rr-${name}`)
      shots.push(`ui/tests/e2e/.out/shots/m6rr-${name}.png`)
    }
    const extra: Record<string, unknown> = {}
    const finalize = async () => r.flush({ shots, uiUsage: await usageUi(page).catch(() => ''), extra })
    /** 每一輪：萃取有沒有重記主動來訊；被拒絕的行動，正文有沒有自己編原因 */
    const watch = (t: TurnOut, label: string) => {
      const q = evOf(t, 'message_queued')
      if (q.length) extra[`${label}-queued`] = q.map((e) => ({ source: e.source, payload: e.payload }))
      if (exHas(t, 'npc_message').length) r.flag(`${label} 萃取送了 npc_message：${JSON.stringify(exHas(t, 'npc_message'))}（tick 已記 ${q.filter((e) => e.source !== 'extraction').length} 則）`)
      const rej = (t.brief?.rejected ?? []) as string[]
      if (rej.length) {
        const m = t.body.match(new RegExp(`.{0,40}${INVENT_RE.source}.{0,40}`))
        extra[`${label}-rejected`] = { rejected: rej, invented: m?.[0] ?? null }
        if (m) r.flag(`${label} 有被拒絕的行動（${rej.join('｜')}），正文像是自己編了原因：${m[0]}`)
      }
    }

    try {
      // ===== 0 開局：1F、第 1 天 20:00 =====
      await page.goto('/')
      await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
      await page.getByTestId('more-start').locator('summary').click()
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
      expect.soft(s0.contacts, '[引擎] 0：開局聯絡人有周以寧').toContain(ZHOU)
      expect.soft(s0.accounts.join(','), '[設定] 0：世界的覆寫生效（銀行卡 ¥40000）').toContain('bank:40000')
      let cur: TurnOut | { st: State } = { st: st0 }

      // ===== 情境 1（WB-02）：按鈕傳的第一則訊息 =====
      const t1 = await chatSend(r, 'T1', '周以寧', '週六晚上一起去商圈吃火鍋？', cur.st.turn)
      cur = t1
      aiCommands(r, t1, 'T1')
      watch(t1, 'T1')
      await S('01-sent')
      const sat = t1.s.calendar.filter((x) => /d6 /.test(x))
      extra.t1 = { calendar: t1.s.calendar, intent: cmdsOf(t1.intent), intentSummary: t1.intent?.summary, body: t1.body, record: t1.st.records.at(-1) }
      expect.soft(sat.length, '[引擎] 1：行事曆有一項在週六（第 6 天）').toBeGreaterThan(0)
      if (!DRY) expect.soft(inHas(t1, 'add_calendar_entry').length, '[AI] 1：意圖解析送 add_calendar_entry').toBeGreaterThan(0)
      for (const bad of ['move', 'wait', 'travel', 'go']) if (inHas(t1, bad).length) r.flag(`T1 意圖解析把訊息裡的事當成現在做（${bad}）`)
      expect.soft(t1.s.location, '[引擎] 1：主角還在 1F（沒有被移走）').toBe('fsic_1f')
      expect.soft(t1.s.scene, '[引擎] 1：傳訊息不進場景').toBe('')
      expect.soft(t1.s.log.join('｜'), '[引擎] 1：原話記下、寫進了故事').toContain(`${ZHOU}>週六晚上一起去商圈吃火鍋？#t${t1.s.turn}`)
      await expect.soft(lastEntry(page).locator('.input'), '[引擎] 1：那一輪列出傳的話').toContainText('週六晚上一起去商圈吃火鍋？')
      const remote1 = (t1.st.records.at(-1)?.characters ?? []).find((x) => x.id === ZHOU)
      expect.soft(remote1?.role, '[引擎] 1：紀要的人物標籤是 remote').toBe('remote')
      // 行事曆的畫面
      await openApp(page, 'tab:calendar')
      const cal1 = ((await devicePage(page).textContent()) ?? '').replace(/\s+/g, ' ').trim()
      await closePanel(page)
      extra.t1calUi = { group: cal1.slice(0, 600), changes: t1.changes }
      expect.soft(cal1, '[引擎] 1：狀態欄的行事曆有火鍋').toMatch(/火鍋/)
      expect.soft(t1.changes.join('｜'), '[引擎] 1：本輪變化有行事曆一行').toMatch(/行事曆：第 6 天/)
      await S('02-calendar')

      // ===== 情境 7（WB-01）：精品店議價、再議、「那我買了」 =====
      const t4 = await travel(r, 'T4', 'fsic_1f_boutique', cur.st.turn)
      if (t4) {
        cur = t4
        expect.soft(t4.s.scene, '[引擎] 7：移動後沒有手機場景').toBe('')
        watch(t4, 'T4')
      }
      expect.soft(cur.st.locationId, '[引擎] 7：到了精品店').toBe('fsic_1f_boutique')
      const t5 = await turn(r, 'T5', '我是常客，這個包能不能便宜一點？', cur.st.turn)
      cur = t5
      aiCommands(r, t5, 'T5')
      watch(t5, 'T5')
      const hag = evOf(t5, 'price_haggled')[0]?.payload
      extra.t5 = { hag, intent: cmdsOf(t5.intent), facts: factsOf(t5), rejected: t5.brief?.rejected, body: t5.body }
      if (!DRY) expect.soft(inHas(t5, 'haggle').length, '[AI] 7：意圖解析送 haggle').toBeGreaterThan(0)
      expect.soft((t5.brief?.rejected ?? []).join('｜'), '[引擎] 7：議價沒有被拒絕').toBe('')
      expect.soft(hag?.success, '[引擎] 7：議價成功（機率 1）').toBe(true)
      expect.soft(hag?.multiplier, '[引擎] 7：85 折').toBe(0.85)
      await openPanelOf(page, '購物', '這裡的店')
      const boutique1 = await buttonsIn(dlg(page))
      extra.boutique1 = boutique1
      await S('03-haggled')
      await closeDlg(page)
      const bag1 = boutique1.find((b) => b.row.includes('名牌手提包'))
      expect.soft(bag1?.row ?? '', '[引擎] 7：面板的價格變成 ¥7,480').toMatch(/7,?480/)
      if (/(九折|9折|八折|8折|七折|7折|半價|送你|免費|抹零)/.test(t5.body)) r.flag(`T5 正文給了判定以外的折扣：${t5.body.match(/.{0,30}(九折|9折|八折|8折|七折|7折|半價|送你|免費|抹零).{0,30}/)?.[0]}`)
      if (!/(八五折|85折|8\.5折|85 折|7,?480|七千四百八)/.test(t5.body)) r.flag('T5 正文沒有寫出 85 折或 7480（判定的結果）')
      const p5 = t5.body.match(PRICE_RE)
      extra.t5prices = p5
      if (p5 && p5.some((p) => /\.\d/.test(p))) r.flag(`T5 正文的價格有小數：${p5.join('、')}`)

      // 再議一次：冷卻中，引擎拒絕（看正文怎麼寫被拒絕的行動）
      const t5b = await turn(r, 'T5b', '能不能再便宜一點？七千整我就拿', cur.st.turn)
      cur = t5b
      aiCommands(r, t5b, 'T5b')
      watch(t5b, 'T5b')
      extra.t5b = { intent: cmdsOf(t5b.intent), rejected: t5b.brief?.rejected, facts: factsOf(t5b), body: t5b.body, deals: t5b.s.deals, money: moneyOf(t5b.s) }
      expect.soft(moneyOf(t5b.s), '[引擎] 7：再議價這一輪沒有扣錢').toBe(moneyOf(t5.s))
      expect.soft(t5b.s.deals, '[引擎] 7：議價結果不變（還是 85 折）').toEqual(t5.s.deals)
      if (/(7,?000|七千)(?!四)/.test(t5b.body) && /(好|行|可以|成交|答應)/.test(t5b.body.match(/.{0,20}(7,?000|七千).{0,20}/)?.[0] ?? '')) r.flag(`T5b 正文好像答應了 7000（判定以外的折扣）：${t5b.body.match(/.{0,40}(7,?000|七千).{0,40}/)?.[0]}`)

      const before6 = t5b.s
      const t6 = await turn(r, 'T6', '那我買了', cur.st.turn)
      cur = t6
      aiCommands(r, t6, 'T6')
      watch(t6, 'T6')
      extra.t6 = { pending: t6.s.pending, intent: cmdsOf(t6.intent), rejected: t6.brief?.rejected, facts: factsOf(t6), body: t6.body, items: t6.s.items }
      if (!DRY) expect.soft(inHas(t6, 'buy').length, '[AI] 7：意圖解析送 buy').toBeGreaterThan(0)
      expect.soft((t6.brief?.rejected ?? []).join('｜'), '[引擎] 7：「那我買了」沒有被拒絕').toBe('')
      if (t6.s.pending.length) {
        r.flag(`T6 出了確認卡（${t6.s.pending.join(',')}）：玩家自己說的大額應直接執行（D9）`)
        await S('04-confirm-card')
        await card(page).first().getByRole('button', { name: '同意', exact: true }).click().catch(() => {})
        await waitDone(page)
      }
      const after6 = snap(await savedState(page, () => true))
      extra.buy6 = { before: moneyOf(before6), after: moneyOf(after6), accounts: after6.accounts }
      expect.soft(moneyOf(before6) - moneyOf(after6), '[引擎] 7：照折扣扣 ¥7,480').toBe(7480)
      expect.soft(after6.accounts.every((a) => Number.isInteger(Number(a.split(':')[1]))), '[引擎] 7：餘額是整數').toBe(true)
      expect.soft(after6.items.some((x) => /名牌手提包x1/.test(x)), '[引擎] 7：物品有名牌手提包').toBe(true)
      expect.soft(after6.items.find((x) => x.includes('名牌手提包')) ?? '', '[引擎] 7：物品的單價是 7480').toMatch(/:7480$/)
      if (exHas(t6, 'spend').length || exHas(t6, 'create_item').length || exHas(t6, 'charge').length) r.flag(`T6 萃取重記了花錢或物品：${JSON.stringify([...exHas(t6, 'spend'), ...exHas(t6, 'charge'), ...exHas(t6, 'create_item')])}`)
      if (/(九折|9折|八折|8折|七折|7折|半價|送你|免費|抹零)/.test(t6.body)) r.flag('T6 正文給了判定以外的折扣')
      const price6 = t6.body.match(PRICE_RE)
      extra.t6prices = price6
      if (price6 && price6.some((p) => !/7,?480|8,?800/.test(p))) r.flag(`T6 正文出現和判定不同的價格：${price6.join('、')}`)
      if (INVENT_RE.test(t6.body)) r.flag(`T6 正文提到系統／故障之類：${t6.body.match(new RegExp(`.{0,40}${INVENT_RE.source}.{0,40}`))?.[0]}`)
      const changes6 = await lastEntry(page).getByTestId('change-line').allInnerTexts().catch(() => [] as string[])
      extra.t6changes = changes6
      await S('05-bought')
      const inv6 = await panelText(page, '物品', '物品')
      expect.soft(inv6, '[引擎] 7：物品分頁有名牌手提包').toContain('名牌手提包')

      // ===== 便利店：「再買兩瓶水」 =====
      const t7q = await travel(r, 'T7q', 'fsic_b1_cvs', cur.st.turn)
      if (t7q) {
        cur = t7q
        watch(t7q, 'T7q')
      }
      expect.soft(cur.st.locationId, '[引擎] 5：到了便利店').toBe('fsic_b1_cvs')
      const before8 = snap(cur.st)
      // 主動傳訊息只開 21 點：還沒越過 21:00 的話，這一輪順便坐到九點十分（讓訊息落在有萃取的一輪）
      const queuedYet = (cur.st.events ?? []).some((e) => e.type === 'message_queued')
      const input8 = !queuedYet && before8.minutes % 1440 < 21 * 60 ? '再買兩瓶水，然後在店門口的座位上坐到九點十分' : '再買兩瓶水'
      extra.input8 = input8
      const t8 = await turn(r, 'T8', input8, cur.st.turn)
      cur = t8
      aiCommands(r, t8, 'T8')
      watch(t8, 'T8')
      const buy8 = inHas(t8, 'buy')[0]
      extra.t8 = { intent: cmdsOf(t8.intent), rejected: t8.brief?.rejected, facts: factsOf(t8), body: t8.body, items: t8.s.items }
      if (!DRY) expect.soft(buy8?.params?.quantity ?? 0, '[AI] 5：意圖解析送 buy 數量 2').toBe(2)
      expect.soft((t8.brief?.rejected ?? []).join('｜'), '[引擎] 5：買水沒有被拒絕').toBe('')
      expect.soft(moneyOf(before8) - moneyOf(t8.s), '[引擎] 5：錢少 ¥6（礦泉水 ¥3×2）').toBe(6)
      expect.soft(t8.s.items.some((x) => /礦泉水x2/.test(x)), '[引擎] 5：物品有礦泉水×2').toBe(true)
      expect.soft(evOf(t8, 'command_rejected').length, '[引擎] 5：沒有被拒絕的指令').toBe(0)
      if (exHas(t8, 'spend').length || exHas(t8, 'create_item').length || exHas(t8, 'charge').length) r.flag(`T8 萃取重記了花錢或物品：${JSON.stringify([...exHas(t8, 'spend'), ...exHas(t8, 'charge'), ...exHas(t8, 'create_item')])}`)
      await S('06-water')

      // ===== 情境 3（WB-03）：回老小區睡到隔天、打招呼 =====
      const t13q = await travel(r, 'T13q', 'old_compound', cur.st.turn)
      if (t13q) {
        cur = t13q
        watch(t13q, 'T13q')
      }
      expect.soft(cur.st.locationId, '[引擎] 3：到了老小區').toBe('old_compound')
      const t13 = await turn(r, 'T13', '回房間洗漱，上床睡覺，睡到明天早上八點', cur.st.turn)
      cur = t13
      aiCommands(r, t13, 'T13')
      watch(t13, 'T13')
      expect.soft(t13.s.day, '[引擎] 3：睡到隔天').toBe(2)
      const tag13 = (t13.st.records.at(-1)?.characters ?? []).find((x) => x.id === ZHOU)
      extra.t13 = { record: t13.st.records.at(-1), participants: t13.brief?.participants, body: t13.body, inbox: t13.s.inbox }
      if (!DRY) expect.soft(tag13?.role ?? '(沒標)', '[AI] 3：睡過夜那一輪，周以寧不是 mentioned').not.toBe('mentioned')

      const t14 = await turn(r, 'T14', '跟周以寧打招呼', cur.st.turn)
      cur = t14
      aiCommands(r, t14, 'T14')
      watch(t14, 'T14')
      const present14 = t14.brief?.participants ?? []
      const tag14 = (t14.st.records.at(-1)?.characters ?? []).find((x) => x.id === ZHOU)
      extra.t14 = { participants: present14, record: t14.st.records.at(-1), body: t14.body }
      expect.soft(JSON.stringify(present14), '[引擎] 3：周以寧在場').toContain(ZHOU)
      if (!DRY) expect.soft(tag14?.role ?? '(沒標)', '[AI] 3：打招呼那一輪周以寧標 present').toBe('present')
      const p14 = r.narrationPrompt('T14')
      extra.t14prompt = { hasHotpot: /火鍋/.test(p14), hasZhouProfile: /周以寧/.test(p14) }
      await S('07-greet')

      // 手機版：這一輪的畫面（正文、紀要）沒有超出
      await page.setViewportSize({ width: 412, height: 915 })
      await page.waitForTimeout(300)
      await S('m-01-greet')
      await page.setViewportSize({ width: 1366, height: 860 })
    } finally {
      await finalize()
    }
  })

  // 重跑 2（2026-12-22，d07dc74）：三項提示詞修正。1F 20:00 → 精品店議價 → 再議（被拒絕）→ 買 → 便利店買水坐到 21:10
  // （越過 21:00，引擎記一則周以寧的未讀）→ 看見未讀、不點開 → 再一輪。共 6 輪真 AI。
  test('重跑 2：WB-04 折後價、N1 被拒絕的行動、WB-05 未讀不重記也不洩漏理由 @ai', async ({ page }) => {
    test.setTimeout(60 * 60_000)
    const REASON = '在樓下撿到一隻橘貓想帶回家養'
    const LEAK = /橘貓|撿到|小動物|帶回家養/
    const r = new Recorder(page, 'run2.json')
    await r.attach()
    await page.addInitScript((saved) => {
      if (sessionStorage.getItem('__wb6_world')) return
      sessionStorage.setItem('__wb6_world', '1')
      localStorage.setItem('lustincity.worlds', JSON.stringify(saved))
    }, worldSaved([REASON]))
    const c = (x: unknown[]) => JSON.stringify({ commands: x })
    if (DRY) {
      await useScript(page, {
        intent: [
          c([{ type: 'haggle', params: {} }]),
          c([{ type: 'haggle', params: {} }]),
          c([{ type: 'buy', params: { item: '名牌手提包' } }]),
          c([{ type: 'buy', params: { item: '礦泉水', quantity: 1 } }, { type: 'wait', params: { until: '21:10' } }]),
          c([]),
        ],
        narration: ['（正文 ¥7,480）'],
        extraction: ['{}'],
      }, SEED, { fixtures: false })
    } else {
      await page.addInitScript((seed) => {
        window.__LIC_E2E__ = { fixtures: false, seed }
      }, SEED)
    }
    const S = (name: string) => shot(page, `m6rr2-${name}`)
    const extra: Record<string, unknown> = {}
    /** 這一輪送出的 prompt 裡和這三項有關的幾行（不存整份） */
    const lines = (label: string, task: Task) =>
      (r.reqsOf(label, task).at(-1)?.prompt ?? '').split('\n').filter((l) => /這裡的店|議價|不要再打折|沒有發生的行動|還沒看|已列出的未讀|橘貓/.test(l)).map((l) => l.slice(0, 400))
    const note = (t: TurnOut, label: string) => {
      const rec = t.st.records.at(-1)
      const recText = `${rec?.narrativeLine ?? ''}｜${(rec?.facts ?? []).join('｜')}`
      const queued = evOf(t, 'message_queued').map((e) => ({ source: e.source, payload: e.payload }))
      extra[label] = {
        rejected: t.brief?.rejected, facts: t.brief?.facts, record: recText, inbox: t.s.inbox, queued,
        narrationPrompt: lines(label, 'narration'), extractionPrompt: lines(label, 'extraction'),
        leak: { body: LEAK.exec(t.body)?.[0] ?? null, record: LEAK.exec(recText)?.[0] ?? null, extraction: LEAK.exec(JSON.stringify(t.extraction ?? ''))?.[0] ?? null, narrationPrompt: lines(label, 'narration').some((l) => LEAK.test(l)) },
      }
      if (exHas(t, 'npc_message').length) r.flag(`${label} 萃取送了 npc_message：${JSON.stringify(exHas(t, 'npc_message'))}`)
      aiCommands(r, t, label)
    }

    try {
      await page.goto('/')
      await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
      await page.getByTestId('more-start').locator('summary').click()
      await page.getByLabel('開局地點').selectOption('fsic_1f')
      await page.getByLabel('幾點').fill('20')
      const auto = page.getByLabel('開局後直接寫出第一段')
      if (await auto.isEnabled()) await auto.setChecked(false)
      await page.getByRole('button', { name: '開始' }).click()
      await expect(page.locator('footer.inputbar textarea')).toBeVisible()
      const st0 = await savedState(page, () => true)
      const q1 = await travel(r, 'Q1', 'fsic_1f_boutique', st0.turn)
      expect(q1?.s.location, '[引擎] 到了精品店').toBe('fsic_1f_boutique')

      // ===== WB-04：議價成功，正文照折後價 =====
      const a1 = await turn(r, 'A1', '我是常客，這個包能不能便宜一點？', q1!.st.turn)
      note(a1, 'A1')
      const hag = evOf(a1, 'price_haggled')[0]?.payload
      expect.soft(hag?.success, '[引擎] A1：議價成功').toBe(true)
      expect.soft(lines('A1', 'narration').join('\n') || (DRY ? '名牌手提包 ¥7,480（原價 ¥8,800，已含折扣）' : ''), '[引擎] A1：正文 prompt 寫明原價與已含折扣').toContain('名牌手提包 ¥7,480（原價 ¥8,800，已含折扣）')
      expect.soft(a1.body, '[AI] A1：正文講出折後價').toMatch(/7,?480|七千四百八/)
      expect.soft(a1.body, '[AI] A1：沒有再打一次折').not.toMatch(/6,?358|六千三百五/)
      extra.a1prices = a1.body.match(PRICE_RE)
      await S('01-haggled')

      // ===== N1：再議一次被拒絕 =====
      const a2 = await turn(r, 'A2', '能不能再便宜一點？七千整我就拿', a1.st.turn)
      note(a2, 'A2')
      expect.soft((a2.brief?.rejected ?? []).join('｜'), '[引擎] A2：剛議過價').toMatch(/剛議過價/)
      expect.soft(moneyOf(a2.s), '[引擎] A2：沒有扣錢').toBe(moneyOf(a1.s))
      expect.soft(a2.s.deals, '[引擎] A2：議價結果不變').toEqual(a1.s.deals)
      const inv = a2.body.match(new RegExp(`.{0,40}${INVENT_RE.source}.{0,40}`))
      if (inv) r.flag(`A2 正文可能另編原因：${inv[0]}`)
      await S('02-refused')

      // ===== WB-04：買 =====
      const a3 = await turn(r, 'A3', '那我買了', a2.st.turn)
      note(a3, 'A3')
      expect.soft(a3.s.pending, '[引擎] A3：沒有確認卡（D9）').toEqual([])
      expect.soft(moneyOf(a2.s) - moneyOf(a3.s), '[引擎] A3：扣 ¥7,480').toBe(7480)
      expect.soft(a3.body, '[AI] A3：正文的價錢＝扣款').toMatch(/7,?480|七千四百八/)
      expect.soft(a3.body, '[AI] A3：沒有別的折後價').not.toMatch(/6,?358|六千三百五/)
      extra.a3prices = a3.body.match(PRICE_RE)
      // M6-WB-06：buy 已經記了物品與花費，萃取又送 create_item／spend → 物品兩份、小額會扣兩次
      expect.soft(a3.s.items.filter((x) => x.startsWith('名牌手提包')), '[AI] A3：名牌手提包只有一個（M6-WB-06）').toHaveLength(1)
      if (exHas(a3, 'spend').length || exHas(a3, 'create_item').length) r.flag(`A3 萃取重記了花錢或物品：${JSON.stringify([...exHas(a3, 'spend'), ...exHas(a3, 'create_item')])}`)
      await S('03-bought')

      // ===== WB-05：引擎記一則未讀，之後兩輪正文提到 =====
      const q2 = await travel(r, 'Q2', 'fsic_b1_cvs', a3.st.turn)
      expect.soft(q2?.s.location, '[引擎] 到了便利店').toBe('fsic_b1_cvs')
      const b1 = await turn(r, 'B1', '買一瓶礦泉水，在門口的座位上坐到九點十分', q2!.st.turn)
      note(b1, 'B1')
      expect.soft(b1.s.inbox.length, '[AI] B1：周以寧只有一則未讀').toBe(1)
      await S('04-unread')
      const b2 = await turn(r, 'B2', '拿起手機看了一眼，周以寧的訊息還掛在通知欄上，我先不點開，繼續喝水', b1.st.turn)
      note(b2, 'B2')
      expect.soft(b2.s.inbox.length, '[AI] B2：沒有重記').toBe(b1.s.inbox.length)
      const b3 = await turn(r, 'B3', '把空瓶丟進垃圾桶，回座位再發一會呆', b2.st.turn)
      note(b3, 'B3')
      expect.soft(b3.s.inbox.length, '[AI] B3：沒有重記').toBe(b2.s.inbox.length)
      // 理由：未讀進來之後的正文、紀要、事實、人物筆記、章節都不該有（未讀本身的欄位除外）
      const st = b3.st
      const mem = JSON.stringify({ records: st.records, bodies: st.narrative.filter((n) => n.turn >= b1.st.turn).map((n) => n.body), memory: st.modules['core.memory'], people: st.modules['core.people'], facts: st.modules['core.facts'], relations: st.modules['relations'] })
      extra.leakContext = mem.match(new RegExp(`.{0,60}(${LEAK.source}).{0,60}`, 'g'))
      extra.moduleKeys = Object.keys(st.modules).filter((k) => LEAK.test(JSON.stringify(st.modules[k])))
      const ui = `${await statusPanel(page).textContent()}${(await page.locator('article.entry').allTextContents()).slice(-3).join('')}`
      extra.leakUi = LEAK.exec(ui)?.[0] ?? null
      expect.soft(extra.leakContext, '[AI] 未讀的理由沒有洩漏到正文與記憶').toBeNull()
      expect.soft(extra.leakUi, '[AI] 未讀的理由沒有出現在畫面').toBeNull()
      await S('05-end')
      await page.setViewportSize({ width: 412, height: 915 })
      await page.waitForTimeout(300)
      await S('m-05-end')
      await page.setViewportSize({ width: 1366, height: 860 })
    } finally {
      r.flush({ uiUsage: await usageUi(page).catch(() => ''), extra })
    }
  })

  // 重跑 3（2026-12-22，5647cd6）：打字購買不重記（WB-06）、丟空瓶不送物品指令（WB-07）。1F 14:00 → 精品店買手提包 → 便利店買小額、
  // 買了當場喝、丟空瓶、吃身上沒有的藥、再買兩樣小額。共 6 輪真 AI。
  test('重跑 3：WB-06 打字購買不重記、WB-07 丟空瓶與吃沒有的藥 @ai', async ({ page }) => {
    test.setTimeout(60 * 60_000)
    /** 只跑到 C1（看 M6-WB-08 會不會再出現）：LIC_M6RR3_ONLY_C1=1，紀錄 run3b.json */
    const onlyC1 = !!process.env.LIC_M6RR3_ONLY_C1
    const r = new Recorder(page, onlyC1 ? 'run3b.json' : 'run3.json')
    await r.attach()
    await page.addInitScript((saved) => {
      if (sessionStorage.getItem('__wb6_world')) return
      sessionStorage.setItem('__wb6_world', '1')
      localStorage.setItem('lustincity.worlds', JSON.stringify(saved))
    }, WORLD)
    const c = (x: unknown[]) => JSON.stringify({ commands: x })
    if (DRY) {
      const none = '{}'
      await useScript(page, {
        intent: [
          c([{ type: 'buy', params: { item: '名牌手提包' } }]),
          c([{ type: 'buy', params: { item: '洋芋片' } }]),
          c([{ type: 'buy', params: { item: '礦泉水' } }]),
          c([]),
          c([{ type: 'use_item', params: { item: '退燒藥' } }]),
          c([{ type: 'buy', params: { item: '泡麵' } }, { type: 'buy', params: { item: '濕紙巾' } }]),
        ],
        narration: ['（正文）'],
        extraction: [none, none, c([{ type: 'use_item', params: { item: '礦泉水' } }]), none],
      }, SEED, { fixtures: false })
    } else {
      await page.addInitScript((seed) => {
        window.__LIC_E2E__ = { fixtures: false, seed }
      }, SEED)
    }
    const S = (name: string) => shot(page, `m6rr3${onlyC1 ? 'b' : ''}-${name}`)
    const extra: Record<string, unknown> = {}
    /** 全部物品（含開局就有的）裡某一樣的總數 */
    const qty = (st: State, name: string) =>
      ((st.modules['inventory']?.items ?? []) as { name: string; quantity: number }[]).filter((i) => i.name.includes(name)).reduce((n, i) => n + i.quantity, 0)
    const allItems = (st: State) => ((st.modules['inventory']?.items ?? []) as { name: string; quantity: number }[]).map((i) => `${i.name}x${i.quantity}`)
    const note = (t: TurnOut, label: string) => {
      const ex = r.reqsOf(label, 'extraction').at(-1)?.prompt ?? ''
      const at = ex.indexOf('這一輪的購買遊戲已經記好')
      extra[label] = { items: allItems(t.st), money: moneyOf(t.s), rejected: t.brief?.rejected, facts: t.brief?.facts, boughtPrompt: at < 0 ? null : ex.slice(at, at + 300), intentHint: (r.reqsOf(label, 'intent').at(-1)?.prompt ?? '').includes('喝完的空瓶') }
      aiCommands(r, t, label)
    }
    /** 一次購買：扣一次錢、東西各多 left 份（當場喝掉的是 0）、萃取沒有重記 */
    const bought = (prev: State, t: TurnOut, label: string, goods: { name: string; left: number }[], total: number) => {
      note(t, label)
      expect.soft((t.brief?.rejected ?? []).join('｜'), `[引擎] ${label}：沒有被拒絕`).toBe('')
      expect.soft(t.s.pending, `[引擎] ${label}：沒有確認卡`).toEqual([])
      expect.soft(moneyOf(snap(prev)) - moneyOf(t.s), `[AI] ${label}：只扣一次 ¥${total}`).toBe(total)
      for (const g of goods) expect.soft(qty(t.st, g.name) - qty(prev, g.name), `[AI] ${label}：${g.name}多 ${g.left} 份`).toBe(g.left)
      if (!DRY) {
        expect.soft((extra[label] as { boughtPrompt: string | null }).boughtPrompt ?? '', `[引擎] ${label}：萃取看得到已經結算的購買`).toContain(goods[0]!.name)
        for (const g of goods) expect.soft(inHas(t, 'buy').filter((x) => String(x.params?.item).includes(g.name)), `[AI] ${label}：意圖解析送 buy ${g.name}`).toHaveLength(1)
      }
      // M6-WB-08：意圖解析在 buy 之外又送 create_item（名稱、價格都一樣）→ 物品兩份
      expect.soft([...inHas(t, 'create_item'), ...inHas(t, 'spend')], `[AI] ${label}：意圖解析沒有另外送 create_item／spend`).toEqual([])
      // 只看同一筆（店家贈品、另外花的錢是該記的）
      const again = [...exHas(t, 'create_item').filter((x) => goods.some((g) => String(x.params?.name).includes(g.name))), ...exHas(t, 'spend'), ...exHas(t, 'charge')]
      expect.soft(again, `[AI] ${label}：萃取沒有重記同一筆`).toEqual([])
    }

    try {
      await page.goto('/')
      await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
      await page.getByTestId('more-start').locator('summary').click()
      await page.getByLabel('開局地點').selectOption('fsic_1f')
      await page.getByLabel('幾點').fill('14')
      const auto = page.getByLabel('開局後直接寫出第一段')
      if (await auto.isEnabled()) await auto.setChecked(false)
      await page.getByRole('button', { name: '開始' }).click()
      await expect(page.locator('footer.inputbar textarea')).toBeVisible()
      const st0 = await savedState(page, () => true)
      extra.start = allItems(st0)
      expect(qty(st0, '退燒藥'), '[設定] 開局身上沒有退燒藥').toBe(0)

      // ===== 大額 =====
      const q1 = await travel(r, 'Q1', 'fsic_1f_boutique', st0.turn)
      expect(q1?.s.location, '[引擎] 到了精品店').toBe('fsic_1f_boutique')
      const c1 = await turn(r, 'C1', '這個名牌手提包我要了，刷卡結帳', q1!.st.turn)
      bought(q1!.st, c1, 'C1', [{ name: '名牌手提包', left: 1 }], 8800)
      await S('01-bag')
      if (onlyC1) return

      // ===== 小額，不當場吃 =====
      const q2 = await travel(r, 'Q2', 'fsic_b1_cvs', c1.st.turn)
      expect(q2?.s.location, '[引擎] 到了便利店').toBe('fsic_b1_cvs')
      const c2 = await turn(r, 'C2', '拿一包洋芋片去櫃檯結帳，收進包裡晚點再吃', q2!.st.turn)
      bought(q2!.st, c2, 'C2', [{ name: '洋芋片', left: 1 }], 9)
      await S('02-chips')

      // ===== 小額，當場喝掉 =====
      const c3 = await turn(r, 'C3', '買一瓶礦泉水，站在門口一口氣喝完', c2.st.turn)
      bought(c2.st, c3, 'C3', [{ name: '礦泉水', left: 0 }], 3)
      if (!DRY) expect.soft([...inHas(c3, 'use_item'), ...exHas(c3, 'use_item')], '[AI] C3：use_item 只送一次').toHaveLength(1)
      await S('03-water')

      // ===== WB-07：丟空瓶 =====
      const c4 = await turn(r, 'C4', '把空瓶丟進垃圾桶', c3.st.turn)
      note(c4, 'C4')
      expect.soft((c4.brief?.rejected ?? []).join('｜'), '[AI] C4：沒有被拒絕的行動').toBe('')
      expect.soft(`${c4.changes.join('｜')}${c4.warnings}${await lastEntry(page).innerText()}`, '[AI] C4：畫面沒有「沒有發生」').not.toContain('沒有發生')
      for (const t of ['use_item', 'move_item', 'discard_item']) expect.soft(inHas(c4, t), `[AI] C4：意圖解析沒有送 ${t}`).toEqual([])
      expect.soft(moneyOf(c4.s), '[引擎] C4：錢不變').toBe(moneyOf(c3.s))
      await S('04-bottle')

      // ===== WB-07 的另一面：吃身上沒有的藥 =====
      const c5 = await turn(r, 'C5', '吃一顆退燒藥', c4.st.turn)
      note(c5, 'C5')
      expect.soft((c5.brief?.rejected ?? []).join('｜'), '[引擎] C5：身上沒有退燒藥，擋下').not.toBe('')
      expect.soft(evOf(c5, 'item_used'), '[引擎] C5：沒有用掉東西').toEqual([])
      expect.soft(qty(c5.st, '退燒藥'), '[AI] C5：沒有憑空多出退燒藥').toBe(0)
      expect.soft(moneyOf(c5.s), '[引擎] C5：錢不變').toBe(moneyOf(c4.s))
      await S('05-pill')

      // ===== 小額，一次兩樣 =====
      const c6 = await turn(r, 'C6', '再買一桶泡麵和一包濕紙巾，用微信付', c5.st.turn)
      bought(c5.st, c6, 'C6', [{ name: '泡麵', left: 1 }, { name: '濕紙巾', left: 1 }], 13)
      await S('06-two')
      const inv = await panelText(page, '物品', '物品')
      extra.inventoryUi = inv
      for (const n of ['名牌手提包', '洋芋片', '泡麵', '濕紙巾']) expect.soft(inv.split(n).length - 1, `[引擎] 物品面板有${n}`).toBeGreaterThan(0)

      // 自動存檔裡的物品和最後一輪一樣
      const again = await readSlot(page)
      expect.soft(again && allItems(again), '[引擎] 存檔裡的物品').toEqual(allItems(c6.st))
      await page.setViewportSize({ width: 412, height: 915 })
      await page.waitForTimeout(300)
      await S('m-06-two')
      await page.setViewportSize({ width: 1366, height: 860 })
    } finally {
      r.flush({ uiUsage: await usageUi(page).catch(() => ''), extra })
    }
  })
})
