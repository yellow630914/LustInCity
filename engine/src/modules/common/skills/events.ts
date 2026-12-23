// skills 的事件。卡片一律整張寫進 payload（改完的值），撤銷帶改之前的整張卡。

import type { EventDef, GameEvent, GameState } from '../../../kernel'
import { nameKey } from '../../../kernel'
import { findByName } from './logic'
import { SKILLS_ID, type Skill, type SkillsState } from './types'

const slice = (state: GameState) => state.modules[SKILLS_ID] as SkillsState
const itemOf = (e: GameEvent) => e.payload.item as Skill
const beforeOf = (e: GameEvent) => e.payload.before as Skill | undefined

function upsert(state: GameState, item: Skill): void {
  const st = slice(state)
  const i = st.items.findIndex((s) => s.id === item.id)
  if (i >= 0) st.items[i] = structuredClone(item)
  else st.items.push(structuredClone(item))
}
const remove = (state: GameState, id: unknown) => {
  const st = slice(state)
  st.items = st.items.filter((s) => s.id !== id)
}

/** 玩家直接改的事件在別的版本：先用 id 找，再用名稱（改之前的、更早以前的）找 */
function locate(state: GameState, id: unknown, names: unknown[]): Skill | undefined {
  const items = slice(state).items
  let found = items.find((s) => s.id === id)
  for (const n of names) found ??= findByName(items, String(n))
  return found
}

/** 別的版本整張補回來：時間不晚於那個版本的現在 */
const added = (state: GameState, item: Skill) => upsert(state, { ...item, at: Math.min(item.at, state.time) })

export const skillEvents: Record<string, EventDef> = {
  /** { item, before? }：照正文新增或更新一張卡（可撤銷） */
  skill_recorded: {
    reduce: (state, e) => upsert(state, itemOf(e)),
    summary: (e) => (beforeOf(e) ? `技能「${itemOf(e).name}」更新` : `學會「${itemOf(e).name}」`),
    icon: 'star',
    undo: (ctx, e) => void ctx.emit('skill_reverted', { item: itemOf(e), ...(beforeOf(e) ? { before: beforeOf(e) } : {}) }),
    // 之後又改過（例：玩家直接改了）就不能退回，免得把那次修改一起蓋掉
    canUndo: (ctx, e) => JSON.stringify(ctx.slice<SkillsState>(SKILLS_ID)?.items.find((s) => s.id === itemOf(e).id)) === JSON.stringify(itemOf(e)),
  },
  /** { item, before? }：撤銷 skill_recorded（新建的拿掉、改過的退回 before） */
  skill_reverted: {
    reduce(state, e) {
      const before = beforeOf(e)
      if (before) upsert(state, before)
      else remove(state, itemOf(e).id)
    },
  },
  /** { item }：玩家新增；已經有同一張時不動 */
  skill_added: {
    reduce(state, e) {
      const item = itemOf(e)
      // 只看現在的名稱：改名之後用舊名稱另外新增一張是可以的
      if (!slice(state).items.some((s) => s.id === item.id || nameKey(s.name) === nameKey(item.name))) added(state, item)
    },
    summary: (e) => `新增技能「${itemOf(e).name}」`,
    icon: 'star',
  },
  /** { id, was, set, item }：玩家直接改（was 是改之前的名稱，set 是改到的欄位，null＝清掉；item 是改完的整張） */
  skill_edited: {
    reduce(state, e) {
      const item = itemOf(e)
      const target = locate(state, e.payload.id, [e.payload.was, ...(item.aliases ?? [])])
      if (!target) return added(state, item)
      for (const [k, v] of Object.entries(e.payload.set as Record<string, unknown>)) {
        if (v === null) delete (target as unknown as Record<string, unknown>)[k]
        else (target as unknown as Record<string, unknown>)[k] = structuredClone(v)
      }
    },
    summary: (e) => `改了技能「${itemOf(e).name}」`,
    icon: 'star',
  },
  /** { id, name, aliases? }：玩家直接刪 */
  skill_deleted: {
    reduce(state, e) {
      const target = locate(state, e.payload.id, [e.payload.name, ...((e.payload.aliases as string[] | undefined) ?? [])])
      if (target) remove(state, target.id)
    },
    summary: (e) => `刪掉技能「${String(e.payload.name)}」`,
    icon: 'star',
  },
}
