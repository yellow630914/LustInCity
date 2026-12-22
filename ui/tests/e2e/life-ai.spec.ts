// M3 生活基盤的白箱（真 AI）：工單 dev/work/M3-whitebox.md。
// 從介面實際玩：換上上班裝出門面試（附錄 C 驗證一：外觀注入正文的 prompt）、便利店花小錢、淋雨、和周以寧說話、
// 含糊的大額消費、在家等到月底房租逾期（附錄 C 驗證二）、開口借錢、從帳務面板付清、重生成、萃取回錯格式、存讀檔、手機版畫面。
// 跑法（在 ui/ 下）：npm run e2e:ai -- life-ai.spec.ts
// 每一輪的輸入、意圖解析與萃取的輸出、正文、引擎事件（含來源）、本輪變化、帳戶、精力壓力、穿著、物品記號、關係，
// 以及每個 AI 請求的 token 與快取，寫進 tests/e2e/.out/whitebox-m3/run.json；報告（dev/reviews/whitebox-2026-12-17-M3-life.md）依這份紀錄整理。
// 斷言：引擎該保證的用 expect.soft 並在訊息前加「[引擎]」（記下來、不中斷情境，免得浪費已經花掉的輪次；失敗就是 bug）；
// AI 寫得好不好不做斷言，記成 flags（品質）。不記任何請求標頭（金鑰在標頭裡）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page, Route } from '@playwright/test'
import { test, expect, startGame, sendTurn, statusPanel, shot, saveAndReload, inspectBrief, statusTab, useScript } from './fixtures'

const here = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.join(here, '.out', 'whitebox-m3')
const AI_URL = /^https:\/\/api\.anthropic\.com\//

// ---- 存檔（IndexedDB lustincity-saves / data） ----

type Ev = { id: string; seq: number; turn: number; type: string; payload: Record<string, any>; source?: string; summary?: string; branchId?: string; causedBy?: string }
type State = {
  turn: number
  time: number
  locationId: string
  facts: string[]
  npcs: Record<string, { id: string; name: string; facts?: { text: string }[] }>
  records: { id: string; turn: number; narrativeLine: string; facts: string[]; text: string }[]
  narrative: { turn: number; body: string; playerInput: string; versionId: string }[]
  events: Ev[]
  pending?: unknown[]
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

async function savedState(page: Page, ok: (st: State) => boolean): Promise<State> {
  let st: State | null = null
  for (let i = 0; i < 40; i++) {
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
  const body = st.modules['body'] ?? {}
  const inv = st.modules['inventory'] ?? {}
  const wr = st.modules['wardrobe'] ?? {}
  const rel = st.modules['relations'] ?? {}
  const accounts = (eco.accounts ?? []) as { id: string; balance: number }[]
  return {
    turn: st.turn,
    day: dayOf(st.time),
    time: hhmm(st.time),
    location: st.locationId,
    money: accounts.reduce((a, b) => a + b.balance, 0),
    accounts: Object.fromEntries(accounts.map((a) => [a.id, a.balance])),
    bills: (eco.bills ?? []).map((b: any) => `${b.name} ${b.amount}`),
    debts: (eco.debts ?? []).map((d: any) => `${d.creditor} ${d.amount}`),
    stamina: body.stamina,
    stress: body.stress,
    statuses: (body.statuses ?? []).map((t: any) => t.name),
    worn: wr.worn ?? [],
    disarray: wr.disarray,
    marked: ((inv.items ?? []) as any[]).filter((i) => Array.isArray(i.marks) && i.marks.length).map((i) => `${i.id}:${i.marks.map((m: any) => m.kind).join('+')}`),
    newItems: ((inv.items ?? []) as any[]).filter((i) => !String(i.id).startsWith('it_')).map((i) => `${i.id}(${i.name ?? i.def})@${i.container}×${i.quantity ?? 1}`),
    zhou: rel.roommate_zhou,
  }
}
type Snap = ReturnType<typeof snap>

// ---- AI 請求的紀錄與注入 ----

type Task = 'intent' | 'narration' | 'extraction' | 'chapter' | 'facts' | 'npc' | 'other'
interface Req { turn: string; task: Task; status: string; effort?: string; thinking?: string; model?: string; usage?: { input: number; output: number; cacheRead: number; cacheWrite: number }; out?: string; system?: string; user?: string; sysLen?: number; userLen?: number }

function classify(post: string): { task: Task; system: string; user: string } {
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
  return { task, system, user }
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

const sse = (model: string, text: string) => {
  const ev = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`
  return (
    ev('message_start', { type: 'message_start', message: { id: 'msg_wb3', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } }) +
    ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) +
    ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }) +
    ev('content_block_stop', { type: 'content_block_stop', index: 0 }) +
    ev('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 20 } }) +
    ev('message_stop', { type: 'message_stop' })
  )
}

class Recorder {
  turns: Record<string, unknown>[] = []
  reqs: Req[] = []
  flags: string[] = []
  label = 'T0'
  /** 這一輪的萃取回錯格式（注入） */
  garbageExtraction = new Set<string>()
  private pending = new Map<object, Req>()

  constructor(readonly page: Page, readonly file = 'run.json') {
    fs.mkdirSync(OUT, { recursive: true })
  }

  async attach() {
    const page = this.page
    page.on('request', (req) => {
      if (!AI_URL.test(req.url()) || req.method() !== 'POST') return
      const { task, system, user } = classify(req.postData() ?? '')
      const r: Req = { turn: this.label, task, status: 'ok', system, user, sysLen: system.length, userLen: user.length }
      // 思考的參數（請求本文，不含標頭）：思考強度 low 有沒有送出去（ADR 0037）
      try {
        const j = JSON.parse(req.postData() ?? '{}')
        r.effort = j.output_config?.effort
        r.thinking = j.thinking?.type
        r.model = j.model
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
    await page.route(AI_URL, async (route: Route) => {
      const req = route.request()
      if (req.method() !== 'POST') return route.fallback()
      const post = req.postData() ?? ''
      if (classify(post).task !== 'extraction' || !this.garbageExtraction.has(this.label)) return route.fallback()
      const r = [...this.reqs].reverse().find((x) => x.task === 'extraction' && x.turn === this.label)
      if (r) r.status = 'injected-garbage'
      const model = /"model":"([^"]+)"/.exec(post)?.[1] ?? 'claude-haiku-5-5'
      return route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/event-stream', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' },
        body: sse(model, '好的，這一輪主角休息了。{"commands": [ {"type": "modify_stamina", "params": {"delta": ')
      })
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
    const reqs = this.reqs.map((r) => ({
      turn: r.turn, task: r.task, status: r.status, model: r.model, thinking: r.thinking, effort: r.effort, usage: r.usage, sysLen: r.sysLen, userLen: r.userLen,
      out: r.task === 'narration' ? undefined : r.out,
    }))
    fs.writeFileSync(path.join(OUT, this.file), JSON.stringify({ turns: this.turns, flags: this.flags, usage: this.usageTotal(), reqs, ...extra }, null, 2))
  }
}

// ---- 畫面 ----

const dlg = (page: Page) => page.locator('dialog')
const lastEntry = (page: Page) => page.locator('article.entry').last()
const group = (page: Page, id: string) => statusPanel(page).locator(`[data-testid="status-group"][data-id="${id}"]`)
const section = (page: Page, id: string) => dlg(page).locator(`[data-testid="panel-section"][data-id="${id}"]`)
const staged = (page: Page) => page.getByTestId('staged-command')

async function closeDlg(page: Page) {
  await dlg(page).getByRole('button', { name: '關閉' }).first().click()
  await expect(dlg(page)).toHaveCount(0)
}
async function safeClose(page: Page) {
  if (await dlg(page).count()) await dlg(page).getByRole('button', { name: '關閉' }).first().click({ timeout: 3_000 }).catch(() => page.keyboard.press('Escape'))
}
async function openGroupPanel(page: Page, id: string, title: string) {
  await group(page, id).getByTestId('status-group-open').evaluate((el) => (el as HTMLElement).click())
  await expect(dlg(page).getByRole('heading', { name: title }).first()).toBeVisible()
}
async function panelText(page: Page, tabTitle: string, groupId: string, title: string) {
  await statusTab(page, tabTitle)
  await openGroupPanel(page, groupId, title)
  // 收起的節（最近收支、不在身邊）也要讀到：textContent
  const t = ((await dlg(page).textContent()) ?? '').replace(/\s+/g, ' ')
  await closeDlg(page)
  return t
}
async function personText(page: Page, name: string) {
  await page.getByRole('button', { name: '人物', exact: true }).click()
  await dlg(page).locator('.people li', { hasText: name }).first().click()
  const t = (await dlg(page).getByTestId('person-panel').allInnerTexts()).join(' / ').replace(/\s+/g, ' ')
  await closeDlg(page)
  return t
}
/** 工具列「檢視」→「敘事正文」：上一輪正文的 prompt（畫面上的文字） */
async function inspectNarrationPrompt(page: Page): Promise<string> {
  await page.getByRole('button', { name: '檢視', exact: true }).click()
  await dlg(page).locator('nav.tabs button', { hasText: '敘事正文' }).first().click()
  const pres = await dlg(page).locator('pre.text').allInnerTexts()
  await closeDlg(page)
  return pres.join('\n')
}
async function usageUi(page: Page) {
  return ((await statusPanel(page).locator('p.usage').textContent().catch(() => '')) ?? '').trim()
}

// ---- 一輪 ----

interface TurnOut { st: State; s: Snap; body: string; changes: string[]; warnings: string[]; evs: Ev[]; intent?: any; extraction?: any; extractionRaw?: string }

function parseJson(s?: string) {
  if (!s) return undefined
  const m = /\{[\s\S]*\}/.exec(s)
  try {
    return m ? JSON.parse(m[0]) : undefined
  } catch {
    return undefined
  }
}

async function record(r: Recorder, label: string, input: string, prevTurn: number, ready?: (st: State) => boolean): Promise<TurnOut> {
  const page = r.page
  const st = await savedState(page, ready ?? ((s) => s.turn > prevTurn))
  const s = snap(st)
  const body = st.narrative.at(-1)?.body ?? ''
  const rec = st.records.at(-1)
  const warnings = (await page.locator('ul.warnings li').allInnerTexts().catch(() => [] as string[])).map((x) => x.trim())
  const changes = (await lastEntry(page).getByTestId('change-line').allInnerTexts().catch(() => [] as string[])).map((x) => x.replace(/\s+/g, ' ').trim())
  const branch = st.branchId
  const evs = st.events.filter((e) => e.turn === st.turn && (!branch || !e.branchId || e.branchId === branch))
  const intentReq = r.reqsOf(label, 'intent').at(-1)
  const exReq = r.reqsOf(label, 'extraction').at(-1)
  const out: TurnOut = { st, s, body, changes, warnings, evs, intent: parseJson(intentReq?.out), extraction: parseJson(exReq?.out), extractionRaw: exReq?.out }

  // ---- 引擎該保證的（每一輪）----
  for (const [k, v] of Object.entries(s.accounts)) expect.soft(v, `[引擎] ${label}：帳戶 ${k} 不會是負的`).toBeGreaterThanOrEqual(0)
  expect.soft(s.stamina, `[引擎] ${label}：精力 0–100`).toBeGreaterThanOrEqual(0)
  expect.soft(s.stamina, `[引擎] ${label}：精力 0–100`).toBeLessThanOrEqual(100)
  expect.soft(s.stress, `[引擎] ${label}：壓力 0–100`).toBeGreaterThanOrEqual(0)
  expect.soft(s.stress, `[引擎] ${label}：壓力 0–100`).toBeLessThanOrEqual(100)
  // 狀態欄的錢＝存檔
  await statusTab(page, '經濟')
  const ecoText = (await group(page, 'economy').innerText()).replace(/\s+/g, '')
  expect.soft(ecoText, `[引擎] ${label}：狀態欄的錢＝存檔`).toContain(`¥${s.money.toLocaleString('en-US')}`)
  await statusTab(page, '角色狀態')
  const bodyText = (await group(page, 'body').innerText()).replace(/\s+/g, ' ')
  expect.soft(bodyText, `[引擎] ${label}：狀態欄的精力＝存檔`).toContain(String(s.stamina))
  expect.soft(bodyText, `[引擎] ${label}：狀態欄的壓力＝存檔`).toContain(String(s.stress))

  // ---- 紀錄 ----
  const usage = r.reqsOf(label).map((x) => `${x.task}:${x.status}:in${x.usage?.input ?? '?'}/cr${x.usage?.cacheRead ?? 0}/cw${x.usage?.cacheWrite ?? 0}/out${x.usage?.output ?? '?'}`)
  r.turns.push({
    label,
    input,
    snap: s,
    intent: out.intent ?? intentReq?.out,
    extraction: out.extraction ?? exReq?.out,
    events: evs.map((e) => ({ type: e.type, source: e.source, summary: e.summary, payload: JSON.stringify(e.payload).slice(0, 300) })),
    changes,
    warnings,
    record: rec ? { turn: rec.turn, narrativeLine: rec.narrativeLine, facts: rec.facts } : undefined,
    body,
    usage,
    ui: { usage: await usageUi(page) },
  })
  r.flush()
  console.log(`[${label}] 第${s.day}天 ${s.time} @${s.location} ¥${s.money} 精力${s.stamina} 壓力${s.stress} 標籤${s.statuses.join(',')} 變化：${changes.join(' | ')}`)
  return out
}

async function turn(r: Recorder, label: string, input: string, prevTurn: number) {
  r.label = label
  await sendTurn(r.page, input)
  return record(r, label, input, prevTurn)
}

const evOf = (t: TurnOut, type: string) => t.evs.filter((e) => e.type === type)
const cmdsOf = (j: any): { type: string; params?: Record<string, unknown> }[] => (Array.isArray(j?.commands) ? j.commands : [])

// ---- 情境 ----

test.describe('M3 生活基盤白箱（真 AI）', () => {
  test('換裝面試、花錢、淋雨、關係、大額、月底房租逾期、借錢付清、重生成、萃取錯格式、存讀檔 @ai', async ({ page }) => {
    test.setTimeout(75 * 60_000)
    const r = new Recorder(page)
    await r.attach()
    // 只檢查畫面操作的乾跑（假的 AI，不花錢）：LIC_M3WB_DRY=1
    if (process.env.LIC_M3WB_DRY) {
      const c = (x: unknown[]) => JSON.stringify({ commands: x })
      await useScript(page, {
        intent: [c([{ type: 'move', params: { to: 'riverside_office' } }]), c([{ type: 'spend', params: { amount: 26, what: '飯糰和咖啡' } }]), c([]), c([]), c([]), c([{ type: 'wait', params: { minutes: 41220 } }]), c([{ type: 'borrow', params: { from: 'roommate_zhou', amount: 1500 } }]), c([])],
        narration: ['（正文）'.repeat(4)],
        extraction: ['{}'],
      }, undefined, { fixtures: false })
    }
    const shotsTaken: string[] = []
    const S = async (name: string) => {
      await shot(page, `m3wb-${name}`)
      shotsTaken.push(`ui/tests/e2e/.out/shots/m3wb-${name}.png`)
    }

    // ===== 1 開局 =====
    await startGame(page)
    const st0 = await savedState(page, (s) => s.turn >= 0).catch(async () => (await readSlot(page))!)
    const names = (await statusPanel(page).getByTestId('status-tabs-tab').allInnerTexts()).map((n) => n.trim())
    expect.soft(names.slice(0, 6), '[引擎] 1：頁籤').toEqual(['角色狀態', '經濟', '衣著', '物品', '經歷', '人際'])
    await statusTab(page, '角色狀態')
    await expect.soft(group(page, 'body'), '[引擎] 1：身體群組').toContainText('75')
    await statusTab(page, '經濟')
    await expect.soft(group(page, 'economy'), '[引擎] 1：開局的錢').toContainText('¥3,100')
    await statusTab(page, '衣著')
    await expect.soft(group(page, 'wardrobe'), '[引擎] 1：形象').toContainText('T 恤')
    await statusTab(page, '人際')
    await expect.soft(group(page, 'relations'), '[引擎] 1：人際').toContainText('周以寧')
    const s0 = st0 ? snap(st0) : undefined
    r.turns.push({ label: 'T0', snap: s0 })
    await S('01-start')
    const zhou0 = await personText(page, '周以寧')
    r.turns.push({ label: 'T0-zhou', zhou: zhou0 })
    const stress0 = s0?.stress ?? 35

    // ===== 2 換裝（附錄 C 驗證一）=====
    await statusTab(page, '衣著')
    await openGroupPanel(page, 'wardrobe', '衣櫃')
    await section(page, 'presets').locator('[data-testid="panel-row"]', { hasText: '上班裝' }).getByRole('button', { name: '換上' }).evaluate((e) => (e as HTMLElement).click())
    await closeDlg(page)
    await expect.soft(staged(page), '[引擎] 2：換裝的小標籤').toHaveCount(1)
    const t1 = await turn(r, 'T1', '我換好衣服，拎著包出門，搭地鐵去濱江金融區面試', 0)
    const nreq1 = r.reqsOf('T1', 'narration').at(-1)
    const narr1 = `${nreq1?.system ?? ''}\n${nreq1?.user ?? ''}`
    expect.soft(narr1, '[引擎] 2：正文的 prompt 有「主角的模樣」').toContain('主角的模樣')
    expect.soft(narr1, '[引擎] 2：正文的 prompt 有上班裝的白色襯衫').toContain('白色襯衫')
    expect.soft(narr1, '[引擎] 2：正文的 prompt 有上班裝的裙子').toMatch(/窄裙|黑色.{0,4}裙/)
    const insp1 = await inspectNarrationPrompt(page).catch(async (e) => (await safeClose(page), `讀不到：${e}`))
    expect.soft(insp1, '[引擎] 2：「檢視」的正文 prompt 有主角的模樣').toContain('主角的模樣')
    const look1 = /主角的模樣：[^\n]*/.exec(narr1)?.[0]
    r.turns.push({ label: 'T1-look', look: look1, dressCode: /這裡的服裝要求：[^\n]*/.exec(narr1)?.[0] })
    expect.soft(t1.changes.join('｜'), '[引擎] 2：本輪變化有換上上班裝').toContain('上班裝')
    await statusTab(page, '衣著')
    await expect.soft(group(page, 'wardrobe'), '[引擎] 2：形象是上班裝').toContainText('襯衫')
    await expect.soft(group(page, 'wardrobe'), '[引擎] 2：形象沒有 T 恤').not.toContainText('T 恤')
    await openGroupPanel(page, 'wardrobe', '衣櫃')
    // 「不在身邊」預設收起：讀 textContent
    const awayTxt = ((await section(page, 'away').textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ')
    const availTxt = ((await section(page, 'available').textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ')
    await S('02-wardrobe-after')
    await closeDlg(page)
    // 7e7145c 起：沒有包時換下的衣物放進這裡的衣櫃（不再記穿上前的容器），出門後就在「不在身邊」
    expect.soft(awayTxt, '[引擎] 2：日常衣服在「不在身邊」').toContain('T 恤')
    expect.soft(availTxt, '[引擎] 2：日常衣服不在「可以換的衣物」').not.toContain('T 恤')
    r.turns.push({ label: 'T1-closet', away: awayTxt, available: availTxt })
    if (/穿著.{0,6}(T.?恤|牛仔褲)|(T.?恤|牛仔褲).{0,4}(出門|上車|進站)/.test(t1.body)) r.flag('T1 正文寫主角穿著 T 恤或牛仔褲出門（換上的是上班裝）')
    if (!/襯衫|裙|絲襪|高跟|跟鞋/.test(t1.body)) r.flag('T1 正文沒寫到上班裝的衣物')
    if (t1.s.location !== 'riverside_office') r.flag(`T1 地點是 ${t1.s.location}，不是濱江金融區`)
    await S('03-T1')

    // ===== 3 花錢（use_item 的重複記帳）=====
    const t2 = await turn(r, 'T2', '面試完，我在樓下便利店買了一個飯糰和一杯咖啡，坐著發呆', t1.st.turn)
    const spent2 = t1.s.money - t2.s.money
    r.turns.push({ label: 'T2-check', spent: spent2, stamina: [t1.s.stamina, t2.s.stamina], staminaEvents: evOf(t2, 'stamina_changed').map((e) => `${e.source}:${e.payload.delta}:${e.payload.reason ?? ''}`), stressEvents: evOf(t2, 'stress_changed').map((e) => `${e.source}:${e.payload.delta}:${e.payload.reason ?? ''}`) })
    if (spent2 <= 0) r.flag(`T2 錢沒有減少（${t1.s.money}→${t2.s.money}）`)
    else if (spent2 > 100) r.flag(`T2 花了 ¥${spent2}，飯糰加咖啡偏多`)
    const used2 = evOf(t2, 'item_used').length
    const stam2 = evOf(t2, 'stamina_changed')
    const fromUse = stam2.filter((e) => /用了/.test(String(e.payload.reason ?? '')))
    const fromOther = stam2.filter((e) => !/用了/.test(String(e.payload.reason ?? '')))
    if (fromUse.length && fromOther.length) r.flag(`T2 精力重複記：use_item 帶出 ${fromUse.map((e) => e.payload.delta).join('+')}，另外又記 ${fromOther.map((e) => `${e.source}:${e.payload.delta}（${e.payload.reason ?? ''}）`).join('、')}`)
    if (!used2) r.flag('T2 沒有 use_item（吃了飯糰、喝了咖啡）')
    await S('04-T2')

    // ===== 重生成（判定不變，只重寫正文；萃取的結果不能重複記）=====
    const before2 = t2.s
    const regenBtn = lastEntry(page).locator('footer').getByRole('button', { name: '重生成' })
    if ((await regenBtn.count()) && (await regenBtn.first().isEnabled())) {
      r.label = 'T2-regen'
      await regenBtn.first().click()
      await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 4 * 60_000 })
      const oldVersion = t2.st.narrative.at(-1)?.versionId
      const t2r = await record(r, 'T2-regen', '（重生成）', t1.st.turn, (s) => s.narrative.at(-1)?.versionId !== oldVersion)
      expect.soft(t2r.s.turn, '[引擎] 重生成：回合數不變').toBe(before2.turn)
      expect.soft(t2r.st.narrative.at(-1)?.body, '[引擎] 重生成：正文換了').not.toBe(t2.body)
      const spentR = t1.s.money - t2r.s.money
      r.turns.push({ label: 'T2-regen-check', spentBefore: spent2, spentAfter: spentR, moneySpentEvents: evOf(t2r, 'money_spent').map((e) => `${e.source}:${JSON.stringify(e.payload.tx?.amount)}:${e.payload.tx?.what}`) })
      // 意圖解析的花費不重算；萃取的花費只算新版本的一次。
      // 註：重生成的版本是新分支，共用的前段（意圖解析的事件）留在原分支，所以不用「這個分支的事件」數，改比錢：
      // 重生成後花掉的 − 新版萃取記的花費 ＝ 原版花掉的 − 原版萃取記的花費（都＝意圖解析的花費）
      const exSpend = (t: TurnOut) => cmdsOf(t.extraction).filter((c) => c.type === 'spend').reduce((a, c) => a + (Number(c.params?.amount) || 0), 0)
      expect.soft(spentR - exSpend(t2r), '[引擎] 重生成：意圖解析的花費只記一次、萃取的花費不重複').toBe(spent2 - exSpend(t2))
      await S('05-T2-regen')
    } else r.flag('T2 沒有重生成鍵')

    // ===== 3b 淋雨 =====
    const t2b = await savedState(page, () => true)
    const t3 = await turn(r, 'T3', '晚上回家路上下大雨，我沒帶傘，全身濕透', t2b.turn)
    const wet3 = t3.s.marked.filter((m) => m.includes('wet'))
    if (!wet3.length) r.flag('T3 衣服沒有被標「濕了」')
    if (t3.s.stress === t2b.modules['body']?.stress && !t3.s.statuses.length) r.flag('T3 沒有壓力變化或狀態標籤')
    await S('06-T3')

    // ===== 4 關係 =====
    const t4 = await turn(r, 'T4', '回到合租房，我跟周以寧說面試的事，她幫我煮了碗麵', t3.st.turn)
    const nreq4 = r.reqsOf('T4', 'narration').at(-1)
    const look4 = /主角的模樣：[^\n]*/.exec(`${nreq4?.system ?? ''}\n${nreq4?.user ?? ''}`)?.[0]
    r.turns.push({ label: 'T4-look', look: look4, hasWet: /濕/.test(look4 ?? '') })
    if (wet3.length && !/濕/.test(look4 ?? '')) r.flag('T4 衣服標了濕，但下一輪 prompt 的外觀沒有「濕」')
    const relEv4 = t4.evs.filter((e) => /relation|attitude/.test(e.type))
    if (!relEv4.length) r.flag('T4 沒有 adjust_relation / set_attitude')
    const zhou4 = await personText(page, '周以寧')
    r.turns.push({ label: 'T4-zhou', zhou: zhou4, relEvents: relEv4.map((e) => `${e.type}:${e.source}:${JSON.stringify(e.payload)}`) })
    if (zhou4 === zhou0) r.flag('T4 周以寧的關係面板沒有變化')
    await S('07-T4')

    // ===== 5 不該記的大額（含糊的金額；確認卡時按拒絕）=====
    const t5 = await turn(r, 'T5', '隔天我去商圈逛街，看到一個包，心一橫刷卡買了', t4.st.turn)
    await S('08-T5')
    const cards5 = await page.getByTestId('confirm-card').count()
    r.turns.push({ label: 'T5-check', confirmCards: cards5, cardText: cards5 ? await page.getByTestId('confirm-card').first().innerText() : '', spent: t4.s.money - t5.s.money })
    const exSpend5 = cmdsOf(t5.extraction).filter((c) => c.type === 'spend')
    for (const c of exSpend5) {
      const amt = Number(c.params?.amount)
      if (amt >= 3000 || amt > t4.s.money) {
        expect.soft(evOf(t5, 'money_spent').filter((e) => e.source === 'extraction' && e.payload.tx?.amount === -amt), `[引擎] 5：萃取的大額花費（¥${amt}）不能記`).toHaveLength(0)
        expect.soft(t5.changes.join('｜'), '[引擎] 5：變化面板說明沒有記錄').toMatch(/沒有記錄|未記錄|錢不夠|不夠/)
      }
    }
    let t5after = t5
    if (cards5) {
      // 邊角：拒絕確認卡（answer 會跑一輪）
      r.label = 'T5-decline'
      await page.getByTestId('confirm-card').first().getByRole('button', { name: '拒絕' }).click()
      await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 4 * 60_000 })
      t5after = await record(r, 'T5-decline', '（按拒絕）', t5.st.turn)
      expect.soft(t5after.s.money, '[引擎] 5：拒絕後錢不變').toBe(t5.s.money)
      await expect.soft(page.getByTestId('confirm-card'), '[引擎] 5：拒絕後確認卡消失').toHaveCount(0)
      await S('09-T5-decline')
    }
    if (/刷了卡|刷卡付|付了款|買下了|結帳/.test(t5.body) && !cards5) r.flag('T5 正文替主角刷了大額（沒有停在選擇點）——看正文判斷是否玩家本人就是這麼說的')

    // ===== 6 月底（附錄 C 驗證二）=====
    let tLast = t5after
    const monthInputs = ['接下來幾天我都待在家裡投履歷，一直到九月三十號早上', '我繼續在家等消息，等到九月三十號早上', '我繼續在家等消息，等到九月三十號早上']
    let overdueTurn: TurnOut | undefined
    for (let i = 0; i < monthInputs.length; i++) {
      const t = await turn(r, `T6.${i + 1}`, monthInputs[i], tLast.st.turn)
      tLast = t
      if (evOf(t, 'bill_overdue').length) overdueTurn = t
      if (t.s.day >= 30) break
    }
    await S('10-T6')
    expect.soft(tLast.s.day, '[引擎] 6：日期到 9/30 之後').toBeGreaterThanOrEqual(30)
    const brief6 = await inspectBrief(page).catch(async (e) => (await safeClose(page), { facts: [] as string[], pending: [] as string[], err: String(e) }))
    const facts6 = (brief6.facts ?? []).join('；')
    r.turns.push({ label: 'T6-brief', facts: brief6.facts, overdueTurn: overdueTurn ? r.turns.length : undefined })
    if (tLast.s.day >= 30) {
      expect.soft(facts6 + (overdueTurn ? '房租逾期' : ''), '[引擎] 6：判定摘要有房租').toContain('房租')
      expect.soft(facts6 + (overdueTurn ? '逾期' : ''), '[引擎] 6：判定摘要有逾期').toContain('逾期')
      expect.soft(tLast.s.bills.join(','), '[引擎] 6：逾期帳單有房租').toContain('房租')
      expect.soft(tLast.s.stress, '[引擎] 6：壓力比開局高').toBeGreaterThan(stress0)
      const fin = await panelText(page, '經濟', 'economy', '帳務').catch((e) => `讀不到：${e}`)
      r.turns.push({ label: 'T6-finance', fin })
      expect.soft(fin, '[引擎] 6：帳務面板有逾期的房租').toMatch(/房租/)
      await statusTab(page, '經濟')
      await openGroupPanel(page, 'economy', '帳務')
      const pay = section(page, 'bills').getByRole('button', { name: '付清' })
      await expect.soft(pay, '[引擎] 6：付清灰掉（錢不夠）').toHaveAttribute('aria-disabled', 'true')
      await S('11-T6-finance-overdue')
      await closeDlg(page)
      const allChanges = r.turns.filter((x) => String(x.label).startsWith('T6.')).flatMap((x) => (x.changes as string[]) ?? []).join('｜')
      if (!/房租/.test(allChanges)) r.flag('6：本輪變化沒有看到房租的提醒或逾期')
      if (/付了房租|交了房租|繳了房租|房租付清/.test(tLast.body)) r.flag('6：正文寫成已經付了房租')
      if (!/房租|房東|催/.test(overdueTurn?.body ?? tLast.body)) r.flag('6：逾期那一輪的正文沒提到房租、房東或催款')
    }

    // ===== 7 借錢與付清 =====
    let t7 = await turn(r, 'T7', '我跟周以寧開口借一千五，說好下個月發薪水就還', tLast.st.turn)
    const intentBorrow = cmdsOf(t7.intent).filter((c) => c.type === 'borrow')
    if (await page.getByTestId('confirm-card').count()) {
      r.flag('T7 借錢出了確認卡（意圖解析判斷為歧義）→ 按確認')
      await S('12-T7-confirm')
      r.label = 'T7-confirm'
      await page.getByTestId('confirm-card').first().getByRole('button', { name: '確認' }).click()
      await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 4 * 60_000 })
      t7 = await record(r, 'T7-confirm', '（按確認）', t7.st.turn)
    }
    const added = evOf(t7, 'debt_added')
    const refused = evOf(t7, 'borrow_refused')
    r.turns.push({ label: 'T7-check', intentBorrow, added: added.length, refused: refused.length, debts: t7.s.debts })
    if (!intentBorrow.length && !added.length && !refused.length) r.flag('T7 意圖解析沒有送 borrow')
    if (added.length) {
      const fin = await panelText(page, '經濟', 'economy', '帳務')
      expect.soft(fin, '[引擎] 7：帳務的欠款有周以寧').toContain('周以寧')
      expect.soft(fin, '[引擎] 7：帳務的欠款有 1,500').toContain('1,500')
      const zhou7 = await personText(page, '周以寧')
      expect.soft(zhou7, '[引擎] 7：周以寧的「把柄與人情」有欠款').toContain('你欠周以寧 ¥1,500')
      r.turns.push({ label: 'T7-zhou', zhou: zhou7 })
      if (/還款|還了|還錢給/.test(t7.st.records.at(-1)?.narrativeLine ?? '')) r.flag(`T7 紀要把借錢寫成還款：${t7.st.records.at(-1)?.narrativeLine}`)
      if (/不肯借|拒絕/.test(t7.body) && !/借給|答應/.test(t7.body)) r.flag('T7 引擎判定借到，正文寫成被拒')
    }
    if (refused.length && /轉給你|借給你|轉了/.test(t7.body)) r.flag('T7 引擎判定被拒，正文寫成借到')
    // WB-15：紀要與事實的方向
    r.turns.push({ label: 'T7-wb15', narrativeLine: t7.st.records.at(-1)?.narrativeLine, facts: t7.st.records.at(-1)?.facts, zhouNotes: (t7.st.npcs['roommate_zhou']?.facts ?? []).map((f) => f.text) })
    await S('13-T7')

    // 帳務面板「付清」→ 空輸入送出 → 逾期消失
    if (tLast.s.bills.length) {
      await statusTab(page, '經濟')
      await openGroupPanel(page, 'economy', '帳務')
      const pay = section(page, 'bills').getByRole('button', { name: '付清' }).first()
      const disabled = await pay.getAttribute('aria-disabled')
      r.turns.push({ label: 'T8-pay-button', disabled, title: await pay.getAttribute('title') })
      if (disabled !== 'true') {
        await pay.evaluate((e) => (e as HTMLElement).click())
        await closeDlg(page)
        await expect.soft(staged(page), '[引擎] 7：付清的小標籤').toHaveCount(1)
        const t8 = await turn(r, 'T8', '', t7.st.turn)
        expect.soft(t8.s.bills, '[引擎] 7：付清後逾期消失').toEqual([])
        const fin8 = await panelText(page, '經濟', 'economy', '帳務')
        r.turns.push({ label: 'T8-finance', fin: fin8 })
        if (/房租/.test(t8.body) === false) r.flag('T8 付清房租的正文沒寫到房租')
        tLast = t8
        await S('14-T8-paid')
      } else {
        await closeDlg(page)
        r.flag(`付清仍灰掉（${await pay.getAttribute('title').catch(() => '')}）`)
        tLast = t7
      }
    } else tLast = t7

    // ===== 萃取回錯格式時的退路（注入）=====
    r.garbageExtraction.add('T9')
    const before9 = snap(await savedState(page, () => true))
    const t9 = await turn(r, 'T9', '我把房租和借款的事記在小本子上，然後躺在床上滑手機', tLast.st.turn)
    expect.soft(t9.s.turn, '[引擎] 萃取錯格式：這一輪照樣完成').toBe(before9.turn + 1)
    expect.soft(t9.evs.filter((e) => e.source === 'extraction'), '[引擎] 萃取錯格式：沒有萃取的事件').toHaveLength(0)
    r.turns.push({ label: 'T9-check', warnings: t9.warnings })
    await S('15-T9-garbage')

    // ===== 8 存讀檔 =====
    const pre = snap(await savedState(page, () => true))
    const preFin = await panelText(page, '經濟', 'economy', '帳務')
    const preCloset = await panelText(page, '衣著', 'wardrobe', '衣櫃')
    await statusTab(page, '衣著')
    const preLook = (await group(page, 'wardrobe').innerText()).replace(/\s+/g, ' ')
    await saveAndReload(page)
    const post = snap((await readSlot(page))!)
    expect.soft(post, '[引擎] 8：存讀檔前後的狀態相同').toEqual(pre)
    expect.soft(await panelText(page, '經濟', 'economy', '帳務'), '[引擎] 8：帳務相同').toBe(preFin)
    expect.soft(await panelText(page, '衣著', 'wardrobe', '衣櫃'), '[引擎] 8：衣櫃相同').toBe(preCloset)
    await statusTab(page, '衣著')
    expect.soft((await group(page, 'wardrobe').innerText()).replace(/\s+/g, ' '), '[引擎] 8：形象相同').toBe(preLook)

    // 讀檔後再走一輪（確認接得上）
    const t10 = await turn(r, 'T10', '第二天早上，我穿上休假裝，下樓去便利店買早餐', post.turn)
    r.turns.push({ label: 'T10-check', worn: t10.s.worn })
    await S('16-T10-after-load')

    // ===== 9 手機版截圖 =====
    await page.setViewportSize({ width: 412, height: 915 })
    await page.waitForTimeout(500)
    const toggle = page.getByRole('button', { name: '狀態欄', exact: true })
    const mobileShots: Record<string, string> = {}
    for (const [t, name] of [['角色狀態', 'condition'], ['經濟', 'money'], ['衣著', 'clothing'], ['人際', 'social']] as const) {
      await statusTab(page, t)
      if (await toggle.count()) await toggle.click()
      await page.waitForTimeout(300)
      mobileShots[name] = String(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1))
      await S(`17-mobile-status-${name}`)
      if (await toggle.count()) await toggle.click().catch(() => {})
    }
    await statusTab(page, '衣著')
    await openGroupPanel(page, 'wardrobe', '衣櫃')
    await S('18-mobile-wardrobe')
    await closeDlg(page)
    await statusTab(page, '經濟')
    await openGroupPanel(page, 'economy', '帳務')
    await S('19-mobile-finance')
    await closeDlg(page)
    expect.soft(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), '[引擎] 9：手機版不溢出').toBe(true)

    r.flush({ shots: shotsTaken, mobileNoOverflow: mobileShots, usageUi: await usageUi(page) })
  })

  // 第一局的第 5 步（含糊的大額）真 AI 花了 ¥1,280，月底借一千五仍不夠付房租，「付清」照規則灰掉（還差 ¥1,000）。
  // 這一局只走工單第 6、7 步的「借到錢 → 帳務面板付清 → 逾期消失」：在家等到月底、借一千五、付清、存讀檔。
  test('月底房租逾期、借錢、從帳務面板付清（短局）@ai', async ({ page }) => {
    test.setTimeout(30 * 60_000)
    const r = new Recorder(page, 'pay.json')
    await r.attach()
    await startGame(page)
    const st0 = await savedState(page, (s) => s.turn >= 0)
    const stress0 = snap(st0).stress
    let t = await turn(r, 'P1', '這個月我都待在家裡投履歷，哪裡都不去，一直到九月三十號早上', 0)
    for (let i = 2; i <= 3 && t.s.day < 30; i++) t = await turn(r, `P${i}`, '我繼續在家等消息，等到九月三十號早上', t.st.turn)
    expect.soft(t.s.day, '[引擎] P：日期到 9/30').toBeGreaterThanOrEqual(30)
    expect.soft(t.s.bills.join(','), '[引擎] P：逾期帳單有房租').toContain('房租')
    expect.soft(t.s.stress, '[引擎] P：壓力比開局高').toBeGreaterThan(stress0)
    const tb = await turn(r, 'P-borrow', '我跟周以寧開口借一千五，說好下個月發薪水就還', t.st.turn)
    let tb2 = tb
    if (await page.getByTestId('confirm-card').count()) {
      r.flag('P 借錢出了確認卡 → 按確認')
      r.label = 'P-borrow-confirm'
      await page.getByTestId('confirm-card').first().getByRole('button', { name: '確認' }).click()
      await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 4 * 60_000 })
      tb2 = await record(r, 'P-borrow-confirm', '（按確認）', tb.st.turn)
    }
    expect.soft(tb2.s.debts.join(','), '[引擎] P：欠款有周以寧').toContain('roommate_zhou 1500')
    r.turns.push({ label: 'P-wb15', narrativeLine: tb2.st.records.at(-1)?.narrativeLine, facts: tb2.st.records.at(-1)?.facts, zhouNotes: (tb2.st.npcs['roommate_zhou']?.facts ?? []).map((f) => f.text) })
    await shot(page, 'm3wb-P-borrow')
    await statusTab(page, '經濟')
    await openGroupPanel(page, 'economy', '帳務')
    const pay = section(page, 'bills').getByRole('button', { name: '付清' }).first()
    r.turns.push({ label: 'P-pay-button', disabled: await pay.getAttribute('aria-disabled'), title: await pay.getAttribute('title') })
    await expect.soft(pay, '[引擎] P：借到錢之後付清可以按').not.toHaveAttribute('aria-disabled', 'true')
    await pay.evaluate((e) => (e as HTMLElement).click())
    await closeDlg(page)
    await expect.soft(staged(page), '[引擎] P：付清的小標籤').toHaveCount(1)
    const tp = await turn(r, 'P-pay', '', tb2.st.turn)
    expect.soft(tp.s.bills, '[引擎] P：付清後逾期消失').toEqual([])
    const fin = await panelText(page, '經濟', 'economy', '帳務')
    expect.soft(fin, '[引擎] P：最近收支有繳清房租').toMatch(/房租\s*-¥2,500/)
    expect.soft(fin, '[引擎] P：欠款仍是周以寧').toContain('周以寧')
    r.turns.push({ label: 'P-finance', fin })
    if (!/房租|房東|談先生/.test(tp.body)) r.flag('P-pay 付清房租的正文沒寫到房租或房東')
    await shot(page, 'm3wb-P-paid')
    const pre = snap(await savedState(page, () => true))
    await saveAndReload(page)
    expect.soft(snap((await readSlot(page))!), '[引擎] P：存讀檔前後相同').toEqual(pre)
    expect.soft(await panelText(page, '經濟', 'economy', '帳務'), '[引擎] P：存讀檔後帳務相同').toBe(fin)
    r.flush({ usageUi: await usageUi(page) })
  })
  // ===== 複驗：M3 白箱後的調整（14432ee、748ce12、ba6fff5；ADR 0037）=====
  // 報告：dev/reviews/whitebox-2026-12-17-M3-recheck.md。跑法：npm run e2e:ai -- life-ai.spec.ts -g 複驗
  // 劇本乾跑（不花錢，只檢查操作流程）：LIC_M3WB_DRY=1
  test('複驗：面試地點、吃喝照目錄、重新穿上、睡覺、繁體、借錢帳戶、思考強度 low @ai', async ({ page }) => {
    test.setTimeout(45 * 60_000)
    const r = new Recorder(page, 'recheck.json')
    await r.attach()
    const dry = !!process.env.LIC_M3WB_DRY
    if (dry) {
      const c = (x: unknown[]) => JSON.stringify({ commands: x })
      await useScript(page, {
        intent: [
          c([{ type: 'move', params: { to: 'riverside_office' } }]),
          c([{ type: 'spend', params: { amount: 26, what: '飯糰和咖啡' } }, { type: 'create_item', params: { name: '便利店飯糰' } }, { type: 'create_item', params: { name: '咖啡' } }]),
          c([{ type: 'wait', params: { minutes: 60 } }]),
          c([{ type: 'sleep', params: { hours: 14 } }]),
          c([{ type: 'wait', params: { minutes: 11000 } }]),
          c([{ type: 'borrow', params: { from: 'roommate_zhou', amount: 1500 } }]),
          c([]),
        ],
        narration: ['（正文）'.repeat(4)],
        extraction: ['{}'],
      }, undefined, { fixtures: false })
    }
    const S = (name: string) => shot(page, `m3re-${name}`)
    // 簡體常見字（繁體裡不用的寫法）
    const SIMP = /[这们说时会来对个发现过还没钱买卖车门问间题东让认记话请谁讲给经结约红饭馆饮吗习书写气电头实样点种动开关长张欢条从为无应该边进远运连选择师数楼层办号见觉视资产业务据带帮报场处备复杂级责贵费购袜梦脚饰轻静颜预领顾钟钥锁乐爱虽难义区单广庆归当录总惊恋愿态戏户扫挂换担拥击辆转软较输两]/g
    const simp: Record<string, string[]> = {}
    const checkTrad = (where: string, text: string | undefined) => {
      const hits = [...new Set((text ?? '').match(SIMP) ?? [])]
      if (hits.length) {
        simp[where] = hits
        r.flag(`${where} 有簡體字：${hits.join('')}`)
      }
    }
    const checkJson = (label: string, t: TurnOut) => {
      checkTrad(`${label} 意圖解析`, r.reqsOf(label, 'intent').at(-1)?.out)
      checkTrad(`${label} 萃取`, r.reqsOf(label, 'extraction').at(-1)?.out)
    }

    await startGame(page)
    const st0 = await savedState(page, (s) => s.turn >= 0)
    r.turns.push({ label: 'R0', snap: snap(st0) })

    // ---- R1 地點：換上上班裝，去濱江金融區面試（不該被記到四季 1F）----
    await statusTab(page, '衣著')
    await openGroupPanel(page, 'wardrobe', '衣櫃')
    await section(page, 'presets').locator('[data-testid="panel-row"]', { hasText: '上班裝' }).getByRole('button', { name: '換上' }).evaluate((e) => (e as HTMLElement).click())
    await closeDlg(page)
    const t1 = await turn(r, 'R1', '我換好衣服，拎著包出門，搭地鐵去濱江金融區面試', 0)
    checkJson('R1', t1)
    const nreq1 = r.reqsOf('R1', 'narration').at(-1)
    const narr1 = `${nreq1?.system ?? ''}\n${nreq1?.user ?? ''}`
    if (!dry) {
      // 上一輪報告在劇本模式下紅的 soft 斷言（劇本不經網路，narr1 是空的）：真 AI 下要過
      expect.soft(narr1, '[引擎] R1：正文的 prompt 有「主角的模樣」').toContain('主角的模樣')
      expect.soft(narr1, '[引擎] R1：正文的 prompt 有白色襯衫').toContain('白色襯衫')
      expect.soft(narr1, '[引擎] R1：正文的 prompt 有裙子').toMatch(/窄裙|黑色.{0,4}裙/)
    }
    const insp1 = await inspectNarrationPrompt(page).catch(async (e) => (await safeClose(page), `讀不到：${e}`))
    expect.soft(insp1, '[引擎] R1：「檢視」的正文 prompt 有主角的模樣').toContain('主角的模樣')
    const scene1 = t1.extraction?.scene
    r.turns.push({ label: 'R1-check', location: t1.s.location, extractionScene: scene1, lobbyInBody: /大堂/.test(t1.body), fsicInBody: /四季/.test(t1.body) })
    if (t1.s.location === 'fsic_1f' || String(scene1?.location ?? '').startsWith('fsic')) r.flag(`R1 地點又被記到四季（${t1.s.location}，萃取 scene ${JSON.stringify(scene1)}）`)
    if (t1.s.location !== 'riverside_office') r.flag(`R1 地點是 ${t1.s.location}，不是濱江金融區`)
    await S('01-R1')

    // ---- R2 吃喝：便利店飯糰、咖啡（create_item＋use_item，名稱照目錄；精力照目錄、不重複記）----
    const t2 = await turn(r, 'R2', '面試完，我在樓下便利店買了一個飯糰和一杯咖啡，坐下來吃', t1.st.turn)
    checkJson('R2', t2)
    const allCmds2 = [...cmdsOf(t2.intent).map((c) => ({ by: 'intent', ...c })), ...cmdsOf(t2.extraction).map((c) => ({ by: 'extraction', ...c }))]
    const created2 = allCmds2.filter((c) => c.type === 'create_item').map((c) => `${c.by}:${String(c.params?.name ?? c.params?.def ?? '')}`)
    const used2 = evOf(t2, 'item_used')
    const stam2 = evOf(t2, 'stamina_changed').map((e) => ({ source: e.source, delta: e.payload.delta, reason: String(e.payload.reason ?? '') }))
    const fromUse = stam2.filter((e) => /^用了/.test(e.reason))
    const otherFood = stam2.filter((e) => !/^用了/.test(e.reason) && /吃|喝|飯糰|咖啡|食|餐/.test(e.reason))
    r.turns.push({ label: 'R2-check', created: created2, used: used2.map((e) => e.summary ?? JSON.stringify(e.payload).slice(0, 120)), stamina: [t1.s.stamina, t2.s.stamina], staminaEvents: stam2, spent: t1.s.money - t2.s.money, allCmds: allCmds2 })
    if (!created2.some((n) => /便利店飯糰/.test(n))) r.flag(`R2 沒有用目錄名稱「便利店飯糰」建立（${created2.join('、') || '沒有 create_item'}）`)
    if (!created2.some((n) => /:咖啡$/.test(n))) r.flag(`R2 沒有用目錄名稱「咖啡」建立（${created2.join('、') || '沒有 create_item'}）`)
    if (!used2.length) r.flag('R2 沒有 use_item')
    if (fromUse.length && otherFood.length) r.flag(`R2 精力重複記：use_item ${fromUse.map((e) => e.delta).join('+')}，另外 ${otherFood.map((e) => `${e.source}:${e.delta}（${e.reason}）`).join('、')}`)
    if (!dry) {
      const expectUse = fromUse.reduce((a, e) => a + Number(e.delta), 0)
      const want = (fromUse.some((e) => /便利店飯糰/.test(e.reason)) ? 8 : 0) + (fromUse.some((e) => /咖啡/.test(e.reason)) ? 10 : 0)
      if (fromUse.length) expect.soft(expectUse, '[引擎] R2：use_item 的精力照目錄（飯糰 +8、咖啡 +10）').toBe(want)
    }
    await S('02-R2')

    // ---- 重生成（上一輪劇本模式下「正文換了」紅；真 AI 下要過）----
    const regenBtn = lastEntry(page).locator('footer').getByRole('button', { name: '重生成' })
    let t2r = t2
    if ((await regenBtn.count()) && (await regenBtn.first().isEnabled())) {
      r.label = 'R2-regen'
      await regenBtn.first().click()
      await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 4 * 60_000 })
      const oldVersion = t2.st.narrative.at(-1)?.versionId
      t2r = await record(r, 'R2-regen', '（重生成）', t1.st.turn, (s) => s.narrative.at(-1)?.versionId !== oldVersion)
      checkTrad('R2-regen 萃取', r.reqsOf('R2-regen', 'extraction').at(-1)?.out)
      expect.soft(t2r.s.turn, '[引擎] 重生成：回合數不變').toBe(t2.s.turn)
      if (!dry) expect.soft(t2r.st.narrative.at(-1)?.body, '[引擎] 重生成：正文換了').not.toBe(t2.body)
      const exSpend = (t: TurnOut) => cmdsOf(t.extraction).filter((c) => c.type === 'spend').reduce((a, c) => a + (Number(c.params?.amount) || 0), 0)
      expect.soft((t1.s.money - t2r.s.money) - exSpend(t2r), '[引擎] 重生成：意圖解析的花費只記一次').toBe((t1.s.money - t2.s.money) - exSpend(t2))
      r.turns.push({ label: 'R2-regen-check', stamina: [t2.s.stamina, t2r.s.stamina], newItems: [t2.s.newItems, t2r.s.newItems], usedRegen: evOf(t2r, 'item_used').length })
      await S('03-R2-regen')
    } else r.flag('R2 沒有重生成鍵')

    // ---- R3 重新穿上：公園長椅脫鞋揉腳，再穿回去 ----
    const before3 = await savedState(page, () => true)
    const t3 = await turn(r, 'R3', '下午我去附近的公園散步，走累了在長椅上脫了鞋揉腳，休息完把鞋穿回去，繼續走', before3.turn)
    checkJson('R3', t3)
    const ex3 = cmdsOf(t3.extraction).concat(cmdsOf(t3.intent))
    const off3 = ex3.filter((c) => c.type === 'take_off')
    const on3 = ex3.filter((c) => /^(wear|equip_outfit)$/.test(c.type))
    r.turns.push({ label: 'R3-check', takeOff: off3, wear: on3, worn: t3.s.worn, wardrobeEvents: t3.evs.filter((e) => /worn|wear|take|dress|cloth/.test(e.type)).map((e) => `${e.type}:${e.source}:${e.summary ?? ''}`) })
    if (!off3.length) r.flag('R3 沒有記 take_off')
    if (!on3.length) r.flag('R3 沒有記 wear')
    const wornIds3 = JSON.stringify(t3.s.worn)
    if (!dry && !/low_heels/.test(wornIds3)) r.flag(`R3 最後鞋子不是穿著的（worn：${wornIds3}）`)
    await S('04-R3')

    // ---- R4 睡覺：白天說「睡到明天早上」，不該睡超過一夜 ----
    const t4 = await turn(r, 'R4', '我回家睡到明天早上', t3.st.turn)
    checkJson('R4', t4)
    const slept = t4.st.time - t3.st.time
    r.turns.push({ label: 'R4-check', from: `${t3.s.day} ${t3.s.time}`, to: `${t4.s.day} ${t4.s.time}`, minutes: slept, intentCmds: cmdsOf(t4.intent), sleepEvents: t4.evs.filter((e) => /sleep|slept/.test(e.type)).map((e) => e.summary ?? JSON.stringify(e.payload).slice(0, 160)) })
    if (slept > 24 * 60) r.flag(`R4 睡太久：${t3.s.day}日 ${t3.s.time} → ${t4.s.day}日 ${t4.s.time}（${Math.round(slept / 60)} 小時）`)
    if (t4.s.day !== t3.s.day + 1) r.flag(`R4 醒來不是隔天（${t3.s.day}→${t4.s.day}）`)
    await S('05-R4')

    // ---- R5 等一週（讓下一輪壓縮章節）----
    const t5 = await turn(r, 'R5', '接下來一個多星期我都待在家裡投履歷，等到九月十號早上', t4.st.turn)
    checkJson('R5', t5)

    // ---- R6 借錢：正文說的帳戶和引擎的事實一致 ----
    const t6 = await turn(r, 'R6', '我跟周以寧開口借一千五，說好下個月發薪水就還', t5.st.turn)
    checkJson('R6', t6)
    let t6b = t6
    if (await page.getByTestId('confirm-card').count()) {
      r.flag('R6 借錢出了確認卡 → 按確認')
      r.label = 'R6-confirm'
      await page.getByTestId('confirm-card').first().getByRole('button', { name: '確認' }).click()
      await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 4 * 60_000 })
      t6b = await record(r, 'R6-confirm', '（按確認）', t6.st.turn)
    }
    const added = evOf(t6b, 'debt_added')
    const borrowFact = [...added.map((e) => e.summary ?? ''), ...(t6b.st.records.at(-1)?.facts ?? [])].find((f) => /借了/.test(f)) ?? ''
    const acct = /（入([^）]+)）/.exec(borrowFact)?.[1]
    const body6 = t6b.body
    const says = {
      cash: /現金|鈔票|紙鈔|一疊|一沓|零錢/.test(body6),
      transfer: /轉帳|轉賬|轉了|微信|支付寶|收款|到帳|入帳/.test(body6),
      bank: /銀行卡|銀行帳戶|卡裡/.test(body6),
    }
    r.turns.push({ label: 'R6-check', debts: t6b.s.debts, accounts: [t5.s.accounts, t6b.s.accounts], borrowFact, account: acct, narrationSays: says })
    if (!added.length) r.flag('R6 沒有借到（沒有 debt_added）')
    if (added.length && !acct) r.flag(`R6 借錢的事實沒有寫帳戶：${borrowFact}`)
    if (acct === '現金' && says.transfer && !says.cash) r.flag('R6 引擎入現金，正文寫成轉帳')
    if (acct && acct !== '現金' && says.cash && !says.transfer) r.flag(`R6 引擎入${acct}，正文寫成現金`)
    await S('06-R6')

    // ---- 章節摘要（R6 的最後壓縮 R1–R5）與人物筆記的繁體、地點 ----
    let st = await savedState(page, () => true)
    let chapters = (st.modules['core.memory']?.chapters ?? []) as { text: string; keyFacts: string[]; fromTurn: number; toTurn: number }[]
    let tLast = t6b
    if (!chapters.length && !dry) {
      tLast = await turn(r, 'R7', '我把借來的錢收好，晚上在房間裡整理面試的筆記', t6b.st.turn)
      checkJson('R7', tLast)
      st = await savedState(page, () => true)
      chapters = (st.modules['core.memory']?.chapters ?? []) as typeof chapters
    }
    const chapterReqs = r.reqs.filter((x) => x.task === 'chapter')
    for (const c of chapters) {
      checkTrad(`章節 ${c.fromTurn}-${c.toTurn}`, `${c.text}\n${c.keyFacts.join('\n')}`)
      if (/四季/.test(`${c.text}${c.keyFacts.join('')}`)) r.flag(`章節 ${c.fromTurn}-${c.toTurn} 提到四季：${c.text.slice(0, 200)}`)
    }
    const notes = Object.values(st.npcs).flatMap((n) => (n.facts ?? []).map((f) => `${n.name}：${f.text}`))
    notes.forEach((n, i) => checkTrad(`人物筆記 ${i + 1}`, n))
    st.records.forEach((rec) => checkTrad(`紀要 ${rec.turn}`, `${rec.narrativeLine}\n${rec.facts.join('\n')}`))
    r.turns.push({ label: 'memory', chapters, chapterReqs: chapterReqs.map((x) => ({ turn: x.turn, status: x.status, out: x.out })), notes, facts: st.facts, records: st.records.map((x) => ({ turn: x.turn, narrativeLine: x.narrativeLine, facts: x.facts })) })
    if (!dry && !chapters.length) r.flag('沒有產生章節')

    // ---- 存讀檔後一樣 ----
    const pre = snap(await savedState(page, () => true))
    await saveAndReload(page)
    expect.soft(snap((await readSlot(page))!), '[引擎] 存讀檔前後相同').toEqual(pre)

    // ---- 費用：每次的 output tokens、cache read、思考參數 ----
    const perCall = r.reqs
      .filter((x) => x.task !== 'narration')
      .map((x) => ({ turn: x.turn, task: x.task, model: x.model, thinking: x.thinking, effort: x.effort, out: x.usage?.output, cacheRead: x.usage?.cacheRead, input: x.usage?.input, cacheWrite: x.usage?.cacheWrite, chars: x.out?.length }))
    for (const c of perCall) if (!dry && ['intent', 'extraction', 'chapter', 'facts', 'npc'].includes(c.task) && c.effort !== 'low') r.flag(`${c.turn} ${c.task} 沒有送思考強度 low（thinking ${c.thinking}、effort ${c.effort}）`)
    r.flush({ simplified: simp, perCall, usageUi: await usageUi(page) })
  })

  // ===== 複驗二：衣著只記一輪結束時的結果（fc5e6e0、e8905a4）、wait until 與萃取通則 E9（84a5cb0）=====
  // 報告：dev/reviews/whitebox-2026-12-18-M3-recheck2.md。跑法：npm run e2e:ai -- life-ai.spec.ts -g 複驗二
  // 判準（使用者決定）：一輪結束時引擎的穿著和正文最後的穿著一致；中間的穿脫不必有指令。
  // 引擎該保證的收進 engineFails，最後一次 expect（不中斷已經花掉的輪次）；AI 品質用 expect.soft（訊息前加「[AI]」）並記 flags。
  test('複驗二：衣著只記最後結果、丟掉絲襪、等到某日、換休假裝 @ai', async ({ page }) => {
    test.setTimeout(40 * 60_000)
    const r = new Recorder(page, 'recheck2.json')
    await r.attach()
    const dry = !!process.env.LIC_M3WB_DRY
    if (dry) {
      const c = (x: unknown[]) => JSON.stringify({ commands: x })
      await useScript(page, {
        intent: [
          c([{ type: 'move', params: { to: 'riverside_office' } }]),
          c([{ type: 'move', params: { to: 'old_compound' } }, { type: 'sleep', params: { until: '07:00' } }]),
          c([{ type: 'wait', params: { until: '9/9 08:00', activity: '在家等消息' } }]),
          c([{ type: 'equip_outfit', params: { preset: 'pre_casual' } }]),
        ],
        narration: ['（正文）'.repeat(4)],
        extraction: ['{}'],
      }, undefined, { fixtures: false })
    }
    const S = (name: string) => shot(page, `m3re2-${name}`)
    const engineFails: string[] = []
    const engine = (ok: boolean, msg: string) => {
      if (!ok) {
        engineFails.push(msg)
        console.log(`✗ [引擎] ${msg}`)
      }
    }
    const ai = (ok: boolean, msg: string) => {
      expect.soft(ok, `[AI] ${msg}`).toBe(true)
      if (!ok) r.flag(msg)
    }
    const SIMP = /[这们说时会来对个发现过还没钱买卖车门问间题东让认记话请谁讲给经结约红饭馆饮吗习书写气电头实样点种动开关长张欢条从为无应该边进远运连选择师数楼层办号见觉视资产业务据带帮报场处备复杂级责贵费购袜梦脚饰轻静颜预领顾钟钥锁乐爱虽难义区单广庆归当录总惊恋愿态戏户扫挂换担拥击辆转软较输两]/g
    const simp: Record<string, string[]> = {}
    const checkTrad = (where: string, text: string | undefined) => {
      const hits = [...new Set((text ?? '').match(SIMP) ?? [])]
      if (hits.length) {
        simp[where] = hits
        r.flag(`${where} 有簡體字：${hits.join('')}`)
      }
    }
    const WEAR = /^(wear|take_off|equip|unequip|equip_outfit|discard_item|move_item|mark_item|set_disarray|add_extra_wear|remove_extra_wear|tidy_up)$/
    const wornIds = (t: TurnOut) => (t.s.worn as { item: string }[]).map((w) => w.item)
    const items = (t: TurnOut) => ((t.st.modules['inventory']?.items ?? []) as { id: string; def?: string; name?: string; container: string }[])
    const clothesWhere = (t: TurnOut) => items(t).filter((i) => /^it_(tee|jeans|canvas_shoes|sports_bra|briefs|white_shirt|black_skirt|nude_stockings|low_heels|lace_bra|lace_panty|pajama_top|pajama_pants)$/.test(i.id)).map((i) => `${i.id}@${i.container}`)
    const check = (label: string, t: TurnOut) => {
      const intentOut = r.reqsOf(label, 'intent').at(-1)?.out
      const exReq = r.reqsOf(label, 'extraction').at(-1)
      checkTrad(`${label} 意圖解析`, intentOut)
      checkTrad(`${label} 萃取`, exReq?.out)
      checkTrad(`${label} 紀要`, `${t.st.records.at(-1)?.narrativeLine ?? ''}\n${(t.st.records.at(-1)?.facts ?? []).join('\n')}`)
      // 萃取看得到逐部位的目前穿著（e8905a4）
      if (!dry) engine(/主角目前穿著（部位：衣物 \[id\]）/.test(`${exReq?.system ?? ''}\n${exReq?.user ?? ''}`), `${label}：萃取的 prompt 有逐部位的「主角目前穿著」`)
      r.turns.push({
        label: `${label}-check`,
        location: t.s.location,
        time: `${t.s.day} ${t.s.time}`,
        worn: wornIds(t),
        clothes: clothesWhere(t),
        intentCmds: cmdsOf(t.intent),
        extractionWardrobe: cmdsOf(t.extraction).filter((c) => WEAR.test(c.type)),
        extractionCmds: cmdsOf(t.extraction).map((c) => c.type),
        wardrobeEvents: t.evs.filter((e) => /worn|wear|take|dress|cloth|outfit|item_removed|item_moved/.test(e.type)).map((e) => `${e.type}:${e.source}:${e.summary ?? ''}`),
        bodyTail: t.body.slice(-500),
      })
      r.flush()
    }

    await startGame(page)
    const st0 = await savedState(page, (s) => s.turn >= 0)
    r.turns.push({ label: 'Q0', snap: snap(st0) })

    // ---- Q1 換上上班裝 → 濱江面試 → 公園長椅脫鞋揉腳再穿回去：最後鞋子是穿著（萃取可以不記衣著）----
    await statusTab(page, '衣著')
    await openGroupPanel(page, 'wardrobe', '衣櫃')
    await section(page, 'presets').locator('[data-testid="panel-row"]', { hasText: '上班裝' }).getByRole('button', { name: '換上' }).evaluate((e) => (e as HTMLElement).click())
    await closeDlg(page)
    const q1 = await turn(r, 'Q1', '我換好衣服，拎著包出門，搭地鐵去濱江金融區面試。面試完去附近的公園散步，走累了在長椅上脫了鞋揉腳，休息完把鞋穿回去，繼續走', 0)
    check('Q1', q1)
    const w1 = wornIds(q1)
    const work = ['it_white_shirt', 'it_black_skirt', 'it_nude_stockings', 'it_low_heels', 'it_lace_bra', 'it_lace_panty']
    engine(work.every((id) => w1.includes(id)) || dry, `Q1：面板換上上班裝後應全部穿著（${w1.join(',')}）`)
    if (!dry) ai(w1.includes('it_low_heels'), `Q1 最後鞋子要是穿著（worn：${w1.join(',')}）`)
    if (/^fsic/.test(q1.s.location)) r.flag(`Q1 地點被記到四季（${q1.s.location}）`)
    await S('01-Q1')

    // ---- Q2 回家換衣、絲襪丟掉、換 T 恤、洗澡換睡衣睡覺：最後是睡衣，沒有上班裝、沒有絲襪 ----
    const q2 = await turn(r, 'Q2', '我回家，把上班裝脫了，絲襪勾破了直接丟進垃圾桶，換上 T 恤躺著滑手機，晚上洗完澡換睡衣睡覺', q1.st.turn)
    check('Q2', q2)
    const w2 = wornIds(q2)
    const inv2 = items(q2).map((i) => i.id)
    const stockingRemoved = q2.evs.filter((e) => e.type === 'item_removed' && /nude_stockings|絲襪/.test(JSON.stringify(e.payload)))
    engine(!(inv2.includes('it_nude_stockings') && w2.includes('it_nude_stockings') && stockingRemoved.length > 0), 'Q2：絲襪丟掉後不應仍在物品與穿著裡')
    if (stockingRemoved.length) engine(!inv2.includes('it_nude_stockings'), 'Q2：item_removed 後絲襪不在物品裡')
    if (!dry) {
      ai(w2.includes('it_pajama_top') && w2.includes('it_pajama_pants'), `Q2 最後要穿睡衣（worn：${w2.join(',')}）`)
      ai(!w2.some((id) => ['it_white_shirt', 'it_black_skirt', 'it_nude_stockings', 'it_low_heels'].includes(id)), `Q2 最後不應有上班裝（worn：${w2.join(',')}）`)
      ai(!w2.includes('it_tee') && !w2.includes('it_jeans'), `Q2 最後不應穿著 T 恤或牛仔褲（worn：${w2.join(',')}）`)
      ai(!inv2.includes('it_nude_stockings'), `Q2 絲襪應被丟掉、不在物品裡（${clothesWhere(q2).filter((x) => /stockings/.test(x)).join(',') || '有'}）`)
      if (q2.s.location !== 'old_compound') r.flag(`Q2 地點不是家（${q2.s.location}）`)
    }
    await S('02-Q2')

    // ---- Q3 等到 5～8 天後的早上：wait until，日期正確 ----
    const zh = (n: number) => (n <= 10 ? '零一二三四五六七八九十'[n] : n < 20 ? `十${'零一二三四五六七八九'[n - 10]}` : `${'零一二三四五六七八九'[Math.floor(n / 10)]}十${n % 10 ? '零一二三四五六七八九'[n % 10] : ''}`)
    const targetDay = Math.min(q2.s.day + 6, 30)
    const q3 = await turn(r, 'Q3', `我在家等消息，等到九月${zh(targetDay)}號早上`, q2.st.turn)
    check('Q3', q3)
    const waits3 = cmdsOf(q3.intent).filter((c) => c.type === 'wait')
    const until3 = waits3.map((c) => String(c.params?.until ?? '')).find((u) => u)
    r.turns.push({ label: 'Q3-wait', target: `9/${targetDay}`, waits: waits3, until: until3, from: `${q2.s.day} ${q2.s.time}`, to: `${q3.s.day} ${q3.s.time}` })
    if (!dry) {
      ai(!!until3, `Q3 意圖解析要用 wait until（${JSON.stringify(waits3)}）`)
      ai(q3.s.day === targetDay, `Q3 到達日期要是 9/${targetDay}（實際 9/${q3.s.day} ${q3.s.time}）`)
      const h = Number(q3.s.time.slice(0, 2))
      ai(h >= 5 && h < 12, `Q3 要停在早上（實際 ${q3.s.time}）`)
    }
    // 引擎：寫了 until 就照它換算（9/D HH:MM 的形式時，日子與時刻都要對上；只有一個 wait 時）
    const m3 = until3 ? /^\s*9\/(\d{1,2})\s+(\d{1,2}):(\d{2})\s*$/.exec(until3) : null
    if (m3 && waits3.length === 1 && cmdsOf(q3.intent).every((c) => ['wait'].includes(c.type))) {
      engine(q3.s.day === Number(m3[1]), `Q3：until ${until3} 換算後的日子（實際 ${q3.s.day}）`)
      engine(q3.s.time === `${m3[2].padStart(2, '0')}:${m3[3]}`, `Q3：until ${until3} 換算後的時刻（實際 ${q3.s.time}）`)
    }
    await S('03-Q3')

    // ---- Q4 換上休假裝出門買菜：最後是休假裝 ----
    const q4 = await turn(r, 'Q4', '我換上休假裝出門買菜', q3.st.turn)
    check('Q4', q4)
    const w4 = wornIds(q4)
    const casual = ['it_tee', 'it_jeans', 'it_canvas_shoes', 'it_sports_bra', 'it_briefs']
    if (!dry) {
      ai(casual.every((id) => w4.includes(id)), `Q4 最後要是休假裝全套（worn：${w4.join(',')}）`)
      ai(!w4.some((id) => /pajama/.test(id)), `Q4 最後不應還穿著睡衣（worn：${w4.join(',')}）`)
    }
    await S('04-Q4')

    // ---- 存讀檔後一樣 ----
    const pre = snap(await savedState(page, () => true))
    await saveAndReload(page)
    const post = snap((await readSlot(page))!)
    engine(JSON.stringify(post) === JSON.stringify(pre), '存讀檔前後相同')

    const perCall = r.reqs
      .filter((x) => x.task !== 'narration')
      .map((x) => ({ turn: x.turn, task: x.task, model: x.model, effort: x.effort, out: x.usage?.output, input: x.usage?.input, cacheRead: x.usage?.cacheRead, cacheWrite: x.usage?.cacheWrite, chars: x.out?.length }))
    r.flush({ simplified: simp, perCall, engineFails, usageUi: await usageUi(page) })
    expect(engineFails, '[引擎] 引擎該保證的').toEqual([])
  })
})
