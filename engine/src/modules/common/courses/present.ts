// courses 給 AI 的提示詞（工單 §6，C1–C4 是定稿；C2、C3 照 M8-WB-01、02 改過）與面板。
// 都放狀態區；不成立時回傳 null，提示詞和沒載入時一字不差。

import type { ModuleContext, PanelDef, PanelRow, PanelSection, PromptFragment } from '../../../kernel'
import { dayNumberOf, foldText, formatDay } from '../../../kernel'
import { dataOf } from './data'
import { STATUS_WORD } from './events'
import { atPlace, between, courseTalk, heldNow, heldOf, itemsOf, lastClass, picked, placeName, sameName, slotsOf, spanOfTerm, stateOf, targetTerm, termNow } from './logic'
import { COURSES_ID, DAY, ENDED_DAYS, type Course } from './types'

const C1 = `到課的次數是遊戲在記的，只給你參考：正文不寫上了幾堂、一共幾堂、缺了幾堂，老師與同學的話、點名表、成績單、公告裡也不寫；只寫看得出來的樣子（很少來、幾乎每堂都在）。要不要去上課由玩家決定：不替主角出門上課，也不用每一段都提醒。老師與同學的反應照到課的情形寫；遊戲不會因為缺課就讓主角不及格或退學，要不要走到那一步由故事決定。`

const C2 = `attend_class：玩家說去上課、把這堂課上完時用（人要在上課的地方；course 寫清單上的 id，只有一門時省略）。上課花的時間與精力由引擎算。說不想去、要翹課時什麼都不用送，也不要取消行事曆上的課。
enroll_course：玩家說主角要報名、要選某一門課時用，course 寫清單上的 id 或課名。話裡有猶豫（「好像可以」「應該可以吧」）時標 "ask": true。【最近的正文】最後在等主角決定某一項，玩家回「好」「做」「就這個」，就是答應那一項，不標 ask。只是打聽、說再想想，不用。
drop_course：玩家明確說退掉清單上的某一門課時用。`

const C3_CALENDAR = '上課時間由遊戲排進行事曆，不要再用 add_calendar_entry 記。翹課、不想去也不要用 cancel_calendar_entry 取消（老師停課、這一堂取消了才取消）。'

const C3 = `課程（學校的課、進修班、培訓、教練課這類要去很多次的）用 record_course 記：對方這一輪向主角介紹的課，主角這一輪報名的、去上的課，以及清單上的課這一輪有了新消息（作業、考試、成績改了，就算只是在群組裡看到）。寫在 "commands" 裡，例：{"type": "record_course", "params": {"id": "c3", "attended": 1}}，不要另外開 "courses" 欄位。
- 只記主角自己的。同學、朋友上的課不記；只去一次的講座與體驗課不記；療程不是課。
- 清單上已經有的，寫它的 id，只寫這一輪有改變的欄位。
- name 短名稱。place 上課的地點 id 或名稱。time 每週什麼時候，照這種寫法：「週二、週四 19:00-21:00」「週六 10:00-11:30」「每天 10:00-16:00」；沒有固定時段就省略。weeks 一共幾週、starts 幾天後開課，都只寫數字（正文沒說就省略）。note 在教什麼、班上是什麼樣的人，一兩句。
- status：主角報了名，寫 "taking"；對方介紹了、主角還在想，寫 "proposed"；上完了或退掉了，寫 "ended"。
- now：這門課目前的情形，一句話（作業、考試、成績、老師或同學的事）。正文、訊息或同學說到有改變時一定要寫（只寫進 facts 或人物筆記不算），把清單上舊的那句整句換成現在的情形；沒有改變就省略。
- attended：正文寫主角這一輪真的去上了課才寫，一堂寫 1，好幾堂寫幾堂。判定結果已經寫了上課的、只是提到課的、在考慮要不要去的、翹課的，都不寫。
- paid：這一輪正文裡主角當場為這門課付出去的錢（元），遊戲會從帳戶扣，不另外送 spend。怎麼付的寫在 account（帳戶 id，見狀態區）：有 paid 就一定要填：照正文寫的付法（現金、掃碼、刷卡、轉帳）；沒寫就挑合理、餘額夠的。之前付過、這一輪只是提到的（跟室友說、看收據、記帳）省略。還沒付清的用 owe 記。
- ${C3_CALENDAR}`

/** 分組送時的說法：不提紀要、事實與行事曆（ADR 0069） */
const C3_DEALS = C3.replace('（只寫進 facts 或人物筆記不算）', '').replace(`\n- ${C3_CALENDAR}`, '')

const C4 = `主角的學籍有變化時用 note_school 記：text 改成現在的一句話；主角離校了（畢業、退學、休學辦好了），加上 "left": true。`

// ---- C0 ----

const stop = (t: string) => (/[。！？!?…」』）)]$/.test(t) ? t : `${t}。`)

function termText(ctx: ModuleContext): string {
  const t = termNow(ctx)
  return t.inBreak ? `第 ${t.n} 學期結束，休息中` : `第 ${t.n} 學期第 ${t.week} 週，共 ${dataOf(ctx.world).terms.weeks} 週`
}

function schoolLine(ctx: ModuleContext): string | null {
  const school = stateOf(ctx).school
  if (!school) return null
  const name = dataOf(ctx.world).schools[school.id]?.name
  return `學籍：${[name, school.note].filter(Boolean).join('，')}（${termText(ctx)}）`
}

function missed(ctx: ModuleContext, c: Course): boolean {
  const last = c.status === 'taking' ? lastClass(ctx, c) : undefined
  return last !== undefined && (c.got === undefined || c.got < last) && dayNumberOf(ctx.state.time) > dayNumberOf(last)
}

/** 「到課 4／5」「上了 6 次」；還沒開課的寫哪天開課 */
function attendance(ctx: ModuleContext, c: Course): string {
  if (c.status === 'taking' && c.from > ctx.state.time) return `${formatDay(ctx.world.calendar, c.from)}開課`
  return slotsOf(ctx, c).length || c.term !== undefined ? `到課 ${c.attended}／${heldOf(ctx, c)}` : `上了 ${c.attended} 次`
}

const head = (ctx: ModuleContext, c: Course) => {
  const where = [placeName(ctx, c.place), c.time].filter(Boolean).join('，')
  return `${c.name}${where ? `（${where}）` : ''}`
}

/** 清單：在修、等決定、最近結束的。ids：給意圖解析與萃取（正文不寫 id） */
function listText(ctx: ModuleContext, cards: Course[], ids: boolean): string[] {
  const id = (c: Course) => (ids ? `${c.id} ` : '')
  const note = (c: Course) => (c.note && atPlace(ctx, c.place) ? stop(c.note) : '')
  const line = (c: Course) => {
    const state = `${attendance(ctx, c)}${missed(ctx, c) ? '，上一堂沒去' : ''}${c.status === 'ended' ? `，${STATUS_WORD.ended}` : ''}`
    return `- ${id(c)}${head(ctx, c)}：${state}。${c.now ? `目前：${stop(c.now)}` : ''}${note(c)}`
  }
  const taking = cards.filter((c) => c.status === 'taking')
  const ended = cards.filter((c) => c.status === 'ended')
  return [
    ...(taking.length ? ['在修的課：', ...taking.map(line)] : []),
    ...cards.filter((c) => c.status === 'proposed').map((c) => `等主角決定：${id(c)}${head(ctx, c)}${note(c) ? `。${note(c)}` : ''}`),
    ...(ended.length ? ['結束的課：', ...ended.map(line)] : []),
  ]
}

const recentlyEnded = (ctx: ModuleContext, c: Course) => c.status === 'ended' && ctx.state.time - (c.until ?? c.at) <= ENDED_DAYS * DAY

/** 意圖解析與萃取看到的課 */
const allListed = (ctx: ModuleContext) => itemsOf(ctx).filter((c) => c.status !== 'ended' || recentlyEnded(ctx, c))

function hasClassToday(ctx: ModuleContext, c: Course): boolean {
  const today = (dayNumberOf(ctx.state.time) - 1) * DAY
  return between(ctx, slotsOf(ctx, c), Math.max(today, c.from), Math.min(today + DAY, c.until ?? today + DAY)).length > 0
}

/** 主角有學籍或在修的課、而且今天一堂都沒排到時的一句（AI-53）。有沒固定時段的課在修時不寫：那種哪天都能上 */
function noClassToday(ctx: ModuleContext): string | null {
  const taking = itemsOf(ctx).filter((c) => c.status === 'taking')
  if (!stateOf(ctx).school && !taking.length) return null
  if (taking.some((c) => !slotsOf(ctx, c).length || hasClassToday(ctx, c))) return null
  return '今天主角沒有要上的課。'
}

/** 正文看到的課 */
const narrated = (ctx: ModuleContext) =>
  itemsOf(ctx).filter((c) => {
    if (c.status === 'proposed') return atPlace(ctx, c.place)
    if (c.status === 'ended') return recentlyEnded(ctx, c)
    return atPlace(ctx, c.place) || hasClassToday(ctx, c)
  })

/** 人在目錄某門課的地點：這裡開的課（清單上已經有的不重複） */
function offeredHere(ctx: ModuleContext): string[] {
  const list = dataOf(ctx.world).catalog.filter((d) => atPlace(ctx, d.place) && !itemsOf(ctx).some((c) => c.status !== 'ended' && sameName(c.name, d.name)))
  if (!list.length) return []
  const money = (n: number) => ctx.query<string>('economy.format', n) ?? `${n} 元`
  return [
    '這裡開的課（主角沒有選，不是主角的課）：',
    ...list.map((d) => {
      const extra = [d.time, d.fee ? `約 ${money(d.fee)}` : ''].filter(Boolean).join('，')
      return `- ${d.name}${extra ? `（${extra}）` : ''}${d.note ? `：${stop(d.note)}` : ''}`
    }),
  ]
}

const block = (lines: (string | null)[]) => lines.filter(Boolean).join('\n') || null
/** 不是學生、也不在上課的地方時，靠這些字眼知道在談報課（M8-WB-03） */
const COURSE_WORDS = ['報名', '報班', '上課', '開課', '學費', '補習', '進修'].map(foldText)

/** 玩家這一輪的話，或最近一段正文（萃取時是這一輪的）提到報名、上課 */
function mentioned(ctx: ModuleContext): boolean {
  const { events, turn, narrative } = ctx.state
  const input = events.find((e) => e.turn === turn && e.type === 'turn_started')?.payload.input
  const text = foldText(`${String(input ?? '')}\n${narrative.at(-1)?.body ?? ''}`)
  return COURSE_WORDS.some((w) => text.includes(w))
}

const usable = (ctx: ModuleContext) => allListed(ctx).length > 0 || !!stateOf(ctx).school || courseTalk(ctx) || mentioned(ctx)

export const coursePrompt: PromptFragment[] = [
  {
    id: 'courses.here',
    title: '課程',
    tasks: ['narration'],
    placement: 'state',
    order: 72,
    render: (ctx) => {
      const shown = [schoolLine(ctx), ...listText(ctx, narrated(ctx), false), ...offeredHere(ctx)]
      // 這一段本來就有東西時才加
      return block(shown) === null ? null : block([...shown, noClassToday(ctx)])
    },
  },
  {
    id: 'courses.list',
    title: '課程',
    tasks: ['intent', 'extraction'],
    placement: 'state',
    order: 72,
    render: (ctx) => block([schoolLine(ctx), ...listText(ctx, allListed(ctx), true)]),
  },
  { id: 'courses.narration', title: '課怎麼寫', placement: 'state', order: 73, render: (ctx) => (narrated(ctx).length ? C1 : null) },
  { id: 'courses.intent', title: '上課的指令', tasks: ['intent'], placement: 'state', order: 73, render: (ctx) => (usable(ctx) ? C2 : null) },
  { id: 'courses.extraction', title: '課程怎麼記', tasks: ['extraction'], group: 'deals', placement: 'state', order: 73, render: (ctx, group) => (usable(ctx) ? (group ? C3_DEALS : C3) : null) },
  // 分組送時行事曆在人與事那一組；合成一次時 C3 裡已經有
  { id: 'courses.calendar', title: '上課的時間', tasks: ['extraction'], group: 'story', placement: 'state', order: 73, render: (ctx, group) => (group && usable(ctx) ? C3_CALENDAR : null) },
  { id: 'courses.school', title: '學籍怎麼記', tasks: ['extraction'], group: 'deals', placement: 'state', order: 74, render: (ctx) => (stateOf(ctx).school ? C4 : null) },
]

// ---- 面板 ----

type Buttons = NonNullable<PanelRow['buttons']>

function cardSection(ctx: ModuleContext, c: Course): PanelSection {
  const change = (param: string, label: string, value: string, kind: 'text' | 'number' = 'text') => ({ label: '改', command: 'edit_course', params: { id: c.id }, ask: { param, label, value, kind } })
  const row = (id: string, label: string, text: string, ...buttons: Buttons): PanelRow => ({ id, label, text, buttons })
  const rows: PanelRow[] = [
    row('name', '課名', c.name, change('name', '課名', c.name)),
    row('time', '時段', c.time ?? '沒有固定時段', change('time', '每週什麼時候', c.time ?? '')),
    row('place', '地點', placeName(ctx, c.place) || '—', change('place', '地點', placeName(ctx, c.place))),
  ]
  if (c.status !== 'proposed') {
    rows.push(row('attendance', '出席', attendance(ctx, c), { ...change('attended', '到課幾次', String(c.attended), 'number'), label: '改到課' }, { ...change('held', '應到幾次', String(heldNow(ctx, c)), 'number'), label: '改應到' }))
    rows.push(row('now', '目前', c.now ?? '—', change('now', '目前的情形', c.now ?? '')))
  }
  rows.push(row('note', '班上', c.note ?? '—', change('note', '在教什麼、班上是什麼人', c.note ?? '')))
  if (c.term === undefined) rows.push(row('weeks', '週數', c.weeks ? `${c.weeks} 週` : '沒有期限', change('weeks', '一共幾週（清空＝沒有期限）', c.weeks ? String(c.weeks) : '', 'number')))
  const actions: Buttons =
    c.status === 'proposed'
      ? [
          { label: '報名', command: 'enroll_course', params: { course: c.id } },
          { label: '不要', command: 'drop_course', params: { course: c.id } },
        ]
      : c.status === 'taking'
        ? [{ label: '退掉', command: 'drop_course', params: { course: c.id } }]
        : []
  rows.push({ id: 'actions', name: c.name, buttons: [...actions, { label: '刪', command: 'delete_course', params: { id: c.id } }] })
  return { id: c.id, title: c.name, note: STATUS_WORD[c.status], ...(c.status === 'ended' ? { collapsed: true } : {}), rows }
}

/** 現在可以選的選修（在修的不列） */
function choices(ctx: ModuleContext) {
  const { school, offer } = stateOf(ctx)
  if (!school || !offer || offer.term < targetTerm(ctx)) return []
  return offer.courses.filter((d) => !itemsOf(ctx).some((c) => c.status === 'taking' && sameName(c.name, d.name)))
}
const started = (ctx: ModuleContext) => ctx.state.time >= spanOfTerm(ctx, stateOf(ctx).offer?.term ?? 1).start

function sections(ctx: ModuleContext): PanelSection[] {
  const { school, offer, items } = stateOf(ctx)
  const out: PanelSection[] = []
  if (school) {
    const name = dataOf(ctx.world).schools[school.id]?.name
    out.push({
      id: 'school',
      rows: [{ id: 'school', label: '學籍', text: [name, school.note].filter(Boolean).join('，'), sub: termText(ctx), buttons: [{ label: '改', command: 'edit_school', ask: { param: 'text', label: '學籍（清空＝不是學生）', value: school.note } }] }],
    })
  }
  const by = (status: Course['status']) => items.filter((c) => c.status === status).map((c) => cardSection(ctx, c))
  out.push(...by('taking'), ...by('proposed'))
  const list = choices(ctx)
  if (list.length) {
    out.push({
      id: 'offer',
      title: started(ctx) ? '還可以加選' : '選修清單',
      note: `第 ${offer!.term} 學期`,
      ...(started(ctx) ? { collapsed: true } : {}),
      rows: list.map((d) => ({ id: d.id, name: d.name, label: d.name, text: d.time ?? '沒有固定時段', ...(d.note ? { sub: d.note } : {}), buttons: [{ label: '選', command: 'enroll_course', params: { course: d.id } }] })),
    })
  }
  out.push(...by('ended'))
  out.push({ id: 'manage', rows: [{ id: 'add', buttons: [{ label: '加一門課', command: 'edit_course', ask: { param: 'name', label: '課名' } }] }] })
  return out
}

export const coursePanels: PanelDef[] = [
  {
    id: `${COURSES_ID}.cards`,
    title: '課程',
    icon: 'book',
    tab: 'work',
    order: 30,
    when: (ctx) => !!stateOf(ctx).school || itemsOf(ctx).length > 0,
    render: sections,
    /** 新學期的清單出來了、還沒開學、一門都還沒選 */
    badge: (ctx) => (!picked(ctx) && !started(ctx) ? choices(ctx).length : null),
  },
]
