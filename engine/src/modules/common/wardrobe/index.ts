// wardrobe：衣櫃——分層穿著、額外服飾、凌亂、套裝、外觀衍生、服裝規範、洗衣（05 章 §4–§5；工單 M3-wardrobe；ADR 0031 §1–3、§13）。
// 題材模組，不寫世界觀名詞；部位、換裝分鐘數、洗衣地點、服裝規範在世界包的 world.modules.wardrobe，開局的穿著與套裝在 world.start.modules.wardrobe。
//
// - 穿在身上的物品一律在隨身容器（INV-48）：換上時送 move_item 搬到隨身；脫下時有包就收進包（留在隨身）、沒有包放進這裡的衣櫃、都沒有就拿在手上（commands.ts 開頭）。
//   同一個部位最多一件（部位資料標 many 的飾品、穿環可以好幾件）；洋裝這類 occupies 的部位一起佔用。物品被丟掉、送人、用掉、搬離隨身時自動脫下（訂閱 inventory 的事件）。
//   脫下類指令可以選填 to（「這裡」）與 where（位置描述）：正文寫把衣服丟在床上、扔在地上時，衣物直接放在場景中（inventory 的「這裡」容器），位置描述記在狀態的 placed
//   （物品還留在那個地點時，由貢獻點 itemStatus 給 AI 看；穿上或搬走就失效）。沒填就走上面的三步。
// - 外觀（wardrobe.appearance）不存進狀態，每次由穿著、物品標記、凌亂、額外服飾與貢獻點 appearance 衍生（INV-49）。
// - 衣物的狀態是 inventory 的「標記」（濕了、髒了、破了），不是數值；整套衣著的「凌亂」是一句話（決定 D1）。不做保暖、尺寸（決定 D17）。
// - 額外服飾不限筆數：「一般同時不超過 8 件」寫在指令的參數說明（提示詞），程式只有擋失控輸出的長度安全網（決定 D15 之後的 05 §4.1.1）。
// - 萃取記錄的穿脫（wear、take_off）不花時間、不檢查存取（ADR 0007）；它引起的 move_item 後續指令也當記錄（ADR 0030）。
//
// 貢獻點：
// - 收集 appearance（外觀）：無參數；值 { text: string; hidden?: boolean }。hidden 的只給 AI（寫進「旁人看不到」）；形狀不對的略過。
// - 貢獻 itemStatus（inventory 收集）：參數 itemId；穿著中 → { text: '穿著中', hideInCarried: true }，額外服飾的物品 → { text: '配戴中', hideInCarried: true }。
//
// 查詢（其他模組用「wardrobe.名稱」呼叫；回傳複本）：
//   appearance → Appearance；seen → string[]（旁人看得到的每一件與描述）；isWorn(itemId) → boolean；worn → WornEntry[]；presets → OutfitPreset[]；slots → { id, name }[]（部位）；
//   dressCheck(codeId) → { ok, problems: string[] } | null（沒有這條規範時 null；沒有 check 時 ok）；dressCodeHere → DressCode | null。
//
// 事件：outfit_changed、preset_saved、preset_deleted、extra_added、extra_removed、extra_expired、disarray_set。
// 指令：equip、unequip、equip_outfit、save_outfit_preset、delete_outfit_preset、remove_extra_wear、tidy_up、wash_clothes（L1）；
//   wear、take_off（萃取記錄）；add_extra_wear、set_disarray（L2）。

import type { GameModule } from '../../../kernel'
import { wardrobeCommands } from './commands'
import { dataOf, startOf, startPresets, startWorn, wardrobeDataProblems } from './data'
import { wardrobeEvents } from './events'
import { carriedId, invItem } from './inv'
import { appearanceOf, dressCheck, dressCodeHere, placementNote, seenOf, stateOf } from './look'
import { wardrobeActions, wardrobeExtraction, wardrobePanel, wardrobePrompt, wardrobeStatus, wardrobeTabs } from './present'
import { WARDROBE_ID } from './types'
import type { WardrobeState, WornEntry } from './types'

export { WARDROBE_ID } from './types'
export type {
  Appearance,
  DressCode,
  ExtraLayer,
  ExtraWear,
  OutfitPreset,
  SlotDef,
  StartPreset,
  WardrobeData,
  WardrobeStart,
  WardrobeState,
  WornEntry,
} from './types'

const clone = <T>(x: T): T => structuredClone(x)

function initState(world: Parameters<NonNullable<GameModule['initState']>>[0]): WardrobeState {
  return {
    worn: startWorn(world),
    extras: startOf(world).extras.map((x, i) => ({ ...clone(x), id: `ex0_${i + 1}` })),
    presets: startPresets(world),
  }
}

export const wardrobeModule: GameModule<WardrobeState> = {
  id: WARDROBE_ID,
  extractionGroup: 'look',
  name: '衣櫃',
  tier: 'common',
  chapter: '05 章',
  dependencies: ['core.time', 'inventory'],
  initState: (world) => initState(world),
  checkData: wardrobeDataProblems,
  events: wardrobeEvents,
  commands: wardrobeCommands,
  subscribe: [
    {
      // 穿著的物品被丟掉、送人、用完：自動脫下；額外服飾對應的物品不見了：拿掉
      id: 'wardrobe.item_gone',
      events: ['item_removed', 'item_given', 'item_used'],
      run(ctx, e) {
        const id = String(e.payload.id)
        // 還有剩（只減了數量）就不動
        if (invItem(ctx, id)) return
        const st = stateOf(ctx)
        const entry = st.worn.find((w) => w.item === id)
        if (entry) {
          const snap = e.payload.item as { name?: unknown } | undefined
          const name = typeof snap?.name === 'string' ? snap.name : id
          ctx.emit('outfit_changed', { on: [], off: [clone(entry)], names: { [id]: name }, reason: 'gone' })
        }
        for (const x of st.extras.filter((y) => y.item === id)) ctx.emit('extra_removed', { extra: clone(x), reason: 'gone' })
      },
    },
    {
      // 穿著的物品被搬離隨身（例：萃取「她把外套脫下放在椅子上」只送了 move_item）：自動脫下
      id: 'wardrobe.item_moved',
      events: ['item_moved'],
      run(ctx, e) {
        const id = String(e.payload.id)
        const entry = stateOf(ctx).worn.find((w) => w.item === id)
        if (!entry || String(e.payload.to) === carriedId(ctx)) return
        ctx.emit('outfit_changed', { on: [], off: [clone(entry)], names: { [id]: invItem(ctx, id)?.name ?? id }, reason: 'moved' })
      },
    },
  ],
  ticks: [
    {
      // 彩繪、貼紙這類會自己消失的額外服飾
      id: 'wardrobe.extras',
      interval: 'on_time_advance',
      run(ctx, span) {
        for (const x of stateOf(ctx).extras) {
          if (x.until === undefined || x.until > span.to) continue
          ctx.emit('extra_expired', { id: x.id, label: x.label })
        }
      },
    },
    {
      // 安全網（INV-48）：穿著的物品不見了、或不在隨身（後續指令被擋之類不該發生的情況）→ 脫下
      id: 'wardrobe.sync',
      interval: 'on_time_advance',
      run(ctx) {
        const carried = carriedId(ctx)
        const stray: WornEntry[] = stateOf(ctx).worn.filter((w) => invItem(ctx, w.item)?.container !== carried)
        for (const w of stray) ctx.emit('outfit_changed', { on: [], off: [clone(w)], names: { [w.item]: invItem(ctx, w.item)?.name ?? w.item }, reason: 'gone' })
      },
    },
  ],
  prompt: wardrobePrompt,
  extraction: wardrobeExtraction,
  tabs: wardrobeTabs,
  status: wardrobeStatus,
  panels: [wardrobePanel],
  actions: wardrobeActions,
  contributes: {
    itemStatus(ctx, itemId) {
      const id = String(itemId)
      const st = stateOf(ctx)
      if (st.worn.some((w) => w.item === id)) return { text: '穿著中', hideInCarried: true }
      if (st.extras.some((x) => x.item === id)) return { text: '配戴中', hideInCarried: true }
      // 脫下後放在場景中（例：床上）：還留在那裡時給 AI 看
      const note = placementNote(ctx, id)
      return note ? { text: `放在${note}` } : null
    },
  },
  queries: {
    appearance: (ctx) => appearanceOf(ctx),
    seen: (ctx) => seenOf(ctx),
    isWorn: (ctx, id) => stateOf(ctx).worn.some((w) => w.item === String(id)),
    worn: (ctx) => clone(stateOf(ctx).worn),
    presets: (ctx) => clone(stateOf(ctx).presets),
    slots: (ctx) => dataOf(ctx.world).slots.map(({ id, name }) => ({ id, name })),
    dressCheck: (ctx, id) => dressCheck(ctx, String(id)),
    dressCodeHere: (ctx) => clone(dressCodeHere(ctx)),
  },
}
