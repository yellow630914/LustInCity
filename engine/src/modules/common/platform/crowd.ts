// 兩個便宜的呼叫：看看效果（judge，一行 JSON，有退路）、貼文底下的留言（一行一則，失敗什麼都不存）。
// 素材一律照送，不看尺度；提示詞是 M9-prompt 的定稿（C3、C4）。

import type { CrowdDef, ModuleContext } from '../../../kernel'
import { cut, gradeOf, str, tagsOf } from './commands'
import { accountOf, platformOf, stateOf } from './logic'
import { COMMENT_MAX, POST_TEXT_MAX, WHO_MAX, type Post } from './types'

export const GRADES =
  '尺度分五檔：1 日常（平常的穿著與話題，好好打扮也算）；2 養眼（貼身、偏短，看得出刻意展現身材；健身房的運動服、泳池的泳裝這種場合本來就這樣穿的，姿勢平常時也算這一檔）；3 擦邊（布料很少，姿勢或話裡有暗示）；4 大膽（只穿內衣、幾乎沒穿，或話說得很白）；5 露骨（直接的性內容）。只看穿了什麼、做了什麼，不看人好不好看；介於兩檔之間取低的。'

const FIT = 'fit 照主角寫的原文與照片評：0 不搭（平台上的人會直接滑走，或和主角平常的內容完全兩回事）、1 普通、2 很搭（題材、長短、口氣都像這裡會紅的）。'
const DRAFT = '主角沒有寫文案，替主角寫一則 draft：用主角的口氣，一兩句，四十字以內；只說照片裡看得到的，不加照片裡沒有的東西、時間、天氣、原因。'

interface Shot {
  text: string
  level: number
  clip?: number
}

const shotOf = (ctx: ModuleContext, id: unknown) => (typeof id === 'string' && id ? ctx.query<Shot>('photos.get', id) : undefined)

const photoLine = (p: Shot | undefined) => (p ? `${p.clip ? '影片' : '照片'}：${p.text}（尺度 ${p.level}）` : '照片：沒有放')

const firstSentence = (text: string) => cut(text.split(/[。！？!?\n]/)[0] ?? '', 30)

/** 她最近三則：標籤與第一句 */
const recentLine = (posts: Post[]) =>
  posts
    .slice(-3)
    .reverse()
    .map((p) => `${p.tags.length ? `〔${p.tags.join(' ')}〕` : ''}${firstSentence(p.text) || '（只放了照片）'}`)
    .join('；') || '還沒發過'

const preview: CrowdDef = {
  id: 'platform.preview',
  kind: 'judge',
  save: 'preview_written',
  build(ctx, params) {
    const a = accountOf(ctx, params.account)
    const p = a && platformOf(ctx, a.platform)
    if (!a || !p?.post) return null
    const text = str(params.text, POST_TEXT_MAX)
    const who = ctx.state.protagonist
    return {
      task: [
        `主角要在${p.name}發一則貼文。這個平台：${p.description}主角平常發的：${recentLine(stateOf(ctx).posts.filter((x) => x.account === a.id))}`,
        `寫一行：{"level":1,"fit":1,"tags":["兩到四個標籤，不帶 #"]${text ? '' : ',"draft":"替主角寫的文案"'}}`,
        `${GRADES}照片（或影片）與文案一起看，取高的。`,
        FIT,
        ...(text ? [] : [DRAFT]),
      ].join('\n'),
      context: [`主角：${who.name}，${who.age} 歲${who.pronouns ? `，稱呼「${who.pronouns}」` : ''}。`, `主角寫的：${text || '（沒有寫）'}`, photoLine(shotOf(ctx, params.photo))].join('\n'),
      max: 1,
    }
  },
  parse(_ctx, raw, params) {
    const x = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    if (!Number.isFinite(x.level)) return null
    const draft = str(params.text, POST_TEXT_MAX) ? '' : str(x.draft, POST_TEXT_MAX)
    // 鍵和發文表單的欄位相同：介面照著填回去
    return { level: gradeOf(x.level), fit: [0, 1, 2].includes(x.fit as number) ? x.fit : 1, tags: tagsOf(x.tags).join(' '), ...(draft ? { text: draft } : {}) }
  },
  fallback: (ctx, params) => (accountOf(ctx, params.account) ? [{ level: gradeOf(shotOf(ctx, params.photo)?.level), fit: 1, guess: true }] : []),
}

/** 最高那一檔的貼文沒有網友留言（使用者 2026-12-24：AI 幾乎都拒寫，不換模型、不繞） */
export const silent = (p: Post) => p.level >= 5

/** 打開這一則要不要寫（再寫一批）留言：最高檔不寫；讚不到 5 不寫；寫過之後讚變成三倍才再寫 */
export const wantsComments = (p: Post) => !p.removed && !silent(p) && p.now.likes >= 5 && (p.wrote === 0 || p.now.likes >= 3 * p.wrote)

const postFor = (ctx: ModuleContext, id: unknown) => stateOf(ctx).posts.find((p) => p.id === id)

/** 不能拿來當暱稱的：主角、她的帳號、認識的人 */
const taken = (ctx: ModuleContext, name: string) =>
  !!ctx.query<boolean>('core.people.isProtagonist', name) || stateOf(ctx).accounts.some((a) => a.name === name) || !!ctx.query<unknown[]>('core.people.find', name)?.length

/** 不能當暱稱的名字放在任務最後：認識的人（聯絡人與在場過的）和主角自己的帳號 */
function notCommenting(ctx: ModuleContext): string[] {
  const seen = Object.values(ctx.state.npcs).filter((n) => n.lastSeenTurn !== undefined).map((n) => n.id)
  const known = [...new Set([...(ctx.query<string[]>('phone.contacts') ?? []), ...seen])]
    .filter((id) => id !== 'pc' && ctx.query<boolean>('core.people.active', id) !== false)
    .map((id) => ctx.query<string>('core.people.label', id) ?? id)
  const names = [...new Set([...known, ...stateOf(ctx).accounts.map((a) => a.name)])]
  return names.length ? [`who 是網友隨手取的暱稱，不可以寫這些名字：${names.join('、')}（主角認識的人，沒有來留言）。`] : []
}

const comments: CrowdDef = {
  id: 'platform.comments',
  save: 'comments_written',
  build(ctx, params) {
    const post = postFor(ctx, params.post)
    const a = post && accountOf(ctx, post.account)
    const p = a && platformOf(ctx, a.platform)
    if (!post || !a || !p || !wantsComments(post)) return null
    const n = Math.min(12, Math.max(1, Math.round(Math.sqrt(post.now.likes))))
    const shot = shotOf(ctx, post.photo)
    return {
      task: [
        `下面這則貼文底下的留言，寫 ${n} 則，一行一則：{"who":"暱稱","text":"留言"}`,
        '照貼文的內容回：有人誇、有人問東西、有人抬槓、有人沒看懂、有人只是路過。不要每個人都很有禮貌，也不要替發文的人回覆。',
      ].join('\n'),
      context: [
        `主角：${ctx.state.protagonist.name}（帳號「${a.name}」）${ctx.state.protagonist.pronouns ? `，稱呼「${ctx.state.protagonist.pronouns}」` : ''}。`,
        `主角在${p.name}發的貼文：${post.text || '（沒有寫字）'}`,
        ...(post.tags.length ? [`標籤：${post.tags.join('、')}`] : []),
        ...(shot ? [photoLine(shot)] : []),
        // 放在整份要求的最後（資料接在任務後面）
        ...notCommenting(ctx),
      ].join('\n'),
      max: n,
    }
  },
  parse(ctx, raw) {
    const x = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const who = str(x.who, WHO_MAX)
    const text = str(x.text, COMMENT_MAX)
    return who && text && !taken(ctx, who) ? { who, text } : null
  },
  card(_ctx, item) {
    const { who, text } = item as { who: string; text: string }
    return { id: `new:${who}:${text}`, who, text }
  },
}

export const platformCrowds: CrowdDef[] = [preview, comments]
