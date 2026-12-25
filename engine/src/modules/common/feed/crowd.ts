// 打開才寫的四種字：一頁貼文、貼文底下的留言、有人回主角的留言、陌生私訊的第一句。提示詞是 M9-prompt 的定稿（F1–F4）。
// 素材照送，不因尺度刪減（INV-120）；失敗或拒寫什麼都不存，服務說的話原樣顯示（runCrowd）。
// 數字、誰發的、哪一列是哪一則由引擎決定；AI 只管文字。

import type { AppComment, CrowdDef, ModuleContext } from '../../../kernel'
import { circleName } from './circle'
import { dataOf } from './data'
import {
  acquaintances,
  attitudeOf,
  cell,
  cutText,
  describe,
  firstSentence,
  hasFeed,
  mask,
  myAccounts,
  myName,
  notesOf,
  otherOf,
  personName,
  pickBy,
  platformName,
  platformOf,
  seedOf,
  stateOf,
  str,
  tagsOf,
  taken,
  unit,
  walkFans,
  walkName,
} from './logic'
import { cardOf } from './present'
import { rowLine, sheetOf, sheetParams, type Row } from './sheet'
import { COMMENT_MAX, PIC_TEXT_MAX, WANT_MAX, WHO_MAX, type Mood, type Other, type PageItem, type Seed } from './types'

const obj = (raw: unknown) => (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>

const self = (account: string | undefined) => `主角：${account ? `帳號「${account}」` : '（還沒有帳號的人）'}。`

/** 每一批開頭的那一行：主角只寫帳號名 */
function header(ctx: ModuleContext, account: string | undefined): string {
  const known = acquaintances(ctx).map((id) => personName(ctx, id))
  return `${self(account)}${known.length ? `認識的人：${known.join('、')}。` : ''}`
}

/** 貼文底下的留言：不能當暱稱的名字放在任務最後（放在開頭時便宜的模型反而拿來用） */
function notCommenting(ctx: ModuleContext): string[] {
  const names = [...new Set([...acquaintances(ctx).map((id) => personName(ctx, id)), ...myAccounts(ctx).map((a) => a.name)])]
  return names.length ? [`who 是網友隨手取的暱稱，不可以寫這些名字：${names.join('、')}（主角認識的人，沒有來留言）。`] : []
}

/** 帳號背後的人：一行簡介與最近三條筆記 */
function people(ctx: ModuleContext, rows: Row[]): string[] {
  const seen = new Set<string>()
  const lines = rows.flatMap((r) => {
    const o = r.seed && otherOf(ctx, r.seed.who)
    if (!o?.npc || seen.has(o.id)) return []
    seen.add(o.id)
    const notes = notesOf(ctx, o.npc)
    return [`- ${cell(o.name)}：${cell(describe(ctx, o.npc)) || '不清楚'}${notes.length ? `；最近：${cell(notes.join('；'))}` : ''}`]
  })
  return lines.length ? ['帳號背後的人：', ...lines] : []
}

const scenesOf = (ctx: ModuleContext) => ctx.query<{ id: string; name: string }[]>('photos.scenes') ?? []

const feedPage: CrowdDef = {
  id: 'feed.page',
  save: 'seeds_written',
  build(ctx, params) {
    const p = sheetParams(params)
    const platform = platformOf(ctx, p.platform)
    if (!hasFeed(platform)) return null
    if (p.tab === 'rec' && p.page !== (stateOf(ctx).pages[p.platform] ?? 0)) return null
    const rows = sheetOf(ctx, p)
    if (!rows.length || (p.tab !== 'rec' && rows.every((r) => r.seed!.text !== undefined))) return null
    const account = myName(ctx, p.platform)
    const scenes = scenesOf(ctx)
    const lengths = rows.some((r) => r.length)
    const openings = stateOf(ctx).openings
    const task = [
      header(ctx, account),
      `替${platform.name}寫 ${rows.length} 則貼文，照下面的單子，一則一行：`,
      '{"n":1,"who":"暱稱","text":"內容","tags":["標籤"],"pic":"cafe","picText":"圖上是什麼，二十字以內","mood":0}',
      '圖上拍得到發文的人自己時多寫 "me":true。',
      `這個平台的寫法：${platform.voice ?? platform.description}`,
      `單子（編號｜誰發的｜題材或發生的事｜口氣${lengths ? '｜長短' : ''}｜收尾）：`,
      ...rows.map((r, i) => rowLine(r, i + 1)),
      '每一則都是「誰發的」那個人自己打的，用「我」的角度。寫「帳號」的，who 照抄帳號名；寫「路人」的，who 自己取一個像網名的暱稱，不要拿職業當名字，內容也不用提到他的職業。',
      `題材一定要寫到；發生了什麼事的，可以只露出一部分，不多編別的事。口氣是參考，不要把那個詞寫進去。${lengths ? '長短照單子，' : ''}不換行。`,
      '收尾照單子：「直接停」的，說完事情就停，不問大家、不徵求意見；「問一句」的，最後問大家一個具體的問題。第一句各寫各的，「……了！！」開頭的最多一則。',
      'mood：貼文的消息讓人不安（在查、被騙、出事）-1，看了會笑或放鬆 1，其他都是 0；抱怨、自嘲也是 0。',
      ...(scenes.length ? [`pic 照內容從這些選：${scenes.map((x) => `${x.id}（${x.name}）`).join('、')}。`] : []),
      '有讓人想買的東西時多寫 "want"，東西的名稱；大多數沒有，沒有就不要寫這個欄位。',
      ...(openings.length ? [`最近寫過的開頭，不要再用：${openings.map(cell).join('、')}`] : []),
    ].join('\n')
    return { task: mask(ctx, task, account), context: mask(ctx, people(ctx, rows).join('\n'), account), max: rows.length }
  },
  parse(ctx, raw, params) {
    const x = obj(raw)
    const row = sheetOf(ctx, sheetParams(params))[Number(x.n) - 1]
    const text = cutText(x.text)
    if (!row || !text) return null
    const want = str(x.want, WANT_MAX)
    const item: PageItem = {
      id: row.id,
      fact: row.seed?.fact ?? row.topic,
      text,
      tags: tagsOf(x.tags),
      pic: scenesOf(ctx).some((s) => s.id === x.pic) ? String(x.pic) : 'other',
      picText: str(x.picText, PIC_TEXT_MAX),
      ...(x.me === true ? { me: true as const } : {}),
      mood: Math.max(-1, Math.min(1, Math.round(Number(x.mood) || 0))) as Mood,
      ...(want && want !== '無' && want !== '沒有' ? { want } : {}),
    }
    if (row.seed) return item
    const who = str(x.who, WHO_MAX)
    return { ...item, walk: true, who: who && !taken(ctx, who) ? who : walkName(ctx, row.id), fans: walkFans(ctx, row.id) }
  },
  card(ctx, item, params) {
    const { id, walk, who, fans, fact, ...written } = item as PageItem
    if (walk) {
      const platform = sheetParams(params).platform
      const other: Other = { id: `o:${id}`, platform, name: who!, text: '', fans: fans! }
      const seed: Seed = { id, platform, who: other.id, tab: 'rec', at: ctx.state.time, fact, ...written }
      return cardOf(ctx, seed, other, true)
    }
    const seed = seedOf(ctx, id)
    return seed ? cardOf(ctx, { ...seed, ...written }, otherOf(ctx, seed.who)) : null
  },
}

// ---- 留言與回覆 ----

const commentCard = (item: unknown): AppComment => {
  const { who, text } = item as { who: string; text: string }
  return { id: `new:${who}:${text}`, who, text }
}

const commentOf = (raw: unknown) => ({ who: str(obj(raw).who, WHO_MAX), text: str(obj(raw).text, COMMENT_MAX) })

/** 貼文本身的資料：誰、在哪裡、寫了什麼、圖、作者和主角的關係 */
function postLines(ctx: ModuleContext, s: Seed, author: string, npc: string | undefined): string[] {
  const attitude = npc ? attitudeOf(ctx, npc) : ''
  const where = s.tab === 'circle' ? `${circleName(ctx)}發的動態` : `${platformName(ctx, s.platform)}發的貼文`
  return [
    `${author}在${where}：${s.text}`,
    ...(s.tags?.length ? [`標籤：${s.tags.join('、')}`] : []),
    ...(s.picText ? [`圖：${s.picText}`] : []),
    ...(attitude ? [`${author}和主角：${attitude}`] : []),
  ]
}

/** 作者：認識的人的動態是人物，其他是帳號 */
function authorOf(ctx: ModuleContext, s: Seed): { name: string; npc?: string; names: string[] } {
  if (s.tab === 'circle') {
    const name = personName(ctx, s.who)
    return { name, npc: s.who, names: [name] }
  }
  const o = otherOf(ctx, s.who)
  const name = o?.name ?? '匿名'
  return { name, ...(o?.npc ? { npc: o.npc } : {}), names: [...(o ? [name] : []), ...(o?.npc ? [personName(ctx, o.npc)] : [])] }
}

const feedComments: CrowdDef = {
  id: 'feed.comments',
  save: 'comments_saved',
  build(ctx, params) {
    const s = seedOf(ctx, params.id)
    if (!s || s.tab === 'circle' || s.text === undefined || s.comments?.length) return null
    const account = myName(ctx, s.platform)
    const author = authorOf(ctx, s)
    const n = 4 + Math.floor(unit(ctx, `comments:${s.id}`) * 5)
    const task = [
      self(account),
      `下面這則貼文底下的留言，寫 ${n} 則，一行一則：{"who":"暱稱","text":"留言"}`,
      '照貼文的內容回：有人誇、有人問東西、有人抬槓、有人沒看懂、有人只是路過。不要每個人都很有禮貌，也不要替發文的人回覆。',
    ].join('\n')
    // 不可以寫的名字放在整份要求的最後（真 AI 試過的位置；資料接在任務後面）
    const context = [...postLines(ctx, s, author.name, author.npc), ...notCommenting(ctx)].join('\n')
    return { task: mask(ctx, task, account), context: mask(ctx, context, account), max: n }
  },
  parse(ctx, raw) {
    const { who, text } = commentOf(raw)
    return who && text && !taken(ctx, who) ? { who, text } : null
  },
  card: (_ctx, item) => commentCard(item),
}

const feedReply: CrowdDef = {
  id: 'feed.reply',
  save: 'comments_saved',
  build(ctx, params) {
    const s = seedOf(ctx, params.id)
    if (!s?.comments?.at(-1)?.me || s.comments.length !== Number(params.n)) return null
    const circle = s.tab === 'circle'
    // 朋友圈用本名；公開平台只寫帳號名
    const account = circle ? ctx.state.protagonist.name : myName(ctx, s.platform)
    const author = authorOf(ctx, s)
    const context = [
      ...postLines(ctx, s, author.name, author.npc),
      '底下的留言：',
      ...s.comments.map((c) => `${c.who}${c.me ? '（主角）' : ''}：${c.text}`),
    ].join('\n')
    const task = [
      circle ? `主角：${account}。` : header(ctx, account),
      circle ? '主角在下面這則動態底下留了言。發的人接主角一句，寫一行：{"text":"留言"}' : '主角在下面這則貼文底下留了言。寫一到兩則接主角的話，一行一則：{"who":"暱稱","text":"留言"}',
    ].join('\n')
    return circle ? { task, context, max: 1 } : { task: mask(ctx, task, account), context: mask(ctx, context, account), max: 2 }
  },
  parse(ctx, raw, params) {
    const s = seedOf(ctx, params.id)
    if (!s) return null
    const author = authorOf(ctx, s)
    let { who, text } = commentOf(raw)
    if (s.tab === 'circle' || author.names.includes(who)) who = author.name
    else if (taken(ctx, who)) return null
    return who && text ? { who, text } : null
  },
  card: (_ctx, item) => commentCard(item),
}

// ---- 陌生私訊 ----

const dmOf = (ctx: ModuleContext, id: unknown) => stateOf(ctx).dms.find((d) => d.id === id)

/** 有現成第一句的那一種：挑一句最近沒用過的（用種子定，打開幾次都一樣），不呼叫 AI */
function canned(ctx: ModuleContext, id: unknown): { who: string; text: string } | null {
  const d = dmOf(ctx, id)
  const lines = (d && d.text === undefined && dataOf(ctx.world).dms.find((k) => k.kind === d.kind)?.lines) || []
  if (!d || !lines.length) return null
  const unused = lines.filter((t) => !stateOf(ctx).canned?.includes(t))
  return { who: walkName(ctx, d.id), text: pickBy(ctx, `dmLine:${d.id}`, unused.length ? unused : lines) }
}

const feedDm: CrowdDef = {
  id: 'feed.dm',
  save: 'dm_written',
  single: true,
  build(ctx, params) {
    const d = dmOf(ctx, params.id)
    if (!d || d.text !== undefined || d.answered !== undefined) return null
    if (canned(ctx, d.id)) return { task: '', context: '', max: 0 }
    const account = myAccounts(ctx, d.platform).find((a) => a.id === d.account)?.name
    const hint = dataOf(ctx.world).dms.find((k) => k.kind === d.kind)?.hint ?? d.kind
    const seen = (ctx.query<{ text: string; photo?: string; removed?: true }[]>('platform.posts', d.account) ?? [])
      .filter((p) => !p.removed)
      .slice(-3)
      .map((p) => {
        const shot = p.photo ? ctx.query<{ text: string }>('photos.get', p.photo) : undefined
        return `「${firstSentence(p.text) || '（沒有寫字）'}」${shot ? `（圖：${shot.text}）` : ''}`
      })
    const task = [
      header(ctx, account),
      `有人私訊主角。種類：${hint}`,
      `他看過主角的這些東西：${seen.join('；') || '還沒發過東西'}`,
      '寫一行：{"who":"暱稱","text":"第一句話，四十字以內"}',
      '像真的陌生人打的第一句，只是開個頭：不提邀約、價錢、要主角做什麼。只能提上面有的東西，不要自己編主角發過什麼。',
    ].join('\n')
    return { task: mask(ctx, task, account), context: '', max: 1 }
  },
  parse(ctx, raw, params) {
    const d = dmOf(ctx, params.id)
    const { who, text } = commentOf(raw)
    return d && text ? { who: who && !taken(ctx, who) ? who : walkName(ctx, d.id), text } : null
  },
  fallback: (ctx, params) => {
    const line = canned(ctx, params.id)
    return line ? [line] : []
  },
  card: (_ctx, item) => ({ who: 'them', text: (item as { text: string }).text }),
}

export const feedCrowds: CrowdDef[] = [feedPage, feedComments, feedReply, feedDm]
