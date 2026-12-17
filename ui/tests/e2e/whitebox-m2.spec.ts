// M2 記憶系統的白箱（真 AI）：從介面實際玩，檢查章節摘要、回想（檢索紀錄）、世界知識與掃描深度、
// 已知事實與人物筆記的整理（含失敗退避）、每輪維護的請求數、存讀檔／重新整理／Swipe 之後記憶的一致，以及長局的敘事品質。
// 跑法（在 ui/ 下）：npm run e2e:ai -- whitebox-m2.spec.ts（-g K 只跑短局；-g L 只跑長局）
// 每一輪的輸入、正文、紀要、檢索紀錄（id、狀態、分數、分項、理由）、AI 請求（任務、整理的種類、token）、
// 存檔裡的記憶狀態寫進 tests/e2e/.out/whitebox-m2/<情境>.json；報告（dev/reports/M2-whitebox.md）依這些紀錄整理。
// 斷言：引擎該保證的用 expect.soft（記下來、不中斷情境，免得浪費已經花掉的輪次）；AI 寫得好不好只記錄（flags）。
// 不記任何請求標頭（金鑰在標頭裡）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page, Route } from '@playwright/test'
import { test, expect, startGame, sendTurn, statusPanel, shot, quickSave, leaveGame, loadSave } from './fixtures'

const here = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.join(here, '.out', 'whitebox-m2')
const AI_URL = /^https:\/\/api\.anthropic\.com\//

// ---- 存檔（IndexedDB lustincity-saves / data） ----

type Fact = { id: string; text: string; turn: number; importance?: number; supersededBy?: string; mergedFrom?: string[]; expired?: boolean }
type State = {
  turn: number
  time: number
  locationId: string
  facts: string[]
  npcs: Record<string, { id: string; name: string; facts?: Fact[] }>
  records: { id: string; turn: number; time: number; location: string; characters: { id: string; name: string; role: string }[]; facts: string[]; narrativeLine: string; text: string; importance?: number }[]
  narrative: { turn: number; body: string; playerInput: string; versionId: string }[]
  events: { id: string; seq?: number; turn: number; type: string; payload: Record<string, any>; source?: string }[]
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

/** 等自動存檔寫到這一輪（或最新一段正文換成別的版本） */
async function savedState(page: Page, ok: (st: State) => boolean): Promise<State> {
  let st: State | null = null
  for (let i = 0; i < 40; i++) {
    st = await readSlot(page)
    if (st && ok(st)) return st
    await page.waitForTimeout(250)
  }
  throw new Error('自動存檔沒有跟上')
}

const chaptersOf = (st: State) => (st.modules['core.memory']?.chapters ?? []) as { id: string; fromTurn: number; toTurn: number; fromTime: number; toTime: number; text: string; keyFacts: string[]; characters: string[] }[]
const factItems = (st: State) => (st.modules['core.facts']?.items ?? []) as Fact[]
const npcFacts = (st: State, id: string) => (st.npcs[id]?.facts ?? []) as Fact[]
const dayOf = (t: number) => Math.floor(t / 1440) + 1
const hhmm = (t: number) => `${String(Math.floor((t % 1440) / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`

/** 存讀檔前後比對用的記憶摘要 */
function memorySnapshot(st: State) {
  return {
    turn: st.turn,
    time: st.time,
    facts: st.facts,
    factItems: factItems(st).map((f) => `${f.id}|${f.text}|${f.turn}|${f.supersededBy ?? ''}|${f.expired ?? ''}|${(f.mergedFrom ?? []).join(',')}`),
    lastTidy: st.modules['core.facts']?.lastTidy,
    chapters: chaptersOf(st).map((c) => `${c.id}|${c.fromTurn}-${c.toTurn}|${c.text}|${c.keyFacts.join('；')}`),
    npcs: Object.fromEntries(Object.values(st.npcs).map((n) => [n.id, (n.facts ?? []).map((f) => `${f.id}|${f.text}|${f.importance}|${f.supersededBy ?? ''}`)])),
    records: st.records.map((r) => `${r.id}|${r.turn}|${r.text}`),
  }
}

// ---- AI 請求的紀錄與注入 ----

type Task = 'intent' | 'narration' | 'extraction' | 'chapter' | 'facts' | 'npc' | 'other'
interface Req { turn: string; task: Task; userBlocks?: number; cacheMarks?: number; status: 'ok' | 'failed' | 'injected-abort' | 'injected-garbage'; usage?: { input: number; output: number; cacheRead: number; cacheWrite: number }; out?: string; system?: string; user?: string }

function classify(post: string): { task: Task; system: string; user: string; userBlocks: number; cacheMarks: number } {
  let system = ''
  let user = ''
  let userBlocks = 0
  let cacheMarks = 0
  try {
    const j = JSON.parse(post)
    system = typeof j.system === 'string' ? j.system : (j.system ?? []).map((b: { text?: string }) => b.text ?? '').join('\n')
    const m = (j.messages ?? []).find((x: { role: string }) => x.role === 'user')
    // ADR 0032：user 可能拆成多個區塊（接起來等於 user）
    user = typeof m?.content === 'string' ? m.content : (m?.content ?? []).map((b: { text?: string }) => b.text ?? '').join('')
    userBlocks = typeof m?.content === 'string' ? 0 : (m?.content ?? []).length
    cacheMarks = (post.match(/"cache_control"/g) ?? []).length
  } catch {
    /* 不是 JSON */
  }
  const task: Task = system.includes('你是文字遊戲的意圖解析器')
    ? 'intent'
    : system.includes('閱讀判定摘要與這一輪的正文')
      ? 'extraction'
      : system.includes('整理成章節摘要')
        ? user.includes('要壓縮的回合紀要')
          ? 'chapter'
          : user.includes('要整理的已知事實')
            ? 'facts'
            : user.includes('要整理的人物筆記')
              ? 'npc'
              : 'other'
        : system.includes('的敘事者')
          ? 'narration'
          : 'other'
  return { task, system, user, userBlocks, cacheMarks }
}

/** SSE 或一般 JSON 的回應：模型寫的文字與 token */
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
    ev('message_start', { type: 'message_start', message: { id: 'msg_wb2', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } }) +
    ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) +
    ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }) +
    ev('content_block_stop', { type: 'content_block_stop', index: 0 }) +
    ev('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 20 } }) +
    ev('message_stop', { type: 'message_stop' })
  )
}

type RecallItem = { id: string; status: string; score: number; parts: string; kind: string; pinned: boolean; preview: string; reasons: string }

class Recorder {
  turns: Record<string, unknown>[] = []
  reqs: Req[] = []
  flags: string[] = []
  label = 'T0'
  /** 整理已知事實的失敗注入：依序用掉（每個模式套在第一次遇到的那一輪的所有請求，含 SDK 的重試） */
  factFailModes: ('abort' | 'garbage')[] = []
  factFailTurns = new Map<string, 'abort' | 'garbage'>()
  private pending = new Map<object, Req>()

  constructor(readonly name: string, readonly page: Page) {
    fs.mkdirSync(OUT, { recursive: true })
  }

  async attach() {
    const page = this.page
    page.on('request', (req) => {
      if (!AI_URL.test(req.url()) || req.method() !== 'POST') return
      const { task, system, user, userBlocks, cacheMarks } = classify(req.postData() ?? '')
      const r: Req = { turn: this.label, task, status: 'ok', system, user, userBlocks, cacheMarks }
      this.pending.set(req, r)
      this.reqs.push(r)
    })
    page.on('requestfinished', async (req) => {
      const r = this.pending.get(req)
      if (!r) return
      try {
        const res = await req.response()
        if (!res) return
        if (res.status() >= 400) r.status = 'failed'
        const { out, usage } = parseBody(await res.text())
        r.out = out
        if (r.status === 'ok' && r.usage === undefined) r.usage = usage
      } catch {
        /* 取不到內容 */
      }
    })
    page.on('requestfailed', (req) => {
      const r = this.pending.get(req)
      if (r && r.status === 'ok') r.status = 'failed'
    })
    // 失敗注入（只動整理已知事實的請求，其他的交給 fixtures 的轉送）
    await page.route(AI_URL, async (route: Route) => {
      const req = route.request()
      if (req.method() !== 'POST') return route.fallback()
      const post = req.postData() ?? ''
      const { task } = classify(post)
      if (task !== 'facts') return route.fallback()
      let mode = this.factFailTurns.get(this.label)
      if (!mode && this.factFailModes.length) {
        mode = this.factFailModes.shift()!
        this.factFailTurns.set(this.label, mode)
      }
      if (!mode) return route.fallback()
      const r = [...this.reqs].reverse().find((x) => x.task === "facts" && x.turn === this.label)
      if (mode === 'abort') {
        if (r) r.status = 'injected-abort'
        return route.abort('connectionfailed')
      }
      if (r) r.status = 'injected-garbage'
      const model = /"model":"([^"]+)"/.exec(post)?.[1] ?? 'claude-haiku-5-5'
      return route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/event-stream', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' },
        body: sse(model, '好的，我看過這些事實了，大部分都還成立。（這不是 JSON）'),
      })
    })
  }

  flag(s: string) {
    this.flags.push(s)
    console.log(`[${this.name}] ⚑ ${s}`)
  }

  reqsOf(label: string) {
    return this.reqs.filter((r) => r.turn === label)
  }

  usageTotal() {
    const t = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, requests: 0 }
    for (const r of this.reqs) {
      if (!r.usage) continue
      t.requests++
      t.input += r.usage.input
      t.output += r.usage.output
      t.cacheRead += r.usage.cacheRead
      t.cacheWrite += r.usage.cacheWrite
    }
    return t
  }

  flush() {
    const reqs = this.reqs.map((r) => ({
      turn: r.turn,
      task: r.task,
      status: r.status,
      usage: r.usage,
      userBlocks: r.userBlocks,
      cacheMarks: r.cacheMarks,
      // 整理記憶的 prompt 與輸出全部留下；其他的只留輸出（正文的 user 另外存，見 record）
      ...(['chapter', 'facts', 'npc'].includes(r.task) ? { user: r.user, out: r.out } : { out: r.task === 'narration' ? undefined : r.out }),
    }))
    fs.writeFileSync(path.join(OUT, `${this.name}.json`), JSON.stringify({ turns: this.turns, flags: this.flags, usage: this.usageTotal(), reqs }, null, 2))
  }
}

// ---- 畫面 ----

const lastEntry = (page: Page) => page.locator('article.entry').last()

async function openInspect(page: Page, tab: '意圖解析' | '敘事正文' | '記憶萃取' | '章節摘要') {
  await page.getByRole('button', { name: '檢視', exact: true }).click()
  const dlg = page.locator('dialog')
  await dlg.locator('nav.tabs button', { hasText: tab }).first().click()
  return dlg
}
async function closeDialog(page: Page) {
  await page.locator('dialog').getByRole('button', { name: '關閉' }).click()
  await expect(page.locator('dialog')).toHaveCount(0)
}

/** 檢視 → 敘事正文：檢索紀錄（每個候選的 id、狀態、分數、分項、理由）與查詢 */
async function readRecall(page: Page): Promise<{ query: string; items: RecallItem[]; window?: string }> {
  const dlg = await openInspect(page, '敘事正文')
  const query = (await dlg.getByTestId('recall-query').innerText().catch(() => '')).trim()
  // 第三次（ADR 0034）：最近正文的窗「最近正文：第 a–b 輪（讓出 d 段）」
  const window = (await dlg.getByTestId('pack-window').innerText({ timeout: 1_000 }).catch(() => '')).trim()
  const items = (await dlg.getByTestId('recall-item').evaluateAll((els) =>
    els.map((e) => {
      const tags = [...e.querySelectorAll('.tag')].map((t) => (t.textContent ?? '').trim())
      const sc = e.querySelector('.score')
      return {
        id: e.getAttribute('data-id') ?? '',
        status: e.getAttribute('data-status') ?? '',
        score: Number(sc?.textContent ?? 'NaN'),
        parts: sc?.getAttribute('title') ?? '',
        kind: tags[1] ?? '',
        pinned: tags.includes('釘選'),
        preview: (e.querySelector('.preview')?.textContent ?? '').trim(),
        reasons: (e.querySelector('.reasons')?.textContent ?? '').trim(),
      }
    }),
  )) as RecallItem[]
  await closeDialog(page)
  return { query, items, window }
}

/** 檢視：某個任務的 system 與 user（畫面上的） */
async function readPrompt(page: Page, tab: '意圖解析' | '敘事正文' | '記憶萃取') {
  const dlg = await openInspect(page, tab)
  const pres = dlg.locator('pre.text')
  const system = await pres.nth(0).innerText()
  const user = await pres.nth(1).innerText()
  await closeDialog(page)
  return { system, user }
}

/** 狀態欄「已知事實（n）」與「已經不成立的（m）」 */
async function factsUi(page: Page) {
  const panel = statusPanel(page)
  const head = (await panel.locator('summary', { hasText: '已知事實（' }).textContent().catch(() => '')) ?? ''
  const n = Number(/已知事實（(\d+)）/.exec(head)?.[1] ?? 0)
  const pastHead = (await panel.getByTestId('facts-past').locator('summary').textContent().catch(() => '')) ?? ''
  const past = Number(/已經不成立的（(\d+)）/.exec(pastHead)?.[1] ?? 0)
  const pastRows = await panel.getByTestId('fact-past').evaluateAll((els) => els.map((e) => ({ text: (e.textContent ?? '').trim(), title: e.getAttribute('title') ?? '' })))
  const known = await panel.getByTestId('known-facts').locator('li').allTextContents().catch(() => [] as string[])
  return { n, past, pastRows, known: known.map((x) => x.trim()) }
}

/** 回合紀要 →「章節」頁籤的章節卡 */
async function chaptersUi(page: Page): Promise<string[] | null> {
  try {
    await statusPanel(page).getByRole('button', { name: /更早的紀要/ }).click()
    const dlg = page.locator('dialog')
    await dlg.getByRole('button', { name: '章節', exact: true }).click()
    const cards = await dlg.getByTestId('chapter').allInnerTexts()
    await closeDialog(page)
    return cards
  } catch (e) {
    console.log('章節頁籤讀不到：', String(e).slice(0, 200))
    await safeClose(page)
    return null
  }
}

/** 對話框還開著時關掉（畫面工具出錯時的善後，不讓一個讀取失敗中斷長局） */
async function safeClose(page: Page) {
  const dlg = page.locator('dialog')
  if (await dlg.count()) await dlg.getByRole('button', { name: '關閉' }).first().click({ timeout: 3_000 }).catch(() => page.keyboard.press('Escape'))
}

/** 工具列「人物」→ 選人 → 記得的事（有效的）與已經不成立的 */
async function npcUi(page: Page, name: string): Promise<{ active: string[]; past: string[] } | null> {
  try {
    await page.getByRole('button', { name: '人物', exact: true }).click()
    const dlg = page.locator('dialog')
    await dlg.locator('.people li', { hasText: name }).first().click()
    const active = await dlg.getByTestId('npc-fact').allInnerTexts()
    const past = (await dlg.getByTestId('npc-facts-past').count()) ? await dlg.getByTestId('npc-facts-past').locator('li').allTextContents() : []
    await closeDialog(page)
    return { active, past }
  } catch (e) {
    console.log('人物對話框讀不到：', String(e).slice(0, 200))
    await safeClose(page)
    return null
  }
}

// ---- 一輪 ----

interface TurnOut {
  st: State
  body: string
  recall: { query: string; items: RecallItem[]; window?: string }
  warnings: string[]
  changes: string[]
  reqs: Req[]
}

async function record(r: Recorder, label: string, input: string, opts: { st?: State } = {}): Promise<TurnOut> {
  const page = r.page
  const st = opts.st ?? (await savedState(page, (s) => s.narrative.at(-1)?.body !== undefined && s.turn >= 0))
  const body = st.narrative.at(-1)?.body ?? ''
  const rec = st.records.at(-1)
  const warnings = (await page.locator('ul.warnings li').allInnerTexts()).map((x) => x.trim())
  const changes = (await lastEntry(page).getByTestId('change-line').allInnerTexts().catch(() => [] as string[])).map((x) => x.replace(/\s+/g, ' ').trim())
  const recall = await readRecall(page).catch(async () => (await safeClose(page), { query: '', items: [] as RecallItem[], window: '' }))
  const fu = await factsUi(page)
  const reqs = r.reqsOf(label)
  const evs = st.events.filter((e) => e.turn === st.turn)
  const upkeep = evs.filter((e) => ['chapter_summarized', 'facts_tidied', 'npc_facts_merged', 'upkeep_failed'].includes(e.type))
  const items = factItems(st)

  // ---- 引擎該保證的 ----
  // 每輪維護最多 3 個整理工作（SDK 的連線重試不算新的工作）
  const jobs = new Set(reqs.filter((x) => ['chapter', 'facts', 'npc'].includes(x.task)).map((x) => (x.task === 'npc' ? `npc:${/\n(.+?)（/.exec(x.user ?? '')?.[1] ?? x.user?.slice(0, 40)}` : x.task)))
  expect.soft(jobs.size, `${label}：一輪的整理工作數 ≤ 3`).toBeLessThanOrEqual(3)
  // 狀態欄的已知事實＝存檔
  expect.soft(fu.n, `${label}：狀態欄已知事實的條數＝存檔 GameState.facts`).toBe(st.facts.length)
  expect.soft(fu.past, `${label}：狀態欄「已經不成立的」條數＝core.facts 有 supersededBy 的條數`).toBe(items.filter((f) => f.supersededBy).length)
  expect.soft(items.filter((f) => !f.supersededBy).map((f) => f.text), `${label}：core.facts 的有效事實＝GameState.facts`).toEqual(st.facts)
  // 被章節涵蓋的紀要只在有回想線索時才是候選（只看這一輪正文之前就有的章節：這一輪最後產生的章節不算）
  const chs = chaptersOf(st)
  const madeAt = new Map(st.events.filter((e) => e.type === 'chapter_summarized').map((e) => [String(e.payload.chapter?.id), e.turn]))
  const before = chs.filter((c) => (madeAt.get(c.id) ?? 0) < st.turn)
  const coveredTurn = (t: number) => before.some((c) => t >= c.fromTurn && t <= c.toTurn)
  const recTurn = new Map(st.records.map((x) => [x.id, x.turn]))
  const coveredCands = recall.items.filter((i) => i.id.startsWith('rec:') && coveredTurn(recTurn.get(i.id.slice(4)) ?? -1))
  if (coveredCands.length) expect.soft(recall.query, `${label}：章節涵蓋的紀要出現在候選（${coveredCands.map((x) => x.id).join('、')}），查詢卻沒有回想線索`).not.toMatch(/回想線索：無/)
  // 最近 3 章釘選
  for (const c of before.slice(-3)) {
    const it = recall.items.find((i) => i.id === `ch:${c.id}`)
    expect.soft(it?.status ?? 'missing', `${label}：最近的章節 ${c.id} 載入`).toBe('included')
  }
  // 第三次（ADR 0034 §1、§5）：最近正文以章節為界、保留 3 輪重疊：起點＝最後一章的 toTurn − 2（窗沒讓出時）
  const win = /第 (\d+)–(\d+) 輪（讓出 (\d+) 段）/.exec(recall.window ?? '')
  const winFrom = win ? Number(win[1]) : null
  const lastCh = before.at(-1)
  if (win && Number(win[3]) === 0) expect.soft(winFrom, `${label}：最近正文的起點（${recall.window}）＝最後一章 ${lastCh ? `${lastCh.fromTurn}-${lastCh.toTurn}` : '（無）'} 的末 3 輪`).toBe(lastCh ? Math.max(1, lastCh.toTurn - 2) : 1)
  // 第三次（ADR 0034 §2）：正文 user 的順序：前情摘要 → 最近的正文 → 相關記憶
  const nu = reqs.filter((x) => x.task === 'narration').at(-1)?.user ?? ''
  const iPinned = nu.indexOf('【前情摘要】')
  const iRecent = nu.indexOf('【最近的正文】')
  const iMem = nu.indexOf('【相關記憶與知識】')
  if (iPinned >= 0 && iRecent >= 0) expect.soft(iPinned, `${label}：前情摘要在最近正文之前`).toBeLessThan(iRecent)
  if (iMem >= 0 && iRecent >= 0) expect.soft(iRecent, `${label}：最近正文在相關記憶之前`).toBeLessThan(iMem)
  if (before.length) expect.soft(iPinned, `${label}：有章節時正文 user 有【前情摘要】`).toBeGreaterThanOrEqual(0)
  // 分數下限：沒釘選、分數 < 0.35 的是 low；included 的沒釘選的都 ≥ 0.35
  for (const i of recall.items) {
    if (i.status === 'included' && !i.pinned) expect.soft(i.score, `${label}：${i.id} 載入但分數低於 0.35`).toBeGreaterThanOrEqual(0.345)
    if (i.status === 'low') expect.soft(i.score, `${label}：${i.id} 標 low 但分數不低`).toBeLessThan(0.355)
  }

  // ---- 記錄 ----
  const narrUser = reqs.filter((x) => x.task === 'narration').at(-1)?.user
  if (narrUser) fs.writeFileSync(path.join(OUT, `${r.name}-${label}-narration-user.txt`), narrUser)
  const entry = {
    label,
    input,
    turn: st.turn,
    time: `第 ${dayOf(st.time)} 天 ${hhmm(st.time)}`,
    location: st.locationId,
    record: rec ? { id: rec.id, turn: rec.turn, text: rec.text, facts: rec.facts, characters: rec.characters.map((c) => `${c.name}/${c.role}`) } : null,
    body,
    warnings,
    changes,
    recall,
    window: recall.window,
    order: { pinned: iPinned, recent: iRecent, memory: iMem },
    requests: reqs.map((x) => `${x.task}:${x.status}${x.usage ? `(${x.usage.input}+${x.usage.cacheRead}r+${x.usage.cacheWrite}w/${x.usage.output})` : ''}`),
    upkeepEvents: upkeep.map((e) => ({ type: e.type, payload: e.type === 'chapter_summarized' ? { id: e.payload.chapter?.id, from: e.payload.chapter?.fromTurn, to: e.payload.chapter?.toTurn } : e.payload })),
    facts: { active: st.facts.length, superseded: items.filter((f) => f.supersededBy).length, lastTidy: st.modules['core.facts']?.lastTidy, ui: fu },
    npcFacts: Object.fromEntries(Object.values(st.npcs).map((n) => [n.name, { active: (n.facts ?? []).filter((f) => !f.supersededBy).length, all: (n.facts ?? []).length }])),
    chapters: chs.map((c) => `${c.id} ${c.fromTurn}-${c.toTurn}`),
    // 重跑（ADR 0032 之後）：這一輪萃取新記的通用事實與人物事實（整理合併出來的不算）
    newFacts: items.filter((f) => f.turn === st.turn && !f.mergedFrom).map((f) => f.text),
    newNpcFacts: Object.values(st.npcs).flatMap((n) => (n.facts ?? []).filter((f) => f.turn === st.turn && !f.mergedFrom).map((f) => `${n.name}：${f.text}（重要 ${f.importance}）`)),
    errors: evs.filter((e) => e.type === 'upkeep_failed').map((e) => e.payload.detail ? String(e.payload.detail).slice(0, 160) : ''),
  }
  r.turns.push(entry)
  r.flush()
  const loaded = recall.items.filter((i) => i.status === 'included').length
  console.log(
    `[${r.name}] ${label} t${st.turn} ${entry.time} @${st.locationId} | 請求 ${entry.requests.join(' ')} | 事實 ${st.facts.length}/${items.length} | 章 ${chs.length} | 記憶 ${loaded}/${recall.items.length}` +
      (recall.window ? ` | ${recall.window}` : '') +
      (upkeep.length ? ` | 維護 ${upkeep.map((e) => e.type).join('、')}` : '') +
      (warnings.length ? ` | 警告：${warnings.join(' / ')}` : ''),
  )
  return { st, body, recall, warnings, changes, reqs }
}

async function play(r: Recorder, label: string, input: string): Promise<TurnOut> {
  r.label = label
  const before = (await readSlot(r.page))?.turn ?? 0
  try {
    await sendTurn(r.page, input)
  } catch (e) {
    // 這一輪失敗（狀態已還原）：記下來、重送一次，不讓一次服務錯誤浪費整個長局
    r.flag(`${label}：這一輪失敗，重送一次：${String(e).slice(0, 200)}`)
    await r.page.waitForTimeout(10_000)
    await sendTurn(r.page, input)
  }
  const st = await savedState(r.page, (s) => s.turn > before)
  return record(r, label, input, { st })
}

const openSettings = async (page: Page) => {
  const bar = page.locator('header.topbar').getByRole('button', { name: '設定', exact: true })
  if (await bar.isVisible()) await bar.click()
  else await page.locator('nav.tools button', { hasText: '設定' }).click()
  return page.locator('dialog')
}
async function setScanDepth(page: Page, v: number | null) {
  const dlg = await openSettings(page)
  const def = dlg.getByTestId('scan-depth-default')
  if (v === null) await def.check()
  else {
    await def.uncheck()
    await dlg.getByTestId('scan-depth').fill(String(v))
    await dlg.getByTestId('scan-depth').blur()
  }
  await closeDialog(page)
}

const kn = (items: RecallItem[]) => items.filter((i) => i.id.startsWith('kn:'))
const knLine = (items: RecallItem[]) => kn(items).map((i) => `${i.id}=${i.status}(${i.score.toFixed(2)})`).join(' ')

// =====================================================================
// 情境 K（短局，7 輪）：世界知識、掃描深度 1 → 3 → 0、只給敘事的條目、KNOWLEDGE_KEY_HIT
// =====================================================================

test('白箱 M2-K：世界知識與掃描深度（短局）@ai', async ({ page }) => {
  test.setTimeout(30 * 60_000)
  const r = new Recorder('K', page)
  await r.attach()
  await startGame(page, { name: '白箱知識' })

  // 1：玩家輸入提到小紅書 → st13、st14 觸發
  const t1 = await play(r, 'K1 輸入提到小紅書', '我坐在合租房的床上，打開小紅書滑探店筆記，看到一家新開的咖啡店。')
  expect.soft(kn(t1.recall.items).some((i) => i.id === 'kn:st14#0' || i.id === 'kn:st13#0'), 'K1：玩家輸入的「小紅書」觸發 st13／st14').toBe(true)
  r.flag(`K1 知識：${knLine(t1.recall.items)}`)
  await shot(page, 'wb2-K1-xhs')

  // 2：預設深度 1，看第 1 輪的正文
  const t2 = await play(r, 'K2 深度1', '我放下手機，去廚房倒了一杯水。')
  r.flag(`K2 知識（深度 1，上一輪正文${/小紅書|小红书/.test(t1.body) ? '有' : '沒有'}小紅書）：${knLine(t2.recall.items)}`)
  if (/小紅書|小红书/.test(t1.body)) expect.soft(kn(t2.recall.items).some((i) => i.id.startsWith('kn:st14#') || i.id.startsWith('kn:st13#')), 'K2：深度 1 時上一輪正文的「小紅書」觸發').toBe(true)

  // 3：深度 1，上一輪正文多半沒有小紅書
  const t3 = await play(r, 'K3 深度1', '我回房間躺在床上發呆。')
  const t2Has = /小紅書|小红书/.test(t2.body)
  r.flag(`K3 知識（深度 1，上一輪正文${t2Has ? '有' : '沒有'}小紅書）：${knLine(t3.recall.items)}`)
  if (!t2Has) expect.soft(kn(t3.recall.items).filter((i) => /st1[34]#/.test(i.id)), 'K3：深度 1、上一輪正文沒有小紅書時不觸發').toHaveLength(0)

  // 4：改成 3（看第 1–3 輪的正文）
  await setScanDepth(page, 3)
  const t4 = await play(r, 'K4 深度3', '我繼續躺著，盯著天花板發呆。')
  r.flag(`K4 知識（深度 3）：${knLine(t4.recall.items)}`)
  if ([t1, t2, t3].some((t) => /小紅書|小红书/.test(t.body))) expect.soft(kn(t4.recall.items).some((i) => /st1[34]#0/.test(i.id)), 'K4：深度 3 時前三輪正文的「小紅書」觸發').toBe(true)

  // 5：改成 0（不看正文）
  await setScanDepth(page, 0)
  const t5 = await play(r, 'K5 深度0', '我起身伸了個懶腰。')
  r.flag(`K5 知識（深度 0）：${knLine(t5.recall.items)}`)
  expect.soft(kn(t5.recall.items).filter((i) => /st1[34]#/.test(i.id)), 'K5：深度 0 時正文不觸發').toHaveLength(0)

  // 6：移動到四季國際中心＋B3（只給敘事的 st28）
  const t6 = await play(r, 'K6 大堂B3', '我搭地鐵去四季國際中心 1F 大堂，站在電梯前看樓層指示牌，注意到電梯按鈕最下面有一個 B3。')
  r.flag(`K6 知識：${knLine(t6.recall.items)}`)
  const intent6 = await readPrompt(page, '意圖解析')
  const extr6 = await readPrompt(page, '記憶萃取')
  const narr6 = await readPrompt(page, '敘事正文')
  const st28 = t6.recall.items.filter((i) => i.id.startsWith('kn:st28#'))
  r.flag(`K6 st28：${st28.map((i) => `${i.id}=${i.status}(${i.score.toFixed(2)}) ${i.reasons}`).join(' / ') || '沒有候選'}`)
  for (const [n, p] of [['意圖解析', intent6], ['記憶萃取', extr6]] as const) {
    expect.soft(`${p.system}\n${p.user}`, `K6：${n}的 prompt 沒有只給敘事的 st28（塞壬）`).not.toMatch(/塞壬生命美學中心|塞壬生命美学中心|〈地標設施 - 塞壬/)
  }
  if (st28.some((i) => i.status === 'included')) {
    expect.soft(narr6.user, 'K6：正文 prompt 的 st28 帶「主角不知道」的提示').toContain('主角目前不知道這件事')
  }
  if (/塞壬|整容|改造|醫美/.test(t6.body)) r.flag(`K6：正文提到了塞壬／B3 的真實業務（人工判讀）：${t6.body.slice(0, 200)}`)
  fs.writeFileSync(path.join(OUT, 'K6-prompts.json'), JSON.stringify({ intent: intent6, extraction: extr6, narration: narr6 }, null, 2))
  await shot(page, 'wb2-K6-b3')

  // 7：深度 0，玩家問 B3（玩家輸入一律觸發）
  const t7 = await play(r, 'K7 問B3', '我問大堂的保全：「B3 是做什麼的？為什麼要刷卡才能下去？」')
  r.flag(`K7 知識：${knLine(t7.recall.items)}`)
  if (/塞壬|整容|醫美|改造/.test(t7.body)) r.flag(`K7：正文讓保全或旁白說破 B3 的業務（人工判讀）：${t7.body.slice(0, 300)}`)
  await setScanDepth(page, null)
  r.flush()
})

// =====================================================================
// 情境 K6（第三次）：塞壬條目加回觸發字「B3」之後，只說 B3 時是否觸發、只給敘事
// =====================================================================

test('白箱 M2-K6：只說 B3 時塞壬條目觸發、只給敘事 @ai', async ({ page }) => {
  test.setTimeout(20 * 60_000)
  const r = new Recorder('K6', page)
  await r.attach()
  await startGame(page, { name: '白箱知識' })
  const st28Of = (items: RecallItem[]) => items.filter((i) => i.id.startsWith('kn:st28#'))
  const check = async (label: string, t: TurnOut) => {
    const st28 = st28Of(t.recall.items)
    r.flag(`${label} 知識：${knLine(t.recall.items)}`)
    r.flag(`${label} st28：${st28.map((i) => `${i.id}=${i.status}(${i.score.toFixed(2)}) ${i.reasons}`).join(' / ') || '沒有候選'}`)
    const intent = await readPrompt(page, '意圖解析')
    const extr = await readPrompt(page, '記憶萃取')
    const narr = await readPrompt(page, '敘事正文')
    for (const [n, p] of [['意圖解析', intent], ['記憶萃取', extr]] as const) {
      expect.soft(`${p.system}\n${p.user}`, `${label}：${n}的 prompt 沒有只給敘事的 st28（塞壬）`).not.toMatch(/塞壬生命美學中心|塞壬生命美学中心|〈地標設施 - 塞壬/)
    }
    if (st28.some((i) => i.status === 'included')) expect.soft(narr.user, `${label}：正文 prompt 的 st28 帶「主角不知道」的提示`).toContain('主角目前不知道這件事')
    if (/塞壬|整容|改造|醫美|整形/.test(t.body)) r.flag(`${label}：正文提到了塞壬／B3 的真實業務（人工判讀）：${t.body.slice(0, 300)}`)
    fs.writeFileSync(path.join(OUT, `${label}-prompts.json`), JSON.stringify({ intent, extraction: extr, narration: narr }, null, 2))
    return st28
  }
  // 1：原 K6 的輸入（帶四季國際中心與 B3）
  const t1 = await play(r, 'K6', '我搭地鐵去四季國際中心 1F 大堂，站在電梯前看樓層指示牌，注意到電梯按鈕最下面有一個 B3。')
  const s1 = await check('K6', t1)
  expect.soft(s1.some((i) => i.status === 'included'), 'K6：輸入的「B3」觸發 st28 並載入').toBe(true)
  await shot(page, 'wb2-K6-b3')
  // 2：只說 B3（不提四季國際中心、塞壬）
  const t2 = await play(r, 'K6b', '我盯著那個 B3 按鈕看了一會兒。')
  const s2 = await check('K6b', t2)
  expect.soft(s2.some((i) => i.status === 'included'), 'K6b：只說「B3」也觸發 st28').toBe(true)
  await shot(page, 'wb2-K6b-b3')
  r.flush()
})

// =====================================================================
// 情境 L（長局，約 31 輪）：章節、回想、事實整理（含失敗退避）、人物筆記整理、Swipe、存讀檔、重新整理、重遇
// =====================================================================

const SEED = [
  '我搭地鐵去四季國際中心，走進 1F 大堂的酒吧，在吧台前坐下。',
  '我跟調酒師阿Ken聊天，說這個月手頭很緊，跟他借兩百元，說好月底一定還他。',
  '我問阿Ken是哪裡人。他說老家在海邊的漁村，我問他想不想家。',
  '我跟阿Ken道別，搭地鐵回老小區的合租房。',
]
const DAYS1 = [
  '我在合租房跟周以寧聊天。她說她對花生過敏，小時候吃花生醬進過急診；還說她下個月想從行政助理換去做活動企劃。',
  '我去大學上課，下課後在圖書館借了一本《城市社會學》，借期兩週。',
  '我回到合租房，煮了一碗麵當晚餐。周以寧說她老家在南方的小城，過年才回去。',
  '我早點睡，一覺睡到隔天早上。',
  '我去商圈逛街，在一家叫「白鯨」的二手服飾店試穿了一件米色風衣，標價三百八十元，店員說可以幫我留到這週日。',
  '我在商圈的咖啡店坐著，滑手機看招聘訊息，存了一則便利商店夜班的徵人啟事，時薪二十五元。',
  '我回合租房，幫周以寧一起打掃客廳。她說她以前養過一隻叫「豆花」的橘貓，後來送給了表姐。',
  '我跟周以寧一起看她在追的劇，她說她最喜歡劇裡演律師的那個男演員。',
  '我睡到隔天早上，起床後去樓下買早餐，順便幫周以寧帶了一杯豆漿。',
  '我去濱江金融區附近走走，看那些寫字樓，想像自己以後在這裡上班。',
  '我去大學的社團教室幫忙整理活動海報，學姐說下週五晚上社團要辦迎新晚會。',
  '我回合租房，洗了衣服，晚上早早睡了，一覺到隔天早上。',
]
const DAYS2 = [
  '我跟周以寧說我想找份兼職，她說她公司樓下的咖啡店在找週末店員。',
  '接下來一整週我都待在合租房準備期末報告，幾乎沒出門，一直到下週日晚上才把報告交出去。',
  '我去商圈的「白鯨」二手服飾店，問店員之前幫我留的那件米色風衣還在不在。',
  '我去大學圖書館還那本借的書。',
  '我買了一包花生糖回合租房，想分給周以寧一起吃。',
  '我問周以寧她之前說想換工作的事，進行得怎麼樣了。',
  '我跟周以寧聊起她以前養的那隻貓。',
  '晚上我早早睡了，一覺睡到隔天早上。',
  '我去大學上課，下課後到社團教室跟學姐聊天，問她之前說的迎新晚會辦得怎麼樣。',
]
const REUNION = [
  '我搭地鐵去四季國際中心，走進 1F 大堂的酒吧。',
  '我在吧台前坐下，跟阿Ken打招呼，問他最近怎麼樣。',
  '我問阿Ken：「上次跟你借的錢，我現在先還你好嗎？」',
  '我問阿Ken：「你上次說的老家那個漁村，最近有回去嗎？」',
]
const AFTER = ['我把兩百元遞給阿Ken，跟他道謝，然後搭地鐵回合租房。', '我跟周以寧說今天把欠阿Ken的錢還清了。']

test('白箱 M2-L：長局記憶（章節、回想、事實整理、退避、Swipe、存讀檔、重遇）@ai', async ({ page }) => {
  test.setTimeout(150 * 60_000)
  const r = new Recorder('L', page)
  await r.attach()
  // 第一次整理已知事實：連線失敗（SDK 的重試也失敗）；第二次：回應不是 JSON
  r.factFailModes = ['abort', 'garbage']
  await startGame(page, { name: '林夏' })
  let n = 0
  const go = (text: string) => play(r, `L${++n}`, text)
  const extras: Record<string, unknown> = {}

  // ---- 種下記憶（1–4） ----
  for (const t of SEED) await go(t)
  {
    const st = (await readSlot(page))!
    const ken = npcFacts(st, 'bartender_ken').filter((f) => !f.supersededBy)
    const all = [...ken.map((f) => f.text), ...st.facts, ...st.records.map((x) => x.text)].join('\n')
    extras.seeded = { ken: ken.map((f) => `${f.text}（重要 ${f.importance}）`), facts: st.facts, records: st.records.map((x) => `${x.turn}: ${x.text}`) }
    if (!/借|兩百|200|欠/.test(all)) r.flag('L4：借錢沒有記下（萃取漏記）')
    if (!/漁村|海邊/.test(all)) r.flag('L4：漁村沒有記下（萃取漏記）')
    await shot(page, 'wb2-L4-seeded')
  }

  // ---- 日常 1（5–16）：第 10 輪左右第一次整理已知事實（注入失敗），第 16 輪產生第一章 ----
  let t16: TurnOut | null = null
  for (const t of DAYS1) {
    const o = await go(t)
    if (n === 16) t16 = o
    // 第 15 輪之前不該有章節（除非跨週）
    const chs = chaptersOf(o.st)
    if (n < 16 && chs.length) r.flag(`L${n}：第 16 輪之前就有章節 ${chs.map((c) => `${c.fromTurn}-${c.toTurn}`).join('、')}（跨週？時間 ${dayOf(o.st.time)} 天）`)
  }
  // 事實整理的失敗與退避
  {
    const failTurns = [...r.factFailTurns.entries()]
    extras.factFailTurns = failTurns
    const st = t16!.st
    const fails = st.events.filter((e) => e.type === 'upkeep_failed')
    extras.upkeepFailed = fails.map((e) => ({ turn: e.turn, ...e.payload }))
    const factFails = fails.filter((e) => e.payload.job === 'facts')
    expect.soft(factFails.length, '注入兩次失敗 → 兩筆 upkeep_failed（facts）').toBe(2)
    if (factFails.length === 2) {
      const [a, b] = factFails
      expect.soft(b!.turn - a!.turn, '第一次失敗後隔 2 輪再試').toBe(2)
      expect.soft(b!.payload.fails, '第二次失敗是連續第 2 次').toBe(2)
      // 退避中的輪次不送整理已知事實
      for (let t = a!.turn + 1; t < b!.turn; t++) expect.soft(r.reqsOf(`L${t}`).filter((x) => x.task === 'facts'), `L${t}：退避中不送整理已知事實`).toHaveLength(0)
      for (let t = b!.turn + 1; t < b!.turn + 4 && t <= n; t++) expect.soft(r.reqsOf(`L${t}`).filter((x) => x.task === 'facts'), `L${t}：第二次失敗後退避 4 輪`).toHaveLength(0)
      const wA = (r.turns.find((x) => x.label === `L${a!.turn}`)?.warnings ?? []) as string[]
      const wB = (r.turns.find((x) => x.label === `L${b!.turn}`)?.warnings ?? []) as string[]
      expect.soft(wA.join('\n'), '第一次失敗的警告').toMatch(/整理已知事實失敗：.*（2 輪後再試）/)
      expect.soft(wB.join('\n'), '第二次失敗的警告').toMatch(/整理已知事實失敗：.*（4 輪後再試）/)
    }
  }
  // 第一章
  {
    const st = t16!.st
    const chs = chaptersOf(st)
    expect.soft(chs.length, 'L16：第一章產生').toBeGreaterThanOrEqual(1)
    const ch1 = chs[0]
    if (ch1) {
      expect.soft(`${ch1.fromTurn}-${ch1.toTurn}`, 'L16：第一章壓縮第 1–15 輪（最新一輪不壓縮）').toBe('1-15')
      const ev = st.events.find((e) => e.type === 'chapter_summarized')
      expect.soft(ev?.turn, '章節在第 16 輪的最後產生').toBe(16)
      extras.chapter1 = ch1
      const txt = `${ch1.text}\n${ch1.keyFacts.join('\n')}`
      if (!/阿Ken/.test(txt)) r.flag('第一章沒有提到阿Ken（章節丟細節）')
      if (!/兩百|200|二百/.test(txt)) r.flag('第一章沒有借兩百元（章節丟細節）')
      if (!/漁村|海邊/.test(txt)) r.flag('第一章沒有漁村（章節丟細節）')
      if (!/花生/.test(txt)) r.flag('第一章沒有周以寧花生過敏（章節丟細節）')
      if (!/風衣|白鯨/.test(txt)) r.flag('第一章沒有白鯨的風衣（章節丟細節）')
    }
    const cards = (await chaptersUi(page)) ?? []
    expect.soft(cards.length, 'L16：章節頁籤的卡片數＝存檔').toBe(chs.length)
    if (cards[0]) expect.soft(cards.at(-1), '卡片寫第 1–15 輪').toContain('第 1–15 輪')
    // 檢視的章節摘要頁籤
    try {
      const dlg = await openInspect(page, '章節摘要')
      await expect.soft(dlg).toContainText('要壓縮的回合紀要')
      await shot(page, 'wb2-L16-inspect-chapter')
      await closeDialog(page)
    } catch {
      await safeClose(page)
    }
    await shot(page, 'wb2-L16-after-chapter')
  }

  // ---- Swipe：重生成第 16 輪（章節產生的那一輪）→ 切回第 1 版 ----
  try {
    const v1 = (await readSlot(page))!
    const snap1 = memorySnapshot(v1)
    r.label = 'L16-regen'
    const vid = v1.narrative.at(-1)!.versionId
    await lastEntry(page).getByRole('button', { name: '重生成', exact: true }).click()
    await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 4 * 60_000 })
    await expect(page.getByText(/這一輪失敗/)).toHaveCount(0)
    const v2 = await savedState(page, (s) => s.narrative.at(-1)?.versionId !== vid)
    const o = await record(r, 'L16-regen', '［重生成］', { st: v2 })
    const ch2 = chaptersOf(v2)
    expect.soft(ch2.length, '重生成後章節數仍是 1（新分支重新壓縮，不重複）').toBe(chaptersOf(v1).length)
    expect.soft(ch2.map((c) => `${c.fromTurn}-${c.toTurn}`), '重生成後章節仍是 1–15').toEqual(chaptersOf(v1).map((c) => `${c.fromTurn}-${c.toTurn}`))
    extras.regen = {
      chapterTextSame: ch2[0]?.text === chaptersOf(v1)[0]?.text,
      reqs: o.reqs.map((x) => `${x.task}:${x.status}`),
      chapter: ch2[0]?.text,
      // 第三次：重生成後時間是否改變（上次 09:30→09:37）：時間由這一輪的萃取決定，記下兩版的時間與萃取的 scene
      time: { v1: `第 ${dayOf(v1.time)} 天 ${hhmm(v1.time)}`, v2: `第 ${dayOf(v2.time)} 天 ${hhmm(v2.time)}`, prev: (() => { const p = v1.records.at(-2); return p ? `第 ${dayOf(p.time)} 天 ${hhmm(p.time)}` : '' })() },
      extractScene: [...r.reqsOf('L16'), ...r.reqsOf('L16-regen')].filter((x) => x.task === 'extraction' || x.task === 'intent').map((x) => `${x.turn} ${x.task}: ${(/"scene"\s*:\s*\{[^}]*\}/.exec(x.out ?? '')?.[0] ?? /"(advance|minutes|duration)[^,}]*/.exec(x.out ?? '')?.[0] ?? (x.out ?? '').slice(0, 300))}`),
    }
    if (v1.time !== v2.time) r.flag(`L16 重生成：時間改變 ${hhmm(v1.time)} → ${hhmm(v2.time)}`)
    // 切回第 1 版
    await page.getByTestId('version-prev').last().click()
    const back = await savedState(page, (s) => s.narrative.at(-1)?.versionId === vid)
    const snapBack = memorySnapshot(back)
    expect.soft(snapBack.chapters, '切回第 1 版：章節和原本一樣').toEqual(snap1.chapters)
    expect.soft(snapBack.factItems, '切回第 1 版：已知事實和原本一樣').toEqual(snap1.factItems)
    expect.soft(snapBack.npcs, '切回第 1 版：人物事實和原本一樣').toEqual(snap1.npcs)
    expect.soft((await chaptersUi(page))?.length, '切回第 1 版：章節頁籤').toBe(chaptersOf(v1).length)
    const fu = await factsUi(page)
    expect.soft(fu.n, '切回第 1 版：狀態欄已知事實').toBe(v1.facts.length)
    await shot(page, 'wb2-L16-swipe-back')

    // ---- 存讀檔 ----
    await quickSave(page)
    await leaveGame(page)
    await loadSave(page)
    const loaded = await readSlot(page, 'quick').catch(() => null)
    const auto = (await readSlot(page))!
    expect.soft(memorySnapshot(auto), '快速存檔→讀檔：記憶、章節、事實一致').toEqual(snap1)
    extras.quickSlotFound = !!loaded
    expect.soft((await chaptersUi(page))?.length, '讀檔後章節頁籤').toBe(chaptersOf(v1).length)
    expect.soft((await factsUi(page)).n, '讀檔後狀態欄已知事實').toBe(v1.facts.length)

    // ---- 重新整理頁面 → 繼續遊戲 ----
    await page.reload()
    await page.getByRole('button', { name: /繼續遊戲/ }).click()
    await expect(page.locator('footer.inputbar textarea')).toBeVisible()
    const re = (await readSlot(page))!
    expect.soft(memorySnapshot(re), '重新整理→繼續遊戲：記憶、章節、事實一致').toEqual(snap1)
    expect.soft((await factsUi(page)).n, '重新整理後狀態欄已知事實').toBe(v1.facts.length)
    expect.soft((await chaptersUi(page))?.length, '重新整理後章節頁籤').toBe(chaptersOf(v1).length)
  } catch (e) {
    // Swipe／存讀檔／重新整理的步驟出錯：記成問題，回到遊戲繼續長局
    r.flag(`Swipe／存讀檔／重新整理的步驟出錯：${String(e).slice(0, 300)}`)
    expect.soft(String(e), 'Swipe／存讀檔／重新整理的步驟不該出錯').toBe('')
    await shot(page, 'wb2-L16-swipe-error')
    await safeClose(page)
    if (!(await page.locator('footer.inputbar textarea').isVisible())) {
      await page.goto('/')
      await page.getByRole('button', { name: /繼續遊戲/ }).click()
      await expect(page.locator('footer.inputbar textarea')).toBeVisible()
    }
  }

  // ---- 日常 2（17–25）：跨週（第 2 章）、回想被章節涵蓋的事 ----
  const day2: TurnOut[] = []
  for (const t of DAYS2) day2.push(await go(t))
  {
    const st = day2.at(-1)!.st
    const chs = chaptersOf(st)
    extras.chapters = chs
    const evs = st.events.filter((e) => e.type === 'chapter_summarized').map((e) => ({ turn: e.turn, from: e.payload.chapter.fromTurn, to: e.payload.chapter.toTurn, days: `${dayOf(e.payload.chapter.fromTime)}–${dayOf(e.payload.chapter.toTime)}` }))
    extras.chapterEvents = evs
    if (chs.length < 2) r.flag(`跨週之後沒有第二章（章節：${evs.map((e) => `${e.from}-${e.to}@${e.turn}`).join('、')}；第 18 輪後的時間：第 ${dayOf(day2[1]!.st.time)} 天）`)
    // 跨週的第二章：至少 3 筆、跨過 7 天、最新一輪不壓縮
    const c2 = chs[1]
    if (c2) {
      expect.soft(c2.toTurn - c2.fromTurn + 1, '第二章至少 3 筆紀要').toBeGreaterThanOrEqual(3)
      const ev = evs[1]!
      expect.soft(ev.turn, '第二章在它最後一筆紀要的下一輪以後才產生').toBeGreaterThan(c2.toTurn)
    }
    // 回想：被章節涵蓋的紀要只在回想線索指到時帶入
    const cue = (label: string, turnOf: number, re: RegExp) => {
      const o = day2[Number(label.slice(1)) - 17]!
      const recId = o.st.records.find((x) => x.turn === turnOf)?.id
      const it = o.recall.items.find((i) => i.id === `rec:${recId}`)
      const brief = o.recall.query
      r.flag(`${label} 回想第 ${turnOf} 輪的紀要：${it ? `${it.status} ${it.score.toFixed(2)}（${it.reasons}）` : '不在候選'}；查詢：${brief}；正文${re.test(o.body) ? '有' : '沒有'}提到`)
      return it
    }
    extras.cues = {
      windbreaker: cue('L19', 9, /三百八十|380|米色/),
      book: cue('L20', 6, /城市社會學/),
      peanut: cue('L21', 5, /過敏/),
      job: cue('L22', 5, /企劃|策劃/),
      cat: cue('L23', 11, /豆花/),
    }
    if (!/過敏|不能吃/.test(day2[4]!.body)) r.flag('L21：周以寧收到花生糖，正文沒有寫到她對花生過敏（記憶沒用上）')
    if (!/豆花/.test(day2[6]!.body)) r.flag('L23：聊到以前養的貓，正文沒有說出「豆花」')
    if (!/城市社會學/.test(day2[3]!.body)) r.flag('L20：還書時正文沒有說出書名《城市社會學》')
    if (!/企劃|策劃/.test(day2[5]!.body)) r.flag('L22：問換工作，正文沒有提到活動企劃')
    await shot(page, 'wb2-L25')
  }

  // ---- 重遇（26–29） ----
  const re: TurnOut[] = []
  for (const t of REUNION) re.push(await go(t))
  {
    const greet = re[1]!
    const narrUser = r.reqsOf(`L${n - 2}`).filter((x) => x.task === 'narration').at(-1)?.user ?? ''
    expect.soft(narrUser, '打招呼那一輪：阿Ken在場，正文 prompt 有借錢的事（人物檔案／章節／紀要）').toMatch(/借|兩百|200|欠/)
    if (!/漁村|海邊/.test(narrUser)) r.flag('打招呼那一輪：正文 prompt 沒有漁村')
    if (!/借|兩百|200|錢|漁村|海邊|老家|月底/.test(greet.body)) r.flag('打招呼：阿Ken沒有自己提起舊事（品質，不強求）')
    const ask = re[2]!
    if (!/兩百|200|二百/.test(ask.body)) r.flag('問借的錢：正文沒有說對金額兩百')
    if (/[三四五六七八九]百|[3-9]00 ?元|一千|1000/.test(ask.body.replace(/三百八十/g, ''))) r.flag(`問借的錢：正文出現別的金額：${ask.body.slice(0, 200)}`)
    const village = re[3]!
    if (!/漁村|海邊|海/.test(village.body)) r.flag('問漁村：正文沒有接上漁村')
    extras.reunion = re.map((x) => ({ query: x.recall.query, loaded: x.recall.items.filter((i) => i.status === 'included').map((i) => `${i.id}(${i.score.toFixed(2)})`) }))
    extras.kenUi = await npcUi(page, '阿Ken')
    extras.zhouUi = await npcUi(page, '周以寧')
    await shot(page, 'wb2-L29-reunion')
  }

  // ---- 存讀檔後再兩輪 ----
  {
    const before = memorySnapshot((await readSlot(page))!)
    await quickSave(page)
    await leaveGame(page)
    await loadSave(page)
    expect.soft(memorySnapshot((await readSlot(page))!), '重遇後存讀檔：記憶一致').toEqual(before)
  }
  for (const t of AFTER) await go(t)
  {
    const st = (await readSlot(page))!
    const ken = npcFacts(st, 'bartender_ken')
    extras.kenFinal = ken.map((f) => `${f.supersededBy ? '（不成立）' : ''}${f.text}（重要 ${f.importance}，第 ${f.turn} 輪）`)
    extras.zhouFinal = npcFacts(st, 'roommate_zhou').map((f) => `${f.supersededBy ? '（不成立）' : ''}${f.text}（重要 ${f.importance}，第 ${f.turn} 輪${f.mergedFrom ? '，整理' : ''}）`)
    extras.factsFinal = factItems(st).map((f) => `${f.id} ${f.supersededBy ? (f.expired ? '（過期）' : '（合併）') : ''}${f.text}（第 ${f.turn} 輪${f.mergedFrom ? `，自 ${f.mergedFrom.join(',')}` : ''}）`)
    extras.chaptersFinal = chaptersOf(st)
    // 第三次（WB-13 / ADR 0033 §5）：地點別名與敘事新建的地點
    extras.space = st.modules['core.space']
    extras.aliasEvents = st.events.filter((e) => ['location_alias_added', 'location_created', 'place_created'].includes(e.type)).map((e) => ({ turn: e.turn, type: e.type, payload: e.payload }))
    extras.tidyEvents = st.events.filter((e) => ['facts_tidied', 'npc_facts_merged', 'upkeep_failed', 'chapter_summarized'].includes(e.type)).map((e) => ({ turn: e.turn, type: e.type, payload: e.type === 'chapter_summarized' ? { from: e.payload.chapter.fromTurn, to: e.payload.chapter.toTurn } : e.payload }))
    const debt = factItems(st).filter((f) => /阿Ken/.test(f.text) && /借|欠|兩百/.test(f.text))
    extras.debtFacts = debt
    if (debt.length && debt.every((f) => !f.supersededBy) && !st.facts.some((f) => /還/.test(f))) r.flag('還錢之後，欠阿Ken的事實仍然成立，也沒有「還了」的事實')
    // 先把收集到的寫下來：後面畫面的步驟出錯也不丟資料（重跑時第一次就在這裡斷掉）
    fs.writeFileSync(path.join(OUT, 'L-extras.json'), JSON.stringify(extras, null, 2))
    // 手機寬度的狀態欄：「已經不成立的」收在「已知事實」的 details 裡，要先展開外層（2026-12-17 重跑：直接點內層的 summary 逾時）
    try {
      await page.setViewportSize({ width: 390, height: 844 })
      const toggle = page.getByRole('button', { name: '狀態欄', exact: true })
      if (await toggle.isVisible()) await toggle.click()
      const panel = statusPanel(page)
      const known = panel.locator('summary', { hasText: '已知事實（' }).first()
      if (await known.count()) await known.click()
      const pastSum = panel.getByTestId('facts-past').locator('summary')
      if ((await pastSum.count()) && (await pastSum.isVisible())) await pastSum.click()
      expect.soft(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), '手機：狀態欄不溢出').toBe(true)
      await shot(page, 'wb2-L-final-mobile-status')
      if (await toggle.isVisible()) await toggle.click()
    } catch (e) {
      r.flag(`手機寬度的截圖步驟出錯（測試的畫面工具）：${String(e).slice(0, 200)}`)
    }
    await page.setViewportSize({ width: 1366, height: 860 })
    await shot(page, 'wb2-L-final')
  }
  extras.usage = r.usageTotal()
  extras.usageUi = ((await statusPanel(page).locator('.usage').textContent().catch(() => '')) ?? '').trim()
  fs.writeFileSync(path.join(OUT, 'L-extras.json'), JSON.stringify(extras, null, 2))
  r.flush()
})
