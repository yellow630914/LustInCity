// 相簿的畫面（分頁 phone 的一個 App）與給正文、萃取的兩段提示詞。

import { formatWorldTime, MINUTES_PER_DAY, type AppAt, type AppButton, type AppCard, type AppField, type AppView, type ModuleContext, type PanelDef, type PromptFragment } from '../../../kernel'
import { GRADES } from './crowd'
import { dataOf } from './data'
import { clipMark, clipWords, newestFirst, photoOf, placeName, stateOf, wordOf } from './logic'
import { TEXT_MAX, type Photo } from './types'

export const ALBUM = 'photos.album'
/** 給正文的最多幾張 */
const RECENT = 3

export const picOf = (ctx: ModuleContext, p: Photo): NonNullable<AppCard['pic']> => ({
  ...(dataOf(ctx.world).scenes.find((s) => s.id === p.pic)?.adult ? { adult: true as const } : {}),
  scene: p.pic, text: p.text, badge: wordOf(p.score), photo: p.id, ...(p.clip ? { clip: clipMark(p.clip) } : {}),
})

const takeButton: AppButton = { label: '拍一張', run: 'go', to: { page: 'take' } }

function listView(ctx: ModuleContext): AppView {
  const cards = newestFirst(ctx).map((p): AppCard => ({ id: p.id, pic: picOf(ctx, p), open: { page: 'photo', id: p.id } }))
  return {
    at: {},
    title: '相簿',
    blocks: [cards.length ? { kind: 'cards', layout: 'grid', cards } : { kind: 'text', text: '相簿裡還沒有東西。' }],
    bar: [{ ...takeButton, tone: 'primary' }],
  }
}

function takeView(ctx: ModuleContext): AppView {
  const data = dataOf(ctx.world)
  const fields: AppField[] = [
    { kind: 'choice', key: 'clip', label: '照片或影片', options: [{ value: '', label: '照片（5 分鐘）' }, ...data.clips.map((c) => ({ value: String(c.seconds), label: `影片 ${clipWords(c.seconds)}（${c.minutes} 分鐘）` }))], value: '' },
    { kind: 'choice', key: 'subject', label: '拍什麼', options: data.subjects.map((s) => ({ value: s.id, label: s.label })), value: data.subjects[0]!.id },
    { kind: 'text', key: 'note', label: '備註', placeholder: `想拍什麼，${TEXT_MAX} 字以內（可以不寫）` },
  ]
  // 剛拍好（畫面上拍的、時間還沒過）的那一張放在最上面，點了看、接著發
  const last = stateOf(ctx).photos.at(-1)
  const just: AppView['blocks'] = last && !last.told && last.at === ctx.state.time ? [{ kind: 'rows', title: '剛拍好', rows: [{ id: last.id, title: last.clip ? '影片' : '照片', text: last.text, open: { page: 'photo', id: last.id } }] }] : []
  return { at: { page: 'take' }, title: '拍一張', back: {}, blocks: [...just, { kind: 'form', id: 'take', fields, submit: { label: '拍', run: 'app', command: 'take_photo', tone: 'primary' } }] }
}

/** 別的模組給的「發到……」「傳到……」（貢獻點 photoActions，參數 { id }） */
const actionsFor = (ctx: ModuleContext, id: string): AppButton[] =>
  ctx.gather<unknown>('photoActions', { id }).flatMap((c) => (Array.isArray(c.value) ? (c.value as AppButton[]).filter((b) => typeof b?.label === 'string') : []))

/** by 裡寫的是人物 id 時換成名字 */
const byName = (ctx: ModuleContext, by: string) => by.replace(/[A-Za-z0-9_-]+/g, (w) => ctx.query<string>('core.people.label', w) ?? w)

function photoView(ctx: ModuleContext, p: Photo): AppView {
  const who = p.who.flatMap((id) => ctx.query<string>('core.people.label', id) ?? [])
  // 卡片的 tags 介面畫成 #標籤；這些是照片的資料，另寫一行
  const about = [placeName(ctx, p.place), ...(who.length ? [`有誰：${who.join('、')}`] : []), ...(p.by ? [`誰拍的：${byName(ctx, p.by)}`] : []), ...(p.clip ? [`影片 ${clipWords(p.clip)}`] : [])]
  const card: AppCard = {
    id: p.id,
    at: formatWorldTime(ctx.world.calendar, p.at),
    text: p.text,
    pic: picOf(ctx, p),
    buttons: [
      takeButton,
      ...actionsFor(ctx, p.id),
      { label: '改', run: 'edit', command: 'edit_photo', params: { id: p.id }, ask: { param: 'text', label: '描述', value: p.text } },
      { label: '刪', run: 'edit', command: 'delete_photo', params: { id: p.id }, tone: 'danger' },
    ],
  }
  // 還沒寫好、或用的是退路：打開就寫（再看一次）
  const more = p.seen && (p.pending || p.guess) ? { crowd: 'photos.shot', params: { id: p.id } } : undefined
  return {
    at: { page: 'photo', id: p.id },
    title: p.clip ? '影片' : '照片',
    back: {},
    blocks: [{ kind: 'post', card, comments: [], ...(more ? { more } : {}) }, { kind: 'text', text: about.join('・') }, ...(p.guess ? [{ kind: 'text' as const, tone: 'warn' as const, text: '這一張沒有看成，尺度和分數是估的。' }] : [])],
  }
}

function albumApp(ctx: ModuleContext, at: AppAt): AppView {
  if (at.page === 'take') return takeView(ctx)
  const p = at.page === 'photo' ? photoOf(ctx, at.id) : undefined
  return p ? photoView(ctx, p) : listView(ctx)
}

export const photoPanels: PanelDef[] = [
  {
    id: ALBUM,
    title: '相簿',
    icon: 'image',
    order: 20,
    scope: 'game',
    tab: 'phone',
    group: 'dock',
    online: true,
    render(ctx) {
      const list = newestFirst(ctx).slice(0, 10)
      return list.length ? [{ id: 'photos', rows: list.map((p) => ({ id: p.id, label: formatWorldTime(ctx.world.calendar, p.at), text: p.text })) }] : null
    },
    app: albumApp,
  },
]

// ---- 提示詞 ----

/** 最近 24 小時內別人拍的（新的在前） */
const othersRecent = (ctx: ModuleContext) => newestFirst(ctx).filter((p) => p.by && ctx.state.time - p.at <= MINUTES_PER_DAY)

const mentioned = (ctx: ModuleContext, words: string[]) => !!ctx.query<boolean>('core.turn.mentions', words)

function narration(ctx: ModuleContext): string | null {
  const list = (mentioned(ctx, ['照片']) ? newestFirst(ctx) : othersRecent(ctx)).slice(0, RECENT).reverse()
  if (!list.length) return null
  return list.map((p) => `- ${formatWorldTime(ctx.world.calendar, p.at)}${p.clip ? '（影片）' : ''}${p.by ? `（${byName(ctx, p.by)}）` : ''}：${p.text}`).join('\n')
}

const EXTRACTION = [
  '正文裡別人拍了主角、或主角這一輪拍了一張照片、錄了一段影片留下來時用 record_photo：text 畫面一句話、別人拍的才寫 by（誰拍的、在誰手上）；主角自己拍的不寫 by。level 照尺度五檔，是影片就多寫 video true。',
  // 這一句未試寫（M9-prompt 的 E1 定稿沒有；等白箱驗）
  '主角沒有入鏡的（拍風景、食物、別人）寫 self false；一起入鏡的人寫進 who，沒有就不寫。',
  '用指令記了的，不要再寫進 facts。',
  GRADES,
].join('\n')

export const photoPrompt: PromptFragment[] = [
  { id: 'photos.narration', title: '相簿裡的照片', placement: 'state', order: 72, render: narration },
  {
    id: 'photos.extraction',
    group: 'look',
    title: '照片怎麼記',
    tasks: ['extraction'],
    placement: 'state',
    order: 72,
    render: (ctx, group) => (mentioned(ctx, ['照片', '拍', '錄']) || othersRecent(ctx).length ? (group ? EXTRACTION.replace('\n用指令記了的，不要再寫進 facts。', '') : EXTRACTION) : null),
  },
]
