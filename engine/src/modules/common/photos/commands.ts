// 拍照、錄影、正文記下的照片、玩家改刪、便宜呼叫的存回。

import { stableUnit, type CommandHandler, type ModuleContext, type ValidationResult } from '../../../kernel'
import { dataOf } from './data'
import { cameraNow, clampGrade, drawingNow, exposureOf, fallbackLevel, gearNow, lightNow, lookKey, luckOf, photoOf, placeName, scoreOf, seenNow, skillBonus, stateOf } from './logic'
import { PHOTOS_MAX, TEXT_MAX, WHY_MAX, type Drawing, type Grade, type Look, type Photo } from './types'

const OK: ValidationResult = { ok: true }
const reject = (reason: string): ValidationResult => ({ ok: false, severity: 'reject', reason })

/** 照字元切（不切壞代理對；ADR 0021） */
const cut = (s: string, max: number): string => [...s].slice(0, max).join('')
const str = (v: unknown, max = TEXT_MAX): string => (typeof v === 'string' ? cut(v.trim(), max) : '')
const yes = (v: unknown): boolean => v === true || v === 'true'

/** 影片長度：沒寫、空字串、0 是照片（undefined）；清單裡沒有的是 null */
function clipOf(ctx: ModuleContext, v: unknown): { seconds: number; minutes: number } | undefined | null {
  if (v === undefined || v === null || v === '' || v === 0 || v === '0') return undefined
  return dataOf(ctx.world).clips.find((c) => c.seconds === Number(v)) ?? null
}

const subjectOf = (ctx: ModuleContext, id: unknown) => dataOf(ctx.world).subjects.find((s) => s.id === id)

const shotKey = (d: Drawing): string => Math.floor(stableUnit(0, `${d.appearance}\n${d.outfit}`) * 36 ** 8).toString(36)

/** 進相簿；滿了就刪最舊、沒有被用到的（貢獻點 photosInUse） */
function add(ctx: ModuleContext, photo: Photo, minutes: number): void {
  const shot = photo.self ? drawingNow(ctx) : undefined
  ctx.emit('photo_taken', { photo: shot ? { ...photo, shot: shotKey(shot) } : photo, minutes, ...(shot ? { shot } : {}) })
  const all = stateOf(ctx).photos
  if (all.length <= PHOTOS_MAX) return
  const used = new Set(ctx.gather<unknown>('photosInUse').flatMap((c) => (Array.isArray(c.value) ? c.value : [])))
  // sort 是穩定的：同一個時間的，先進相簿的先刪
  const ids = all
    .filter((p) => p.id !== photo.id && !used.has(p.id))
    .sort((a, b) => a.at - b.at)
    .slice(0, all.length - PHOTOS_MAX)
    .map((p) => p.id)
  if (ids.length) ctx.emit('photos_dropped', { ids })
}

const take: CommandHandler = {
  type: 'take_photo',
  tier: 1,
  label: '拍照',
  description: '在相簿裡拍一張照片或錄一段影片',
  sources: ['ui'],
  app: true,
  unlisted: true,
  params: { subject: '拍什麼', note: '備註', clip: '影片幾秒（省略是照片）' },
  validate(ctx, cmd) {
    if (!subjectOf(ctx, cmd.params.subject)) return reject('沒有這種拍法')
    return clipOf(ctx, cmd.params.clip) === null ? reject('沒有這個長度的影片') : OK
  },
  resolve(ctx, cmd) {
    const subject = subjectOf(ctx, cmd.params.subject)!
    const clip = clipOf(ctx, cmd.params.clip)!
    const note = str(cmd.params.note)
    const id = `ph${ctx.state.nextSeq}`
    const seen = seenNow(ctx, [
      `拍的是：${subject.label}${subject.self ? '' : '（主角沒有入鏡）'}`,
      ...(note ? [`備註：${note}`] : []),
    ])
    const photo: Photo = {
      id,
      at: ctx.state.time,
      place: ctx.state.locationId,
      ...(clip ? { clip: clip.seconds } : {}),
      subject: subject.id,
      self: subject.self,
      text: note || cut(`在${placeName(ctx, ctx.state.locationId)}拍的${subject.label}`, TEXT_MAX),
      pic: 'other',
      who: [],
      score: scoreOf({ ...seen, camera: subject.self ? cameraNow(ctx) : 3, luck: luckOf(ctx, id) }),
      level: fallbackLevel(seen.exposure),
      pending: true,
      seen,
    }
    add(ctx, photo, clip ? clip.minutes : 5)
  },
}

/** 便宜呼叫存回的那一則（crowd.ts 的 parse 與 fallback 給的；guess 只有退路有） */
interface Written {
  text?: string
  pic?: string
  level: number
  camera: number
  why?: string
  guess?: true
}

function writtenOf(items: unknown): Written | undefined {
  const x = (Array.isArray(items) ? items[0] : undefined) as Written | undefined
  return x && Number.isFinite(x.level) && Number.isFinite(x.camera) ? x : undefined
}

const lookFrom = (key: string, x: Written): Look => ({ key, camera: clampGrade(x.camera), level: clampGrade(x.level), why: str(x.why, WHY_MAX), ...(x.guess ? { guess: true as const } : {}) })

const written: CommandHandler = {
  type: 'photo_written',
  tier: 1,
  description: '照片的描述寫好了',
  sources: ['ui'],
  app: true,
  unlisted: true,
  params: { id: '照片 id', items: '寫好的那一則' },
  validate(ctx, cmd) {
    const p = photoOf(ctx, cmd.params.id)
    return p?.seen && writtenOf(cmd.params.items) ? OK : reject('沒有要寫的照片')
  },
  resolve(ctx, cmd) {
    const p = photoOf(ctx, cmd.params.id)!
    const x = writtenOf(cmd.params.items)!
    const seen = p.seen!
    const camera: Grade = x.guess || !p.self ? 3 : clampGrade(x.camera)
    const scenes = dataOf(ctx.world).scenes
    ctx.emit('photo_written', {
      id: p.id,
      text: str(x.text) || p.text,
      pic: scenes.some((s) => s.id === x.pic) ? x.pic : p.pic,
      level: clampGrade(x.level),
      score: scoreOf({ ...seen, camera, luck: luckOf(ctx, p.id) }),
      ...(x.guess ? { guess: true } : {}),
      // 只在拍的時候和現在還是同一個樣子時記：舊照片不蓋掉現在看到的
      ...(p.self && !x.guess && seen.key === lookKey(ctx) ? { look: lookFrom(seen.key, x) } : {}),
    })
  },
}

const looked: CommandHandler = {
  type: 'look_written',
  tier: 1,
  description: '看過主角現在的樣子了',
  sources: ['ui'],
  app: true,
  unlisted: true,
  params: { items: '寫好的那一則' },
  validate: (_ctx, cmd) => (writtenOf(cmd.params.items) ? OK : reject('沒有看到什麼')),
  resolve: (ctx, cmd) => void ctx.emit('look_written', { look: lookFrom(lookKey(ctx), writtenOf(cmd.params.items)!) }),
}

/** by 寫的是主角自己時，就是她自己拍的 */
const isSelfTaken = (ctx: ModuleContext, by: string) => /^(主角|她自己|自己)(自)?(拍的)?$/.test(by) || !!ctx.query<boolean>('core.people.isProtagonist', by)

const record: CommandHandler = {
  type: 'record_photo',
  tier: 1,
  description: '照正文記下一張照片或一段影片',
  sources: ['extraction'],
  // 用法由狀態片段 photos.extraction 說明
  unlisted: true,
  params: { text: '畫面一句話', by: '誰拍的與在誰手上', who: '有誰', level: '尺度 1–5', self: '主角有沒有入鏡', video: '是影片寫 true' },
  validate: (_ctx, cmd) => (str(cmd.params.text) ? OK : reject('沒有寫拍到什麼')),
  resolve(ctx, cmd) {
    const p = cmd.params
    // 這一輪已經記過同一張（包含玩家改過、刪掉的：重生成、再記一次時以玩家的為準）
    const { turn } = ctx.state
    const same = (x: { turn?: number; text: string }) => x.turn === turn && x.text === str(p.text)
    const st = stateOf(ctx)
    const deleted = ctx.state.events.some((e) => {
      const d = e.manual && e.type === 'photo_deleted' ? (e.payload.photo as Photo) : undefined
      return !!d?.told && same({ turn: d.turn, text: d.was ?? d.text })
    })
    if (deleted || st.photos.some((x) => same({ turn: x.turn, text: x.was ?? x.text }))) return
    const told = str(p.by)
    const by = told && !isSelfTaken(ctx, told) ? told : ''
    const self = !(p.self === false || p.self === 'false')
    // 「輪次＋描述」不用序號：重生成、再記一次是同一輪，id 一樣，玩家發出去、改過的接得上
    const id = `ph${turn}-${Math.floor(stableUnit(0, str(p.text)) * 36 ** 6).toString(36)}`
    const names = Array.isArray(p.who) ? p.who : typeof p.who === 'string' ? p.who.split(/[、,，]/) : []
    const who = names.flatMap((n) => {
      const name = str(n)
      if (!name || ctx.query<boolean>('core.people.isProtagonist', name)) return []
      return (ctx.query<{ id: string }[]>('core.people.find', name) ?? []).slice(0, 1).map((r) => r.id)
    })
    const level = Number(p.level)
    add(
      ctx,
      {
        id,
        at: ctx.state.time,
        place: ctx.state.locationId,
        ...(yes(p.video) ? { clip: dataOf(ctx.world).clips[0]!.seconds } : {}),
        subject: 'other',
        self,
        text: str(p.text),
        pic: 'other',
        who: [...new Set(who)],
        // 別人拍的固定 50；自己拍的照公式（上鏡 3）
        score: by ? 50 : scoreOf({ gear: gearNow(ctx), light: lightNow(ctx).score, camera: 3, bonus: skillBonus(ctx, 'post'), luck: luckOf(ctx, id) }),
        // 沒寫尺度：入鏡的照衣著估
        level: level >= 1 ? clampGrade(level) : self ? fallbackLevel(exposureOf(ctx)) : 1,
        ...(by ? { by } : {}),
        told: true,
        turn,
      },
      0,
    )
  },
}

const edit: CommandHandler = {
  type: 'edit_photo',
  tier: 1,
  label: '改照片',
  description: '玩家直接改照片的描述',
  sources: ['ui'],
  instant: true,
  unlisted: true,
  params: { id: '照片 id', text: '描述' },
  validate(ctx, cmd) {
    const p = photoOf(ctx, cmd.params.id)
    const text = str(cmd.params.text)
    return p && text && text !== p.text ? OK : reject('沒有要改的')
  },
  resolve(ctx, cmd) {
    const p = photoOf(ctx, cmd.params.id)!
    const text = str(cmd.params.text)
    ctx.emit('photo_edited', { id: p.id, was: p.text, text, photo: { ...structuredClone(p), text, was: p.was ?? p.text } })
  },
}

const del: CommandHandler = {
  type: 'delete_photo',
  tier: 1,
  label: '刪照片',
  description: '玩家直接刪掉一張照片',
  sources: ['ui'],
  instant: true,
  unlisted: true,
  params: { id: '照片 id' },
  validate: (ctx, cmd) => (photoOf(ctx, cmd.params.id) ? OK : reject('沒有這張照片')),
  resolve(ctx, cmd) {
    const p = photoOf(ctx, cmd.params.id)!
    ctx.emit('photo_deleted', { id: p.id, text: p.text, photo: structuredClone(p) })
  },
}

export const photoCommands: CommandHandler[] = [take, written, looked, record, edit, del]
