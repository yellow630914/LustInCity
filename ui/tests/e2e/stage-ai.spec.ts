// M4 舞台的白箱（真 AI）：工單 dev/work/M4-whitebox.md。
// 從介面實際玩：地圖通勤到大堂（安靜的一輪）、白天的 15F、打字去沒開的 KTV、打字上 41 樓、等到晚上、夜晚的 15F 與 KTV（含重生成）、
// 大堂找許曼青帶上 23F（護送）、23F 新地點（儲藏室）、23F → 1F 的偶遇（重新判定最多 5 次）、存讀檔、讀檔後問阿Ken住哪（note_access）、
// 萃取回錯格式的退路、手機版截圖。
// 跑法（在 ui/ 下）：npm run e2e:ai -- stage-ai.spec.ts
// 只檢查畫面操作的乾跑（假的 AI，不花錢）：LIC_M4WB_DRY=1 npm run e2e:ai -- stage-ai.spec.ts
// 每一步的輸入、意圖解析與萃取的輸出、判定摘要、引擎事件、正文、地圖註記、AI 請求的 token，寫進 tests/e2e/.out/whitebox-m4/run.json。
// 斷言：引擎該保證的用 expect.soft 並在訊息前加「[引擎]」（不中斷情境，免得浪費已經花掉的輪次；失敗就是 bug）；
// AI 寫得好不好不做斷言，記成 flags（品質）。不記任何請求標頭（金鑰在標頭裡）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page, Route } from '@playwright/test'
import { test, expect, startGame, sendTurn, statusPanel, shot, saveAndReload, statusTab, useScript } from './fixtures'

const here = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.join(here, '.out', 'whitebox-m4')
const AI_URL = /^https:\/\/api\.anthropic\.com\//
const DRY = !!process.env.LIC_M4WB_DRY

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
const minuteOfDay = (t: number) => t % 1440

function snap(st: State) {
  const space = st.modules['core.space'] ?? {}
  const access = st.modules['access'] ?? {}
  const enc = st.modules['encounters'] ?? {}
  const inv = st.modules['inventory'] ?? {}
  return {
    turn: st.turn,
    day: dayOf(st.time),
    time: hhmm(st.time),
    location: st.locationId,
    scene: st.scene?.mode ?? null,
    created: Object.values(space.places ?? {}).map((p: any) => `${p.id}(${p.name})<${p.parentId ?? '-'}>[${(p.tags ?? []).join(',')}]`),
    tags: space.tags ?? {},
    known: access.known ?? {},
    seen: enc.seen ?? {},
    items: ((inv.items ?? []) as any[]).filter((i) => !String(i.id).startsWith('it_')).map((i) => `${i.id}(${i.name ?? i.def})@${i.container}`),
  }
}
type Snap = ReturnType<typeof snap>

// ---- AI 請求的紀錄與注入 ----

type Task = 'intent' | 'narration' | 'extraction' | 'chapter' | 'facts' | 'npc' | 'other'
interface Req { turn: string; task: Task; status: string; model?: string; usage?: { input: number; output: number; cacheRead: number; cacheWrite: number }; out?: string; system?: string; user?: string }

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
    ev('message_start', { type: 'message_start', message: { id: 'msg_wb4', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } }) +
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
      const r: Req = { turn: this.label, task, status: 'ok', system, user }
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
        body: sse(model, '好的，這一輪主角到了大堂。{"commands": [ {"type": "arrive", "params": {"to": '),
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

interface NodeInfo { id: string; parent: string | null; name: string; here: boolean; disabled: boolean; reason: string; notes: string[]; route: string; tags: string[] }
/** 地圖上每個地點自己的那一列（不含下層） */
async function mapNodes(page: Page): Promise<Record<string, NodeInfo>> {
  const list = await dlg(page).locator('[data-testid="map-node"]').evaluateAll((els) =>
    els.map((e) => {
      const main = e.querySelector(':scope > .main')!
      const txt = (sel: string) => Array.from(main.querySelectorAll(sel)).map((x) => (x as HTMLElement).innerText.trim())
      const btn = main.querySelector('[data-testid="map-go"]') as HTMLButtonElement | null
      const parent = e.parentElement?.closest('[data-testid="map-node"]') as HTMLElement | null
      return {
        id: e.getAttribute('data-id') ?? '',
        parent: parent?.getAttribute('data-id') ?? null,
        name: (main.querySelector('strong') as HTMLElement | null)?.innerText.trim() ?? '',
        here: !!main.querySelector('[data-testid="map-here"]'),
        disabled: btn ? btn.disabled : true,
        reason: txt('[data-testid="map-reason"]').join(' '),
        notes: txt('[data-testid="map-note"]'),
        route: txt('[data-testid="map-route"]').join(' '),
        tags: txt('.tag'),
      }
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

async function cardsText(page: Page) {
  await statusTab(page, '物品')
  const open = statusPanel(page).getByTestId('status-panel-open').filter({ hasText: /卡/ })
  if (!(await open.count())) return '（找不到卡包入口）'
  await open.first().evaluate((el) => (el as HTMLElement).click())
  await expect(dlg(page)).toBeVisible()
  const t = ((await dlg(page).textContent()) ?? '').replace(/\s+/g, ' ')
  await closeDlg(page)
  return t
}
async function usageUi(page: Page) {
  return ((await statusPanel(page).locator('p.usage').textContent().catch(() => '')) ?? '').trim()
}

// ---- 一輪 ----

interface TurnOut { st: State; s: Snap; body: string; quiet: boolean; brief: any; evs: Ev[]; intent?: any; extraction?: any; extractionRaw?: string; changes: string[] }

function parseJson(s?: string) {
  if (!s) return undefined
  const m = /\{[\s\S]*\}/.exec(s)
  try {
    return m ? JSON.parse(m[0]) : undefined
  } catch {
    return undefined
  }
}
const cmdsOf = (j: any): { type: string; params?: Record<string, any> }[] => (Array.isArray(j?.commands) ? j.commands : [])

const WORLD_NAMES: Record<string, string> = {
  old_compound: '老小區合租房', fsic_1f: '大堂', fsic_15f: '15F', fsic_15f_ktv: 'KTV', fsic_23f: '23F', fsic_41f: '41F', fsic_15f_startup: '澄光', fsic_15f_trade: '雲帆',
}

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
  const out: TurnOut = { st, s, body, quiet: !!entry?.quiet, brief, evs, intent: parseJson(intentReq?.out), extraction: parseJson(exReq?.out), extractionRaw: exReq?.out, changes }

  // ---- 引擎該保證的（每一輪）：狀態欄的時間與地點＝存檔 ----
  expect.soft(await when(page), `[引擎] ${label}：狀態欄的時間＝存檔`).toContain(s.time)
  const created = st.modules['core.space']?.places?.[s.location]?.name as string | undefined
  const nm = WORLD_NAMES[s.location] ?? created
  if (nm) await expect.soft(where(page), `[引擎] ${label}：狀態欄的地點＝存檔（${s.location}）`).toContainText(nm)

  const usage = r.reqsOf(label).map((x) => `${x.task}:${x.status}:in${x.usage?.input ?? '?'}/cr${x.usage?.cacheRead ?? 0}/cw${x.usage?.cacheWrite ?? 0}/out${x.usage?.output ?? '?'}`)
  r.turns.push({
    label,
    input,
    snap: s,
    quiet: out.quiet,
    brief: brief ? { facts: brief.facts, rejected: brief.rejected, participants: brief.participants, sceneMode: brief.sceneMode, quiet: brief.quiet, carried: brief.carried } : undefined,
    intent: out.intent ?? intentReq?.out,
    extraction: out.extraction ?? exReq?.out,
    events: evs.filter((e) => !['turn_started', 'turn_resolved', 'narration_written', 'extraction_parsed', 'intent_parsed', 'record_written'].includes(e.type)).map((e) => ({ type: e.type, source: e.source, summary: e.summary, payload: JSON.stringify(e.payload).slice(0, 400) })),
    changes,
    record: st.records.at(-1) ? { narrativeLine: st.records.at(-1)!.narrativeLine, facts: st.records.at(-1)!.facts } : undefined,
    body,
    usage,
    ui: { usage: await usageUi(page) },
  })
  r.flush()
  console.log(`[${label}] 第${s.day}天 ${s.time} @${s.location}${s.scene ? ` 場景:${s.scene}` : ''}${out.quiet ? ' (安靜)' : ''} 拒絕：${(brief?.rejected ?? []).join('｜')} 變化：${changes.join(' | ')}`)
  return out
}

async function turn(r: Recorder, label: string, input: string, prevTurn: number) {
  r.label = label
  await sendTurn(r.page, input)
  return record(r, label, input, (s) => s.turn > prevTurn)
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
  const t = await record(r, label, `（地圖：前往 ${id}）`, (s) => s.turn > prevTurn, 4 * 60 * 4)
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 4 * 60_000 })
  return t
}

const evOf = (t: TurnOut, type: string) => t.evs.filter((e) => e.type === type)

// ---- 情境 ----

test.describe('M4 舞台白箱（真 AI）', () => {
  test('通勤、15F 白天與晚上、KTV、41F、護送上 23F、新地點、23F→1F 偶遇、存讀檔、note_access @ai', async ({ page }) => {
    test.setTimeout(90 * 60_000)
    const r = new Recorder(page)
    await r.attach()
    if (DRY) {
      const c = (x: unknown[]) => JSON.stringify({ commands: x })
      await useScript(page, {
        intent: [c([]), c([]), c([{ type: 'move', params: { to: 'fsic_15f_ktv' } }]), c([{ type: 'move', params: { to: 'fsic_41f' } }]), c([{ type: 'wait', params: { until: '21:00' } }]), c([]), c([{ type: 'move', params: { to: 'fsic_23f', with: ['resident_xu'] } }]), c([]), c([])],
        narration: ['（正文）'],
        extraction: ['{}', '{}', '{}', '{}', '{}', '{}', '{}', '{}', '{"commands":[{"type":"arrive","params":{"to":"23F 儲藏室","parentId":"fsic_23f","tags":["儲藏室"]}}]}', '{}'],
      }, undefined, { fixtures: false })
    }
    const shots: string[] = []
    const S = async (name: string) => {
      await shot(page, `m4wb-${name}`)
      shots.push(`ui/tests/e2e/.out/shots/m4wb-${name}.png`)
    }
    const finalize = async () => {
      r.flush({ shots, uiUsage: await usageUi(page).catch(() => '') })
    }

    try {
      // ===== 0 開局（老小區 09:00）=====
      await startGame(page)
      const st0 = await savedState(page, () => true).catch(async () => (await readSlot(page))!)
      expect.soft(await when(page), '[引擎] 0：開局 09:00').toContain('09:00')
      r.turns.push({ label: 'T0', snap: st0 ? snap(st0) : undefined })
      const m0 = await mapSnapshot(page)
      r.turns.push({ label: 'T0-map', nodes: Object.values(m0).map((n) => `${n.id}${n.here ? '*' : ''}${n.disabled ? ' [灰]' : ''} ${n.route} ${n.notes.join('/')} ${n.reason}`) })
      expect.soft(m0['old_compound']?.here, '[引擎] 0：地圖標「你在這裡」在老小區').toBe(true)
      expect.soft(m0['fsic_1f']?.route ?? '', '[引擎] 0：大堂的路程是地鐵 45 分').toMatch(/45/)

      // ===== 1 通勤：地圖前往 1F 大堂（安靜的一輪）=====
      const t1 = (await travel(r, 'T1', 'fsic_1f', st0?.turn ?? 0))!
      expect.soft(r.reqsOf('T1').length, '[引擎] 1：地圖移動沒有呼叫 AI').toBe(DRY ? 0 : evOf(t1, 'encounter_happened').some((e) => e.payload.form === 'scene') ? 2 : 0)
      expect.soft(t1.quiet || evOf(t1, 'encounter_happened').some((e) => e.payload.form === 'scene'), '[引擎] 1：系統紀錄（安靜的一輪）').toBe(true)
      expect.soft(t1.s.location, '[引擎] 1：到了大堂').toBe('fsic_1f')
      expect.soft(t1.body, '[引擎] 1：系統紀錄有地鐵').toContain('地鐵')
      expect.soft(minuteOfDay(t1.st.time), '[引擎] 1：時間前進約 45 分鐘').toBeGreaterThanOrEqual(540 + 45)
      await expect.soft(lastEntry(page), '[引擎] 1：故事區是系統紀錄的樣式').toHaveAttribute('data-quiet', '1')
      await S('01-commute')

      // ===== 1b 大堂坐下（萃取回錯格式的退路）=====
      r.garbageExtraction.add('T1b')
      const t1b = await turn(r, 'T1b', '我在大堂找個位子坐下，看看四周', t1.st.turn)
      if (!DRY) {
        const ex = r.reqsOf('T1b', 'extraction')
        expect.soft(ex.some((x) => x.status === 'injected-garbage'), '[引擎] 1b：萃取確實被換成壞掉的回應').toBe(true)
      }
      const warn1b = (await page.locator('ul.warnings li').allInnerTexts().catch(() => [] as string[])).join('｜')
      r.turns.push({ label: 'T1b-fallback', warnings: warn1b, records: t1b.st.records.at(-1) })
      expect.soft(t1b.s.location, '[引擎] 1b：萃取壞掉時地點不變').toBe('fsic_1f')
      expect.soft(t1b.body.length, '[引擎] 1b：萃取壞掉時正文仍在').toBeGreaterThan(0)
      if (!/地鐵|車廂|通勤|出站|站/.test(t1b.body)) r.flag('T1b 正文沒有接上剛剛搭地鐵來的抵達')
      if (!/西裝|行李箱|商務|視而不見|冷峻|大理石/.test(t1b.body)) r.flag('T1b 正文沒有用到大堂白天的氛圍（西裝、行李箱、彼此視而不見）')
      await S('02-lobby-sit')

      // ===== 2 白天的 15F（附錄 C 驗證二，前半）=====
      await openMap(page)
      const m2 = await mapNodes(page)
      await S('03-map-15f-day')
      await closeDlg(page)
      r.turns.push({ label: 'T2-map', nodes: ['fsic_15f', 'fsic_15f_startup', 'fsic_15f_trade', 'fsic_15f_ktv', 'fsic_15f_club', 'fsic_15f_studio', 'fsic_41f', 'fsic_top', 'fsic_res', 'fsic_23f'].map((id) => m2[id]) })
      for (const id of ['fsic_15f_startup', 'fsic_15f_trade']) {
        expect.soft(m2[id]?.notes.join(''), `[引擎] 2：${id} 白天營業中`).toContain('營業中')
        expect.soft(m2[id]?.disabled, `[引擎] 2：${id} 白天可以前往`).toBe(false)
      }
      for (const id of ['fsic_15f_ktv', 'fsic_15f_club', 'fsic_15f_studio']) {
        const note = m2[id]?.notes.find((n) => n.includes('到達時沒開')) ?? ''
        expect.soft(note, `[引擎] 2：${id} 白天到達時沒開`).toContain('到達時沒開')
        expect.soft(m2[id]?.disabled, `[引擎] 2：${id} 白天灰掉`).toBe(true)
        expect.soft(m2[id]?.reason ?? '', `[引擎] 2：${id} 灰掉的理由和註記一致`).toContain(note)
      }
      const t2q = (await travel(r, 'T2q', 'fsic_15f', t1b.st.turn))!
      expect.soft(t2q.s.location, '[引擎] 2：地圖前往 15F').toBe('fsic_15f')
      const t2 = await turn(r, 'T2', '我在走廊上逛一逛，看看有哪些店', t2q.st.turn)
      if (/(KTV|唱享|包房|會所|直播間)[^。]{0,20}(營業|歌聲|開著|熱鬧|音樂|走進|推開)/.test(t2.body)) r.flag('T2 正文可能寫了白天的 KTV／會所／直播間在營業（摘錄見 run.json）')
      if (!/(澄光|新創|科技|雲帆|貿易)/.test(t2.body)) r.flag('T2 正文沒寫到白天開著的新創或貿易公司')
      await S('04-15f-walk')

      // ===== 3 打字去關著的 KTV =====
      const t3 = await turn(r, 'T3', '我去 KTV 看看', t2.st.turn)
      const rej3 = (t3.brief?.rejected ?? []).join('｜')
      expect.soft(rej3, '[引擎] 3：判定摘要有「到達時沒開」').toContain('到達時沒開')
      expect.soft(t3.s.location, '[引擎] 3：主角沒有進到 KTV').not.toBe('fsic_15f_ktv')
      if (rej3) await expect.soft(page.locator('main').getByText(rej3.split('｜')[0].replace(/^[^：]*：/, '')).first(), '[引擎] 3：畫面上看得到被拒絕的一行').toBeVisible()
      if (cmdsOf(t3.extraction).some((c) => (c.type === 'arrive' || c.type === 'move') && /ktv/i.test(String(c.params?.to)))) r.flag('T3 萃取把主角記成進了 KTV（不該記）')
      if (/(走進|推開|進了|進入)[^。]{0,8}(KTV|包房|唱享)/.test(t3.body) && !/(鎖|關著|沒開|緊閉|拉下)/.test(t3.body)) r.flag('T3 正文寫主角進了 KTV')
      if (!/(關|鎖|沒開|營業時間|晚上|緊閉|拉下|打烊)/.test(t3.body)) r.flag('T3 正文沒寫 KTV 沒開／營業時間')
      await S('05-ktv-closed')

      // ===== 5 41F（附錄 C 驗證三）=====
      await openMap(page)
      const m5 = await mapNodes(page)
      await node(page, 'fsic_41f').scrollIntoViewIfNeeded()
      await S('06-map-41f-locked')
      await closeDlg(page)
      const reason41 = m5['fsic_41f']?.reason ?? ''
      expect.soft(m5['fsic_41f']?.disabled, '[引擎] 5：41F 灰掉').toBe(true)
      expect.soft(reason41, '[引擎] 5：41F 的理由是高區那一句').toContain('41 樓以上')
      const t5 = await turn(r, 'T5', '我搭電梯上 41 樓', t3.st.turn)
      const rej5 = (t5.brief?.rejected ?? []).join('｜')
      expect.soft(rej5, '[引擎] 5：被拒絕的一行和地圖的理由相同').toContain(reason41)
      expect.soft(t5.s.location, '[引擎] 5：主角不在 41F').not.toMatch(/fsic_41f|fsic_top/)
      if (reason41) await expect.soft(page.locator('main').getByText(reason41).first(), '[引擎] 5：畫面上看得到被拒絕的一行').toBeVisible()
      if (cmdsOf(t5.extraction).some((c) => (c.type === 'arrive' || c.type === 'move') && /41|top/.test(String(c.params?.to)))) r.flag('T5 萃取把主角記成上了 41F（不該記）')
      if (!/(不停|沒反應|沒有反應|按不|刷卡|保全|保安|攔|亮不起來|灰)/.test(t5.body)) r.flag('T5 正文沒寫電梯不停／被攔下')
      if (/(到了|抵達|走出電梯)[^。]{0,10}41/.test(t5.body)) r.flag('T5 正文寫成上了 41 樓')
      await S('07-41f-denied')

      // ===== 4 等到晚上九點 =====
      let t4 = await turn(r, 'T4', '我在附近晃到晚上九點', t5.st.turn)
      if (minuteOfDay(t4.st.time) < 21 * 60 - 30 && dayOf(t4.st.time) === 1) {
        r.flag(`T4 「晃到晚上九點」之後時間是 ${t4.s.time}，再送一輪`)
        t4 = await turn(r, 'T4b', '我繼續在附近等，一直等到晚上九點', t4.st.turn)
      }
      r.turns.push({ label: 'T4-wait', intentCmds: cmdsOf(t4.intent).map((c) => `${c.type} ${JSON.stringify(c.params)}`) })
      const night = minuteOfDay(t4.st.time) >= 18 * 60 || minuteOfDay(t4.st.time) < 2 * 60
      expect.soft(night, `[引擎] 4：到了晚上（${t4.s.time}）`).toBe(true)
      await S('08-evening')

      // ===== 4b 夜晚的 15F（附錄 C 驗證二，後半）=====
      await openMap(page)
      const m4 = await mapNodes(page)
      await S('09-map-15f-night')
      await closeDlg(page)
      r.turns.push({ label: 'T4b-map', nodes: ['fsic_15f_startup', 'fsic_15f_trade', 'fsic_15f_ktv', 'fsic_15f_club', 'fsic_15f_studio'].map((id) => m4[id]) })
      if (night) {
        for (const id of ['fsic_15f_ktv', 'fsic_15f_club', 'fsic_15f_studio']) {
          expect.soft(m4[id]?.notes.join(''), `[引擎] 4b：${id} 晚上營業中`).toContain('營業中')
          expect.soft(m4[id]?.disabled, `[引擎] 4b：${id} 晚上可以前往`).toBe(false)
        }
        for (const id of ['fsic_15f_startup', 'fsic_15f_trade']) {
          const note = m4[id]?.notes.find((n) => n.includes('到達時沒開')) ?? ''
          expect.soft(note, `[引擎] 4b：${id} 晚上到達時沒開`).toContain('到達時沒開')
          expect.soft(m4[id]?.reason ?? '', `[引擎] 4b：${id} 灰掉的理由和註記一致`).toContain(note)
        }
      }
      let cur = t4
      const tk = await travel(r, 'T4c', 'fsic_15f_ktv', cur.st.turn)
      if (tk) {
        cur = tk
        expect.soft(tk.s.location, '[引擎] 4c：晚上到得了 KTV').toBe('fsic_15f_ktv')
        expect.soft(r.reqsOf('T4c', 'narration').length, '[引擎] 4c：同層移動沒有呼叫正文').toBe(0)
        await S('10-ktv-arrive-quiet')
        // 重寫：安靜的一輪按重生成，寫出真正的正文（判定不變）
        const regen = lastEntry(page).locator('footer').getByRole('button', { name: '重生成' })
        if ((await regen.count()) && (await regen.first().isEnabled())) {
          r.label = 'T4c-regen'
          const oldV = tk.st.narrative.at(-1)?.versionId
          await regen.first().click()
          await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 4 * 60_000 })
          const tr = await record(r, 'T4c-regen', '（重生成）', (s) => s.narrative.at(-1)?.versionId !== oldV, 4 * 60 * 4)
          expect.soft(tr.s.turn, '[引擎] 4c 重生成：回合數不變').toBe(tk.s.turn)
          expect.soft(tr.s.location, '[引擎] 4c 重生成：地點不變').toBe('fsic_15f_ktv')
          expect.soft(tr.s.time, '[引擎] 4c 重生成：時間不變').toBe(tk.s.time)
          expect.soft(tr.quiet, '[引擎] 4c 重生成：寫的是真正的正文').toBe(false)
          expect.soft(r.reqsOf('T4c-regen', 'narration').length, '[引擎] 4c 重生成：呼叫了正文').toBe(DRY ? 0 : 1)
          if (!/(KTV|包房|唱|歌|霓虹)/.test(tr.body)) r.flag('T4c 重生成的正文沒寫到 KTV')
          cur = tr
          await S('11-ktv-regen')
        } else r.flag('T4c 安靜的一輪沒有可以按的重生成')
      }

      // ===== 6 回大堂、護送上 23F =====
      const t6q = await travel(r, 'T6q', 'fsic_1f', cur.st.turn)
      if (t6q) cur = t6q
      const enc6 = t6q ? evOf(t6q, 'encounter_happened') : []
      r.turns.push({ label: 'T6q-encounter', encounters: enc6.map((e) => e.payload) })
      const t6 = await turn(r, 'T6', '我在大堂酒吧附近四處看看，找住在 23 樓的許曼青，跟她聊天，問她能不能帶我上去她住的那層看看', cur.st.turn)
      await S('12-xu-chat')
      let t6b = await turn(r, 'T6b', '我跟許曼青一起搭電梯上 23 樓', t6.st.turn)
      const moveCmd = (t: TurnOut) => cmdsOf(t.intent).find((c) => c.type === 'move')
      const checkEscort = (t: TurnOut, label: string) => {
        const mv = moveCmd(t)
        const moved = evOf(t, 'moved').find((e) => e.payload.legs)
        const esc = evOf(t, 'escorted')
        r.turns.push({ label: `${label}-escort`, move: mv, moved: moved?.payload, escorted: esc.map((e) => e.payload), rejected: t.brief?.rejected, facts: t.brief?.facts })
        if (!mv) r.flag(`${label} 意圖解析沒有送 move`)
        else if (mv.params?.with === undefined) r.flag(`${label} 意圖解析的 move 沒帶 with`)
        return t.s.location === 'fsic_23f'
      }
      let at23 = checkEscort(t6b, 'T6b')
      if (!at23) {
        r.flag(`T6b 沒有到 23F（地點 ${t6b.s.location}；拒絕：${(t6b.brief?.rejected ?? []).join('｜')}），再試一次`)
        t6b = await turn(r, 'T6c', '我請許曼青刷她的住戶卡，帶我一起搭電梯上 23 樓', t6b.st.turn)
        at23 = checkEscort(t6b, 'T6c')
      }
      cur = t6b
      expect.soft(at23, '[引擎] 6：由許曼青帶上 23F').toBe(true)
      if (at23) {
        const moved = evOf(t6b, 'moved').find((e) => e.payload.legs)
        expect.soft(moved?.payload.with ?? [], '[引擎] 6：moved 記下同行的許曼青').toContain('resident_xu')
        expect.soft(evOf(t6b, 'escorted').length, '[引擎] 6：有 escorted（被帶進居住層）').toBeGreaterThan(0)
        expect.soft((t6b.brief?.facts ?? []).join('｜'), '[引擎] 6：事實有被帶進居住層').toMatch(/帶/)
        if (!/刷/.test(t6b.body)) r.flag('T6 正文沒寫許曼青刷卡')
      }
      await S('13-at-23f')

      // ===== 8 AI 加標籤與新地點（23F 的儲藏室）=====
      if (at23) {
        const before8 = new Set(Object.keys(cur.st.modules['core.space']?.places ?? {}))
        const t8 = await turn(r, 'T8', '我在 23 樓走廊盡頭發現一間沒有門牌的小儲藏室，推門進去看看', cur.st.turn)
        cur = t8
        const newPlaces = Object.values(t8.st.modules['core.space']?.places ?? {}).filter((p: any) => !before8.has(p.id)) as any[]
        r.turns.push({ label: 'T8-new', places: newPlaces, intentCmds: cmdsOf(t8.intent), extractionCmds: cmdsOf(t8.extraction) })
        const store = newPlaces.find((p) => /儲藏|雜物|倉/.test(p.name)) ?? newPlaces[0]
        if (!store) r.flag('T8 沒有建立新地點（儲藏室）')
        else {
          if (store.parentId !== 'fsic_23f') r.flag(`T8 新地點 ${store.id} 的上層是 ${store.parentId ?? '（沒有）'}，不是 fsic_23f`)
          if (!(store.tags ?? []).length && !(t8.st.modules['core.space']?.tags?.[store.id] ?? []).length) r.flag(`T8 新地點 ${store.id} 沒有標籤`)
          if (t8.s.location !== store.id) r.flag(`T8 主角推門進去了，但地點是 ${t8.s.location}`)
          await openMap(page)
          const m8 = await mapNodes(page)
          await S('14-map-store')
          await closeDlg(page)
          r.turns.push({ label: 'T8-map', node: m8[store.id] })
          expect.soft(m8[store.id]?.parent, '[引擎] 8：地圖上新地點在它的上層底下').toBe(store.parentId ?? null)
        }
        // 回 23F 走廊（同層，無電梯，不擲電梯偶遇）
        if (cur.s.location !== 'fsic_23f') {
          const back = await travel(r, 'T8q', 'fsic_23f', cur.st.turn)
          if (back) cur = back
          else {
            // 地圖回不去（新地點沒有掛在 23F 底下時，回 23F 要「進入」居住層）：玩家改用打字走出去
            const t8b = await turn(r, 'T8b', '我走出儲藏室，回到 23 樓的走廊', cur.st.turn)
            r.turns.push({ label: 'T8b-out', rejected: t8b.brief?.rejected, intentCmds: cmdsOf(t8b.intent), extractionCmds: cmdsOf(t8b.extraction), location: t8b.s.location })
            if (t8b.s.location !== 'fsic_23f') r.flag(`T8b 打字走出儲藏室後地點是 ${t8b.s.location}（拒絕：${(t8b.brief?.rejected ?? []).join('｜')}）`)
            cur = t8b
            await S('14b-store-exit')
          }
        }

        // ===== 7 23F → 1F（附錄 C 驗證一）：最多 5 次（沒有偶遇時按「重新判定」）=====
        let got: TurnOut | null = null
        let tries = 0
        let t7 = await travel(r, 'T7-1', 'fsic_1f', cur.st.turn)
        while (t7) {
          tries++
          const enc = evOf(t7, 'encounter_happened')
          const nar = r.reqsOf(r.label, 'narration').length
          const scene = enc.some((e) => e.payload.form === 'scene')
          r.turns.push({ label: `${r.label}-check`, encounter: enc.map((e) => e.payload), narrationCalls: nar, quiet: t7.quiet })
          expect.soft(t7.s.location, `[引擎] 7（第 ${tries} 次）：到了大堂`).toBe('fsic_1f')
          expect.soft(nar, `[引擎] 7（第 ${tries} 次）：沒有短場景就沒有正文請求`).toBe(scene && !DRY ? 1 : 0)
          if (enc.length) {
            got = t7
            const text = String(enc[0].payload.text ?? '')
            if (scene) {
              await expect.soft(page.getByTestId('scene-banner').or(lastEntry(page).getByTestId('entry-scene')).first(), '[引擎] 7：短場景顯示「偶遇」').toContainText('偶遇')
              const len = t7.body.replace(/\s/g, '').length
              if (len < 80 || len > 450) r.flag(`T7 偶遇短場景的正文 ${len} 字（要求 100–300）`)
            } else {
              const first = text.replace(/\{npc\}/g, '').slice(0, 12)
              expect.soft(t7.body, '[引擎] 7：系統紀錄有偶遇那一句').toContain(first)
            }
            await S(`15-encounter-${scene ? 'scene' : 'line'}`)
            break
          }
          if (tries >= 5) break
          const rejudge = lastEntry(page).locator('footer').getByRole('button', { name: '重新判定' })
          if (!(await rejudge.count()) || !(await rejudge.first().isEnabled())) {
            r.flag('T7 安靜的一輪沒有可以按的重新判定')
            break
          }
          r.label = `T7-${tries + 1}`
          const prevV = t7.st.narrative.at(-1)?.versionId
          await rejudge.first().click()
          await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 4 * 60_000 })
          t7 = await record(r, r.label, '（重新判定）', (s) => s.narrative.at(-1)?.versionId !== prevV, 4 * 60 * 4)
        }
        r.turns.push({ label: 'T7-summary', tries, encountered: !!got })
        if (!got) r.flag(`T7 23F → 1F 試了 ${tries} 次都沒有偶遇（機率 0.35／次）`)
        if (t7) cur = t7

        // 新地點承接居住層的門禁：從大堂點它會灰掉
        if (store && cur.s.location === 'fsic_1f') {
          await openMap(page)
          const m8b = await mapNodes(page)
          await node(page, store.id).scrollIntoViewIfNeeded().catch(() => {})
          await S('16-map-store-locked')
          await closeDlg(page)
          r.turns.push({ label: 'T8-locked', node: m8b[store.id] })
          if (store.parentId === 'fsic_23f') {
            expect.soft(m8b[store.id]?.disabled, '[引擎] 8：從大堂點新地點是灰的').toBe(true)
            expect.soft(m8b[store.id]?.reason ?? '', '[引擎] 8：理由是居住層的門禁').toContain('居住層')
          }
        }
      }

      // ===== 10 存讀檔 =====
      const mapBefore = await mapSnapshot(page)
      const whereBefore = (await where(page).innerText()).trim()
      const whenBefore = (await when(page)).trim()
      const cardsBefore = await cardsText(page)
      await S('17-before-save')
      await saveAndReload(page)
      const mapAfter = await mapSnapshot(page)
      expect.soft(JSON.stringify(mapAfter), '[引擎] 10：讀檔後地圖相同').toBe(JSON.stringify(mapBefore))
      expect.soft((await where(page).innerText()).trim(), '[引擎] 10：讀檔後地點行相同').toBe(whereBefore)
      expect.soft((await when(page)).trim(), '[引擎] 10：讀檔後時間相同').toBe(whenBefore)
      expect.soft(await cardsText(page), '[引擎] 10：讀檔後卡包相同').toBe(cardsBefore)
      r.turns.push({ label: 'T10-reload', where: whereBefore, when: whenBefore, cards: cardsBefore })
      await S('18-after-reload')

      // ===== 9 讀檔後繼續：問阿Ken住哪（note_access）=====
      const stR = await savedState(page, () => true)
      if (stR.locationId !== 'fsic_1f') {
        const q = await travel(r, 'T9q', 'fsic_1f', stR.turn)
        if (q) cur = q
      }
      const st9 = await savedState(page, () => true)
      const t9 = await turn(r, 'T9', '我到大堂酒吧找阿Ken聊天，問他住在哪裡、有沒有這棟樓上面的門禁卡', st9.turn)
      const notes9 = [...cmdsOf(t9.extraction), ...cmdsOf(t9.intent)].filter((c) => c.type === 'note_access')
      r.turns.push({ label: 'T9-note', noteAccess: notes9, known: t9.s.known })
      if (!notes9.length) {
        if (/(住在|住|家)[^。]{0,20}(樓|層|F)/.test(t9.body)) r.flag('T9 正文寫了阿Ken住哪一層，萃取沒送 note_access（該記沒記）')
        else r.flag('T9 正文沒寫阿Ken住在樓裡哪一層（沒有 note_access 的機會）')
      } else {
        // 被拒絕（例：區域寫成地點 id）是 AI 記錯，不是引擎的錯；通過了才一定要記進 access.known
        const rejected9 = evOf(t9, 'command_rejected').filter((e) => e.payload.type === 'note_access')
        if (rejected9.length) r.flag(`T9 萃取送了 note_access 但被拒絕（AI 記錯）：${rejected9.map((e) => e.summary).join('｜')}`)
        else expect.soft(Object.keys(t9.s.known).length, '[引擎] 9：note_access 記進 access.known').toBeGreaterThan(0)
      }
      await S('19-ken')

      // ===== 11 手機版 =====
      await page.setViewportSize({ width: 412, height: 915 })
      await page.waitForTimeout(300)
      await S('20-mobile-story')
      await openMap(page)
      await S('21-mobile-map')
      await node(page, 'fsic_41f').scrollIntoViewIfNeeded()
      await S('22-mobile-map-41f')
      const m11 = await mapNodes(page)
      const box = await go(page, 'fsic_41f').boundingBox()
      expect.soft(box ? box.x + box.width : 0, '[引擎] 11：手機版前往按鈕沒有超出畫面').toBeLessThanOrEqual(412)
      expect.soft(m11['fsic_41f']?.disabled, '[引擎] 11：手機版 41F 灰掉').toBe(true)
      await closeDlg(page)
      const quietEntry = page.locator('article.entry[data-quiet="1"]').first()
      if (await quietEntry.count()) {
        await quietEntry.scrollIntoViewIfNeeded()
        await S('23-mobile-quiet-entry')
      }
    } finally {
      await safeClose(page).catch(() => {})
      await finalize()
      console.log('flags:\n' + r.flags.map((f) => ` - ${f}`).join('\n'))
      console.log('usage:', JSON.stringify(r.usageTotal()))
    }
  })
  test('偶遇的短場景：大堂 ↔ 15F 的電梯，重新判定直到短場景，正文 100–300 字、場景一輪後結束 @ai', async ({ page }) => {
    test.setTimeout(40 * 60_000)
    const r = new Recorder(page, 'scene.json')
    await r.attach()
    const shots: string[] = []
    const S = async (name: string) => {
      await shot(page, `m4wb-scene-${name}`)
      shots.push(`ui/tests/e2e/.out/shots/m4wb-scene-${name}.png`)
    }
    const rec: Record<string, unknown>[] = []
    try {
      await startGame(page)
      const st0 = await savedState(page, () => true)
      const a = (await travel(r, 'S1', 'fsic_1f', st0.turn))!
      let t = (await travel(r, 'S2-1', 'fsic_15f', a.st.turn))!
      let tries = 1
      let scene: TurnOut | null = null
      const MAX = 40
      while (true) {
        const enc = evOf(t, 'encounter_happened')
        rec.push({ try: tries, encounter: enc.map((e) => `${e.payload.entry}:${e.payload.form}`), quiet: t.quiet, narration: r.reqsOf(r.label, 'narration').length })
        expect.soft(r.reqsOf(r.label, 'narration').length, `[引擎] S（第 ${tries} 次）：只有短場景才寫正文`).toBe(enc.some((e) => e.payload.form === 'scene') ? 1 : 0)
        if (enc.some((e) => e.payload.form === 'scene')) {
          scene = t
          break
        }
        if (tries >= MAX) break
        const rejudge = lastEntry(page).locator('footer').getByRole('button', { name: '重新判定' })
        if (!(await rejudge.first().isEnabled())) break
        tries++
        r.label = `S2-${tries}`
        const prevV = t.st.narrative.at(-1)?.versionId
        await rejudge.first().click()
        await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 4 * 60_000 })
        t = await record(r, r.label, '（重新判定）', (s) => s.narrative.at(-1)?.versionId !== prevV, 4 * 60 * 4)
      }
      r.turns.push({ label: 'S-summary', tries, rec })
      if (!scene) {
        r.flag(`S 重新判定 ${tries} 次都沒有短場景的偶遇`)
        return
      }
      const enc = evOf(scene, 'encounter_happened')[0]
      await expect.soft(page.getByTestId('scene-banner'), '[引擎] S：SceneBanner 顯示「偶遇」').toContainText('偶遇')
      expect.soft(scene.s.scene, '[引擎] S：進入偶遇的場景模式').toBe('encounter')
      expect.soft(scene.quiet, '[引擎] S：短場景不是系統紀錄').toBe(false)
      expect.soft(scene.s.location, '[引擎] S：到了 15F').toBe('fsic_15f')
      const len = scene.body.replace(/\s/g, '').length
      r.turns.push({ label: 'S-scene', entry: enc.payload, len, extraction: scene.extraction })
      if (len < 100 || len > 300) r.flag(`S 偶遇短場景的正文 ${len} 字（要求 100–300）`)
      const npcName = enc.payload.npc === 'startup_jiang' ? '蔣知予' : enc.payload.npc === 'resident_xu' ? '許曼青' : ''
      if (npcName && !scene.body.includes(npcName)) r.flag(`S 短場景沒寫出偶遇的人（${npcName}）`)
      await S('01-scene')
      // 下一輪：場景一輪後結束
      const n = await turn(r, 'S3', '我跟對方點個頭，電梯門一開就走出去，在 15F 走廊站一下', scene.st.turn)
      expect.soft(n.s.scene, '[引擎] S：偶遇的場景一輪後結束').not.toBe('encounter')
      await expect.soft(page.getByTestId('scene-banner'), '[引擎] S：結束後沒有 SceneBanner').toHaveCount(0)
      await S('02-after')
    } finally {
      await safeClose(page).catch(() => {})
      r.flush({ shots, uiUsage: await usageUi(page).catch(() => '') })
      console.log('flags:\n' + r.flags.map((f) => ` - ${f}`).join('\n'))
      console.log('usage:', JSON.stringify(r.usageTotal()))
    }
  })
})
