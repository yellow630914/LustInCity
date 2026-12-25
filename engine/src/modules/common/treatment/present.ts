// treatment 給 AI 的提示詞（工單「提示詞」：P0、P1 照 dev/work/M8-prompt.md §2，P2、P3 是定稿，照 M8-WB-01、02、04 改過）與面板。
// P3 的 start（AI-82）未試寫；回診那一條是 AI-83 試過的字句。
// 都放狀態區；不成立時回傳 null，提示詞和沒載入時一字不差。

import type { ModuleContext, PanelDef, PanelRow, PromptFragment } from '../../../kernel'
import { formatDay } from '../../../kernel'
import { clinicHere, elapsedDays, itemsOf, listed, money, more, overdueDays, progressText, progressWord, stepOf, tallyText, unpaidOf, waiting, whenText } from './logic'
import { STATUS_WORD } from './events'
import { DONE, TREATMENT_ID, type Clinic, type Treatment } from './types'

const CARDS_NOTE = '「等主角決定」的還沒有發生，不要寫成已經做了。「慢慢變化」的只到寫的程度，不要寫成已經完成。'

const P1_BODY = `談到具體方案時，寫清楚做什麼、會變成什麼樣子、多少錢、要多久、之後要不要回來保養；過程與藥物一筆帶過。
錢不夠不擋：怎麼付（先付一部分、分期、欠著、別人先墊）照情境寫，寫清楚付了多少、還欠多少、欠誰。`

const P2 = `accept_treatment（療程）：玩家這一輪說主角要做某個療程時用，treatment 寫清單上的 id；清單上沒有時寫療程的短名稱（例：「鼻型微調」，不寫付款方式與說明）。玩家明確說要做（「好，我做」「就做這個」「今天就做」），而且看得出是哪一項（玩家說了名稱或做法，或等主角決定的只有一項，或【最近的正文】最後問的就是那一項），不標 ask。話裡有猶豫（「好像可以吧」「應該可以吧」），或等主角決定的不只一項、看不出玩家說的是哪一項：一樣送最可能的那一項，標 "ask": true，遊戲會先問玩家。只是問價錢、問細節，或只說聽起來不錯、沒說要做的，不用。
decline_treatment：玩家明確說不做清單上的某一項（「不用了」「不做了」）時用。說再想想、考慮一下、改天再說，不是不做：accept_treatment 與 decline_treatment 都不送，那一項會留著。
約好的回診由遊戲排，不要另外記行程（不要用 add_calendar_entry）。
療程的錢（訂金、付清、分期）不要送 spend：只送 accept_treatment，付了多少等正文寫完再記。`

const P3_CALENDAR = '回診由遊戲排進行事曆，不要再用 add_calendar_entry 另外記行程。'

const P3 = `療程（醫美、整形、調理身體這類會改變身體的服務）用 record_treatment 記：對方這一輪向主角提出的方案（說了做什麼、多少錢），和主角這一輪接受、開始做的療程。
- 只記主角自己的。同行的人在聽、在挑、在做的療程不記，主角幫忙挑也一樣；同行的人掃碼、刷卡付的錢不是主角花的，不送 spend。
- 一種做法一筆：對方講了三種做法、三個價錢，就記三筆；不合成一筆，也不只挑一種。主角只是來打聽，對方報了做法與價錢，一樣要記（proposed）。
- 清單上已經有的，寫它的 id，名稱不改。清單上那一項還沒寫的（effect、parts、price），這一輪一定要補齊；已經寫了、這一輪沒變的省略。
- name：短名稱。effect：完成之後的樣子或感覺，一句話（寫最後的樣子，不寫「大兩號」這種和現在比的）。parts：會改變哪些部位的 id（見下面，感受類的省略）。price：談好的總價，一個數字（分期的手續費不算進去；報的是範圍時寫較低的；這一次不用主角付——免費、別人請、已含在別筆費用裡——寫 0）。times：套餐分幾次做。days：要過幾天才會慢慢變成那樣，只寫數字；荷爾蒙這類長期用藥寫 180，除非正文說定主角這個療程要做多久（醫師講多久有感覺、幾年才到頂的不算）；做完當天就有樣子、之後只是消腫或拆線的省略。upkeep：之後怎麼維持效果，一句話（多久回來補一次；術後的忌口與注意事項不寫在這裡；沒有就省略）。next：幾天後回診（三個月寫 90；沒約省略）。${P3_CALENDAR}at：回診約在幾點（HH:MM），正文說了幾點就寫，沒說就省略。
- status：主角答應了、做了，寫 "accepted"；對方提了方案、主角還在想，寫 "proposed"；做到一半停掉的寫 "stopped"。
- 主角這一輪說不要的不記。清潔、小氣泡、補水、敷臉這類護理不算療程，推薦給主角的也不記。
- 療程做出來的樣子只寫在 effect，不要再用 note_body_change 記。
- start：正文寫到主角這一輪把療程做完了（手術、打針做完；長期用藥是拿到藥、開始用了），寫 0——當場決定當場做的也要寫。走進醫院、辦住院、繳費、換衣服、躺上手術台都還不算做完，玩家只說「今天做」也不算：這些不寫 0。清單上寫著「還沒動手」的那一項，正文寫主角這一輪做完了，一定寫 0。約改天做、等通知：知道幾天後做就寫數字，日期沒定寫 "未定"。回診、拆線的日子寫在 next，不寫在這裡。
- 套餐又做完一次：寫 id 與 session（第幾次），清單寫「做完了」也照送；只是想起、提到的不送。
- 這一輪對方說了下次什麼時候來：寫 id 與 next，一定要送。
- 錢：這一輪正文裡主角當場為療程付掉的寫在 paid（元），遊戲會從帳戶扣，不另外送 spend。怎麼付的寫在 account（帳戶 id，見狀態區）：有 paid 就一定要填：照正文寫的付法（現金、掃碼、刷卡、轉帳）；沒寫就挑合理、餘額夠的。之前付過、這一輪只是提到的省略。還沒付清的，用 owe 記成欠款。金額照正文換成數字：「一萬六千二」是 16200。
部位 id：height 身高、build 體型、skin 膚色膚質、marks 特徵、hair 頭髮、expression 五官（眉眼、鼻子、臉型）、lips 口唇、chest 胸部、waist 腰肢、hips 臀部、genitals 性器、anus 後庭、hands 手部、feet 足部。`

// 主角不知道的長期變化（ADR 0068 第 10 點）。怎麼記每一輪萃取都帶：不看正文用了什麼詞（換個說法就記不到）。
// 「知道了」怎麼寫要清單上有這種卡（有 id）才用得到
const SECRET_HOW = '有人瞞著主角、長期讓主角的身體改變：record_treatment 寫 name、secret（誰、怎麼做，一句話，只寫大概）、effect、parts、days。'
const SECRET_KNOWN = '主角後來知道了，寫 id 與 "known": true。'

const hidden = (ctx: ModuleContext) => itemsOf(ctx).filter((t) => t.secret)

/** 正文與萃取看得到的真相 */
function secretLines(ctx: ModuleContext): string | null {
  const list = hidden(ctx)
  const line = (t: Treatment) => `- [${t.id}] ${t.secret!.replace(/。+$/, '')}（主角不知道）：${t.effect ? `${t.effect.replace(/。+$/, '')}，` : ''}${progressText(ctx, t)}`
  return list.length ? list.map(line).join('\n') : null
}

/** P0 清單的一行 */
function line(ctx: ModuleContext, t: Treatment): string {
  const later = waiting(t)
  const gradual = later || (t.status === 'accepted' && !!t.days && stepOf(ctx, t) < DONE)
  const tally = tallyText(ctx, t)
  const word =
    t.status === 'proposed'
      ? '等主角決定'
      : later
        ? `決定做了、還沒動手，${whenText(ctx, t)}，長相還沒有任何改變${t.times ? `，分 ${t.times} 次` : ''}`
      : gradual
        ? `已經開始，慢慢變化，第 ${elapsedDays(ctx, t)} 天／約 ${t.days} 天，${progressWord(ctx, t)}${tally ? `，${tally}` : ''}`
        : tally || (t.performedTurn !== undefined ? '做完了' : '主角決定做了')
  // 還在變化的：寫明效果是完成之後的樣子
  const effect = t.effect ? `${gradual && !t.effect.startsWith('完成') ? '完成之後' : ''}${t.effect.replace(/。+$/, '')}` : ''
  const late = overdueDays(ctx, t)
  const missing = [!t.effect && 'effect', !t.parts?.length && 'parts', t.price === undefined && 'price'].filter(Boolean)
  const unpaid = unpaidOf(ctx, t)
  return `- [${t.id}] ${t.name}（${word}）${effect ? `：${effect}` : ''}${t.price ? `。${money(ctx, t.price)}` : ''}${unpaid ? `；費用還差 ${money(ctx, unpaid)}（付的時候寫出金額）` : ''}${late ? `；過了回診 ${late} 天` : ''}${missing.length ? `（還沒寫：${missing.join('、')}）` : ''}`
}

/** 「¥3,000–30,000」：兩端同一個貨幣符號只寫一次 */
function priceRange(ctx: ModuleContext, [lo, hi]: Clinic['prices']): string {
  let a = money(ctx, lo)
  let b = money(ctx, hi)
  const pre = /^\D*/.exec(a)![0]
  const suf = /\D*$/.exec(a)![0]
  if (pre && b.startsWith(pre)) b = b.slice(pre.length)
  else if (suf && b.endsWith(suf)) a = a.slice(0, -suf.length)
  return `${a}–${b}`
}

function p1(ctx: ModuleContext): string | null {
  const here = clinicHere(ctx)
  if (!here) return listed(ctx).some((t) => t.status === 'proposed') ? P1_BODY : null
  const note = here.clinic.note ? `${here.clinic.note.replace(/。+$/, '')}。` : ''
  return `這裡可以談療程，價錢多半在 ${priceRange(ctx, here.clinic.prices)}。${note}${P1_BODY}`
}

/** 分組送時的說法：不提行事曆與身體的改變（ADR 0069） */
const P3_DEALS = P3.replace(`不要再用 add_calendar_entry 另外記行程。`, '').replace('回診由遊戲排進行事曆，', '回診由遊戲排進行事曆。').replace('療程做出來的樣子只寫在 effect，不要再用 note_body_change 記。', '療程做出來的樣子只寫在 effect。')

const usable = (ctx: ModuleContext) => !!clinicHere(ctx) || listed(ctx).length > 0

export const treatmentPrompt: PromptFragment[] = [
  {
    id: 'treatment.list',
    title: '療程',
    tasks: ['narration', 'intent', 'extraction'],
    placement: 'state',
    order: 70,
    render(ctx) {
      const list = listed(ctx)
      return list.length ? [...list.map((t) => line(ctx, t)), CARDS_NOTE].join('\n') : null
    },
  },
  { id: 'treatment.narration', title: '療程怎麼寫', placement: 'state', order: 71, render: p1 },
  { id: 'treatment.intent', title: '療程的指令', tasks: ['intent'], placement: 'state', order: 71, render: (ctx) => (usable(ctx) ? P2 : null) },
  { id: 'treatment.extraction', title: '療程怎麼記', tasks: ['extraction'], group: 'deals', placement: 'state', order: 71, render: (ctx, group) => (usable(ctx) ? (group ? P3_DEALS : P3) : null) },
  // 分組送時行事曆在人與事那一組；合成一次時 P3 裡已經有
  { id: 'treatment.calendar', title: '回診的時間', tasks: ['extraction'], group: 'story', placement: 'state', order: 71, render: (ctx, group) => (group && usable(ctx) ? P3_CALENDAR : null) },
  { id: 'treatment.secret', title: '主角不知道的事', tasks: ['narration', 'extraction'], placement: 'state', order: 72, render: secretLines },
  {
    id: 'treatment.secret.extraction',
    group: 'deals',
    title: '瞞著主角的改變',
    tasks: ['extraction'],
    placement: 'state',
    order: 73,
    render: (ctx) => SECRET_HOW + (hidden(ctx).length ? SECRET_KNOWN : ''),
  },
]

// ---- 面板 ----

/** 主角不知道的那一筆：只有效果、進度（可以改天數）與「停掉」，停掉之後換成「刪」 */
function hiddenRows(ctx: ModuleContext, t: Treatment): PanelRow[] {
  const out: PanelRow[] = [
    { id: 'effect', label: '效果', text: t.effect ?? '（還沒寫）' },
    { id: 'progress', label: '進度', text: progressText(ctx, t), buttons: [{ label: '改', command: 'edit_treatment', params: { id: t.id }, ask: { param: 'days', label: '要幾天', value: t.days ? String(t.days) : '', kind: 'number' } }] },
  ]
  // 停掉之後可以刪（玩家改自己資料的權利）；按鈕與本輪變化都不寫名稱
  const manage = t.status === 'accepted' ? { label: '停掉', command: 'edit_treatment', params: { id: t.id, stop: true } } : { label: '刪', command: 'delete_treatment', params: { id: t.id } }
  out.push({ id: 'manage', buttons: [manage] })
  return out
}

function rows(ctx: ModuleContext, t: Treatment): PanelRow[] {
  const out: PanelRow[] = []
  const editable = t.status !== 'proposed'
  const change = (param: string, label: string, value: string, kind: 'text' | 'number' = 'text') => ({
    buttons: [{ label: '改', command: 'edit_treatment', params: { id: t.id }, ask: { param, label, value, kind } }],
  })
  if (editable) out.push({ id: 'name', label: '名稱', text: t.name, ...change('name', '名稱', t.name) })
  out.push({ id: 'effect', label: '效果', text: t.effect ?? '（還沒寫）', ...(editable ? change('effect', '完成之後的樣子或感覺', t.effect ?? '') : {}) })
  if (t.price) out.push({ id: 'price', label: '價錢', text: money(ctx, t.price) })
  if (!editable) {
    if (t.upkeep) out.push({ id: 'upkeep', label: '保養', text: t.upkeep })
    out.push({
      id: 'decide',
      name: t.name,
      buttons: [
        { label: '同意', command: 'accept_treatment', params: { treatment: t.id } },
        { label: '不做', command: 'decline_treatment', params: { treatment: t.id } },
      ],
    })
    return out
  }
  if (waiting(t)) out.push({ id: 'progress', label: '進度', text: progressText(ctx, t), ...change('start', '幾天後做（0＝已經做了）', '', 'number') })
  else {
    const progress = t.days ? progressText(ctx, t) : t.status === 'stopped' ? STATUS_WORD.stopped : more(t) ? '分次進行中' : '完成'
    out.push({ id: 'progress', label: '進度', text: progress, ...change('days', '要幾天', t.days ? String(t.days) : '', 'number') })
  }
  const tally = tallyText(ctx, t)
  if (tally) {
    const dates = (t.log ?? []).map((x) => `第 ${x.n} 次 ${formatDay(ctx.world.calendar, x.at)}`).join('、')
    out.push({ id: 'times', label: '次數', text: dates ? `${tally}（${dates}）` : tally })
  }
  out.push({ id: 'upkeep', label: '保養', text: t.upkeep ?? '—', ...change('upkeep', '之後怎麼維持', t.upkeep ?? '') })
  if (t.status === 'accepted' && t.next !== undefined) {
    const late = overdueDays(ctx, t)
    if (t.next >= ctx.state.time) out.push({ id: 'next', label: '下次回診', text: formatDay(ctx.world.calendar, t.next) })
    else if (late) out.push({ id: 'next', label: '回診', text: `過了 ${late} 天` })
  }
  out.push({ id: 'manage', buttons: [{ label: '刪', command: 'delete_treatment', params: { id: t.id } }] })
  return out
}

export const treatmentPanels: PanelDef[] = [
  {
    id: `${TREATMENT_ID}.cards`,
    title: '療程',
    icon: 'heart',
    tab: 'condition',
    order: 30,
    render: (ctx) =>
      itemsOf(ctx).map((t) =>
        t.secret ? { id: t.id, title: '原因不明的變化', rows: hiddenRows(ctx, t) } : { id: t.id, title: t.name, note: STATUS_WORD[t.status], rows: rows(ctx, t) },
      ),
  },
]
