// record_skill（萃取）與玩家直接改的三個指令（立刻生效）。

import type { Command, CommandHandler, ModuleContext } from '../../../kernel'
import { nameKey } from '../../../kernel'
import { bonusList, dataOf, sorted, str } from './data'
import { findByName, itemsOf, mergeBonus, parseBonusText, shownKinds } from './logic'
import { ALIAS_MAX, NAME_MAX, NOTE_MAX, type Skill } from './types'

const reject = (reason: string) => ({ ok: false as const, severity: 'reject' as const, reason })
const byId = (ctx: ModuleContext, id: unknown) => itemsOf(ctx).find((s) => s.id === id)

/** 萃取要記到哪一張：id → 名稱相同 → 沒有 */
const target = (ctx: ModuleContext, params: Record<string, unknown>) => byId(ctx, params.id) ?? findByName(itemsOf(ctx), str(params.name, NAME_MAX))

const record: CommandHandler = {
  type: 'record_skill',
  tier: 2,
  label: '記下技能',
  description: '照正文記下主角學會、練出來的本事',
  sources: ['extraction'],
  unlisted: true,
  params: { id: '已經有的那一項', name: '短名稱', note: '一句話：會什麼、到什麼程度', bonus: '[{ to, level }]' },
  validate: (ctx, cmd) => (target(ctx, cmd.params) || str(cmd.params.name, NAME_MAX) ? { ok: true } : reject('record_skill 要有 name')),
  resolve(ctx, cmd) {
    const { params } = cmd
    const card = target(ctx, params)
    const name = str(params.name, NAME_MAX)
    const note = str(params.note, NOTE_MAX)
    const shown = shownKinds(ctx)
    const listed = bonusList(params.bonus, shown)
    // 寫了加成、但一項都認不得：當作沒寫，不把原本的清掉
    const written = Array.isArray(params.bonus) && (listed.length || !params.bonus.length) ? listed : undefined
    const item: Skill = card ? structuredClone(card) : { id: `k${ctx.state.nextSeq}`, name, bonus: [], at: ctx.state.time }
    // 用 id 指到的才改名（用名稱找到的本來就同名，或寫的是改名之前的名稱）
    if (card && card.id === params.id && name && !findByName(itemsOf(ctx), name)) item.name = name
    if (note) item.note = note
    if (written) item.bonus = sorted(mergeBonus(item.bonus, written, shown), dataOf(ctx.world).kinds)
    if (card && JSON.stringify(card) === JSON.stringify(item)) return
    ctx.emit('skill_recorded', { item, ...(card ? { before: structuredClone(card) } : {}) })
  },
}

/** 玩家直接改的指令：立刻生效 */
const manual = (def: Pick<CommandHandler, 'type' | 'label' | 'description' | 'params' | 'validate' | 'resolve'>): CommandHandler => ({
  ...def,
  tier: 1,
  sources: ['ui'],
  instant: true,
  unlisted: true,
})

const sameName = (ctx: ModuleContext, name: string, except?: string) => itemsOf(ctx).some((s) => s.id !== except && nameKey(s.name) === nameKey(name))

/** 改到的欄位（null＝清掉）；看不懂時回傳理由 */
function changes(ctx: ModuleContext, card: Skill, params: Record<string, unknown>): Record<string, unknown> | string {
  const set: Record<string, unknown> = {}
  if (params.name !== undefined) {
    const name = str(params.name, NAME_MAX)
    if (!name) return '名稱不能空白'
    if (sameName(ctx, name, card.id)) return `已經有「${name}」了`
    if (name !== card.name) {
      set.name = name
      set.aliases = [...(card.aliases ?? []).filter((a) => nameKey(a) !== nameKey(name)), card.name].slice(-ALIAS_MAX)
    }
  }
  if (params.note !== undefined) {
    const note = str(params.note, NOTE_MAX)
    if (note !== (card.note ?? '')) set.note = note || null
  }
  if (params.bonus !== undefined) {
    const shown = shownKinds(ctx)
    const parsed = parseBonusText(String(params.bonus), shown)
    if (typeof parsed === 'string') return parsed
    const bonus = sorted(mergeBonus(card.bonus, parsed, shown), dataOf(ctx.world).kinds)
    if (JSON.stringify(bonus) !== JSON.stringify(card.bonus)) set.bonus = bonus
  }
  return set
}

const add = manual({
  type: 'add_skill',
  label: '新增技能',
  description: '玩家自己加一項技能',
  params: { name: '名稱' },
  validate(ctx, cmd) {
    const name = str(cmd.params.name, NAME_MAX)
    if (!name) return reject('名稱不能空白')
    return sameName(ctx, name) ? reject(`已經有「${name}」了`) : { ok: true }
  },
  resolve(ctx, cmd: Command) {
    ctx.emit('skill_added', { item: { id: `k${ctx.state.nextSeq}`, name: str(cmd.params.name, NAME_MAX), bonus: [], at: ctx.state.time } satisfies Skill })
  },
})

const edit = manual({
  type: 'edit_skill',
  label: '改技能',
  description: '玩家直接改一項技能',
  params: { id: '哪一項', name: '名稱', note: '一句話', bonus: '例：直播 2、應對 1' },
  validate(ctx, cmd) {
    const card = byId(ctx, cmd.params.id)
    if (!card) return reject('沒有這一項技能')
    const set = changes(ctx, card, cmd.params)
    return typeof set === 'string' ? reject(set) : { ok: true }
  },
  resolve(ctx, cmd) {
    const card = byId(ctx, cmd.params.id)
    const set = card && changes(ctx, card, cmd.params)
    if (!card || typeof set !== 'object' || !Object.keys(set).length) return
    const item = structuredClone(card) as unknown as Record<string, unknown>
    for (const [k, v] of Object.entries(set)) {
      if (v === null) delete item[k]
      else item[k] = v
    }
    ctx.emit('skill_edited', { id: card.id, was: card.name, set, item })
  },
})

const del = manual({
  type: 'delete_skill',
  label: '刪技能',
  description: '玩家直接刪掉一項技能',
  params: { id: '哪一項' },
  validate: (ctx, cmd) => (byId(ctx, cmd.params.id) ? { ok: true } : reject('沒有這一項技能')),
  resolve(ctx, cmd) {
    const card = byId(ctx, cmd.params.id)
    if (card) ctx.emit('skill_deleted', { id: card.id, name: card.name, ...(card.aliases ? { aliases: [...card.aliases] } : {}) })
  },
})

export const skillCommands: CommandHandler[] = [record, add, edit, del]
