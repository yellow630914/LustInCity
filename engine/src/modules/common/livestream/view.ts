// 畫面（dev/work/M9-livestream.md §7）：直播中與看直播的全螢幕畫面、下播的結算、平台 App 的開播頁、「直播中」分頁的卡片。

import { clipText, type AppBlock, type AppButton, type AppCard, type AppField, type ModuleContext, type SceneScreen, type SideLine } from '../../../kernel'
import { restOf } from './host'
import { dataOf } from './data'
import {
  LEVEL_NAMES, accountsOf, canLive, clockOf, commas, hosting, money, onAir, placeName, platformOf, rigHere, standingOf, stateOf, stopped, str, watching, type Platform,
  gearHere, type GearHere,
} from './logic'
import { HOST_MODE, QUICK_MAX, WATCH_MODE, type GearSlot, type Live, type LiveKind, type LiveSegment, type LiveSummary } from './types'
import { freshGifts, giftLabel } from './watch'

const gaugeLines = (p: Platform | undefined) => [
  ...(p?.warn ? [{ at: p.warn, label: '警告', tone: 'warn' as const }] : []),
  ...(p?.ban ? [{ at: p.ban, label: '停用', tone: 'danger' as const }] : []),
]

function gauge(p: Platform | undefined, at: number | undefined): Extract<AppBlock, { kind: 'gauge' }> | undefined {
  const lines = gaugeLines(p)
  if (!lines.length) return undefined
  const text = at ? `這一段是${LEVEL_NAMES[at - 1]}` : `${lines.map((l) => `${LEVEL_NAMES[l.at - 1]}會${l.label}`).join('、')}`
  return { kind: 'gauge', steps: LEVEL_NAMES.length, ...(at ? { at } : {}), lines, text }
}

const title = (i: number, s: LiveSegment, ctx: ModuleContext) => `第 ${i + 1} 段 · ${clockOf(ctx, s.at)} · ${LEVEL_NAMES[s.level - 1]}`
const gifts = (ctx: ModuleContext, s: LiveSegment): SideLine[] =>
  s.tips.map((t) => ({ who: t.who, text: t.gift ? `送了${t.gift}` : '打賞了', kind: 'gift' as const, amount: money(ctx, t.amount), value: t.amount, ...(t.regular ? { regular: true as const } : {}) }))

/** 這一場送最多的前三名與金額 */
function topGivers(ctx: ModuleContext, last: LiveSummary): string {
  const given = (who: string) => last.segments.flatMap((s) => s.tips).reduce((n, t) => (t.who === who ? n + t.amount : n), 0)
  return last.top.map((who) => `${who} ${money(ctx, given(who))}`).join('、')
}

/** 剛下播的那一輪：整場的數字（打賞是平台上的金額，實拿是抽成之後入帳的），再一段一行 */
function settlement(ctx: ModuleContext): SceneScreen | null {
  const last = stateOf(ctx).last
  if (!last || last.turn !== ctx.state.turn) return null
  const warns = last.segments.flatMap((s) => s.notes ?? [])
  const cards: NonNullable<SceneScreen['cards']> = [
    ...(last.top.length ? [{ id: 'top', title: '送最多的', text: topGivers(ctx, last), tone: 'info' as const }] : []),
    ...(warns.length ? [{ id: 'warns', title: '這一場的警告', text: warns.join('；'), tone: 'warn' as const }] : []),
  ]
  return {
    title: '直播結束',
    stats: [
      { label: '時長', value: `${last.minutes} 分鐘` },
      { label: '本場打賞', value: last.tips },
      { label: '平台抽成', value: last.cut },
      { label: '實拿', value: last.pay },
      { label: '新增粉絲', value: last.fans },
      ...(last.joins.length ? [{ label: '新訂閱（每月入帳）', value: last.joins.length }] : []),
      { label: '最高觀眾', value: last.viewers },
    ],
    ...(cards.length ? { cards } : {}),
    rows: last.segments.map((s, i) => ({
      id: String(i),
      label: title(i, s, ctx),
      text: `觀眾約 ${commas(s.viewers[1])} 人${s.line ? `；${s.line}` : ''}`,
      side: `打賞 ${money(ctx, s.revenue)}`,
      lines: gifts(ctx, s),
    })),
  }
}

function chips(ctx: ModuleContext, live: Live): { label: string; text: string }[] {
  const tipper = [...live.segments].reverse().find((s) => s.tips.length)?.tips[0]?.who
  const kind = dataOf(ctx.world).kinds.find((k) => k.id === live.kind)?.label
  return [...(tipper ? [`回${tipper}`] : []), '謝謝大家送的禮物', '聊聊今天的事', ...(kind ? [`繼續${kind}`] : [])].map((t) => ({ label: t, text: t }))
}

export function hostView(ctx: ModuleContext): SceneScreen | null {
  if (ctx.scene.current?.mode !== HOST_MODE) return settlement(ctx)
  const live = hosting(ctx)
  if (!live) return null
  const p = platformOf(ctx, live.platform)
  const latest = live.segments.at(-1)
  const total = live.segments.reduce((t, s) => t + s.revenue, 0)
  const rest = restOf(ctx, live)
  const planned = (live.until ?? 0) > ctx.state.time ? live.until! : undefined
  const left = (live.quick?.left ?? 0) > 0
  const bar = gauge(p, latest?.level)
  const buttons: AppButton[] = [{ label: '下播', run: 'turn', command: 'end_scene', tone: 'danger' }]
  if (rest) buttons.push({ label: left ? '當沒看見，把剩下的播完' : '快速播完剩下的', run: 'quiet', command: 'quick_rest' })
  const cards: NonNullable<SceneScreen['cards']> = [
    ...(latest?.event ? [{ id: latest.event.id, title: '突發事件', text: latest.event.text, tone: 'info' as const }] : []),
    ...(live.last ? [{ id: 'last', title: '最後警告', text: '再有一次就會切斷直播', tone: 'warn' as const }] : []),
  ]
  return {
    title: `直播中 · ${p?.name ?? live.platform}`,
    stats: [
      { label: '觀眾', value: latest?.viewers[1] ?? 0, from: latest?.viewers[0] ?? 0 },
      { label: '本場打賞', value: total, from: total - (latest?.revenue ?? 0), by: 'lines' },
    ],
    ...(bar ? { gauge: bar } : {}),
    ...(planned ? { progress: { label: `打算播到 ${clockOf(ctx, planned)}`, done: live.segments.length } } : {}),
    segments: live.segments.map((s, i) => ({ turn: s.turn, text: title(i, s, ctx) })),
    ...(cards.length ? { cards } : {}),
    chips: chips(ctx, live),
    buttons,
    placeholder: '跟聊天室說話，或寫你要做什麼',
  }
}

export function watchView(ctx: ModuleContext): SceneScreen | null {
  if (ctx.scene.current?.mode !== WATCH_MODE) return null
  const live = watching(ctx)
  if (!live) return null
  const mine: SideLine[] = freshGifts(ctx, live).map((g) => ({ who: ctx.state.protagonist.name, text: `送了${g.gift}`, kind: 'me', amount: money(ctx, g.amount), value: g.amount }))
  return {
    title: `${live.name}的直播`,
    stats: [{ label: '觀眾', value: live.viewers ?? 0 }],
    lines: mine,
    chips: ['主播好', '好好聽', '晚安'].map((t) => ({ label: t, text: t })),
    buttons: [{ label: '離開直播間', run: 'turn', command: 'end_scene' }],
    tools: dataOf(ctx.world).gifts.map((g) => ({ label: giftLabel(ctx, g), run: 'app', command: 'tip_host', params: { gift: g.name } })),
    placeholder: '打字就是留言',
  }
}

// ---- 開播頁 ----

const TENTHS = ['一', '兩', '三', '四', '五', '六', '七', '八', '九']
const more = (boost: number) => {
  const pct = Math.round((boost - 1) * 100)
  return pct % 10 === 0 && pct > 0 && pct < 100 ? `${TENTHS[pct / 10 - 1]}成` : ` ${pct}%`
}

const SLOT_NAMES: Record<GearSlot, string> = { computer: '電腦', camera: '鏡頭', mic: '麥克風' }

/** 手邊的相機與麥克風，和哪一種內容看重哪一類 */
function gearText(kinds: LiveKind[], gear: GearHere[]): AppBlock[] {
  const needs = (['mic', 'camera', 'computer'] as const).flatMap((s) => {
    const names = kinds.filter((k) => k.needs === s).map((k) => k.label)
    return names.length ? [`${names.join('、')}看${SLOT_NAMES[s]}`] : []
  })
  return [
    ...(gear.length ? [{ kind: 'text' as const, text: `會用上：${gear.map((g) => `${g.label}（多${more(g.boost)}）`).join('、')}` }] : []),
    ...(needs.length ? [{ kind: 'text' as const, text: `${needs.join('，')}：那一項的效果加倍。` }] : []),
  ]
}

export function platformPages(ctx: ModuleContext, arg: unknown) {
  const { platform, page, id } = (arg ?? {}) as { platform?: string; page?: string; id?: string }
  if (page !== 'live') return null
  const p = platformOf(ctx, platform)
  if (!p?.live) return null
  const mine = accountsOf(ctx).filter((a) => canLive(ctx, a) && platformOf(ctx, a.platform)?.id === p.id)
  const a = mine.find((x) => x.id === str(id)) ?? mine[0]
  if (!a) return null
  const busy = stateOf(ctx).live
  if (busy) return { title: '開播', blocks: [{ kind: 'text', text: busy.role === 'host' ? '正在直播中' : '正在看直播' }] satisfies AppBlock[] }
  const standing = standingOf(ctx, a.id)
  const rig = rigHere(ctx)
  const gear = rig?.studio ? [] : gearHere(ctx)
  const data = dataOf(ctx.world)
  const look = ctx.query<{ level?: number }>('photos.camera', { skill: 'stream' })
  const presets = ctx.query<{ id: string; name: string }[]>('wardrobe.presets') ?? []
  const fit = data.kinds.reduce((best, k) => ((k.fit?.[p.id] ?? 0) > (best?.fit?.[p.id] ?? 0) ? k : best), data.kinds[0])
  const fields: AppField[] = [
    { kind: 'choice', key: 'kind', label: '播什麼', options: data.kinds.map((k) => ({ value: k.id, label: k.label })), value: fit?.id ?? '' },
    {
      kind: 'choice', key: 'with', label: '用什麼播',
      options: [{ value: 'phone', label: '手機' }, ...(rig ? [{ value: 'rig', label: `電腦：${rig.label}，觀眾與收入多${more(rig.boost)}` }] : [])],
      value: rig ? 'rig' : 'phone',
    },
    { kind: 'choice', key: 'outfit', label: '穿什麼', options: [{ value: '', label: '現在這身' }, ...presets.map((x) => ({ value: x.id, label: clipText(x.name, 12) }))], value: '' },
    { kind: 'choice', key: 'quick', label: '怎麼播', options: [{ value: '', label: '進場播' }, { value: 'quick', label: '快速播' }], value: '' },
    { kind: 'choice', key: 'level', label: '尺度', options: LEVEL_NAMES.map((label, i) => ({ value: String(i + 1), label })), value: '1' },
    { kind: 'number', key: 'segments', label: '幾段', min: 1, max: QUICK_MAX, value: 2, unit: '段' },
  ]
  const bar = gauge(p, undefined)
  const blocks: AppBlock[] = [
    { kind: 'text', text: `在${placeName(ctx, ctx.state.locationId)}播${look?.level ? `・鏡頭：${LEVEL_NAMES[look.level - 1]}` : ''}` },
    ...(standing && standing.state !== '正常' ? [{ kind: 'text' as const, text: standing.text, tone: 'warn' as const }] : []),
    ...(bar ? [bar] : []),
    ...(standing?.warns ? [{ kind: 'text' as const, text: `已經警告 ${standing.warns} 次`, tone: 'warn' as const }] : []),
    ...(stopped(ctx, a.id)
      ? []
      : [
          {
            kind: 'form' as const,
            id: 'go_live',
            fields,
            ...(ctx.has('photos') ? { preview: { crowd: 'photos.look', label: '照一下鏡子' } } : {}),
            submit: { label: '開始直播', run: 'quiet' as const, command: 'go_live', params: { account: a.id }, tone: 'primary' as const },
          },
          ...gearText(data.kinds, gear),
          ...(rig ? [] : [{ kind: 'text' as const, text: '這裡沒有直播用的電腦，只能用手機播。住處有電腦，或在有設備的工作室，才會多這個選項。' }]),
        ]),
  ]
  return { title: `開播 · ${a.name}`, blocks }
}

export function feedLive(ctx: ModuleContext, arg: unknown): AppCard[] {
  const platform = (arg as { platform?: string } | undefined)?.platform
  return onAir(ctx, platform).map((o) => ({
    id: `live:${o.id}`,
    who: { name: o.name, text: o.kind },
    ...(o.text ? { text: o.text } : {}),
    live: `${commas(o.viewers)} 人`,
    buttons: [{ label: '進去看', run: 'turn', command: 'watch_live', params: { account: o.id } }],
  }))
}
