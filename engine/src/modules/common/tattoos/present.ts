// 給 AI 與玩家看的內容。

import type { ModuleContext, PanelDef, PanelRow, PanelSection, PromptFragment } from '../../../kernel'
import { MINUTES_PER_DAY } from '../../../kernel'
import { dataOf, KINDS, money, SIZES, stickersOf, studioHere, tattoosOf, type Kind, type Spot, type TattooView } from './logic'

/** 身上還沒有刺青與紋身時，這一輪說到或寫到這些字才送萃取的說明 */
const WORDS = ['刺青', '紋身', '纹身', '刺了', '刺上', '貼紙', '雷射', '海娜', '彩繪']

const line = (t: TattooView) => `${t.spot.name}：${t.text}`

/** 貢獻點 appearance：看得到的與被衣物遮住的分開 */
export function looks(ctx: ModuleContext): { text: string; hidden?: true }[] {
  const all = tattoosOf(ctx)
  return [false, true].flatMap((hidden) =>
    (['ink', 'temp'] as const).flatMap((kind) => {
      const list = all.filter((t) => t.kind === kind && t.covered === hidden)
      return list.length ? [{ text: `${KINDS[kind]}（${list.map(line).join('；')}）`, ...(hidden ? { hidden: true as const } : {}) }] : []
    }),
  )
}

const spotNames = (ctx: ModuleContext) => dataOf(ctx.world).spots.map((s) => s.name).join('、')

function priceText(ctx: ModuleContext): string {
  const { prices } = dataOf(ctx.world)
  return `刺青${SIZES.map((s) => `${s} ${money(ctx, prices.ink[s])}`).join('、')}；畫的紋身 ${money(ctx, prices.temp)}；除掉一處 ${money(ctx, prices.clear)}`
}

export const tattooPrompt: PromptFragment[] = [
  {
    id: 'tattoos.studio',
    title: '刺青店',
    tasks: ['narration'],
    placement: 'state',
    order: 38,
    render: (ctx) =>
      studioHere(ctx)
        ? `這裡可以刺青：${priceText(ctx)}。改圖、蓋掉舊的也做。`
        : null,
  },
  {
    id: 'tattoos.intent',
    title: '刺青與紋身',
    tasks: ['intent'],
    placement: 'state',
    order: 38,
    render(ctx) {
      const stickers = stickersOf(ctx)
      const lines: string[] = []
      if (studioHere(ctx))
        lines.push(
          `玩家決定在這裡刺青、改圖、除掉，或畫紋身，而且圖案與位置都說定了（正文剛提的，玩家回「好」也算）→ get_tattoo { kind: 刺青／紋身, spot, text: 做好之後那裡看起來是什麼（只寫圖案與顏色，像圖冊上的圖案名稱；不寫位置、不寫「加」「改」）, size: 小／中／大, cleared: 除掉寫 true }。只是看圖、問價、還沒說位置或圖案的不送（不要自己編圖案）；猶豫的標 "ask": true。錢由遊戲扣，不要另外送花錢的指令。`,
        )
      if (stickers.length) lines.push(`玩家把紋身貼紙貼在身上 → apply_sticker { item, spot }，不要送 use_item、add_extra_wear。身邊的貼紙：${stickers.map((s) => `[${s.id}] ${s.name}`).join('、')}`)
      if (!lines.length) return null
      const mine = tattoosOf(ctx).map((t) => `${KINDS[t.kind]}——${line(t)}`)
      return [...lines, `spot 照這裡寫：${spotNames(ctx)}`, ...(mine.length ? [`身上已經有的：${mine.join('；')}`] : [])].join('\n')
    },
  },
  {
    id: 'tattoos.extraction',
    group: 'look',
    title: '刺青與紋身',
    tasks: ['extraction'],
    placement: 'state',
    order: 38,
    render(ctx, group) {
      // 身上有的一律送：正文改、洗掉時不一定寫到那幾個字
      if (!tattoosOf(ctx).length && ctx.query<boolean>('core.turn.mentions', WORDS) !== true) return null
      const now = tattoosOf(ctx).map((t) => `${KINDS[t.kind]}——${line(t)}`)
      return [
        `主角身上的刺青與紋身：${now.join('；') || '（沒有）'}`,
        `正文寫到主角身上多了、改了或除掉刺青、紋身 → record_tattoo { kind, spot, text }。kind 只寫「刺青」或「紋身」兩個字（刺青一直留著；貼的、畫的是紋身，幾天就掉）。`,
        `spot 照這裡寫：${spotNames(ctx)}。text 是那個位置現在完整的樣子，一句話（圖案、大小、顏色）；整個除掉了寫 cleared: true、不寫 text。`,
        `只是打聽、看圖案、還沒刺完的不記；別人身上的不記。`,
        group ? '刺青與紋身不要再用 note_body_change、add_status_tag 記。' : `刺青與紋身不要再用 note_body_change、add_status_tag、create_item 或 record_treatment 記（還沒貼的紋身貼紙是物品，create_item 的 kind 寫「消耗品」）。`,
      ].join('\n')
    },
  },
]

// ---- 面板 ----

const left = (ctx: ModuleContext, t: TattooView) => (t.until === undefined ? 0 : Math.max(1, Math.ceil((t.until - ctx.state.time) / MINUTES_PER_DAY)))

/** 身上的：刺青只能看，紋身可以清空 */
function row(ctx: ModuleContext, t: TattooView): PanelRow {
  const days = left(ctx, t)
  return {
    id: `${t.kind}:${t.spot.id}`,
    label: t.spot.name,
    text: t.text,
    tags: [KINDS[t.kind], ...(days ? [`還有 ${days} 天`] : []), ...(t.covered ? ['被衣服遮住'] : [])],
    ...(t.kind === 'temp' ? { buttons: [{ label: '清空', command: 'clear_temp_tattoo', params: { spot: t.spot.id } }] } : {}),
  }
}

/** 問位置：建議的在前，其他的接著列；也可以自己寫 */
function askSpot(ctx: ModuleContext, suggested: string[] = []) {
  const { spots } = dataOf(ctx.world)
  const first = suggested.flatMap((id): Spot[] => spots.filter((s) => s.id === id))
  return { param: 'spot', label: '在哪個位置', placeholder: '例：腳踝', options: (first.length ? first : spots).map((s) => s.name) }
}

const bodyPanel: PanelDef = {
  id: 'tattoos.body',
  title: '刺青與紋身',
  icon: 'heart',
  tab: 'condition',
  order: 35,
  when: (ctx) => tattoosOf(ctx).length > 0 || stickersOf(ctx).length > 0,
  render(ctx) {
    const mine = tattoosOf(ctx)
    const stickers = stickersOf(ctx)
    return [
      { id: 'mine', note: mine.length ? '刺青要到刺青店或在故事裡改；紋身按「編輯」可以清空' : undefined, rows: mine.length ? mine.map((t) => row(ctx, t)) : [{ id: 'none', text: '身上還沒有', muted: true }] },
      ...(stickers.length
        ? [{
            id: 'stickers',
            title: '紋身貼紙',
            note: `貼上後 ${dataOf(ctx.world).days} 天自己消失；同一個位置會換成新的`,
            rows: stickers.map((s) => ({ id: s.id, label: s.name, text: s.quantity > 1 ? `×${s.quantity}` : undefined, buttons: [{ label: '貼上', command: 'apply_sticker', params: { item: s.id }, ask: askSpot(ctx, dataOf(ctx.world).designs.find((d) => s.text.startsWith(d.text))?.spots) }] })),
          }]
        : []),
    ].map(tidy)
  },
}

/** 店裡：身上已經有的（改圖、除掉），與圖案目錄（分類收起來） */
const studioPanel: PanelDef = {
  id: 'tattoos.studio',
  title: '刺青店',
  icon: 'heart',
  tab: 'condition',
  toolbar: true,
  order: 34,
  when: studioHere,
  render(ctx) {
    const { designs, prices } = dataOf(ctx.world)
    const button = (label: string, kind: Kind, params: object, ask: object) => ({ label, command: 'get_tattoo', params: { kind, ...params }, ask: ask as never })
    const groups = [...new Set(designs.map((d) => d.group ?? '圖案'))]
    const mine = tattoosOf(ctx)
    return [
      { id: 'prices', note: '想要別的圖案、大小或顏色，直接打字說', rows: [{ id: 'list', text: priceText(ctx) }] },
      ...(mine.length
        ? [{
            id: 'mine',
            title: '身上的',
            rows: mine.map((t) => ({
              ...row(ctx, t),
              buttons: [button(t.kind === 'ink' ? '改圖' : '重畫', t.kind, { spot: t.spot.id }, { param: 'text', label: '改成什麼圖案', value: t.text }), { label: '除掉', command: 'get_tattoo', params: { kind: t.kind, spot: t.spot.id, cleared: true } }],
            })).map((r, i) => (mine[i]!.kind === 'temp' ? { ...r, buttons: [r.buttons[0]!, ...(row(ctx, mine[i]!).buttons ?? [])] } : r)),
          }]
        : []),
      ...groups.map((g) => ({
        id: `designs:${g}`,
        title: g,
        collapsed: true,
        rows: designs.flatMap((d, i) =>
          (d.group ?? '圖案') !== g
            ? []
            : [{ id: `d${i}`, label: d.text, text: `${d.size ?? '小'}，${money(ctx, prices.ink[d.size ?? '小'])}`, buttons: [button('刺', 'ink', { text: d.text }, askSpot(ctx, d.spots)), button('畫紋身', 'temp', { text: d.text }, askSpot(ctx, d.spots))] }],
        ),
      })),
    ].map(tidy)
  },
}

/** 主角頁的一頁：每個位置一格，沒有圖案的也列 */
const spotsPanel: PanelDef = {
  id: 'tattoos.spots',
  title: '刺青與紋身',
  icon: 'heart',
  hero: { title: '刺青紋身', only: true },
  tab: 'condition',
  order: 36,
  render(ctx) {
    const { spots } = dataOf(ctx.world)
    const mine = tattoosOf(ctx).map((t) => ({ ...row(ctx, t), slot: [t.spot.id] }))
    const part = (id: string, title: string, list: Spot[], collapsed?: true): PanelSection[] =>
      list.length ? [{ id, title, layout: 'slots', slots: list.map((s) => ({ id: s.id, name: s.name })), ...(collapsed ? { collapsed } : {}), rows: mine.filter((r) => list.some((s) => s.id === r.slot[0])) }] : []
    const stickers = (bodyPanel.render(ctx) ?? []).filter((s) => s.id === 'stickers')
    return [...part('spots', '身上的位置', spots.filter((s) => !s.intimate)), ...part('intimate', '私密的位置', spots.filter((s) => s.intimate), true), ...stickers]
  },
}

/** 拿掉沒有值的 note */
const tidy = (s: PanelSection): PanelSection => {
  if (s.note === undefined) delete s.note
  for (const r of s.rows) if (r.text === undefined) delete r.text
  return s
}

export const tattooPanels: PanelDef[] = [studioPanel, bodyPanel, spotsPanel]
