// 開局的勾選項目（15 章 §2、§4；ADR 0049 §6）：世界資料的 start.options，開新遊戲時玩家勾幾個，各自疊一份開局資料。
//
// - 項目是資料，引擎不知道它是什麼身分。都不勾時就是原本的開局（INV-92）。
// - 用法：開新遊戲時把世界換成 { ...world, start: applyStart(world, 勾的) }，建立狀態（newGameFromWorld）與建立 session 都用這一份——
//   模組的初始值是建立 session 時從 world.start 讀的。之後讀檔不需要：初始值已經在存檔裡。

import { mergeModuleData, pickable } from './pack'
import type { ModuleData, StartDef, StartOption, World } from './types'

/** 勾了的一個項目。picks：挑的 id；省略＝用資料的預設 */
export interface StartChoice {
  id: string
  picks?: string[]
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** 這個項目可以挑的（給介面列）：世界資料的清單，照資料的順序。沒有要挑的、或清單不在時是空的 */
export function pickList(world: World, option: StartOption): ({ id: string; name: string } & Record<string, unknown>)[] {
  return option.picks ? structuredClone(pickable(world.modules, option.picks) ?? []) : []
}

/** 疊一份：規則同 mergeModuleData（同 id 取代、物件淺合併、其他取代）；鍵的值是 null 就拿掉那個鍵（模組資料的第一層與淺合併的那一層） */
function overlay(base: ModuleData, data: ModuleData): ModuleData {
  const out = mergeModuleData(base, data)
  for (const [id, part] of Object.entries(data))
    for (const [k, v] of Object.entries(part)) {
      const target = out[id]!
      if (v === null) delete target[k]
      else if (isRecord(v)) for (const [k2, v2] of Object.entries(v)) if (v2 === null) delete (target[k] as Record<string, unknown>)[k2]
    }
  return out
}

/**
 * 照勾的項目疊出開局。純函式，不改世界資料；一個都沒有套用時回傳原本的 start。
 * 依 options 的順序套用（不看 chosen 的順序）；不認得的 id、前提沒勾的略過
 */
export function applyStart(world: World, chosen: readonly StartChoice[]): StartDef {
  const base = world.start
  if (!base) throw new Error(`世界「${world.meta.name}」沒有開局設定（start）`)
  let start = base
  const applied = new Set<string>()
  for (const o of base.options ?? []) {
    const choice = chosen.find((c) => c.id === o.id)
    if (!choice || (o.needs && !applied.has(o.needs))) continue
    applied.add(o.id)
    let modules = overlay(start.modules ?? {}, o.modules ?? {})
    const list = o.picks && pickable(world.modules, o.picks)
    if (o.picks && list) {
      const wanted = choice.picks ?? o.picks.default ?? []
      const ids = list.map((x) => x.id).filter((id) => wanted.includes(id))
      modules = { ...modules, [o.picks.module]: { ...modules[o.picks.module], [o.picks.to]: ids } }
    }
    start = {
      ...start,
      ...(o.locationId ? { locationId: o.locationId } : {}),
      ...(o.npcIds ? { npcIds: [...o.npcIds] } : {}),
      ...(o.description !== undefined ? { protagonist: { ...start.protagonist, description: o.description } } : {}),
      modules,
    }
  }
  return start
}
