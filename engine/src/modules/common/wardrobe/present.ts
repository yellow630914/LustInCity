// wardrobe 給 AI 與玩家看的內容：prompt 片段、萃取提示、狀態欄、面板、地點動作。都是唯讀的。

import type { ActionDef, ExtractionHint, ModuleContext, PanelDef, PanelRow, PanelSection, PromptFragment, StatusGroup, StatusItem, TabDef } from '../../../kernel'
import { inLaundry, washTargets } from './commands'
import { dataOf, resolveSlots, slotById } from './data'
import { containerName, invAccessible, invItem, invItems, invMarks, wearableOf } from './inv'
import { DETAILS_MAX, appearanceOf, descriptionOf, dressCodeHere, extraText, markedName, placementNote, stateOf, wornViews } from './look'
import type { WardrobeData } from './types'

const slotName = (data: WardrobeData, id: string | undefined) => (id ? (slotById(data, id)?.name ?? id) : '')

// ---- prompt 片段 ----


/** 身上每一件的描述：名稱看不出來的細節（使用者決定 2026-12-24）；沒有描述的不列 */
function wornDetails(ctx: ModuleContext): string | null {
  const list = wornViews(ctx).flatMap((v) => {
    const text = descriptionOf(ctx, v.entry.item)
    return text ? [`${v.name}${v.visible ? '' : '（旁人看不到）'}——${text}`] : []
  })
  return list.length ? `身上每一件的樣子（顏色和上面括號寫的不同時，照括號；平常不用寫衣服，只有換裝、被看到或碰到時才寫）：${list.slice(0, DETAILS_MAX).join('；')}` : null
}

export const wardrobePrompt: PromptFragment[] = [
  {
    // 正文：主角現在的模樣（外觀是衍生的，每次重算）
    id: 'wardrobe.look',
    title: '衣著',
    tasks: ['narration'],
    placement: 'state',
    order: 30,
    render(ctx) {
      const a = appearanceOf(ctx)
      const lines = [`主角的模樣：${a.text}`]
      const hidden = [a.hidden, ...a.hiddenLooks].filter(Boolean).join('、')
      if (hidden) lines.push(`（只有你知道、旁人看不到：${hidden}）`)
      const details = wornDetails(ctx)
      if (details) lines.push(details)
      const code = dressCodeHere(ctx)
      if (code) lines.push(`這裡的服裝要求：${code.text}`)
      return lines.join('\n')
    },
  },
  {
    // 意圖解析與萃取：帶 id 的穿著、額外服飾、套裝，指令的 item、extra、preset 照這裡的寫
    id: 'wardrobe.ids',
    title: '穿著與套裝',
    tasks: ['intent', 'extraction'],
    placement: 'state',
    order: 31,
    render(ctx) {
      const data = dataOf(ctx.world)
      const st = stateOf(ctx)
      const lines: string[] = []
      // 逐部位列出（部位：名稱 [id]），萃取對照正文判斷哪些要記 wear、take_off、discard_item
      const worn = wornViews(ctx).map((v) => `- ${v.entry.slots.map((s) => slotName(data, s)).join('、')}：${v.label} [${v.entry.item}]`)
      lines.push(worn.length ? `主角目前穿著（部位：衣物 [id]）：\n${worn.join('\n')}` : '主角目前穿著：沒有穿衣服')
      if (st.extras.length) lines.push(`額外：${st.extras.map((x) => `[${x.id}] ${extraText(x)}`).join('、')}`)
      if (st.presets.length) lines.push(`套裝：${st.presets.map((p) => `[${p.id}] ${p.name}`).join('、')}`)
      // 主要的部位在前，內層（layer 0）在後
      const names = [...data.slots].sort((a, b) => Number(a.layer === 0) - Number(b.layer === 0)).map((s) => s.name)
      lines.push(`穿著部位：${names.join('、')}`)
      return lines.join('\n')
    },
  },
]

const DISCARD_HINT = '衣物丟掉、扔進垃圾桶用 discard_item（引擎會自動脫下，不必再記 take_off）。'

const HINT: ExtractionHint = {
  id: 'wardrobe',
  segment: 'events',
  text:
    '主角的衣著：只記這一輪結束時的結果，和「主角目前穿著」比對，不同的才記，中間穿了又脫、脫了又穿的不用記。' +
    '最後穿著的用 wear（正文寫出的衣物逐件寫 item，只說換上某一套時用 preset），最後沒穿的用 take_off（例：正文寫回家換上睡衣，就脫下上班裝、穿上睡衣）。' +
    DISCARD_HINT +
    '脫下的衣服正文寫丟在床上、扔在地上、掛在椅背：take_off 加 to 填「這裡」，where 寫位置（例：床上），沒寫就不要填。' +
    '衣服弄濕、弄髒、扯破用 mark_item，衣著凌亂用 set_disarray，綁上、貼上、戴上難以歸類的東西用 add_extra_wear（一般同時不超過 8 件）。正文裡穿不在身邊的衣服是寫錯了，不要記。' +
    '飾品與穿環可以同時戴好幾件：多戴一件只記 wear，換掉或拿下的才記 take_off。身上還沒有洞的穿環，主角答應了才記。',
}

export const wardrobeExtraction: ExtractionHint[] = [
  // 分組送：丟掉、送人在錢與東西那一組記
  { ...HINT, grouped: HINT.text.replace(DISCARD_HINT, '衣物丟掉、送人的由遊戲脫下，不必記。') },
]

// ---- 狀態欄 ----

/** 分頁（ADR 0035）：狀態欄群組與衣櫃面板都在「衣著」 */
export const wardrobeTabs: TabDef[] = [{ id: 'clothing', title: '衣著', icon: 'shirt', order: 30 }]

export const wardrobeStatus: StatusGroup[] = [
  {
    id: 'wardrobe',
    title: '形象',
    icon: 'shirt',
    order: 30,
    tab: 'clothing',
    panel: 'wardrobe.closet',
    render(ctx) {
      const a = appearanceOf(ctx)
      const items: StatusItem[] = [{ label: '服裝', text: a.outfit }]
      if (a.extras.length) items.push({ label: '配戴', kind: 'tags', tags: a.extras })
      if (a.disarray) items.push({ label: '衣著', text: a.disarray })
      if (a.styleTags.length) items.push({ label: '氣質', text: a.styleTags.join('、') })
      return items
    },
  },
]

// ---- 面板 ----

const OFF_BUTTON = { label: '脫下', command: 'unequip' } as const

export const wardrobePanel: PanelDef = {
  id: 'wardrobe.closet',
  title: '衣櫃',
  icon: 'shirt',
  toolbar: true,
  hero: { title: '穿著' },
  order: 30,
  tab: 'clothing',
  render(ctx: ModuleContext): PanelSection[] {
    const data = dataOf(ctx.world)
    const st = stateOf(ctx)
    const sections: PanelSection[] = []

    // 現在穿著
    const now: PanelRow[] = wornViews(ctx).map((v) => ({
      id: `w:${v.entry.item}`,
      name: v.label,
      label: slotName(data, v.entry.slots[0]),
      slot: [...v.entry.slots],
      text: v.label,
      buttons: [{ ...OFF_BUTTON, params: { item: v.entry.item } }],
    }))
    for (const x of st.extras) now.push({ id: `x:${x.id}`, name: extraText(x), label: '配戴', text: extraText(x), buttons: [{ label: '拿掉', command: 'remove_extra_wear', params: { extra: x.id } }] })
    if (st.disarray) now.push({ id: 'disarray', label: '衣著', text: st.disarray, emphasis: 'warn', buttons: [{ label: '整理衣著', command: 'tidy_up' }] })
    sections.push({ id: 'worn', title: '現在穿著', layout: 'slots', slots: data.slots.map(({ id, name }) => ({ id, name })), rows: now.length ? now : [{ id: 'none', text: '沒有穿衣服', muted: true }] })

    // 套裝
    const presets: PanelRow[] = st.presets.map((p) => {
      const names: string[] = []
      const lacking: string[] = []
      let gone = 0
      for (const id of p.items) {
        const it = invItem(ctx, id)
        if (!it) {
          gone += 1
          continue
        }
        names.push(it.name)
        if (!invAccessible(ctx, id)) lacking.push(`${it.name}在${containerName(ctx, it.container)}`)
      }
      const missing = lacking.length + gone
      const sub = missing ? `缺 ${missing} 件${lacking.length ? `：${lacking.join('、')}` : ''}${gone ? `${lacking.length ? '、' : '：'}${gone} 件已經沒有了` : ''}` : undefined
      return {
        id: p.id,
        name: p.name,
        label: p.name,
        text: names.length ? names.join('、') : '（衣物都沒有了）',
        ...(sub ? { sub } : {}),
        buttons: [
          { label: '換上', command: 'equip_outfit', params: { preset: p.id } },
          { label: '刪除', command: 'delete_outfit_preset', params: { preset: p.id } },
        ],
      }
    })
    presets.push({
      id: 'save',
      text: '把現在的穿搭記成套裝',
      buttons: [{ label: '記下目前的穿搭', command: 'save_outfit_preset', ask: { param: 'name', label: '套裝名稱', kind: 'text', placeholder: '例：上班裝' } }],
    })
    sections.push({ id: 'presets', title: '套裝', rows: presets })

    // 可以換的衣物 / 不在身邊
    const wornIds = new Set(st.worn.map((w) => w.item))
    const here: PanelRow[] = []
    const away: PanelRow[] = []
    for (const it of invItems(ctx)) {
      if (wornIds.has(it.id)) continue
      const w = wearableOf(ctx, it.id)
      if (!w) continue
      const slots = resolveSlots(data, w.slot)
      if (!slots.length) continue
      const text = markedName(it, invMarks(ctx, it.id))
      const placed = placementNote(ctx, it.id)
      if (invAccessible(ctx, it.id))
        here.push({ id: it.id, name: it.name, label: slotName(data, slots[0]), slot: slots, text, ...(placed ? { sub: `放在${placed}` } : {}), buttons: [{ label: '穿上', command: 'equip', params: { item: it.id } }] })
      else away.push({ id: it.id, label: slotName(data, slots[0]), slot: slots, text, sub: `${containerName(ctx, it.container)}${placed ? `（${placed}）` : ''}`, muted: true })
    }
    if (here.length) sections.push({ id: 'available', title: '可以換的衣物', rows: here })
    if (away.length) sections.push({ id: 'away', title: '不在身邊', collapsed: true, rows: away })
    return sections
  },
}

// ---- 地點動作 ----

export const wardrobeActions: ActionDef[] = [
  { id: 'wardrobe.tidy', label: '整理衣著', command: 'tidy_up', icon: 'shirt', when: (ctx) => !!stateOf(ctx).disarray },
  { id: 'wardrobe.wash', label: '洗衣服', command: 'wash_clothes', icon: 'shirt', when: (ctx) => inLaundry(ctx) && washTargets(ctx).length > 0 },
]
