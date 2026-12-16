// M2 里程碑探針（lic-probe）：用假的 AI 跑 50 輪的代表性劇本，追蹤記憶系統在執行時的實際行為：
// 每輪的檢索候選與分數、載入／已涵蓋／預算沒載入、打包後記憶段的長度與內容、意圖解析的回想線索與最近正文、
// 章節摘要何時觸發與送出的 prompt、人物事實的新增／取代／整理、世界知識片段被觸發與 audience 過濾、token 粗估的成長曲線。
//
// 探針不下判斷，只記錄；少數 expect 只擋「探針自己壞掉」。紀錄寫到環境變數 PROBE_OUT（預設是系統暫存目錄的 lic-m2-probe-trace.md，不入版控），
// 另外寫一份同名的 .json（逐輪的數字，給報告用）。
//   PROBE_OUT=/tmp/x.md npx vitest run tests/probe/m2.test.ts
// 發現與對照寫在 dev/reviews/2026-12-16-M2-probe.md。

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import type { ChatRequest } from '../../src/ai/types'
import { chaptersOf } from '../../src/modules/core'
import { estimateTokens } from '../../src/prompts/packer'
import { collectMemory, recallMemory } from '../../src/pipeline/memory'
import { chapterDue } from '../../src/modules/core'
import { mergeDue } from '../../src/pipeline/maintain'
import { moduleCtx, type Session } from '../../src/pipeline/session'
import { regenerateTurn, runTurn, type TurnResult } from '../../src/pipeline/turn'
import { allEvents } from '../../src/pipeline/timeline'
import { saveAndLoad, testSession } from '../helpers'

const OUT = process.env.PROBE_OUT ?? join(tmpdir(), 'lic-m2-probe-trace.md')
const JSON_OUT = OUT.replace(/\.md$/, '') + '.json'
const w = (t = '') => appendFileSync(OUT, t + '\n')
const j = (v: unknown) => JSON.stringify(v)
const section = (t: string) => w(`\n## ${t}\n`)
/* eslint-disable @typescript-eslint/no-explicit-any */
const any = (x: unknown) => x as any

const ZHOU = 'roommate_zhou'
const KEN = 'bartender_ken'
const tok = (t: string) => estimateTokens(t)

beforeAll(() => {
  mkdirSync(dirname(OUT), { recursive: true })
  writeFileSync(OUT, `# M2 探針原始紀錄\n\n（由 engine/tests/probe/m2.test.ts 產生）\n`)
  writeFileSync(JSON_OUT, '{}')
})

const summary: Record<string, unknown> = {}
const flush = () => writeFileSync(JSON_OUT, JSON.stringify(summary, null, 1))

// ------------------------------------------------------------------ 工具

/** 一個 prompt 的 user 依【標題】切成段 */
function sectionsOf(user: string): { title: string; text: string }[] {
  const parts = user.split(/(?=^【[^】\n]+】$)/m).filter((p) => p.trim())
  return parts.map((p) => {
    const m = /^【([^】\n]+)】\n?([\s\S]*)$/.exec(p)
    return m ? { title: m[1]!, text: m[2]!.trim() } : { title: '(無標題)', text: p.trim() }
  })
}

/** 句子：依。！？；換行切，去掉清單符號與空白，8 字以上 */
function sentences(text: string): string[] {
  return text
    .split(/[。！？；\n]/)
    .map((x) => x.replace(/^[\s\-]+/, '').replace(/\s+/g, '').trim())
    .filter((x) => [...x].length >= 8)
}

/** 同一句出現在兩段以上（不同標題）的重複 */
function duplicates(user: string): { sentence: string; in: string[] }[] {
  const secs = sectionsOf(user)
  const seen = new Map<string, Set<string>>()
  for (const s of secs) for (const t of new Set(sentences(s.text))) (seen.get(t) ?? seen.set(t, new Set()).get(t)!).add(s.title)
  return [...seen].filter(([, v]) => v.size >= 2).map(([sentence, v]) => ({ sentence, in: [...v] }))
}

const pad = (n: number, w = 2) => String(n).padStart(w, ' ')

interface Plan {
  input: string
  recall?: string[]
  /** 正文額外的一句話（放進正文，影響掃描文字與世界書觸發） */
  line?: string
  /** 萃取 */
  note?: { who: string; text: string; importance?: number; replaces?: string }[] | ((s: Session) => { who: string; text: string; importance?: number; replaces?: string }[])
  present?: string[]
  mentioned?: string[]
  location?: string
  minutes?: number
  importance?: number
  narrativeLine?: string
  facts?: string[]
}

const FILLER = [
  '樓道裡的聲控燈壞了一半，腳步聲一響，另一半才慢吞吞亮起來。',
  '窗外的電動車一輛接一輛地過去，鈴聲和外賣小哥的催促混在一起。',
  '桌上的塑膠袋裡還剩半份涼掉的炒粉，油已經凝成一層薄薄的白。',
  '你把外套掛在椅背上，指尖碰到口袋裡那張被折過很多次的收據。',
  '對面的人用筷子敲了敲碗沿，像是在給沒說出口的話打拍子。',
  '空調外機轟隆隆地響，把原本就不高的說話聲壓得更低了。',
  '天色從灰白一點點沉成青藍，樓下的小吃攤開始支起摺疊桌。',
  '手機在桌面震了一下，螢幕亮了又暗，沒有人伸手去看。',
  '地板上有一圈被行李箱輪子磨出的淺痕，一路延伸到牆角。',
  '空氣裡有洗衣粉和隔夜茶混在一起的味道，不算難聞，只是很生活。',
]
/** 約 1500 字的假正文：每輪不同（n 帶進句子），可加一句指定的話 */
function bodyFor(n: number, p: Plan): string {
  const out: string[] = [`第 ${n} 輪。${p.input}。`]
  if (p.line) out.push(p.line)
  for (let i = 0; i < 28; i++) out.push(FILLER[(n * 3 + i * 7) % FILLER.length]!)
  return out.join('')
}

const TURNS = 110
const nameOf = (id: string) => (id === ZHOU ? '周以寧' : id === KEN ? '阿Ken' : id)

interface TurnRow {
  turn: number
  input: string
  location: string
  recall: string[]
  intentUserTok: number
  intentRecentN: number
  narrSysTok: number
  narrUserTok: number
  narrTotalTok: number
  protectedTok: number
  memN: number
  memTok: number
  memKinds: Record<string, number>
  recentN: number
  coveredN: number
  budgetN: number
  filteredN: number
  candidateN: number
  extUserTok: number
  dupSentences: number
  chapters: number
  zhouActive: number
  kenActive: number
  stateFacts: number
  events: number
  maintain: string[]
  /** 和上一輪正文 prompt（system + user）的共同前綴：token 粗估與百分比（提示快取能吃到多少） */
  lcpTok: number
  lcpPct: number
  /** 裝填器自己算的總量（pack.totalTokens）；和整個 prompt 的粗估差在標題與分隔線 */
  packTotal: number
}

// ------------------------------------------------------------------ 主劇本

function buildStory(): Record<number, Plan> {
  const P: Record<number, Plan> = {}
  const zf = (s: Session, text: string) => (any(s.state.npcs[ZHOU])?.facts ?? []).find((f: any) => f.text === text && !f.supersededBy)?.id as string | undefined
  P[1] = { input: '和周以寧聊房租的事', recall: ['房租'], note: [{ who: ZHOU, text: '欠房東三個月房租，一共九千', importance: 4 }], importance: 4, narrativeLine: '周以寧說房東在催租，三個月欠了九千。', facts: ['房租欠了九千'] }
  P[2] = { input: '幫周以寧收拾房間', line: '她遞給你一本舊筆記本，說裡面記著房東的電話。', note: [{ who: ZHOU, text: '喜歡半夜敷面膜追劇', importance: 1 }], importance: 2, narrativeLine: '你幫周以寧收拾房間，翻到她的舊筆記本。' }
  P[3] = { input: '問周以寧阿Ken是誰', recall: ['阿Ken'], mentioned: [KEN], note: [{ who: ZHOU, text: '曾在阿Ken的酒吧打過工', importance: 3 }], importance: 3, narrativeLine: '周以寧說阿Ken是四季中心大堂酒吧的調酒師。' }
  P[4] = { input: '出門去四季國際中心找阿Ken', location: 'fsic_1f', minutes: 360, narrativeLine: '你搭地鐵去了四季國際中心 1F 大堂。', present: [KEN] }
  P[5] = { input: '和阿Ken聊聊這裡的酒吧', present: [KEN], note: [{ who: KEN, text: '週末夜班，調酒師', importance: 2 }], narrativeLine: '阿Ken在吧台邊擦杯子，聊起週末的客人。' }
  P[6] = { input: '請阿Ken幫忙留個位子', recall: ['留位子'], present: [KEN], note: [{ who: KEN, text: '答應週六晚上替主角留吧台的位子', importance: 4 }], importance: 4, narrativeLine: '阿Ken答應週六替你留位子。', facts: ['和阿Ken約定週六留位子'] }
  P[7] = { input: '在大堂四處看看', present: [KEN], narrativeLine: '你在大堂逛了一圈。' }
  P[8] = { input: '問阿Ken吧台的價格', present: [KEN], note: [{ who: KEN, text: '一杯基酒調的酒要八十八', importance: 2 }], narrativeLine: '阿Ken說了價目。' }
  P[9] = { input: '想起周以寧上次那筆房租', recall: ['房租', '房東'], mentioned: [ZHOU], narrativeLine: '你想著周以寧的房租。' }
  P[10] = { input: '向阿Ken打聽塞壬生命美學中心', recall: ['塞壬'], present: [KEN], note: [{ who: KEN, text: '似乎知道塞壬的事，沒有多說', importance: 3 }], importance: 4, narrativeLine: '阿Ken對塞壬的話題含糊其辭。' }
  P[11] = { input: '找地方給手機充電', line: '你在吧台邊找插座給手機充電。', present: [KEN], narrativeLine: '你借了吧台的插座給手機充電。' }
  P[12] = { input: '搭朋友的車回去，他說要開車送你', line: '阿Ken的朋友說可以開車送你一段。', present: [KEN], narrativeLine: '有人提議開車送你。' }
  P[13] = { input: '回老小區合租房', location: 'old_compound', minutes: 120, narrativeLine: '你回到合租房。' }
  P[14] = { input: '告訴周以寧房租湊齊了', recall: ['房租'], present: [ZHOU], note: (s) => [{ who: ZHOU, text: '房租已經還清，房東不再催', importance: 4, replaces: zf(s, '欠房東三個月房租，一共九千') }], importance: 4, narrativeLine: '周以寧說房租終於還清了。', facts: ['房租還清'] }
  P[15] = { input: '陪周以寧吃宵夜', present: [ZHOU], note: [{ who: ZHOU, text: '怕蟑螂', importance: 1 }], narrativeLine: '你陪周以寧吃宵夜。' }
  // 16–24：周以寧的筆記累積到超過 12 條，觸發整理
  const zhouNotes = [
    ['喜歡吃辣', 2], ['老家在外省的小縣城', 3], ['打算下個月換工作', 4], ['每週三固定去健身房', 2], ['討厭房東的兒子', 3],
    ['存了一筆旅遊基金', 2], ['手機殼是粉色的', 1], ['想養一隻貓', 2], ['面試了兩家公司', 3], ['答應借主角一件正式的外套', 4],
    ['對花生過敏', 3], ['週末常去圖書館', 1], ['半夜會失眠', 2], ['想搬去濱江金融區', 3],
    ['有個在外地的姐姐', 2], ['不喝咖啡', 1], ['最近在存錢買筆電', 2], ['害怕搭夜班公車', 2],
  ] as const
  for (let n = 16; n <= 24; n++) {
    const a = zhouNotes[(n - 16) * 2]!
    const b = zhouNotes[(n - 16) * 2 + 1]
    P[n] = { input: `和周以寧閒聊（${n}）`, present: [ZHOU], note: [{ who: ZHOU, text: a[0], importance: a[1] }, ...(b ? [{ who: ZHOU, text: b[0], importance: b[1] }] : [])], narrativeLine: `和周以寧閒聊第 ${n} 輪。` }
  }
  P[25] = { input: '問周以寧上週的飯局', recall: ['飯局'], present: [ZHOU], narrativeLine: '你問起飯局，周以寧說沒有這回事。' }
  for (let n = 26; n <= 30; n++) P[n] = { input: `在合租房過日子（${n}）`, present: [ZHOU], narrativeLine: `日常第 ${n} 輪。`, minutes: n === 28 ? 1500 : 60 }
  P[31] = { input: '想問周以寧當初為什麼會欠房租', recall: ['欠房租', '房東'], present: [ZHOU], narrativeLine: '你問起欠房租的原因。' }
  P[32] = { input: '出門去四季國際中心', location: 'fsic_1f', minutes: 240, narrativeLine: '你再次去了大堂。', present: [KEN] }
  P[33] = { input: '去吧台找阿Ken', present: [KEN], narrativeLine: '你找阿Ken。' }
  P[34] = { input: '和阿Ken喝一杯', present: [KEN], note: [{ who: KEN, text: '被主角請了一杯', importance: 1 }], narrativeLine: '你請阿Ken喝一杯。' }
  P[35] = { input: '問阿Ken還記不記得答應留位子的事', recall: ['留位子', '答應'], present: [KEN], narrativeLine: '阿Ken記得。' }
  P[36] = { input: '想想周以寧最近的狀況', recall: ['周以寧', '換工作'], mentioned: [ZHOU], narrativeLine: '你想起周以寧要換工作。' }
  for (let n = 37; n <= 39; n++) P[n] = { input: `在大堂消磨時間（${n}）`, present: [KEN], narrativeLine: `日常第 ${n} 輪。` }
  P[40] = { input: '想起之前欠的租金要不要再還', recall: ['租金'], narrativeLine: '你想起租金的事（同義詞：租金 / 房租）。' }
  for (let n = 41; n <= 44; n++) P[n] = { input: `在大堂消磨時間（${n}）`, present: [KEN], narrativeLine: `日常第 ${n} 輪。` }
  P[45] = { input: '問阿Ken週六的位子', recall: ['位子'], present: [KEN], narrativeLine: '週六的位子。' }
  for (let n = 46; n <= 50; n++) P[n] = { input: `回家休息（${n}）`, location: n === 46 ? 'old_compound' : undefined, present: n >= 46 ? [ZHOU] : [KEN], narrativeLine: `日常第 ${n} 輪。` }
  // 51–110：每 10 輪換一次地點（合租房 ↔ 大堂）；80 起問早期的事，看「最近正文」把預算吃滿之後，舊事怎麼被想起
  for (let n = 51; n <= TURNS; n++) {
    const block = Math.floor((n - 1) / 10) % 2 === 0 ? 'old_compound' : 'fsic_1f'
    const first = (n - 1) % 10 === 0
    P[n] = { input: `日常（${n}）`, present: [block === 'old_compound' ? ZHOU : KEN], ...(first ? { location: block, minutes: 240 } : {}), narrativeLine: `日常第 ${n} 輪。` }
  }
  P[80] = { input: '問周以寧當初房租是怎麼還清的', recall: ['房租', '還清'], present: [ZHOU], narrativeLine: '你問起還房租的事。' }
  P[85] = { input: '問阿Ken之前答應留位子的事', recall: ['留位子'], present: [KEN], narrativeLine: '你問起留位子。' }
  P[90] = { input: '再向阿Ken打聽塞壬', recall: ['塞壬'], present: [KEN], narrativeLine: '你再問塞壬。' }
  P[95] = { input: '想起之前欠的租金', recall: ['租金'], present: [ZHOU], narrativeLine: '租金同義詞。' }
  P[100] = { input: '請周以寧吃花生，問她能不能吃', recall: ['過敏'], present: [ZHOU], narrativeLine: '你問周以寧能不能吃花生。' }
  P[105] = { input: '想起第一次來這座大樓的那天', recall: [], present: [KEN], narrativeLine: '懷舊。' }
  return P
}

/** 章節摘要與人物整理的假回應：照 prompt 裡的資料組出 */
function summarizer(log: { chapter: ChatRequest[]; merge: ChatRequest[] }) {
  return (req: ChatRequest): string => {
    if (req.user.includes('要壓縮的回合紀要')) {
      log.chapter.push(req)
      const recs = [...req.user.matchAll(/^第 (\d+) 輪〔.*$/gm)].map((m) => m[0])
      const first = recs[0] ?? ''
      const last = recs.at(-1) ?? ''
      return j({ text: `這一章共 ${recs.length} 筆紀要。開頭：${first.slice(0, 60)}。結尾：${last.slice(0, 60)}。`.padEnd(300, '＊'), keyFacts: ['房租欠了九千', '週六留位子', '塞壬的事沒有說明'] })
    }
    log.merge.push(req)
    const lines = [...req.user.matchAll(/^\[(f[\d_]+)\] (.+?)（重要度 (\d)/gm)]
    const picked = lines.filter((m) => Number(m[3]) >= 3).slice(0, 5)
    return j({ facts: picked.map((m) => ({ text: m[2], importance: Number(m[3]) })) })
  }
}

describe('M2 探針', () => {
  const log = { chapter: [] as ChatRequest[], merge: [] as ChatRequest[] }
  const rows: TurnRow[] = []
  const results: TurnResult[] = []
  const story = buildStory()
  let S: Session

  function setup() {
    let s!: Session
    const { session, fake } = testSession(
      any({
        intent: () => {
          const p = story[s.state.turn]
          return j({ commands: [], summary: p?.input ?? '', ...(p?.recall ? { recall: p.recall } : {}) })
        },
        narration: () => bodyFor(s.state.turn, story[s.state.turn] ?? { input: '' }),
        extraction: () => {
          const p = story[s.state.turn] ?? { input: '' }
          const note = typeof p.note === 'function' ? p.note(s) : (p.note ?? [])
          const chars = [...(p.present ?? []).map((id) => ({ id, name: nameOf(id), role: 'present' })), ...(p.mentioned ?? []).map((id) => ({ id, name: nameOf(id), role: 'mentioned' }))]
          return j({
            narrativeLine: p.narrativeLine ?? `第${s.state.turn}輪`,
            ...(p.importance ? { importance: p.importance } : {}),
            characters: chars,
            npcNotes: note.map((x) => ({ id: x.who, note: x.text, ...(x.importance ? { importance: x.importance } : {}), ...(x.replaces ? { replaces: x.replaces } : {}) })),
            ...(p.facts ? { facts: p.facts } : {}),
            scene: { ...(p.location ? { location: p.location } : {}), minutes: p.minutes ?? 40 },
          })
        },
        summarization: summarizer(log),
      }),
    )
    s = session
    return { s, fake }
  }

  it('主劇本：110 輪，逐輪追蹤', async () => {
    section('A 主劇本（110 輪）')
    const { s, fake } = setup()
    S = s
    w('開局：老小區合租房（周以寧常駐），第 1 天 09:00；每輪正文約 1500 字；contextBudget=' + s.ai.config.contextBudget)
    w('')
    w('| 輪 | 地點 | 回想線索 | 記憶段（載入） | 涵蓋 | 預算沒載入 | 候選 | recent | 正文 prompt tok（保護／記憶／總） | 意圖 tok（最近正文輪數） | 萃取 tok | 重複句 | 與上輪共同前綴（tok／%） | 整理 |')
    w('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|')
    const detail = new Set([91, 92, 1, 3, 4, 6, 9, 10, 11, 14, 15, 16, 20, 24, 25, 31, 35, 36, 40, 45, 50, 60, 65, 70, 75, 80, 85, 90, 95, 100, 105, 110])
    const details: string[] = []
    let prevPrompt = ''
    for (let n = 1; n <= TURNS; n++) {
      const p = story[n]!
      const callsBefore = fake.calls.length
      const r = await runTurn(s, p.input)
      results.push(r)
      const nar = r.prompts.narration
      const trace = nar.recall!
      const kinds: Record<string, number> = {}
      const memIds = nar.pack.memory.map((u) => u.id)
      for (const u of nar.pack.memory) kinds[u.kind ?? '?'] = (kinds[u.kind ?? '?'] ?? 0) + 1
      const memTok = nar.pack.memory.reduce((a, u) => a + tok(u.text), 0)
      const intentRecent = (r.prompts.intent!.user.match(/^> /gm) ?? []).length
      const dup = duplicates(nar.user)
      const maintain = [
        ...(r.memoryPrompts ?? []).map((m) => (m.user.includes('要壓縮的回合紀要') ? `章節摘要(${(m.user.match(/^第 \d+ 輪〔/gm) ?? []).length} 筆紀要)` : '整理人物筆記')),
        ...r.warnings.filter((x) => /章節|整理/.test(x)),
      ]
      const curPrompt = nar.system + '\n' + nar.user
      let lcp = 0
      for (const m = Math.min(prevPrompt.length, curPrompt.length); lcp < m && prevPrompt[lcp] === curPrompt[lcp]; ) lcp++
      prevPrompt = curPrompt
      const row: TurnRow = {
        packTotal: nar.pack.totalTokens,
        lcpTok: tok(curPrompt.slice(0, lcp)),
        lcpPct: Math.round((lcp / curPrompt.length) * 100),
        turn: n,
        input: p.input,
        location: s.state.locationId,
        recall: p.recall ?? [],
        intentUserTok: tok(r.prompts.intent!.user),
        intentRecentN: intentRecent,
        narrSysTok: tok(nar.system),
        narrUserTok: tok(nar.user),
        narrTotalTok: tok(nar.system) + tok(nar.user),
        protectedTok: nar.pack.protectedTokens,
        memN: nar.pack.memory.length,
        memTok,
        memKinds: kinds,
        recentN: nar.pack.recent.length,
        coveredN: trace.items.filter((x) => x.status === 'covered').length,
        budgetN: trace.items.filter((x) => x.status === 'budget').length,
        filteredN: trace.items.filter((x) => x.status === 'filtered').length,
        candidateN: trace.items.length,
        extUserTok: tok(r.prompts.extraction!.user),
        dupSentences: dup.length,
        chapters: chaptersOf(s.state).length,
        zhouActive: (any(s.state.npcs[ZHOU])?.facts ?? []).filter((f: any) => !f.supersededBy).length,
        kenActive: (any(s.state.npcs[KEN])?.facts ?? []).filter((f: any) => !f.supersededBy).length,
        stateFacts: s.state.facts.length,
        events: s.state.events.length,
        maintain,
      }
      rows.push(row)
      w(`| ${n} | ${s.state.locationId} | ${j(row.recall)} | ${row.memN}（${Object.entries(kinds).map(([k, v]) => `${k}${v}`).join(' ')}） | ${row.coveredN} | ${row.budgetN} | ${row.candidateN} | ${row.recentN} | ${row.protectedTok}／${row.memTok}／${row.narrTotalTok} | ${row.intentUserTok}（${intentRecent}） | ${row.extUserTok} | ${row.dupSentences} | ${row.lcpTok}／${row.lcpPct}% | ${maintain.join('；') || '—'} |`)
      void callsBefore
      if (detail.has(n)) {
        const L: string[] = []
        L.push(`\n### 第 ${n} 輪明細：「${p.input}」（地點 ${s.state.locationId}，時間 ${s.state.time}）`)
        const ev = allEvents(s).filter((e) => e.turn === n && !['narration_written'].includes(e.type)).map((e) => `${e.type}${e.type === 'intent_parsed' ? j({ recall: e.payload.recall }) : ''}`)
        L.push(`事件順序：${ev.join(' → ')}`)
        L.push(`檢索查詢：${j(trace.query)}`)
        L.push('候選（依排序；score＝總分，parts＝相關度/重要度/新近度/人物地點）：')
        for (const it of trace.items.slice(0, 18)) L.push(`  - [${it.status}${it.pinned ? '/釘選' : ''}] ${it.id} (${it.kind}) ${it.score.toFixed(3)} (${it.parts.relevance.toFixed(2)}/${it.parts.importance.toFixed(2)}/${it.parts.recency.toFixed(2)}/${it.parts.entity.toFixed(2)}) 「${it.preview}」 理由：${it.reasons.join('、') || '—'}${it.by ? ` by ${it.by}` : ''}`)
        const watch = ['rec:rec1', 'rec:rec2', 'rec:rec6', 'rec:rec10', 'rec:rec14', 'ch:ch1', 'ch:ch2', 'ent:roommate_zhou', 'ent:bartender_ken']
        L.push(`關注的段（名次／狀態／分數）：${watch.map((id) => { const i = trace.items.findIndex((x) => x.id === id); return i < 0 ? `${id}=無` : `${id}=#${i + 1}/${trace.items[i]!.status}/${trace.items[i]!.score.toFixed(2)}` }).join('；')}`)
        if (trace.items.length > 18) L.push(`  …共 ${trace.items.length} 個候選，其餘 ${trace.items.length - 18} 個略`)
        L.push(`載入的記憶段 id：${memIds.join(' ')}；涵蓋掉的：${trace.items.filter((x) => x.status === 'covered').length} 個`)
        const sec = sectionsOf(nar.user)
        L.push(`正文 user 的段落：${j(sec.map((x) => [x.title, tok(x.text)]))}`)
        const memSec = sec.find((x) => x.title === '相關記憶與知識')
        L.push(`「相關記憶與知識」全文（${memSec ? tok(memSec.text) : 0} tok）：\n${memSec ? memSec.text.split('\n').map((x) => '    ' + x).join('\n') : '    （沒有）'}`)
        const stateSecs = sec.filter((x) => ['已知事實', '在場人物', '判定摘要（引擎已決定，正文必須一致）'].includes(x.title))
        for (const x of stateSecs) L.push(`【${x.title}】\n${x.text.split('\n').map((y) => '    ' + y).join('\n')}`)
        for (const term of ['留位子', '房租', '塞壬']) {
          const where = sec.map((x) => [x.title, (x.text.match(new RegExp(term, 'g')) ?? []).length] as const).filter(([, c]) => c > 0)
          if (where.length) L.push(`「${term}」出現在：${where.map(([t, c]) => `${t}×${c}`).join('、')}`)
        }
        L.push(`重複的句子（跨段）：${j(dup.slice(0, 6))}`)
        L.push(`意圖 prompt 的段落：${j(sectionsOf(r.prompts.intent!.user).map((x) => [x.title, tok(x.text)]))}`)
        L.push(`萃取 prompt 的段落：${j(sectionsOf(r.prompts.extraction!.user).map((x) => [x.title, tok(x.text)]))}`)
        L.push(`紀要：${j({ text: r.record.text, importance: r.record.importance, facts: r.record.facts, characters: r.record.characters.map((c) => `${c.name}/${c.role}`) })}`)
        L.push(`本輪變化：${j(r.changes.map((c) => c.text))}`)
        L.push(`警告：${j(r.warnings)}`)
        details.push(L.join('\n'))
      }
    }
    w('')
    for (const d of details) w(d)

    summary.rows = rows
    flush()
    expect(s.state.turn).toBe(TURNS)
  })

  it('A2 章節摘要：何時觸發、送出的 prompt、結果、之後的涵蓋', () => {
    section('A2 章節摘要')
    const s = S
    const chapters = chaptersOf(s.state)
    w(`章節：${chapters.map((c) => `${c.id}（第 ${c.fromTurn}–${c.toTurn} 輪，${c.keyFacts.length} 條事實，${[...c.text].length} 字）`).join('；')}`)
    w(`觸發的輪次：${rows.filter((r, i) => i > 0 && r.chapters > rows[i - 1]!.chapters).map((r) => r.turn).join('、')}`)
    w(`到期判斷（目前）：${j(chapterDue(s.state) ? { from: chapterDue(s.state)!.fromTurn, to: chapterDue(s.state)!.toTurn } : null)}；人物整理到期：${j(mergeDue(s.state).map((x) => [x.npcId, x.facts.length]))}`)
    w('')
    w('### 第一章的 prompt（system 與 user 全文）')
    w('```\n' + log.chapter[0]!.system + '\n---\n' + log.chapter[0]!.user.slice(0, 2600) + (log.chapter[0]!.user.length > 2600 ? '\n…（略）' : '') + '\n```')
    w('')
    w('### 第二章的 prompt 的「上一章」與「要寫的」兩段')
    const u2 = sectionsOf(log.chapter[1]!.user)
    for (const x of u2.filter((x) => x.title !== '要壓縮的回合紀要')) w(`【${x.title}】\n${x.text}\n`)
    w(`第二章的紀要區段：${tok(u2.find((x) => x.title === '要壓縮的回合紀要')!.text)} tok；system ${tok(log.chapter[1]!.system)} tok；user ${tok(log.chapter[1]!.user)} tok`)
    // 章節摘要的 prompt 有沒有帶狀態、記憶、最近正文
    const titles = sectionsOf(log.chapter[0]!.user).map((x) => x.title)
    w(`章節 prompt 的段落：${j(titles)}`)
    summary.chapterPromptSections = titles
    w('')
    w('### 章節出現前後，被涵蓋的紀要（第 16 輪檢索紀錄裡 rec:* 的狀態）')
    const r16 = results[15]!.prompts.narration.recall!.items.filter((x) => x.kind === 'record' || x.kind === 'chapter')
    for (const it of r16.slice(0, 20)) w(`  - [${it.status}] ${it.id} ${it.score.toFixed(3)} ${it.reasons.join('、')}`)
    flush()
  })

  it('A3 人物事實：新增、取代、整理', () => {
    section('A3 人物事實')
    const s = S
    const ev = allEvents(s).filter((e) => ['npc_noted', 'npc_facts_merged', 'npc_note_removed'].includes(e.type))
    w('事件（npc_noted / npc_facts_merged）：')
    for (const e of ev) w(`  - 輪 ${e.turn} seq ${e.seq} ${e.type} ${j({ ...e.payload, merged: Array.isArray(e.payload.merged) ? `${(e.payload.merged as unknown[]).length} 條` : undefined })}`)
    w('')
    for (const id of [ZHOU, KEN]) {
      const n = any(s.state.npcs[id])
      w(`${nameOf(id)} 的事實（全部 ${n.facts.length} 條，有效 ${n.facts.filter((f: any) => !f.supersededBy).length} 條）：`)
      for (const f of n.facts) w(`  - ${f.id} 輪${f.turn} 重要度${f.importance}${f.supersededBy ? ` →被 ${f.supersededBy} 取代` : ''}${f.mergedFrom ? `（整理自 ${f.mergedFrom.length} 條）` : ''}：${f.text}`)
    }
    w('')
    w(`整理的 prompt（第 1 次）：\n\`\`\`\n${log.merge[0]?.user ?? '（沒有整理）'}\n\`\`\``)
    w(`整理被送出 ${log.merge.length} 次；章節 ${log.chapter.length} 次`)
    w('')
    w(`人物檔案（周以寧，萃取版有 id）：\n${moduleCtx(s).query<string>('core.people.profile', ZHOU, { ids: true })}`)
    w(`人物檔案（周以寧，正文版）：\n${moduleCtx(s).query<string>('core.people.profile', ZHOU, {})}`)
    summary.mergeCalls = log.merge.length
    summary.chapterCalls = log.chapter.length
    flush()
  })

  it('A4 成長曲線與重複', () => {
    section('A4 token 粗估隨輪數的成長')
    w('| 輪 | 正文 system | 正文 user | 正文總計 | 保護類 | 記憶段 tok | recent 輪數 | 意圖 user | 萃取 user | 事件數 |')
    w('|---|---|---|---|---|---|---|---|---|---|')
    for (const r of rows.filter((x) => [1, 2, 3, 5, 10, 15, 16, 20, 25, 30, 31, 35, 40, 45, 50, 60, 65, 70, 80, 90, 100, 110].includes(x.turn))) w(`| ${r.turn} | ${r.narrSysTok} | ${r.narrUserTok} | ${r.narrTotalTok} | ${r.protectedTok} | ${r.memTok} | ${r.recentN} | ${r.intentUserTok} | ${r.extUserTok} | ${r.events} |`)
    // 重複統計
    w('')
    const dupAll = new Map<string, number>()
    for (const r of results) for (const d of duplicates(r.prompts.narration.user)) dupAll.set(d.in.join(' + '), (dupAll.get(d.in.join(' + ')) ?? 0) + 1)
    w(`正文 prompt 的跨段重複句（110 輪累計，依段落配對）：${j([...dupAll])}`)
    const exampleDup = results.flatMap((r) => duplicates(r.prompts.narration.user).map((d) => ({ turn: r.turn, ...d }))).slice(0, 12)
    w(`範例：${j(exampleDup)}`)
    // 意圖解析的 prompt 有沒有帶到記憶
    const intentTitles = new Set(results.flatMap((r) => sectionsOf(r.prompts.intent!.user).map((x) => x.title)))
    w(`意圖 prompt 出現過的段落標題：${j([...intentTitles])}`)
    const extTitles = new Set(results.flatMap((r) => sectionsOf(r.prompts.extraction!.user).map((x) => x.title)))
    w(`萃取 prompt 出現過的段落標題：${j([...extTitles])}`)
    const bad = ['未成年', '幼態', '兒童', '蘿莉', '未滿', '上海']
    const scanOf = (label: string, t: string) => bad.filter((b) => t.includes(b)).map((b) => `${label}:${b}`)
    w(`反面年齡字眼與真實地名掃描（章節 ${log.chapter.length} 個、整理 ${log.merge.length} 個 prompt，加上意圖／萃取的系統段；世界書條目內容除外）：${j([...log.chapter, ...log.merge].flatMap((r, i) => scanOf(`summ#${i}`, r.system + r.user)))}`)
    const lcpAvg = (a: number, b: number) => Math.round(rows.filter((r) => r.turn >= a && r.turn <= b).reduce((x, r) => x + r.lcpPct, 0) / (b - a + 1))
    w(`正文 prompt 與上一輪的共同前綴平均：第 2–20 輪 ${lcpAvg(2, 20)}%、第 21–60 輪 ${lcpAvg(21, 60)}%、第 61–110 輪 ${lcpAvg(61, 110)}%`)
    w(`裝填器的總量（pack.totalTokens）最大 ${Math.max(...rows.map((r) => r.packTotal))}，整個 prompt 粗估最大 ${Math.max(...rows.map((r) => r.narrTotalTok))}（預算 ${S.ai.config.contextBudget}）；整個 prompt 超過預算的輪次：${j(rows.filter((r) => r.narrTotalTok > S.ai.config.contextBudget).map((r) => [r.turn, r.narrTotalTok, r.packTotal]))}`)
    summary.lcp = { a: lcpAvg(2, 20), b: lcpAvg(21, 60), c: lcpAvg(61, 110) }
    summary.dupAll = [...dupAll]
    flush()
  })

  it('A5 世界知識：被觸發的條目與片段、audience、各任務', () => {
    section('A5 世界知識片段')
    w('| 輪 | 輸入 | 記憶段裡的知識片段（id：長度） | 觸發的理由 |')
    w('|---|---|---|---|')
    for (const r of results) {
      const kn = r.prompts.narration.pack.memory.filter((u) => u.kind === 'knowledge')
      const items = r.prompts.narration.recall!.items.filter((x) => x.kind === 'knowledge')
      if (!items.length) continue
      w(`| ${r.turn} | ${rows[r.turn - 1]!.input} | ${items.map((x) => `${x.id}[${x.status}]：${tok(kn.find((u) => u.id === x.id)?.text ?? '')}tok`).join('、')} | ${[...new Set(items.flatMap((x) => x.reasons))].join('；')} |`)
    }
    // 各任務
    w('')
    w('各任務直接檢索「向阿Ken打聽塞壬生命美學中心，順便問小紅書的筆記」：')
    for (const task of ['intent', 'narration', 'extraction'] as const) {
      const r = recallMemory(S, task, { text: '向阿Ken打聽塞壬生命美學中心，順便問小紅書的筆記', focus: ['塞壬'] })
      w(`  - ${task}：${j(r.ranked.filter((x) => x.item.kind === 'knowledge').map((x) => [x.item.id, x.item.audience ?? 'all', x.reasons.join('/')]))}`)
    }
    // 片段全文（塞壬）
    const nar10 = results[9]!.prompts.narration
    const sirenUnits = nar10.pack.memory.filter((u) => u.id.startsWith('kn:st28'))
    w(`第 10 輪塞壬片段（${sirenUnits.length} 段）全文：`)
    for (const u of sirenUnits) w('```\n' + u.text + '\n```')
    // 條目有沒有同時在 system（常駐）
    w(`第 10 輪 system 是否含塞壬：${nar10.system.includes('塞壬')}`)
    summary.knowledgeRows = results.filter((r) => r.prompts.narration.recall!.items.some((x) => x.kind === 'knowledge')).map((r) => ({ turn: r.turn, ids: r.prompts.narration.recall!.items.filter((x) => x.kind === 'knowledge').map((x) => [x.id, x.status]) }))
    flush()
  })

  it('A6 檢索品質：該帶沒帶、不該帶卻帶（對最終狀態直接檢索）', () => {
    section('A6 檢索品質（最終狀態的直接檢索）')
    const s = S
    const q = (label: string, text: string, focus: string[]) => {
      const r = recallMemory(s, 'narration', { text, focus })
      w(`\n**${label}**：text=「${text}」 focus=${j(focus)}；present=${j(r.query.present.map((x) => nameOf(x)))} mentioned=${j(r.query.mentioned.map((x) => nameOf(x)))} location=${r.query.location}`)
      for (const x of r.ranked.slice(0, 8)) w(`  - ${x.score.toFixed(3)} ${x.item.id} (${x.item.kind}${x.item.importance ? ` imp${x.item.importance}` : ''}) (${x.parts.relevance.toFixed(2)}/${x.parts.importance.toFixed(2)}/${x.parts.recency.toFixed(2)}/${x.parts.entity.toFixed(2)}) 「${x.item.text.replace(/\s+/g, ' ').slice(0, 44)}」 ${x.reasons.join('、')}`)
      return r
    }
    w(`目前地點 ${s.state.locationId}，第 ${s.state.turn} 輪`)
    q('Q1 「房租」（紀要第 1、14 輪寫了房租）', '你想起房租', ['房租'])
    q('Q2 同義詞「租金」（紀要寫的是房租）', '你想起租金', ['租金'])
    q('Q3 「留位子」（第 6 輪，importance 4）', '問阿Ken位子', ['留位子'])
    q('Q4 「塞壬」（第 10 輪，重要度 4）', '聊起塞壬', ['塞壬'])
    q('Q5 完全沒有線索、只是日常', '你在家裡坐著', [])
    q('Q6 提到周以寧（不在場）的名字', '你想起周以寧', [])
    w('')
    w('### 已涵蓋的檢查：章節蓋掉的紀要')
    const all = collectMemory(s, recallMemory(s, 'narration', { text: '你想起房租', focus: ['房租'] }).query).items
    const recs = all.filter((x) => x.kind === 'record')
    w(`紀要候選 ${recs.length} 筆；有 coveredBy chapter 的 ${recs.filter((x) => x.coveredBy?.some((k) => k.startsWith('chapter:'))).length} 筆；重要度≥4 例外保留 ${recs.filter((x) => (x.importance ?? 2) >= 4 && !x.coveredBy?.some((k) => k.startsWith('chapter:'))).length} 筆`)
    // 決定性（INV-34）
    const a = j(recallMemory(s, 'narration', { text: '你想起房租', focus: ['房租'] }).ranked.map((x) => [x.item.id, x.score]))
    const b = j(recallMemory(saveAndLoad(s), 'narration', { text: '你想起房租', focus: ['房租'] }).ranked.map((x) => [x.item.id, x.score]))
    w(`存讀檔後同樣查詢的結果一致：${a === b}`)
    expect(a).toBe(b)
  })

  // ---------------------------------------------------------------- 其他情境

  it('B 一週的間隔觸發章節（不到 15 輪）', async () => {
    section('B 時間跨度觸發章節')
    const log2 = { chapter: [] as ChatRequest[], merge: [] as ChatRequest[] }
    let s!: Session
    const { session } = testSession(any({ intent: '{"commands":[]}', narration: () => bodyFor(s.state.turn, { input: '' }), extraction: () => j({ narrativeLine: `第${s.state.turn}輪`, scene: { minutes: s.state.turn === 5 ? 8 * 1440 : s.state.turn === 2 ? 2 * 1440 : 60 } }), summarization: summarizer(log2) }))
    s = session
    for (let i = 1; i <= 7; i++) {
      const r = await runTurn(s, `日常 ${i}`)
      const due = chapterDue(s.state)
      w(`輪 ${i}：紀要 ${s.state.records.length}，章節 ${chaptersOf(s.state).length}，整理 ${r.memoryPrompts?.length ?? 0} 次，下一輪到期=${j(due ? [due.fromTurn, due.toTurn] : null)}，時間=${s.state.time}`)
    }
    w(`章節：${j(chaptersOf(s.state).map((c) => [c.id, c.fromTurn, c.toTurn, c.fromTime, c.toTime]))}`)
    w(`章節 prompt 的紀要段：\n${sectionsOf(log2.chapter[0]!.user).find((x) => x.title === '要壓縮的回合紀要')!.text}`)
  })

  it('C 摘要失敗與重試、舊紀要累積', async () => {
    section('C 章節摘要失敗')
    let n = 0
    let s!: Session
    const { session } = testSession(any({ intent: '{"commands":[]}', narration: () => bodyFor(s.state.turn, { input: '' }), extraction: () => j({ narrativeLine: `第${s.state.turn}輪`, scene: { minutes: 30 } }), summarization: (req: ChatRequest) => (++n <= 2 ? '我寫不出來' : j({ text: '補寫的摘要。' + '字'.repeat(300), keyFacts: [] })) }))
    s = session
    for (let i = 1; i <= 19; i++) {
      const r = await runTurn(s, `日常 ${i}`)
      if (r.memoryPrompts?.length || r.warnings.length) w(`輪 ${i}：整理 ${r.memoryPrompts?.length ?? 0} 次；警告 ${j(r.warnings)}；章節 ${chaptersOf(s.state).length}${chaptersOf(s.state).length ? `（${chaptersOf(s.state).map((c) => `${c.fromTurn}–${c.toTurn}`).join(',')}）` : ''}`)
    }
    w(`失敗兩次後：章節 ${j(chaptersOf(s.state).map((c) => [c.id, c.fromTurn, c.toTurn]))}；摘要被呼叫 ${n} 次`)
  })

  it('D Swipe：章節到期那一輪重生成', async () => {
    section('D Swipe 與章節')
    let s!: Session
    const log3 = { chapter: [] as ChatRequest[], merge: [] as ChatRequest[] }
    const { session } = testSession(any({ intent: '{"commands":[]}', narration: () => bodyFor(s.state.turn, { input: '' }) + `（版本${log3.chapter.length}）`, extraction: () => j({ narrativeLine: `第${s.state.turn}輪`, scene: { minutes: 30 } }), summarization: summarizer(log3) }))
    s = session
    for (let i = 1; i <= 15; i++) await runTurn(s, `日常 ${i}`)
    w(`第 15 輪後：章節 ${chaptersOf(s.state).length}（摘要呼叫 ${log3.chapter.length} 次）`)
    const r = await regenerateTurn(s)
    w(`重生成第 15 輪後：章節 ${chaptersOf(s.state).length}（摘要呼叫 ${log3.chapter.length} 次）；memoryPrompts=${r.memoryPrompts?.length ?? 0}；分支 ${s.timeline.branches.map((b) => b.id).join(',')}`)
    w(`新分支的章節事件：${allEvents(s).filter((e) => e.type === 'chapter_summarized').map((e) => `${e.seq}@${e.turn}`).join(',')}`)
    const r16 = await runTurn(s, '日常 16')
    w(`第 16 輪：章節 ${chaptersOf(s.state).length}；正文記憶段：${j(r16.prompts.narration.pack.memory.map((u) => u.id))}`)
    const r17 = await regenerateTurn(s)
    w(`重生成第 16 輪：章節 ${chaptersOf(s.state).length}；摘要呼叫 ${log3.chapter.length} 次；記憶段：${j(r17.prompts.narration.pack.memory.map((u) => u.id))}`)
  })

  it('E 沒有回想線索（舊提示詞組）與意圖丟壞掉的 recall', async () => {
    section('E 回想線索缺席、壞掉')
    const cases: [string, string][] = [
      ['沒有 recall 欄位', j({ commands: [] })],
      ['recall 不是陣列', j({ commands: [], recall: '房租' })],
      ['recall 混了數字、空字串、重複、超長', j({ commands: [], recall: ['房租', 7, '', '房租', '很長'.repeat(80), '  周以寧  '] })],
    ]
    for (const [label, intent] of cases) {
      let s!: Session
      const { session } = testSession(any({ intent, narration: () => bodyFor(s.state.turn, { input: '' }) + (s.state.turn === 1 ? '周以寧說房租的事。' : ''), extraction: () => j({ narrativeLine: '周以寧說房租欠了很久。', importance: 4, characters: [{ id: ZHOU, role: 'present' }], scene: { minutes: 30 } }) }))
      s = session
      await runTurn(s, '先聊房租')
      const r = await runTurn(s, '再提一次')
      const ev = allEvents(s).find((e) => e.type === 'intent_parsed' && e.turn === 2)
      w(`- ${label}：事件 recall=${j(ev?.payload.recall)}；檢索 focus=${j(r.prompts.narration.recall!.query.focus.map((x) => (x.length > 12 ? x.slice(0, 12) + '…(' + x.length + ')' : x)))}`)
    }
  })

  it('F 人物整理：AI 不聽話（整理後還是很多條、空、壞）與重複送', async () => {
    section('F 人物整理的失敗模式')
    for (const [label, reply] of [
      ['整理後還有 14 條', (req: ChatRequest) => j({ facts: [...req.user.matchAll(/^\[(f[\d_]+)\] (.+?)（/gm)].slice(0, 14).map((m) => ({ text: m[2], importance: 3 })).concat([{ text: '多出來的第十五條', importance: 3 }]) })],
      ['整理回空清單', () => j({ facts: [] })],
      ['整理丟例外', () => { throw new Error('服務掛了') }],
    ] as [string, (r: ChatRequest) => string][]) {
      let s!: Session
      let calls = 0
      const { session } = testSession(any({ intent: '{"commands":[]}', narration: () => bodyFor(s.state.turn, { input: '' }), extraction: () => j({ narrativeLine: `第${s.state.turn}輪`, characters: [{ id: ZHOU, role: 'present' }], npcNotes: s.state.turn <= 14 ? [{ id: ZHOU, note: `第${s.state.turn}條不同的筆記`, importance: 3 }] : [], scene: { minutes: 30 } }), summarization: (req: ChatRequest) => { calls++; return req.user.includes('要壓縮') ? j({ text: '章節'.repeat(150), keyFacts: [] }) : reply(req) } }))
      s = session
      const trail: string[] = []
      for (let i = 1; i <= 20; i++) {
        const r = await runTurn(s, `聊天 ${i}`)
        const m = (r.memoryPrompts ?? []).filter((p) => !p.user.includes('要壓縮')).length
        if (m || r.warnings.some((x) => x.includes('整理'))) trail.push(`輪${i}:送${m}${r.warnings.filter((x) => x.includes('整理')).map((x) => `(${x.slice(0, 30)})`).join('')}`)
      }
      w(`- ${label}：${trail.join(' ') || '沒有送整理'}；有效事實 ${(any(s.state.npcs[ZHOU]).facts as any[]).filter((f) => !f.supersededBy).length} 條；summarization 呼叫 ${calls} 次`)
    }
  })

  it('G 人物檔案只帶 8 條：沒進檔案的低重要度事實，之後有沒有辦法被想起', async () => {
    section('G 人物檔案只帶 8 條（有效事實 9–12 條，還沒到整理的門檻）')
    const notes: [string, number][] = [['喜歡吃辣', 3], ['打算下個月換工作', 4], ['對花生過敏', 2], ['討厭房東的兒子', 3], ['想養一隻貓', 2], ['每週三去健身房', 2], ['老家在外省', 3], ['不喝咖啡', 1], ['存錢買筆電', 2], ['害怕夜班公車', 2], ['手機殼是粉色的', 1]]
    let s!: Session
    const { session } = testSession(
      any({
        intent: () => j({ commands: [], recall: s.state.turn === 13 ? ['過敏'] : [] }),
        narration: () => bodyFor(s.state.turn, { input: '' }),
        extraction: () => j({ narrativeLine: `第${s.state.turn}輪`, characters: [{ id: ZHOU, role: 'present' }], npcNotes: s.state.turn <= notes.length ? [{ id: ZHOU, note: notes[s.state.turn - 1]![0], importance: notes[s.state.turn - 1]![1] }] : [], scene: { minutes: 30 } }),
        summarization: '{}',
      }),
    )
    s = session
    for (let i = 1; i <= 12; i++) await runTurn(s, `閒聊 ${i}`)
    const prof = moduleCtx(s).query<string>('core.people.profile', ZHOU, {})!
    const active = (any(s.state.npcs[ZHOU]).facts as any[]).filter((f) => !f.supersededBy)
    w(`有效事實 ${active.length} 條，檔案帶 ${prof.split('\n').length - 1} 條；沒進檔案的：${j(active.filter((f) => !prof.includes(f.text)).map((f) => `[重要度${f.importance}] ${f.text}`))}`)
    // 周以寧離場（去大堂），玩家提起花生過敏
    const r = await runTurn(s, '在合租房請周以寧吃花生，問她能不能吃')
    const user = r.prompts.narration.user
    w(`第 13 輪（周以寧在場，意圖 recall=["過敏"]）：正文 prompt 含「花生過敏」=${user.includes('花生過敏')}；檢索紀錄裡含花生的候選=${j(r.prompts.narration.recall!.items.filter((x) => x.preview.includes('花生')).map((x) => [x.id, x.status]))}`)
    w(`記憶段：${j(r.prompts.narration.pack.memory.map((u) => u.id))}`)
    // 周以寧不在場（被提到）時，她的檔案走記憶掛點（同一份 8 條）
    const m = recallMemory(s, 'narration', { text: '你想起周以寧，不知道她能不能吃花生', focus: ['過敏'] })
    w(`（模擬她不在場）直接檢索：${j(m.ranked.filter((x) => x.item.kind === 'entity').map((x) => [x.item.id, x.item.text.includes('花生過敏')]))}`)
    summary.profileCut = active.length - (prof.split('\n').length - 1)
    flush()
  })

  it('H 小預算（contextBudget 16000 與 30000）：記憶真的要和最近正文搶位置時，舊事還想不想得起來', async () => {
    section('H 預算吃緊')
    for (const budget of [16000, 30000]) {
      const rowsH: string[] = []
      const { s } = setup()
      s.ai.config.contextBudget = budget
      const keyTurns = new Set([60, 80, 85, 90, 95, 100, 105, 110])
      const watch = ['rec:rec1', 'rec:rec6', 'rec:rec10', 'rec:rec14', 'ent:roommate_zhou', 'ent:bartender_ken']
      w(`\n### contextBudget=${budget}`)
      w('| 輪 | recent | 記憶段 | 涵蓋 | 預算沒載入 | 正文總 tok | 關注的段（名次/狀態） | 知識片段（載入/預算沒載入） | 停在 |')
      w('|---|---|---|---|---|---|---|---|---|')
      let maxTok = 0
      for (let n = 1; n <= TURNS; n++) {
        const r = await runTurn(s, story[n]!.input)
        const nar = r.prompts.narration
        const items = nar.recall!.items
        const tokN = tok(nar.system) + tok(nar.user)
        maxTok = Math.max(maxTok, tokN)
        if (keyTurns.has(n) || n % 20 === 0 || n <= 3) {
          const wch = watch.map((id) => { const i = items.findIndex((x) => x.id === id); return i < 0 ? `${id.split(':')[1]}=無` : `${id.split(':')[1]}=#${i + 1}/${items[i]!.status[0]}` }).join(' ')
          const kn = items.filter((x) => x.kind === 'knowledge')
          rowsH.push(`| ${n}${story[n]!.recall ? `（${story[n]!.recall!.join('/')}）` : ''} | ${nar.pack.recent.length} | ${nar.pack.memory.length}（${nar.pack.memory.filter((u) => u.kind === 'chapter').length} 章） | ${items.filter((x) => x.status === 'covered').length} | ${items.filter((x) => x.status === 'budget').length} | ${tokN} | ${wch} | ${kn.filter((x) => x.status === 'included').length}/${kn.filter((x) => x.status === 'budget').length} | ${j(nar.pack.stoppedAt)} |`)
        }
      }
      for (const r of rowsH) w(r)
      w(`最大正文 prompt ${maxTok} tok；章節 ${chaptersOf(s.state).length} 個（釘選的最近 3 章）；最後一輪的警告：${j(results.at(-1)?.warnings ?? [])}`)
    }
  })

  it('I 狀態欄與檢視：模組狀態欄是否出現記憶相關項目', () => {
    section('I 狀態欄')
    const st = S.kernel.status(moduleCtx(S))
    w(`狀態欄群組：${j(st.map((g) => [g.id, g.title, g.items.map((i) => `${i.label ?? ""}=${i.text ?? i.value ?? (i.tags ?? []).join("/")}`)]))}`)
  })
})
