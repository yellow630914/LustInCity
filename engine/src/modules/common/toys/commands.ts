// 開關、遙控器、使用。戴上、拿下、放哪裡是衣櫃與物品的指令，這裡不重做。

import type { CommandHandler, ModuleContext, ValidationResult } from '../../../kernel'
import { echo } from '../../../kernel'
import { LEVELS, personName, str, toyOf, whyNotReady } from './logic'

const OK: ValidationResult = { ok: true }
const reject = (reason: string): ValidationResult => ({ ok: false, severity: 'reject', reason })
const ITEM = '情趣用品的 id 或名稱'
/** 一個人用一次的時間（分鐘） */
const USE_MINUTES = 20

function levelOf(v: unknown): number {
  const n = LEVELS.findIndex((l) => l === str(v))
  return n >= 0 ? n : v === 0 || v === 1 || v === 2 ? v : -1
}

/** 沒寫強弱的是「打開」：關著的開成弱，開著的照舊 */
const wanted = (t: { level: number }, v: unknown) => (v === undefined || v === null || v === '' ? t.level || 1 : levelOf(v))

const power: CommandHandler = {
  type: 'toy_power',
  tier: 1,
  label: '開關',
  description: '打開、關掉或調整有開關的情趣用品',
  unlisted: true,
  sources: ['ui', 'intent', 'extraction'],
  params: { item: ITEM, level: '關／弱／強（省略：弱）' },
  validate(ctx, cmd) {
    const t = toyOf(ctx, cmd.params.item)
    if (!t) return reject('沒有這件情趣用品')
    if (!t.power) return reject(`${t.name}沒有開關`)
    const level = wanted(t, cmd.params.level)
    if (level < 0) return reject('要寫關、弱或強')
    return level === t.level ? reject(`${t.name}已經是${LEVELS[level]}`) : OK
  },
  // 萃取照正文記，不檢查這一段（沒戴著的打開了，訂閱馬上關回去）；關掉不管有沒有戴著
  plausibility(ctx, cmd) {
    const t = toyOf(ctx, cmd.params.item)
    if (!t) return OK
    if (t.remote) return reject(`遙控器在${personName(ctx, t.remote)}手上`)
    const why = wanted(t, cmd.params.level) ? whyNotReady(t) : ''
    return why ? reject(`${t.name}${why}`) : OK
  },
  resolve(ctx, cmd, out) {
    const t = toyOf(ctx, cmd.params.item)!
    const level = wanted(t, cmd.params.level)
    ctx.emit('toy_set', { id: t.id, name: t.name, level, previous: t.level })
    if (cmd.source !== 'extraction') out.facts.push(level ? `把${t.name}開到${LEVELS[level]}` : `關掉了${t.name}`)
  },
}

function holderOf(ctx: ModuleContext, ref: unknown): { id: string } | { reason: string } {
  const s = str(ref)
  if (!s || s === '主角' || s === ctx.state.protagonist.id || ctx.query<boolean>('core.people.isProtagonist', s)) return { id: '' }
  const [hit, ...others] = ctx.entities.find('npc', s)
  if (!hit) return { reason: `沒有「${echo(s)}」這個人` }
  return others.length ? { reason: `有好幾個「${echo(s)}」，請用 id` } : { id: hit.id }
}

const remote: CommandHandler = {
  type: 'toy_remote',
  tier: 1,
  label: '交出遙控器',
  description: '把情趣用品的遙控器交給別人，或拿回來',
  unlisted: true,
  sources: ['ui', 'intent', 'extraction'],
  params: { item: ITEM, to: '交給誰（人物 id 或名字；拿回來時省略）' },
  validate(ctx, cmd) {
    const t = toyOf(ctx, cmd.params.item)
    if (!t) return reject('沒有這件情趣用品')
    if (!t.power) return reject(`${t.name}沒有開關`)
    const to = holderOf(ctx, cmd.params.to)
    if ('reason' in to) return reject(to.reason)
    return to.id === (t.remote ?? '') ? reject(to.id ? '遙控器已經在他手上' : '遙控器在自己手上') : OK
  },
  resolve(ctx, cmd, out) {
    const t = toyOf(ctx, cmd.params.item)!
    const { id } = holderOf(ctx, cmd.params.to) as { id: string }
    ctx.emit('toy_remote_set', { id: t.id, name: t.name, to: id, previous: t.remote ?? '' })
    if (cmd.source !== 'extraction') out.facts.push(id ? `把${t.name}的遙控器交給${personName(ctx, id)}` : `拿回了${t.name}的遙控器`)
  },
}

const use: CommandHandler = {
  type: 'use_toy',
  tier: 1,
  label: '使用',
  description: '主角自己用一件情趣用品（引擎決定花多少時間）',
  unlisted: true,
  judged: true,
  sources: ['ui', 'intent'],
  params: { item: ITEM },
  validate: (ctx, cmd) => (toyOf(ctx, cmd.params.item) ? OK : reject('沒有這件情趣用品')),
  plausibility(ctx, cmd) {
    const t = toyOf(ctx, cmd.params.item)
    return !t || t.near ? OK : reject(`${t.name}不在身邊`)
  },
  resolve(ctx, cmd, out) {
    const t = toyOf(ctx, cmd.params.item)!
    // 場景中（例：親密場景）時間由那個場景算
    if (!ctx.state.scene) ctx.emit('time_advanced', { minutes: USE_MINUTES })
    const player = `用了${t.name}`
    out.facts.push(player)
    out.hooks.push({ ai: `這一段寫主角用${t.name}${t.description ? `（${t.description.replace(/。$/, '')}）` : ''}：怎麼用、到什麼程度照玩家說的，沒說的不替主角決定`, player })
  },
}

export const toyCommands: CommandHandler[] = [power, remote, use]
