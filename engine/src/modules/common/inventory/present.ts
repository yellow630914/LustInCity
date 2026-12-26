// inventory 給 AI 與玩家看的內容：L3 實體 item 的名單、prompt 片段、萃取提示、面板。都是唯讀的。

import type { EntityKind, EntityRef, ExtractionHint, ModuleContext, PanelButtonDef, PanelDef, PanelRow, PanelSection, PromptFragment, TabDef } from '../../../kernel'
import { componentsOf, containerAccessible, containerName, itemAccessible, qtyText, statusOf, stateOf, tagsOf } from './access'
import { dataOf, defOf } from './data'
import { CARRIED, DETAIL_MAX } from './types'
import type { ItemInstance } from './types'

const accessibleItems = (ctx: ModuleContext) => stateOf(ctx).items.filter((i) => itemAccessible(ctx, i))

/** 括號附註：標記與收集到的附註（例：「濕了，穿著中」） */
const parens = (tags: string[]) => (tags.length ? `（${tags.join('，')}）` : '')

// ---- L3 實體 item（辨識與萃取名單） ----

export const itemKind: EntityKind = {
  kind: 'item',
  label: '物品',
  // 名稱長度的安全網（要寫多短寫在提示詞）
  nameMax: 40,
  // 兩件一樣的 T 恤可以並存
  sameName: 'allow',
  segment: 'events',
  fields: {
    description: { type: 'text', label: '描述', max: 300 },
    detail: { type: 'text', label: '顏色或細節', max: DETAIL_MAX },
    kind: { type: 'enum', label: '種類', options: ['衣物', '消耗品', '情趣用品', '其他'] },
    use: { type: 'enum', label: '用法', options: ['穿戴', '手持', '大件'] },
    power: { type: 'enum', label: '開關', options: ['有', '沒有'] },
    wear: { type: 'text', label: '穿在哪裡', max: 20 },
    style: { type: 'list', label: '風格', itemMax: 20 },
    exposure: { type: 'number', label: '暴露度', min: -100, max: 100, integer: true },
    formality: { type: 'number', label: '正式度', min: 0, max: 100, integer: true },
    quantity: { type: 'number', label: '數量', min: 1, integer: true },
    price: { type: 'number', label: '價格', min: 0, integer: true },
    from: { type: 'text', label: '來源', max: 60 },
  },
  // 名單：主角身邊與目前可存取的容器裡的物品；hint：容器名稱＋標記＋收集到的附註（例：「隨身，穿著中」）
  list(ctx): EntityRef[] {
    return accessibleItems(ctx).map((i) => ({
      id: i.id,
      name: i.name,
      aliases: [...(dataOf(ctx.world).items.find((d) => d.id === i.def)?.aliases ?? [])],
      hint: [containerName(ctx, i.container), ...tagsOf(ctx, i)].join('，'),
      origin: i.origin,
      // 隨身的優先
      rank: i.container === CARRIED ? 2 : 1,
    }))
  },
}

// ---- prompt 片段 ----

const INTENT_TEXT =
  '「隨身與這裡的物品」上沒有的雜物（喝完的空瓶、垃圾、店裡的擺設）不要送物品指令（use_item、move_item、discard_item），照玩家輸入讓正文寫就好。' +
  '玩家說要吃、要用或要送人的東西照舊送 use_item、give_item（同一句話裡剛買、剛拿到的也是；沒有就由遊戲擋下）。'

const label = (ctx: ModuleContext, i: ItemInstance, status = statusOf(ctx, i)) => `${i.name}${qtyText(i)}${parens(tagsOf(ctx, i, status))}`

export const inventoryPrompt: PromptFragment[] = [
  {
    // 正文：隨身的東西（穿在身上的由衣櫃寫，這裡不重複）
    id: 'inventory.carried',
    title: '隨身物品',
    tasks: ['narration'],
    placement: 'state',
    order: 35,
    render(ctx) {
      const lines = stateOf(ctx)
        .items.filter((i) => i.container === CARRIED)
        .map((i) => ({ i, status: statusOf(ctx, i) }))
        .filter((x) => !x.status.hideInCarried)
        .map((x) => label(ctx, x.i, x.status))
      return lines.length ? `隨身：${lines.join('、')}` : null
    },
  },
  {
    // 意圖解析與萃取：帶 id 的物品、容器與標記，指令的 item、to、mark 照這裡的寫
    id: 'inventory.ids',
    title: '物品與容器',
    tasks: ['intent', 'extraction'],
    placement: 'state',
    order: 36,
    render(ctx) {
      const st = stateOf(ctx)
      const items = accessibleItems(ctx).map((i) => `[${i.id}] ${i.name}${qtyText(i)}（${[containerName(ctx, i.container), ...tagsOf(ctx, i)].join('，')}）`)
      const boxes = st.containers.filter((c) => containerAccessible(ctx, c.id)).map((c) => `[${c.id}] ${c.name}${c.location ? '（在這裡）' : ''}`)
      const marks = dataOf(ctx.world).marks.map((m) => m.name)
      // 目錄裡的消耗品名稱：create_item 的名稱照這裡寫，use_item 才有目錄的效果
      const foods = dataOf(ctx.world)
        .items.filter((d) => !!(d.components ?? {}).consumable)
        .map((d) => d.name)
      return [
        `隨身與這裡的物品：${items.length ? items.join('、') : '（沒有）'}`,
        `容器：${boxes.join('、')}`,
        ...(marks.length ? [`標記：${marks.join('、')}`] : []),
        ...(foods.length ? [`目錄裡的消耗品（建立時名稱照這裡寫）：${foods.join('、')}`] : []),
      ].join('\n')
    },
  },
  {
    // 意圖解析：清單上沒有的東西（喝完的空瓶……）送指令只會被拒絕，正文得寫成沒做成（M6-WB-07）
    id: 'inventory.intent',
    title: '物品指令',
    tasks: ['intent'],
    placement: 'state',
    order: 36,
    render: () => INTENT_TEXT,
  },
]

const HINT: ExtractionHint = {
  id: 'inventory',
  segment: 'events',
  text: '正文裡主角拿到新東西用 create_item（目錄裡有的寫一樣的名稱，價格照正文與處境估）；用掉、丟掉、送人、放到別處用 use_item、discard_item、give_item、move_item（use_item 的精力、壓力效果由遊戲算，不要另外再記一次精力或壓力的變化）（被收走保管、之後會還的不是送人：查場或進門時登記的手機、錢包、證件，不用 give_item，也不用別的指令）；東西被弄濕、弄髒、弄破用 mark_item。門禁卡、證件、合約這類東西不要用 create_item。' +
    '主角買來當場吃掉、喝掉的東西（飯糰、咖啡……）：先 create_item，再 use_item（兩個都要記）；名稱有對應的「目錄裡的消耗品」時照目錄名稱寫（例：「便利店飯糰」，不要寫成「肉鬆飯糰」），遊戲才會算效果；目錄裡沒有的才自己取名。' +
    '主角這一輪自己花錢買到的，create_item 寫 bought（這樣東西一共花了多少元；不知道價錢寫 bought: true），而且一定同時送這筆付款：付了的用 spend（正文沒寫金額照 price），寫明還沒付、先欠著的用 owe。撿到、收到、別人送的或別人付錢的不寫 bought。停在結帳前、還沒結帳的不算買到，東西和錢都等付了的那一輪再記。',
}

export const inventoryExtraction: ExtractionHint[] = [
  {
    ...HINT,
    // 分組送：移動、弄髒弄濕在穿著與外觀那一組
    grouped: HINT.text.replace('放到別處用 use_item、discard_item、give_item、move_item', '用 use_item、discard_item、give_item').replace('東西被弄濕、弄髒、弄破用 mark_item。', ''),
  },
  { id: 'inventory.effects', segment: 'events', group: 'look', text: '', grouped: '吃了、喝了、用了東西恢復的精力與放鬆由遊戲算，不要另外記。' },
]

// ---- 面板 ----

/** 改資料（「編輯」打開時才顯示）：衣物的顏色或細節 */
const detailButton = (i: ItemInstance): PanelButtonDef => ({
  label: '改顏色或細節',
  command: 'set_item_detail',
  params: { item: i.id },
  ask: { param: 'detail', label: '顏色或細節', placeholder: '例：墨綠滾金邊', ...(i.detail ? { value: i.detail } : {}) },
})

/** 「放進〈容器〉」按鈕最多幾個 */
const MOVE_BUTTONS = 3

/**
 * 分頁（ADR 0035）：物品面板自己一頁「物品」。隨身的東西、容器、消耗品不只是衣物；要和衣櫃放一起的世界，
 * 在世界包寫 tabs.assign：{ "inventory.items": "clothing" }
 */
export const inventoryTabs: TabDef[] = [{ id: 'items', title: '物品', icon: 'backpack', order: 35 }]

/** 圖示格子上的 emoji：照元件，不看名稱 */
const SLOT_GLYPH: Record<string, string> = { top: '👕', bottom: '👖', dress: '👗', outerwear: '🧥', legwear: '🧦', shoes: '👟', underwear_top: '🎽', underwear_bottom: '🩲', bag: '👜' }
function glyphOf(ctx: ModuleContext, i: ItemInstance): string {
  const own = defOf(ctx.world, i.def)?.glyph
  if (own) return own
  const c = componentsOf(ctx, i)
  if (c.wearable) return SLOT_GLYPH[[(c.wearable as { slot?: unknown }).slot].flat().map(String)[0] ?? ''] ?? '💍'
  if (c.consumable) return '🥤'
  return c.bulky ? '🪑' : '📦'
}

export const inventoryPanel: PanelDef = {
  id: 'inventory.items',
  title: '物品',
  icon: 'backpack',
  toolbar: true,
  order: 40,
  tab: 'items',
  render(ctx) {
    const st = stateOf(ctx)
    const here = st.containers.filter((c) => c.id !== CARRIED && containerAccessible(ctx, c.id))
    const sections: PanelSection[] = []

    // 正在穿的、配戴的另外收一節（換穿在主角頁）
    const isOn = (i: ItemInstance) => i.container === CARRIED && statusOf(ctx, i).hideInCarried
    const carried: PanelRow[] = st.items
      .filter((i) => i.container === CARRIED && !isOn(i))
      .map((i): PanelRow => {
        const status = statusOf(ctx, i)
        const tags = tagsOf(ctx, i, status)
        const buttons: NonNullable<PanelRow['buttons']> = []
        if (componentsOf(ctx, i).consumable) buttons.push({ label: '使用', command: 'use_item', params: { item: i.id } })
        buttons.push({ label: '丟掉', command: 'discard_item', params: { item: i.id } })
        if (!componentsOf(ctx, i).bulky) for (const c of here.slice(0, MOVE_BUTTONS)) buttons.push({ label: `放進${c.name}`, command: 'move_item', params: { item: i.id, to: c.id } })
        if (componentsOf(ctx, i).wearable) buttons.push(detailButton(i))
        return { id: i.id, name: i.name, glyph: glyphOf(ctx, i), text: `${i.name}${qtyText(i)}`, ...(tags.length ? { sub: tags.join('，') } : {}), ...(buttons.length ? { buttons } : {}) }
      })
    sections.push({ id: 'carried', title: '隨身', layout: 'tiles', rows: carried.length ? carried : [{ id: 'none', text: '身上沒有東西', muted: true }] })

    for (const c of here) {
      const rows = st.items
        .filter((i) => i.container === c.id)
        .map((i): PanelRow => {
          const tags = tagsOf(ctx, i)
          return { id: i.id, name: i.name, glyph: glyphOf(ctx, i), text: `${i.name}${qtyText(i)}`, ...(tags.length ? { sub: tags.join('，') } : {}), buttons: [...(componentsOf(ctx, i).bulky ? [{ label: '丟掉', command: 'discard_item', params: { item: i.id } }] : [{ label: '拿出來', command: 'move_item', params: { item: i.id, to: CARRIED } }]), ...(componentsOf(ctx, i).wearable ? [detailButton(i)] : [])] }
        })
      if (rows.length) sections.push({ id: `box:${c.id}`, title: c.name, layout: 'tiles', rows })
    }

    const on = st.items.filter(isOn).map((i): PanelRow => {
      const tags = tagsOf(ctx, i, statusOf(ctx, i))
      return { id: i.id, name: i.name, glyph: glyphOf(ctx, i), text: `${i.name}${qtyText(i)}`, ...(tags.length ? { sub: tags.join('，') } : {}), ...(componentsOf(ctx, i).wearable ? { buttons: [detailButton(i)] } : {}) }
    })
    if (on.length) sections.push({ id: 'on', title: '身上穿的', collapsed: true, rows: on })

    const away = st.items.filter((i) => !itemAccessible(ctx, i)).map((i): PanelRow => ({ id: i.id, glyph: glyphOf(ctx, i), text: `${i.name}${qtyText(i)}`, sub: containerName(ctx, i.container), muted: true }))
    if (away.length) sections.push({ id: 'away', title: '別處', layout: 'tiles', collapsed: true, rows: away })
    return sections
  },
}
