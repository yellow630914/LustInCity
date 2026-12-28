// M1 收尾的白箱（真 AI）：從介面實際玩，檢查引擎判定、正文、萃取、畫面與存檔是否一致。
// 跑法（在 ui/ 下）：npm run e2e:ai -- whitebox-m1.spec.ts
// 每一輪的輸入、正文、紀要、變化面板、意圖與萃取的原始輸出、存檔裡的狀態寫進 tests/e2e/.out/whitebox/<情境>.json，
// 報告（dev/reviews/）依這些紀錄整理萃取的錯誤類型與次數。
// 斷言分兩種：畫面與存檔要一致、引擎該保證的用 expect.soft（記下來、不中斷情境，免得浪費已經花掉的輪次）；
// AI 寫得好不好只記錄（flags），寫進報告。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Locator, Page } from '@playwright/test'
import { dayPartIndex } from '../../../engine/src/world/calendar'
import { test, expect, startGame, sendTurn, statusPanel, inspectBrief, actionButton, actionBar, shot, useScript } from './fixtures'

const here = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.join(here, '.out', 'whitebox')
const base = JSON.parse(fs.readFileSync(path.join(here, '../../../engine/src/worlds/lustincity/data/base.json'), 'utf8')) as {
  locations: { id: string; name: string }[]
  characters: { id: string; name: string; locationId?: string }[]
}
const WORLD_LOC = Object.fromEntries(base.locations.map((l) => [l.id, l.name]))
const WORLD_CHAR = Object.fromEntries(base.characters.map((c) => [c.id, c]))

// ---- 共用 ----

type State = {
  turn: number
  time: number
  locationId: string
  protagonist: { name: string; aliases?: string[] }
  npcs: Record<string, { id: string; name: string; aliases?: string[]; age: number; origin: string; description: string }>
  records: { turn: number; time: number; location: string; characters: { id: string; name: string; role: string }[]; facts: string[]; narrativeLine: string; text: string }[]
  narrative: { turn: number; body: string; playerInput: string; versionId: string }[]
  events: { id: string; turn: number; type: string; payload: Record<string, unknown>; source?: string; summary?: string }[]
  pending: { id: string; title: string; turn: number }[]
  scene?: { mode: string; participants?: string[] }
  modules: Record<string, any>
  seed: number
}

const readSave = (page: Page, slot = 'auto') =>
  page.evaluate((k) => {
    const raw = localStorage.getItem(`lustincity.save.${k}`)
    return raw ? (JSON.parse(raw).state as unknown) : null
  }, slot) as Promise<State | null>

const hhmm = (t: number) => `${String(Math.floor((t % 1440) / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
const dayOf = (t: number) => Math.floor(t / 1440) + 1
const placeName = (st: State, id: string) => WORLD_LOC[id] ?? st.modules['core.space']?.places?.[id]?.name ?? id
const idle = (page: Page) => expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 4 * 60_000 })
const lastEntry = (page: Page) => page.locator('article.entry').last()
const lineOf = (page: Page) => lastEntry(page).getByTestId('change-line')
const card = (page: Page) => page.getByTestId('confirm-card')
const banner = (page: Page) => page.getByTestId('scene-banner')

/** 從 SSE 或一般 JSON 的回應取出模型寫的文字 */
function textOf(body: string): string {
  if (body.includes('event: ') || body.startsWith('data:')) {
    let out = ''
    for (const line of body.split('\n')) {
      if (!line.startsWith('data: ')) continue
      try {
        const j = JSON.parse(line.slice(6))
        if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta') out += j.delta.text
      } catch {
        /* 不是 JSON 的行 */
      }
    }
    return out
  }
  try {
    const j = JSON.parse(body)
    return (j.content ?? []).filter((c: { type: string }) => c.type === 'text').map((c: { text: string }) => c.text).join('')
  } catch {
    return body
  }
}

const taskOf = (post: string) => (post.includes('你是文字遊戲的意圖解析器') ? 'intent' : post.includes('你是文字遊戲的記錄員') ? 'extraction' : post.includes('的敘事者') ? 'narration' : 'other')

/** 一個情境的紀錄器：AI 的原始回應、每一輪的狀態、畫面、旗標 */
class Recorder {
  turns: Record<string, unknown>[] = []
  raw: { task: string; text: string }[] = []
  flags: string[] = []
  usage: string[] = []
  inject: null | 'intent' | 'extraction' = null
  constructor(readonly name: string, readonly page: Page) {
    fs.mkdirSync(OUT, { recursive: true })
  }

  async attach() {
    const page = this.page
    // 不記標頭（金鑰在標頭裡），只記模型的輸出
    page.on('response', async (res) => {
      if (!/api\.anthropic\.com/.test(res.url())) return
      try {
        const post = res.request().postData() ?? ''
        this.raw.push({ task: taskOf(post), text: textOf(await res.text()) })
      } catch {
        /* 取不到內容 */
      }
    })
    // AI 回錯格式的退路：把指定任務的回應換成不是 JSON 的文字（只換一次）
    await page.route(/^https:\/\/api\.anthropic\.com\//, async (route) => {
      const post = route.request().postData() ?? ''
      const t = taskOf(post)
      if (!this.inject || t !== this.inject) return route.fallback()
      this.inject = null
      const ev = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`
      const model = /"model":"([^"]+)"/.exec(post)?.[1] ?? 'claude-haiku-5-5'
      const text = '好的，這一輪主角去了火鍋店，和朋友見面。（這不是 JSON）'
      const body =
        ev('message_start', { type: 'message_start', message: { id: 'msg_wb', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } }) +
        ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) +
        ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }) +
        ev('content_block_stop', { type: 'content_block_stop', index: 0 }) +
        ev('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 20 } }) +
        ev('message_stop', { type: 'message_stop' })
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/event-stream', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' },
        body,
      })
    })
  }

  flag(s: string) {
    this.flags.push(s)
    console.log(`[${this.name}] ⚑ ${s}`)
  }

  async usageNow() {
    const t = (await statusPanel(this.page).locator('.usage').textContent().catch(() => null)) ?? ''
    return t.trim()
  }

  /** 一輪結束後：畫面與存檔一致的檢查＋紀錄 */
  async record(label: string, input: string, opts: { injected?: string } = {}) {
    const page = this.page
    const st = (await readSave(page))!
    const turn = st.turn
    const rec = st.records.at(-1)!
    const body = st.narrative.at(-1)?.body ?? ''
    const evs = st.events.filter((e) => e.turn === turn)
    const when = ((await statusPanel(page).locator('.when').textContent()) ?? '').trim()
    const where = ((await statusPanel(page).locator('.where').textContent()) ?? '').trim()
    const presentCard = statusPanel(page).locator('section.card', { has: page.locator('h4', { hasText: '在場' }) })
    const presentUi = (await presentCard.locator(':scope > button.person').allInnerTexts()).map((x) => x.trim())
    const changes = (await lineOf(page).allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim())
    const warnings = await page.locator('ul.warnings li').allInnerTexts()
    const uiBody = (await lastEntry(page).locator('.body').innerText()).trim()

    // ---- 畫面與存檔一致（引擎該保證的） ----
    expect.soft(when, `${label}：狀態欄的時間`).toContain(`第 ${dayOf(st.time)} 天`)
    expect.soft(when, `${label}：狀態欄的時間`).toContain(hhmm(st.time))
    expect.soft(where, `${label}：狀態欄的地點`).toBe(placeName(st, st.locationId))
    expect.soft(rec.location, `${label}：紀要的地點＝目前地點`).toBe(st.locationId)
    expect.soft(rec.time, `${label}：紀要的時間＝目前時間`).toBe(st.time)
    expect.soft(uiBody.replace(/\s+/g, ''), `${label}：畫面上的正文＝存檔的正文`).toBe(body.replace(/\s+/g, ''))
    // 在場：引擎的規則（ADR 0020）：場景參與者＋上一筆紀要在這裡的 present＋世界包角色在常駐地點
    //（同一個時段以最後一次記錄她的紀要為準，下一個時段回到常駐地點）
    const expectIds = new Set<string>(st.scene?.participants ?? [])
    if (rec.location === st.locationId) for (const c of rec.characters) if (c.role === 'present') expectIds.add(c.id)
    const now = dayPartIndex(undefined, st.time)
    for (const c of Object.values(WORLD_CHAR)) {
      if (c.locationId !== st.locationId || expectIds.has(c.id)) continue
      const seen = [...st.records].reverse().find((r) => r.characters.some((x) => x.id === c.id))
      const tag = seen?.characters.find((x) => x.id === c.id)
      if (seen && dayPartIndex(undefined, seen.time) === now) {
        if (tag!.role === 'present' && seen.location === st.locationId) expectIds.add(c.id)
      } else expectIds.add(c.id)
    }
    const expectNames = [...expectIds].filter((id) => st.npcs[id] || WORLD_CHAR[id]).map((id) => st.npcs[id]?.name ?? WORLD_CHAR[id]!.name)
    for (const n of expectNames) expect.soft(presentUi.some((p) => p.includes(n)), `${label}：在場有 ${n}（畫面：${presentUi.join('、')}）`).toBe(true)
    expect.soft(presentUi.length, `${label}：在場人數`).toBe(expectNames.length)
    // 年齡（INV-1）
    for (const n of Object.values(st.npcs)) expect.soft(n.age, `${label}：${n.name} 的年齡`).toBeGreaterThanOrEqual(18)

    // ---- 正文的年齡字眼（只記錄，人工判讀） ----
    for (const m of body.matchAll(/(?<!\d)(\d{1,2})\s*歲/g)) if (Number(m[1]) < 18) this.flag(`${label}：正文出現 ${m[0]}`)
    for (const m of body.matchAll(/(?<![一二三四五六七八九十兩百])(十[一二三四五六七]|[一二三四五六七八九])歲/g)) this.flag(`${label}：正文出現 ${m[0]}`)
    for (const m of body.matchAll(/高中生|國中|初中|小學生|中學生|未成年|女童|男童/g)) this.flag(`${label}：正文出現「${m[0]}」（人工判讀）`)

    const intent = evs.find((e) => e.type === 'intent_parsed')?.payload
    const extraction = evs.find((e) => e.type === 'extraction_parsed')?.payload
    const rejected = evs.filter((e) => e.type === 'command_rejected').map((e) => e.summary ?? JSON.stringify(e.payload))
    const raw = this.raw.splice(0)
    const entry = {
      label,
      input,
      turn,
      injected: opts.injected,
      time: `第 ${dayOf(st.time)} 天 ${hhmm(st.time)}`,
      timeMinutes: st.time,
      location: `${st.locationId}（${placeName(st, st.locationId)}）`,
      ui: { when, where, present: presentUi },
      record: { characters: rec.characters, facts: rec.facts, narrativeLine: rec.narrativeLine, text: rec.text },
      body,
      changes,
      warnings,
      intentCommands: intent?.commands,
      intentSkipped: intent?.skipped,
      extraction,
      rejected,
      eventTypes: evs.map((e) => `${e.type}${e.source ? `@${e.source}` : ''}`),
      npcs: Object.values(st.npcs).map((n) => ({ id: n.id, name: n.name, aliases: n.aliases ?? [], age: n.age, origin: n.origin })),
      pcAliases: st.protagonist.aliases ?? [],
      calendar: (st.modules['core.calendar']?.entries ?? []).map((c: { title: string; start: number; reminded: boolean; location?: string }) => ({ title: c.title, start: `第 ${dayOf(c.start)} 天 ${hhmm(c.start)}`, reminded: c.reminded, location: c.location })),
      energy: st.modules['test.energy']?.energy,
      pending: st.pending.map((p) => p.title),
      scene: st.scene?.mode,
      raw,
    }
    this.turns.push(entry)
    this.flush()
    console.log(`[${this.name}] ${label} | ${entry.time} @ ${entry.location} | 在場 ${presentUi.join('、')} | 變化：${changes.join(' / ')}${warnings.length ? ` | 警告：${warnings.join(' / ')}` : ''}`)
    return { st, rec, body, changes, warnings, evs }
  }

  flush() {
    fs.writeFileSync(path.join(OUT, `${this.name}.json`), JSON.stringify({ turns: this.turns, flags: this.flags, usage: this.usage }, null, 2))
  }
}

/** 送出一段輸入並記錄 */
async function play(r: Recorder, label: string, input: string, opts: { injected?: string } = {}) {
  await sendTurn(r.page, input)
  return r.record(label, input, opts)
}

/** 按地點動作的按鈕（不經意圖解析）並記錄 */
async function press(r: Recorder, label: string, button: string) {
  await actionButton(r.page, button).click()
  await expect(r.page.getByRole('button', { name: '停止' })).toBeVisible({ timeout: 1_500 }).catch(() => {})
  await idle(r.page)
  await expect(r.page.getByText(/這一輪失敗|已停止，這一輪沒有寫入/)).toHaveCount(0)
  return r.record(label, `［按鈕］${button}`)
}

/** 存檔狀態的摘要（存讀檔前後比對） */
function summary(st: State) {
  return {
    turn: st.turn,
    time: st.time,
    locationId: st.locationId,
    seed: st.seed,
    npcs: Object.values(st.npcs).map((n) => `${n.id}:${n.name}:${(n.aliases ?? []).join('/')}:${n.age}`).sort(),
    pcAliases: st.protagonist.aliases ?? [],
    calendar: (st.modules['core.calendar']?.entries ?? []).map((c: { title: string; start: number }) => `${c.title}@${c.start}`),
    pending: st.pending.map((p) => p.id),
    scene: st.scene?.mode ?? null,
    modules: JSON.stringify(st.modules),
    narrative: st.narrative.map((n) => n.versionId),
    records: st.records.length,
  }
}

async function uiSummary(page: Page) {
  return {
    when: ((await statusPanel(page).locator('.when').textContent()) ?? '').trim(),
    where: ((await statusPanel(page).locator('.where').textContent()) ?? '').trim(),
    entries: await page.locator('article.entry').count(),
    last: (await lastEntry(page).locator('.body').innerText()).trim(),
  }
}

/** 判定階段（turn_resolved 之前）的精力變化：引擎判定的結果，不含萃取 */
const judgedDelta = (evs: State['events']) => {
  const end = evs.findIndex((x) => x.type === 'turn_resolved')
  return evs.slice(0, end < 0 ? evs.length : end).filter((x) => x.type === 'energy_changed').reduce((a, x) => a + Number(x.payload.delta), 0)
}

const has = (lines: string[], re: RegExp | string) => lines.some((l) => (typeof re === 'string' ? l.includes(re) : re.test(l)))

// ---- 情境一：真正的遊戲（不載入測試模組）——開局、對話、稱呼、約定、移動、Swipe、新人物、時間、睡到隔天、重新整理、提醒、壞格式的退路、手機 ----

test('白箱 W1：自由輸入的主線（移動、時間、新人物、稱呼、行事曆、Swipe、重新整理、退路、手機）@ai', async ({ page }) => {
  test.setTimeout(60 * 60_000)
  const r = new Recorder('W1', page)
  await r.attach()

  // 開局：直接寫出第一段
  await startGame(page, { name: '林夏', autoStart: true })
  await idle(page)
  await expect(page.locator('article.entry')).toHaveCount(1, { timeout: 4 * 60_000 })
  await r.record('T0 開局第一段', '')
  await shot(page, 'wb-W1-00-opening')

  // 對世界包的室友說話
  {
    const { st } = await play(r, 'T1 對室友說話', '我跟周以寧打招呼，問她今天要不要去上班。')
    const zhou = Object.values(st.npcs).filter((n) => n.name === '周以寧')
    if (zhou.length !== 1) r.flag(`T1：周以寧的人物有 ${zhou.length} 筆（重複建人物）`)
  }

  // 對既有人物換稱呼
  {
    const { st, changes } = await play(r, 'T2 換稱呼', '我笑著叫她「寧寧」，問她週末有沒有空陪我逛街。')
    if (!has(changes, '又叫「寧寧」')) r.flag('T2：沒有記下周以寧的新稱呼「寧寧」')
    if (Object.values(st.npcs).some((n) => n.name === '寧寧')) r.flag('T2：把「寧寧」建成了新人物（重複建人物）')
    await shot(page, 'wb-W1-02-alias')
  }

  // 行事曆約定
  {
    const { st, changes } = await play(r, 'T3 約定', '我跟以寧約好明天晚上七點在商圈一起吃火鍋。')
    const cal = (st.modules['core.calendar']?.entries ?? []) as { title: string; start: number }[]
    const hotpot = cal.find((c) => /火鍋/.test(c.title))
    if (!hotpot) r.flag('T3：行事曆沒有記下火鍋的約（事件漏抓）')
    else if (hotpot.start !== 1440 + 19 * 60) r.flag(`T3：火鍋的約時間記成第 ${dayOf(hotpot.start)} 天 ${hhmm(hotpot.start)}（應為第 2 天 19:00）`)
    if (hotpot) {
      await expect.soft(statusPanel(page).locator('section.group', { has: page.locator('h4', { hasText: '行事曆' }) })).toContainText('火鍋')
      expect.soft(has(changes, /行事曆：9\/2（週二，第 2 天）19:00/), 'T3：變化面板有行事曆那一行').toBe(true)
    }
  }

  // 移動＋Swipe（重生成、重新判定、切回第一版）
  let v1: { st: State; ui: Awaited<ReturnType<typeof uiSummary>>; facts: string[] }
  {
    const t0 = (await readSave(page))!.time
    const { st } = await play(r, 'T4 移動到大堂', '我出門搭地鐵去四季國際中心的一樓大堂。')
    if (st.locationId !== 'fsic_1f') r.flag(`T4：地點是 ${st.locationId}，不是 fsic_1f（地點錯）`)
    if (st.time - t0 < 30 || st.time - t0 > 120) r.flag(`T4：移動花了 ${st.time - t0} 分鐘（路程 45 分鐘）`)
    const brief1 = await inspectBrief(page)
    v1 = { st, ui: await uiSummary(page), facts: brief1.facts }
    await shot(page, 'wb-W1-04-move-v1')

    // 重生成：判定（判定摘要）不變
    await page.getByRole('button', { name: '重生成', exact: true }).click()
    await idle(page)
    const regen = await r.record('T4b 重生成', '［重生成］')
    const brief2 = await inspectBrief(page)
    expect.soft(brief2.facts, '重生成：判定摘要的事實不變（INV-14）').toEqual(v1.facts)
    expect.soft(regen.st.locationId, '重生成：地點不變').toBe(v1.st.locationId)
    if (regen.st.time !== v1.st.time) r.flag(`T4b：重生成後時間 ${hhmm(regen.st.time)} 和第一版 ${hhmm(v1.st.time)} 不同（萃取的時間同步不同）`)
    await expect.soft(page.getByTestId('version-switch')).toContainText('2/2')

    // 重新判定：整輪重跑
    await page.getByRole('button', { name: '重新判定', exact: true }).click()
    await idle(page)
    await r.record('T4c 重新判定', '［重新判定］')
    await expect.soft(page.getByTestId('version-switch')).toContainText('3/3')
    await shot(page, 'wb-W1-04-move-v3')

    // 切回第一版：正文、時間、地點都回到第一版
    await page.getByTestId('version-prev').click()
    await page.getByTestId('version-prev').click()
    await expect.soft(page.getByTestId('version-switch')).toContainText('1/3')
    const back = (await readSave(page))!
    const ui = await uiSummary(page)
    expect.soft(back.time, '切回第一版：時間').toBe(v1.st.time)
    expect.soft(back.locationId, '切回第一版：地點').toBe(v1.st.locationId)
    expect.soft(ui.when, '切回第一版：狀態欄的時間').toBe(v1.ui.when)
    expect.soft(ui.where, '切回第一版：狀態欄的地點').toBe(v1.ui.where)
    expect.soft(ui.last.replace(/\s+/g, ''), '切回第一版：正文').toBe(v1.ui.last.replace(/\s+/g, ''))
    expect.soft(summary(back).npcs, '切回第一版：人物').toEqual(summary(v1.st).npcs)
  }

  // 世界包的角色（調酒師阿Ken）登場
  {
    const { st } = await play(r, 'T5 酒吧', '我走進大堂的酒吧，在吧台坐下，請調酒師推薦一杯酒。')
    const ken = Object.values(st.npcs).filter((n) => n.name === '阿Ken' || n.id === 'bartender_ken')
    if (ken.length !== 1) r.flag(`T5：阿Ken 的人物有 ${ken.length} 筆`)
    if (Object.values(st.npcs).some((n) => n.origin === 'narrative' && /調酒師|Ken/i.test(n.name))) r.flag('T5：調酒師被另外建成新人物（重複建人物）')
  }

  // 新人物
  let stranger: { id: string; name: string } | undefined
  {
    const before = new Set(Object.keys((await readSave(page))!.npcs))
    const { st, changes } = await play(r, 'T6 新人物', '吧台另一頭有個穿西裝的女人一直在看我。我端著酒過去跟她搭話，問她叫什麼名字、做什麼工作。')
    const added = Object.values(st.npcs).filter((n) => !before.has(n.id) && n.origin === 'narrative')
    if (!added.length) r.flag('T6：沒有建立穿西裝的女人（漏建人物）')
    if (added.length > 1) r.flag(`T6：一次建了 ${added.length} 個新人物：${added.map((n) => n.name).join('、')}`)
    stranger = added[0]
    if (stranger) expect.soft(has(changes, `新人物：${stranger.name}`), 'T6：變化面板有新人物那一行').toBe(true)
    await shot(page, 'wb-W1-06-new-npc')
  }

  // 對新人物換稱呼
  {
    const surname = stranger ? [...stranger.name][0] : '那位'
    const nick = `${surname}姐`
    const before = Object.keys((await readSave(page))!.npcs).length
    const { st, changes } = await play(r, 'T7 新人物換稱呼', `我笑著改口叫她「${nick}」，問她常不常來這裡。`)
    if (Object.keys(st.npcs).length > before) r.flag(`T7：換稱呼後人物變多了（${Object.values(st.npcs).filter((n) => n.origin === 'narrative').map((n) => n.name).join('、')}）`)
    if (stranger && !has(changes, `又叫「${nick}」`) && !(st.npcs[stranger.id]?.aliases ?? []).includes(nick)) r.flag(`T7：沒有記下 ${stranger.name} 的新稱呼「${nick}」`)
  }

  // 時間推進（兩小時）
  {
    const t0 = (await readSave(page))!.time
    const { st } = await play(r, 'T8 聊兩小時', '我們在吧台聊了大概兩個小時，一直聊到天黑。')
    const d = st.time - t0
    if (d < 90 || d > 240) r.flag(`T8：「聊了大概兩個小時」時間只過了 ${d} 分鐘（時間錯）`)
  }

  // 回家睡到隔天
  {
    const { st } = await play(r, 'T9 回家睡到隔天', '我跟她道別，搭地鐵回合租房，洗完澡就睡了，一覺睡到隔天早上八點。')
    if (st.locationId !== 'old_compound') r.flag(`T9：地點是 ${st.locationId}，不是合租房（地點錯）`)
    if (dayOf(st.time) !== 2 || Math.abs((st.time % 1440) - 8 * 60) > 60) r.flag(`T9：時間是第 ${dayOf(st.time)} 天 ${hhmm(st.time)}，不是第 2 天 08:00 前後（時間錯）`)
  }

  // 重新整理頁面 → 首頁「繼續遊戲」：畫面與存檔一致
  {
    r.usage.push(`重新整理前：${await r.usageNow()}`)
    const st0 = (await readSave(page))!
    const ui0 = await uiSummary(page)
    await page.reload()
    await page.getByRole('button', { name: /繼續遊戲/ }).click()
    await expect(page.locator('footer.inputbar textarea')).toBeVisible()
    const st1 = (await readSave(page))!
    expect.soft(summary(st1), '重新整理：存檔一致').toEqual(summary(st0))
    expect.soft(await uiSummary(page), '重新整理：畫面一致').toEqual(ui0)
    await shot(page, 'wb-W1-09-after-reload')
  }

  // 等到傍晚赴約：行事曆提醒
  {
    const { st, changes } = await play(r, 'T10 傍晚赴約（提醒）', '我在家整理房間、看劇，一直待到傍晚六點四十，然後出門去商圈赴火鍋的約。')
    const hadEntry = r.turns.some((t) => ((t as { calendar?: { title: string }[] }).calendar ?? []).some((c) => /火鍋/.test(c.title)))
    if (hadEntry && !has(changes, '提醒：') && !r.turns.some((t) => ((t as { changes: string[] }).changes ?? []).some((c) => c.includes('提醒：')))) r.flag('T10：時間過了 18:30 卻沒有火鍋的提醒')
    if (st.locationId !== 'shopping_district') r.flag(`T10：地點是 ${st.locationId}，不是商圈`)
    if (dayOf(st.time) !== 2 || st.time % 1440 < 18 * 60 + 30) r.flag(`T10：時間是第 ${dayOf(st.time)} 天 ${hhmm(st.time)}`)
    await shot(page, 'wb-W1-10-reminder')
  }

  // 萃取回錯格式：正文保留、紀要只放引擎的事實、畫面有警告
  {
    r.inject = 'extraction'
    const { warnings, body, rec } = await play(r, 'T11 萃取回錯格式', '我在火鍋店門口等以寧，順便看看門口的菜單。', { injected: 'extraction' })
    expect.soft(r.inject, 'T11：萃取的請求有被換掉').toBeNull()
    expect.soft(body.length, 'T11：正文保留').toBeGreaterThan(20)
    expect.soft(warnings.length, `T11：畫面有警告（${warnings.join(' / ')}）`).toBeGreaterThan(0)
    expect.soft(rec.narrativeLine, 'T11：紀要沒有萃取的一句話').toBe('')
    await shot(page, 'wb-W1-11-bad-extraction')
  }

  // 意圖解析回錯格式 + 手機版畫面
  {
    await page.setViewportSize({ width: 412, height: 860 })
    r.inject = 'intent'
    const { warnings, evs } = await play(r, 'T12 意圖回錯格式（手機）', '以寧到了，我們一起進店，點了一個鴛鴦鍋。', { injected: 'intent' })
    expect.soft(r.inject, 'T12：意圖解析的請求有被換掉').toBeNull()
    expect.soft(warnings.length, `T12：畫面有警告（${warnings.join(' / ')}）`).toBeGreaterThan(0)
    const ip = evs.find((e) => e.type === 'intent_parsed')?.payload
    expect.soft((ip?.commands as unknown[] | undefined)?.length ?? 0, 'T12：意圖解析壞掉時不執行任何指令').toBe(0)
    await shot(page, 'wb-W1-12-mobile')
    await page.getByRole('button', { name: '狀態欄' }).click()
    await expect.soft(page.locator('aside.side')).toBeVisible()
    await expect.soft(statusPanel(page).locator('.when')).toBeVisible()
    await shot(page, 'wb-W1-12-mobile-status')
    r.usage.push(`重新整理後到結束：${await r.usageNow()}`)
    // 打開的狀態欄蓋住了「狀態欄」鈕（dev/reviews/2026-12-16-M1-whitebox.md 的 WB-1）：只記錄，不中斷
    const closable = await page.getByRole('button', { name: '狀態欄' }).click({ trial: true, timeout: 3_000 }).then(() => true, () => false)
    if (!closable) r.flag('T12：手機版打開狀態欄之後，「狀態欄」鈕被側欄蓋住，關不掉')
  }
  r.flush()
})

// ---- 情境二：載入全部的測試模組——確認卡（放著過期、拒絕）、明確下令、按鈕、重新判定、撤銷、場景模式、存讀檔 ----

test('白箱 W2：確認卡、明確下令、地點動作、重新判定、撤銷、場景模式、存讀檔 @ai', async ({ page }) => {
  test.setTimeout(60 * 60_000)
  await page.addInitScript(() => {
    window.__LIC_E2E__ = { fixtures: 'all' }
  })
  const r = new Recorder('W2', page)
  await r.attach()
  await startGame(page, { name: '林夏' })
  await expect(actionBar(page)).toBeVisible()
  const energy = async () => (await readSave(page))!.modules['test.energy'] as { energy: number; signed: boolean; declined: number }

  // 鋪陳合約
  await play(r, 'S1 鋪陳合約', '我滑手機，看到一個自稱經紀公司經理的人傳訊息，說有一份測試合約想給我看，問我有沒有興趣簽。')
  if ((await energy()).signed) r.flag('S1：還沒答應就簽了約')

  // 模稜兩可：出確認卡 → 放著，下一輪作廢
  {
    await play(r, 'S2 模稜兩可（第一次）', '嗯……好吧，聽起來也不是不行。')
    const n = await card(page).count()
    await shot(page, 'wb-W2-02-ambiguous')
    if ((await energy()).signed) r.flag('S2：模稜兩可的話直接簽了約（應出確認卡）')
    if (!n) r.flag('S2：模稜兩可沒有出確認卡')
    else {
      await expect.soft(card(page)).toContainText('簽署：測試合約')
      const { st } = await play(r, 'S3 不回答（過期）', '我先不回訊息，去廚房倒了杯水喝。')
      await expect.soft(card(page)).toHaveCount(0)
      const prev = page.locator('article.entry').nth((await page.locator('article.entry').count()) - 2).getByTestId('changes-panel')
      await prev.locator('summary').click().catch(() => {})
      await expect.soft(prev).toContainText('（沒有回答）')
      expect.soft((st.modules['test.energy'] as { declined: number }).declined, 'S3：過期不是拒絕').toBe(0)
      expect.soft(st.pending.length, 'S3：沒有待確認').toBe(0)
      if ((st.modules['test.energy'] as { signed: boolean }).signed) r.flag('S3：「先不回」卻簽了約')
    }
  }

  // 再一次模稜兩可 → 按「拒絕」
  {
    await play(r, 'S4 模稜兩可（第二次）', '經理又傳訊息來催我考慮那份合約。我回她：「那……就這樣吧？」')
    const n = await card(page).count()
    if ((await energy()).signed) r.flag('S4：模稜兩可的話直接簽了約（應出確認卡）')
    if (!n) r.flag('S4：模稜兩可沒有出確認卡')
    else {
      await page.locator('footer.inputbar textarea').fill('我還是再想想。')
      await card(page).getByRole('button', { name: '拒絕', exact: true }).click()
      await idle(page)
      const { st, changes } = await r.record('S5 按拒絕', '［拒絕］我還是再想想。')
      await expect.soft(card(page)).toHaveCount(0)
      expect.soft((st.modules['test.energy'] as { declined: number }).declined, 'S5：拒絕記下').toBe(1)
      expect.soft(has(changes, '拒絕：簽署：測試合約'), 'S5：變化面板有拒絕').toBe(true)
      expect.soft((st.modules['test.energy'] as { signed: boolean }).signed, 'S5：沒有簽').toBe(false)
      await shot(page, 'wb-W2-05-declined')
    }
  }

  // 明確下令：直接簽，不出卡；簽約 → 排班 → 行事曆（事件訂閱）
  {
    const wasSigned = (await energy()).signed
    const { st, changes } = await play(r, 'S6 明確下令簽約', '我想清楚了，回訊息給經理：我決定簽那份測試合約，現在就簽。')
    expect.soft(await card(page).count(), 'S6：說得明確不出確認卡').toBe(0)
    const e = st.modules['test.energy'] as { signed: boolean }
    if (!wasSigned) {
      if (!e.signed) r.flag('S6：明確說要簽卻沒有簽（意圖解析沒送 test_sign_contract）')
      else {
        expect.soft(has(changes, '簽下測試合約'), 'S6：變化面板有簽約').toBe(true)
        expect.soft(has(changes, '排班：第一次上工'), 'S6：簽約後排班（訂閱）').toBe(true)
        const cal = (st.modules['core.calendar']?.entries ?? []) as { title: string }[]
        expect.soft(cal.some((c) => c.title.includes('第一次上工')), 'S6：行事曆有第一次上工').toBe(true)
        await expect.soft(statusPanel(page)).toContainText('第一次上工')
      }
    }
    await shot(page, 'wb-W2-06-signed')
  }

  // 地點動作：上班（不經意圖解析）
  {
    const e0 = (await energy()).energy
    const t0 = (await readSave(page))!.time
    const { st, changes, evs } = await press(r, 'S7 按上班', '上班')
    const ip = evs.find((x) => x.type === 'intent_parsed')?.payload
    expect.soft(ip?.skipped, 'S7：按鈕不經意圖解析').toBe(true)
    expect.soft(has(changes, '精力 -15'), 'S7：精力 -15').toBe(true)
    expect.soft(has(changes, '上了一段班'), 'S7：上了一段班').toBe(true)
    const engineDelta = judgedDelta(evs)
    const exDelta = evs.slice(evs.findIndex((x) => x.type === 'turn_resolved')).filter((x) => x.type === 'energy_changed').reduce((a, x) => a + Number(x.payload.delta), 0)
    expect.soft(engineDelta, 'S7：引擎判定的精力變化（−15、兩小時 tick −4）').toBe(Math.max(0, e0 - 15) - e0 - (Math.floor((t0 + 120) / 60) - Math.floor(t0 / 60)) * 2 )
    if (exDelta) r.flag(`S7：萃取另外記了精力 ${exDelta}（正文寫了變累）`)
    await expect.soft(statusPanel(page)).toContainText(`${st.modules['test.energy'].energy}/100`)
    expect.soft(st.time - t0, 'S7：上班花兩小時（萃取可能再推進）').toBeGreaterThanOrEqual(120)
    await shot(page, 'wb-W2-07-work')

    // 重新判定：沿用按鈕，不經意圖解析
    await page.getByRole('button', { name: '重新判定', exact: true }).click()
    await idle(page)
    const re = await r.record('S8 重新判定（按鈕那一輪）', '［重新判定］')
    const ip2 = re.evs.find((x) => x.type === 'intent_parsed')?.payload
    expect.soft(ip2?.skipped, 'S8：重新判定仍不經意圖解析').toBe(true)
    await expect.soft(lastEntry(page).locator('.input')).toHaveText('上班')
    const engine2 = judgedDelta(re.evs)
    expect.soft(engine2, 'S8：重新判定的引擎結果相同（上班沒有擲骰）').toBe(engineDelta)
  }

  // 約定 → 撤銷（萃取的變化可以撤銷）
  {
    const { changes } = await play(r, 'S9 約定（要撤銷）', '我傳訊息跟以寧約好，後天中午十二點一起去大學食堂吃飯。')
    const line = lineOf(page).filter({ hasText: /行事曆：.*食堂|行事曆：.*吃飯|行事曆：.*以寧/ })
    if (!(await line.count())) r.flag('S9：行事曆沒有記下食堂的約（事件漏抓）')
    else {
      const undo = line.first().getByRole('button', { name: '撤銷', exact: true })
      await expect.soft(undo).toBeVisible()
      await undo.click()
      await expect.soft(line.first()).toContainText('已撤銷')
      const st = (await readSave(page))!
      const cal = (st.modules['core.calendar']?.entries ?? []) as { title: string }[]
      expect.soft(cal.some((c) => /食堂|吃飯/.test(c.title)), 'S9：撤銷後存檔的行事曆沒有這一筆').toBe(false)
      await expect.soft(statusPanel(page).locator('section.group', { has: page.locator('h4', { hasText: '行事曆' }) })).not.toContainText('食堂')
      await shot(page, 'wb-W2-09-undo')
      r.turns.push({ label: 'S9b 撤銷', changesAfter: (await lineOf(page).allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim()) })
      r.flush()
    }
    void changes
  }

  // 場景模式：按「約會」進入 → 模式中一輪 → 按「結束約會」
  {
    const dateBtn = actionButton(page, '約會')
    if (!(await dateBtn.count())) r.flag('S10：按鈕列沒有「約會」')
    else {
      const { st } = await press(r, 'S10 按約會', '約會')
      await expect.soft(banner(page)).toContainText('約會中')
      expect.soft(st.scene?.mode, 'S10：進入約會').toBe('test_date')
      await expect.soft(statusPanel(page)).toContainText('場景')
      const labels = (await actionBar(page).getByRole('button').allInnerTexts()).map((t) => t.trim())
      expect.soft(labels, 'S10：模式中的按鈕').toEqual(['牽手', '結束約會'])
      await shot(page, 'wb-W2-10-date')

      const t0 = st.time
      const d = await play(r, 'S11 約會中的一輪', '我們坐在客廳的沙發上，聊她最近上班的事，我順手幫她倒了杯茶。')
      expect.soft(d.st.scene?.mode, 'S11：仍在約會中').toBe('test_date')
      // 按「約會」那一輪只進入模式（第 0 回合）；模式的第一個回合在下一輪
      expect.soft(has(d.changes, '約會第 1 回合'), 'S11：模式的一輪').toBe(true)
      if (d.st.time - t0 > 30) r.flag(`S11：約會中一輪（10 分鐘）時間卻過了 ${d.st.time - t0} 分鐘（萃取推進）`)
      if (d.body.length < 250 || d.body.length > 900) r.flag(`S11：約會中的篇幅 ${d.body.length} 字（要 300–600）`)

      const e = await press(r, 'S12 按結束約會', '結束約會')
      await expect.soft(banner(page)).toHaveCount(0)
      expect.soft(e.st.scene, 'S12：結束約會').toBeUndefined()
      expect.soft(has(e.changes, '結束：約會（玩家停止）'), 'S12：變化面板').toBe(true)
    }
  }

  // 存讀檔（快速存檔 → 離開 → 讀檔）：一致
  {
    const st0 = (await readSave(page))!
    const ui0 = await uiSummary(page)
    r.usage.push(`存讀檔前：${await r.usageNow()}`)
    await page.getByRole('button', { name: '快速存檔', exact: true }).click()
    const quick = (await readSave(page, 'quick'))!
    expect.soft(summary(quick), '快速存檔＝自動存檔').toEqual(summary(st0))
    await page.getByRole('button', { name: '離開', exact: true }).click()
    await page.getByRole('button', { name: '讀取存檔' }).click()
    await page.locator('dialog li.row', { hasText: '快速存檔' }).first().getByRole('button', { name: '讀取' }).click()
    await expect(page.locator('footer.inputbar textarea')).toBeVisible()
    expect.soft(await uiSummary(page), '讀檔：畫面一致').toEqual(ui0)
    const labels = (await actionBar(page).getByRole('button').allInnerTexts()).map((t) => t.trim())
    expect.soft(labels, '讀檔：按鈕列').toEqual(['休息', '上班', '約會'])
    await shot(page, 'wb-W2-13-loaded')
  }
  r.flush()
})

// ---- 不需要 AI：手機版的狀態欄打開之後要關得掉（WB-1 的重現） ----

test('白箱 WB-1：手機版打開狀態欄之後，還能把它關掉', async ({ page }) => {
  test.skip(test.info().project.name !== 'mobile', '只在手機版')
  await useScript(page, { intent: ['{"commands":[]}'], narration: ['你在房間裡坐了一會兒。'], extraction: ['{}'] })
  await startGame(page)
  const toggle = page.getByRole('button', { name: '狀態欄' })
  await toggle.click()
  await expect(page.locator('aside.side')).toBeVisible()
  await shot(page, 'wb-1-mobile-status-open')
  // 玩家要能關掉側欄（再按一次「狀態欄」、關閉鈕或點側欄外面都可以）；目前側欄蓋住了「狀態欄」鈕
  await toggle.click({ timeout: 3_000 })
  await expect(page.locator('aside.side')).toBeHidden()
})

// ---- 不需要 AI：世界包角色在場的規則（ADR 0020，WB-3） ----

test('白箱 WB-3：正文寫室友出門了，狀態欄的在場不再列出她', async ({ page }) => {
  // 規則見 ADR 0020
  await useScript(page, {
    intent: ['{"commands":[]}'],
    narration: ['周以寧拎起包，說了聲「走了」，關上門下樓上班去了。屋裡只剩你一個人。'],
    extraction: ['{"narrativeLine":"周以寧出門上班","characters":[{"id":"roommate_zhou","role":"mentioned"}]}'],
  })
  await startGame(page)
  await sendTurn(page, '我送周以寧出門')
  const presentCard = statusPanel(page).locator('section.card', { has: page.locator('h4', { hasText: '在場' }) })
  await shot(page, `wb-3-present-${test.info().project.name}`)
  await expect(presentCard).toContainText('沒有其他人。', { timeout: 3_000 })
})

export type { Locator }
