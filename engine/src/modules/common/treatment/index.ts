// treatment（題材模組）：療程卡（07 章 §4.3，已照 ADR 0048 §3–§5 簡化；dev/work/M8-treatment.md、M8-overview.md §4）。
//
// - 一個療程一張卡。玩家（按鈕、自己的話）與正文（寫主角做了，ADR 0068）都能接受：同一個決定（做「名稱」）只記一次，正文決定的通知玩家。
//   accept_treatment 一定有 confirm（猶豫的話先問，還在問的正文不能替他答）；帶 ask 的 decline_treatment 不執行；這一輪說不做的正文不能記。
// - 主角不知道的長期變化（secret）：直接開始、按天數慢慢變；玩家看到「原因不明」，只有正文與萃取看得到真相。
// - 接受了還沒做（pending、opAt）：不貢獻 bodyChanges、不算天數；正文寫做完（record_treatment 的 start 0）才開始。
// - 做完那一輪沒付清的記欠款；付清或欠款還掉前清單照列（debts.ts、logic.ts 的 unpaidOf）。
// - 慢慢變化：只算過了幾天（四格），貢獻 bodyChanges；部位的文字由核心的整理工作改寫，這裡不改。
// - 付掉的錢送 charge（once）；欠款由 owe 記，這裡只照總價核一次（debts.ts，訂閱 debt_noted）。沒有載入 economy 時照跑、不扣錢。
//   沒接受過的不扣錢，這一輪記下的欠款收回（void_debt）。前幾輪付過的又寫一次不扣、標一行。做完的療程玩家自己說要再做才另開（「（第二次）」）。
// - 保養與回診只提醒：行事曆一筆、過期 14 天內清單上一句（行程和卡的對齊在 visits.ts）。錢不夠不擋；沒有懲罰、標籤、數值、擲骰。
// - 資料（world.modules.treatment.clinics）只用來決定什麼時候放提示詞、給 AI 參考價錢。
// 不 import 其他模組：只用查詢（core.space、core.turn、core.calendar、economy）與後續指令（charge、owe、行事曆）。
// 貢獻：heldMoney（economy 收集）。

import type { BodyPartId, GameModule } from '../../../kernel'
import { treatmentCommands } from './commands'
import { dataProblems } from './data'
import { checkNoted, oweOnDone, settleAgain, unsettleAgain, voidDebts, voidDone } from './debts'
import { treatmentEvents } from './events'
import { CARE_WORDS, findRef, itemsOf, listed, money, progressText, stepOf, waiting, writtenStep, type DebtView } from './logic'
import { treatmentPanels, treatmentPrompt } from './present'
import { visitSubscription, visitTick } from './visits'
import { TREATMENT_ID, type Treatment, type TreatmentState } from './types'

export { TREATMENT_ID } from './types'
export type { Clinic, Treatment, TreatmentData, TreatmentState, TreatmentStatus } from './types'

export const treatmentModule: GameModule<TreatmentState> = {
  id: TREATMENT_ID,
  name: '療程',
  tier: 'common',
  chapter: '07 章 §4.3',
  dependencies: ['core.time', 'core.space', 'core.calendar', 'core.turn'],

  initState: () => ({ items: [] }),
  checkData: dataProblems,
  events: treatmentEvents,
  commands: treatmentCommands,
  prompt: treatmentPrompt,
  subscribe: [
    {
      id: 'treatment.debt',
      events: ['debt_noted'],
      run(ctx, e) {
        checkNoted(ctx, e.payload.debt as DebtView)
        voidDebts(ctx)
      },
    },
    // 一輪的最後（萃取的指令都跑完了）：這一輪做完、沒付清的記欠款
    { id: 'treatment.owe', events: ['record_written'], run: oweOnDone },
    { id: 'treatment.again', events: ['recorded_again'], run: (ctx, e) => settleAgain(ctx, String(e.payload.eventId)) },
    { id: 'treatment.unagain', events: ['undone'], run: (ctx, e) => unsettleAgain(ctx, String(e.payload.eventId)) },
    { id: 'treatment.unowe', events: ['treatment_reverted'], run: (ctx, e) => voidDone(ctx, e.payload.item as Treatment, e.payload.before as Treatment | undefined) },
    visitSubscription,
  ],
  ticks: [visitTick],

  queries: {
    /** () → 療程卡（複本） */
    items: (ctx) => structuredClone(itemsOf(ctx)),
  },

  contributes: {
    /** 之前就記好、還算數的（ADR 0068）：清單上已接受的 */
    standing: (ctx) =>
      listed(ctx)
        .filter((t) => t.status === 'accepted')
        .map((t) => ({ id: t.id, what: `療程「${t.name}」`, ...(t.price ? { amount: money(ctx, t.price) } : {}) })),
    /** economy 收集：還在問要不要做、或剛說不做的療程要多少錢。cards 是確認卡上的指令；打字說不做的卡已經拿掉，價錢照事件認 */
    heldMoney(ctx, cards) {
      const priced = (t: { name: string; price?: number } | undefined, refused: boolean, event?: string) =>
        t?.price ? [{ amounts: [t.price], what: t.name, words: CARE_WORDS, refused, event }] : []
      const onCards = (cards as { command: { type: string; params: Record<string, unknown> }; refused: boolean; event?: string }[]).flatMap(({ command, refused, event }) =>
        command.type === 'accept_treatment' ? priced(findRef(ctx, command.params.treatment), refused, event) : [],
      )
      const turnedDown = ctx.state.events.flatMap((e) => {
        if (e.turn !== ctx.state.turn || e.type !== 'treatment_declined') return []
        const card = ctx.state.events.filter((x) => x.type === 'treatment_recorded' && (x.payload.item as Treatment).id === e.payload.id).at(-1)
        return priced(card?.payload.item as Treatment | undefined, true, e.id)
      })
      return [...onCards, ...turnedDown]
    },
    /**
     * core.people 收集：已接受、有部位與效果的卡。停掉的只在停住那一格還沒寫進部位時列一次
     * （之後不列：不然那幾個部位會一直當成「正在變化」每輪送）
     */
    bodyChanges: (ctx) =>
      itemsOf(ctx).flatMap((t) => {
        if (!t.effect || !t.parts?.length || t.status === 'proposed' || waiting(t)) return []
        const step = stepOf(ctx, t)
        if (t.status === 'stopped' && step <= writtenStep(ctx, t)) return []
        return [{ key: t.id, parts: [...t.parts] as BodyPartId[], text: t.effect, step, line: progressText(ctx, t), turn: t.changedTurn ?? 0 }]
      }),
  },

  // 分頁（ADR 0035）：和身體狀態同一頁
  tabs: [{ id: 'condition', title: '角色狀態', icon: 'heart', order: 10 }],
  panels: treatmentPanels,
}
