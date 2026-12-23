// platform（題材模組）：平台資料、主角的帳號、發文與反應、兩條線、引流、訂閱的人數、工作室的帳號；每個平台一個 App，加上應用商店
// （10 章 §2–§4，以 ADR 0052 為準；dev/work/M9-platform.md）。
//
// - 平台全是世界資料（world.modules.platform）：名稱、係數、兩條線、訂閱；程式不寫任何平台的名稱。
// - 在 App 裡開帳號、發文、下載：立刻生效、不算一輪；玩家打字說的與正文寫到的走意圖解析與萃取。
// - 不送任何收支指令：訂閱的錢貢獻給帳務（貢獻點 incomes），由它入帳（INV-95）。
// - 不 import 其他模組：只用查詢（photos.*、skills.bonus、occupation.month、economy.received／format、core.turn、core.people），
//   每一個都可以沒有載入；訂閱 contract_signed、contract_ended。
// - 收集 platformPages（參數 { platform, page, id }，值 PageValue）：首頁、私訊、開播這些頁由別的模組畫；群的三頁是 groups.ts 貢獻的。
// - 收費群（groups.ts；M9-groups、ADR 0059）：群就是帳務的那一筆固定收入，這裡只存傳過什麼；貢獻 incomeCare。

import type { GameModule, World } from '../../../kernel'
import { platformCommands } from './commands'
import { platformCrowds } from './crowd'
import { dataProblems, isCount, START_COUNTS } from './data'
import { emptyState, platformEvents } from './events'
import { groupCare, groupCommands, groupCrowd, groupEvents, groupGives, groupPages, groupPhotos, groupPrompt, groupRows } from './groups'
import { accountOf, accountsOn, crossed, findPlatform, growthOf, installedIds, paidOf, platforms, standingOf, stateOf } from './logic'
import { incomes, messagePages, photoActions, photoField, photosInUse, platformNotices, platformPanels } from './present'
import { platformPrompt } from './prompts'
import { numbersTick, platformSubscriptions } from './time'
import { PLATFORM_ID, type Account, type PlatformState } from './types'

export { PLATFORM_ID } from './types'
export type { Account, Crossed, PageValue, PlatformData, PlatformDef, PlatformState, Post } from './types'
export type { Standing } from './logic'

/** 開局就有的帳號與多裝的 App（world.start.modules.platform） */
function initState(world: World): PlatformState {
  const start = (world.start?.modules?.platform ?? {}) as { accounts?: Partial<Account>[]; installed?: string[] }
  const blank = (i: number) => ({ id: `pa:start${i}`, platform: '', name: '', fans: 0, likes: 0, warns: [], regulars: [], at: world.start?.time ?? 0 })
  return { ...emptyState(), installed: [...(start.installed ?? [])], accounts: (start.accounts ?? []).map((a, i) => {
    const account = { ...blank(i), ...structuredClone(a) }
    // 寫壞的數字（資料檢查會報）當 0，免得畫面與漲粉算出 NaN
    for (const [key] of START_COUNTS) if (account[key] !== undefined && !isCount(account[key])) account[key] = 0
    return account
  }) }
}

const copy = <T>(x: T): T | undefined => (x === undefined ? undefined : structuredClone(x))

export const platformModule: GameModule<PlatformState> = {
  id: PLATFORM_ID,
  name: '平台',
  tier: 'common',
  chapter: '10 章 §2–§4',
  dependencies: ['core.time', 'core.calendar', 'core.people', 'core.turn'],

  initState,
  checkData: dataProblems,
  events: { ...platformEvents, ...groupEvents },
  commands: [...platformCommands, ...groupCommands],
  ticks: [numbersTick],
  subscribe: platformSubscriptions,
  crowd: [...platformCrowds, groupCrowd],
  prompt: [...platformPrompt, ...groupPrompt],

  queries: {
    /** () → 全部的平台（含清單外的、住在訊息 App 裡的），沒寫的係數補上預設 */
    list: (ctx) => structuredClone(platforms(ctx)),
    /** (id、名稱或別名) → 那一個；沒有時 undefined */
    find: (ctx, ref) => copy(findPlatform(ctx, ref)),
    /** () → 裝好的平台 id */
    installed: (ctx) => installedIds(ctx),
    /** (平台?) → 帳號 */
    accounts: (ctx, platform) => structuredClone(platform === undefined ? stateOf(ctx).accounts : accountsOn(ctx, findPlatform(ctx, platform)?.id ?? '')),
    account: (ctx, id) => copy(accountOf(ctx, id)),
    /** (帳號?) → 貼文，舊的在前 */
    posts: (ctx, account) => structuredClone(stateOf(ctx).posts.filter((p) => account === undefined || p.account === account)),
    /** (帳號 id) → { state, warns, until?, text } */
    standing: (ctx, id) => {
      const a = accountOf(ctx, id)
      return a && standingOf(ctx, a)
    },
    /** (帳號 id) → 漲粉的倍率 */
    growth: (ctx, id) => {
      const a = accountOf(ctx, id)
      return a ? growthOf(ctx, a.platform, a.fans) : 0
    },
    /** (帳號 id, 粉絲?) → { name, unit, joined, count, price, every }；平台沒有訂閱、粉絲不到門檻是 null */
    paid: (ctx, id, fans) => {
      const a = accountOf(ctx, id)
      return a ? paidOf(ctx, a, typeof fans === 'number' ? fans : a.fans) : null
    },
    /** (帳號 id, 尺度檔, { when, previewed }) → { warn?, stop?, text }；不改任何東西 */
    crossed: (ctx, id, level, o) => {
      const a = accountOf(ctx, id)
      return a ? crossed(ctx, a, Number(level), (o ?? { when: 'post' }) as { when: 'post' | 'live'; previewed?: boolean }) : { text: '' }
    },
    /** (選好的照片 id?) → 表單裡「從相簿選一張」那一欄；沒有相簿時 null */
    photoField: (ctx, value) => photoField(ctx, typeof value === 'string' ? value : undefined),
  },

  contributes: {
    notices: platformNotices,
    photoActions: (ctx, arg) => [...photoActions(ctx, arg), ...groupGives(ctx, arg)],
    photosInUse: (ctx) => [...photosInUse(ctx), ...groupPhotos(ctx)],
    incomes,
    incomeCare: groupCare,
    messagePages: (ctx, arg) => {
      const page = messagePages(ctx, arg)
      return page && groupRows(ctx, arg, page)
    },
    platformPages: groupPages,
  },

  // 和 phone 模組宣告同一個分頁：沒有載入 phone 時也建得起來
  tabs: [{ id: 'phone', title: '手機', icon: 'phone', order: 30, layout: 'device' }],
  panels: platformPanels,
}
