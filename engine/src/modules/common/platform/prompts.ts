// 給正文、意圖解析、萃取的片段。指令全部 unlisted，用法寫在這裡；沒提到平台、沒剛發文、沒有通知時一個字都不送。

import { clipText, MINUTES_PER_DAY, type ModuleContext, type PromptFragment } from '../../../kernel'
import { GRADES } from './crowd'
import { dataOf } from './data'
import { commas, paidOf, platformName, platformOf, platforms, standingOf, stateOf } from './logic'
import { platformNotices } from './present'
import type { Account, Post } from './types'

/** 這一輪提到平台（住在訊息 App 裡的不算）或帳號名、24 小時內發過文、現在有通知 */
function relevant(ctx: ModuleContext): boolean {
  const st = stateOf(ctx)
  const words = [
    ...platforms(ctx)
      .filter((p) => !p.in)
      .flatMap((p) => [p.name, ...(p.aliases ?? [])]),
    ...st.accounts.map((a) => a.name),
  ]
  return !!ctx.query<boolean>('core.turn.mentions', words) || st.posts.some((p) => ctx.state.time - p.at < MINUTES_PER_DAY) || platformNotices(ctx).length > 0
}

function accountLine(ctx: ModuleContext, a: Account): string {
  const paid = paidOf(ctx, a)
  const linked = a.link ? stateOf(ctx).accounts.find((x) => x.id === a.link) : undefined
  return `- [${a.id}] ${platformName(ctx, a.platform)}「${a.name}」：${[
    `粉絲 ${commas(a.fans)}`,
    standingOf(ctx, a).text,
    ...(paid ? [`${paid.unit} ${paid.count} 人，${paid.every === 'week' ? '每週' : '每月'}入帳`] : []),
    ...(linked ? [`簡介放了${platformName(ctx, linked.platform)}帳號的連結`] : []),
    ...(a.now ? [a.now] : []),
  ].join('；')}`
}

/** 反應大小：和這個帳號平常該有的觸及比 */
function reaction(ctx: ModuleContext, p: Post, a: Account): string {
  if (p.removed) return '被下架了'
  if (p.burst) return '爆了'
  const data = dataOf(ctx.world)
  const ratio = p.goal.views / ((data.starts + a.fans * data.perFan) * (platformOf(ctx, a.platform)?.reach ?? 1))
  return ratio >= 1.8 ? '反應很熱' : ratio <= 0.6 ? '沒什麼人看' : '反應普通'
}

/** 這一輪之前從畫面剛發的 */
function justPosted(ctx: ModuleContext): string | null {
  const st = stateOf(ctx)
  const list = st.posts.filter((p) => p.app && p.turn === ctx.state.turn - 1)
  const lines = list.flatMap((p) => {
    const a = st.accounts.find((x) => x.id === p.account)
    if (!a) return []
    const shot = p.photo ? ctx.query<{ text: string }>('photos.get', p.photo) : undefined
    return [`- 主角剛在${platformName(ctx, a.platform)}發了一則：「${clipText(p.text || '（沒有寫字）', 60)}」${shot ? `（圖：${shot.text}）` : ''}，到現在 ${commas(p.now.likes)} 個讚，${reaction(ctx, p, a)}。`]
  })
  return lines.length ? lines.join('\n') : null
}

const INTENT = ['open_account_said：玩家說要開帳號時用，platform、name。post_said：玩家說主角把東西發出去時用，text 一句話寫發了什麼，level 照尺度五檔。只是想發、在考慮、問別人意見，不用。', GRADES].join('\n')

const REACTIONS_LINE = '貼文與直播的粉絲、讚、收入都由遊戲算，不要用 earn 再記一次，也不要寫進 facts。'

const EXTRACTION = [
  REACTIONS_LINE,
  '帳號的處境變了才用 record_account（id、now 一句話寫現在的處境）：被警告或停用、改名、換方向、有人找主角談合作……。讚、留言、粉絲多了不算，判定摘要已經寫的警告也不用記；fans 只在正文寫出新的粉絲總數、而且判定摘要沒有寫時才寫，寫阿拉伯數字的整數（「1.2 萬」寫 12000）。',
  // 這一句未試寫
  '還沒有 id 的新帳號要寫 platform 與 name。',
  // 這一句未試寫
  '粉絲數照正文寫的，正文沒寫數字就不要自己估。',
  // 試過的原文（AI-14）
  '正文第一次說到清單上沒有的平台、App 或直播間時，一定要送 know_platform（name、description 一句話；主角拿到邀請碼、安裝連結時 invited 寫 true）：不用等主角安裝或註冊，邀請碼寫在杯墊、紙條上也一樣要送。已經寫進「主角的帳號」或已經送過的平台不用再送。',
  '上面這些用指令記了的，不要再寫進 facts。',
].join('\n')

/** 這一輪有沒有要記帳號的事。第一次出現的平台認不出名字：「邀請碼」這類字也算（世界資料的 newWords，未試寫） */
const recording = (ctx: ModuleContext) => relevant(ctx) || !!ctx.query<boolean>('core.turn.mentions', dataOf(ctx.world).newWords)

export const platformPrompt: PromptFragment[] = [
  {
    id: 'platform.accounts',
    title: '主角的帳號',
    tasks: ['narration', 'intent', 'extraction'],
    placement: 'state',
    order: 74,
    render(ctx) {
      const list = stateOf(ctx).accounts
      return list.length && relevant(ctx) ? list.map((a) => accountLine(ctx, a)).join('\n') : null
    },
  },
  { id: 'platform.justPosted', title: '剛發的貼文', tasks: ['narration'], placement: 'state', order: 74, render: justPosted },
  { id: 'platform.intent', title: '開帳號與發文', tasks: ['intent'], placement: 'state', order: 74, render: (ctx) => (relevant(ctx) ? INTENT : null) },
  {
    id: 'platform.extraction',
    group: 'story',
    title: '帳號怎麼記',
    tasks: ['extraction'],
    placement: 'state',
    order: 74,
    // 分組送：收入那半句在錢與東西那一組（platform.income）
    render: (ctx, group) => (recording(ctx) ? (group ? EXTRACTION.replace('不要用 earn 再記一次，也', '') : EXTRACTION) : null),
  },
  {
    id: 'platform.income',
    title: '貼文與直播的收入',
    tasks: ['extraction'],
    group: 'deals',
    placement: 'state',
    order: 74,
    render: (ctx, group) => (group && recording(ctx) ? '貼文與直播的收入由遊戲算，不要用 earn 再記一次。' : null),
  },
]
