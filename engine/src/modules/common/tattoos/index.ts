// tattoos（題材模組）：刺青與紋身（07 章 §2.8）。
//
// - 附在身體位置上的欄位：每個位置一欄刺青（一直留著）、一欄紋身（幾天後自己消失）。內容是一句話。
// - 刺青：玩家到店裡刺、改、除掉，或由正文帶動；面板只能看。紋身：隨時可以清空，用貼紙、到店裡或由正文換。
// - 看不看得到照現在的穿著算，走貢獻點 appearance 給正文（遮住的標 hidden）。只影響描寫，沒有數值。
// 不 import 其他模組：只用查詢（wardrobe.worn、inventory.*、core.turn、core.space、hours、economy）與後續指令（charge、use_item）。

import type { GameModule } from '../../../kernel'
import { heldTattoos, tattooCommands, tattooEvents } from './commands'
import { dataProblems, tattooLists, TATTOOS_ID, tattoosOf, type TattoosState } from './logic'
import { looks, tattooPanels, tattooPrompt } from './present'

export { TATTOOS_ID } from './logic'
export type { TattoosState } from './logic'

export const tattoosModule: GameModule<TattoosState> = {
  id: TATTOOS_ID,
  extractionGroup: 'look',
  name: '刺青與紋身',
  tier: 'common',
  chapter: '07 章 §2.8',
  dependencies: ['core.turn'],
  initState: () => ({ ink: {}, temp: {} }),
  checkData: (world) => dataProblems(world.modules?.[TATTOOS_ID]),
  lists: tattooLists,
  events: tattooEvents,
  commands: tattooCommands,
  ticks: [
    {
      id: 'tattoos.fade',
      interval: 'on_time_advance',
      run(ctx, span) {
        for (const t of tattoosOf(ctx)) if (t.until !== undefined && t.until <= span.to) ctx.emit('tattoo_faded', { kind: t.kind, spot: t.spot.id, name: t.spot.name })
      },
    },
  ],
  queries: {
    /** () → 一直留著、不在私密位置的刺青（「腳踝：細線玫瑰，黑灰」）；形象圖用 */
    lines: (ctx) => tattoosOf(ctx).filter((t) => t.kind === 'ink' && !t.spot.intimate && !t.covered).map((t) => `刺青（${t.spot.name}）：${t.text}`),
  },
  contributes: {
    appearance: (ctx) => looks(ctx),
    /** economy 收集：還在問要不要刺、或剛說不刺的要多少錢 */
    heldMoney: (ctx, cards) => heldTattoos(ctx, cards as { command: { type: string; params: Record<string, unknown> }; refused: boolean; event?: string }[]),
  },
  prompt: tattooPrompt,
  tabs: [{ id: 'condition', title: '角色狀態', icon: 'heart', order: 10 }],
  panels: tattooPanels,
}
