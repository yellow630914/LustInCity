// 判定（01 章 §4 第二步）：指令經由註冊表交給處理器，處理器產生事件並回報事實。
// 引擎決定結果，AI 只負責敘事。未知或無效的指令進入 rejected，正文會知道它沒有發生。

import { emit } from '../core/state'
import type { Command, GameEvent } from '../core/types'
import type { Session } from './session'
import { locationName } from './session'

export interface Resolution {
  facts: string[]
  events: GameEvent[]
  rejected: string[]
}

export interface CommandDef {
  type: string
  tier: 1 | 2 | 3
  /** 給意圖解析器看的說明 */
  description: string
  /** 參數說明，例：{ to: "地點 id 或名稱" } */
  params: Record<string, string>
  handle(s: Session, cmd: Command, out: Resolution): void
}

export class CommandRegistry {
  private defs = new Map<string, CommandDef>()
  register(def: CommandDef): this {
    this.defs.set(def.type, def)
    return this
  }
  get(type: string) {
    return this.defs.get(type)
  }
  list(): CommandDef[] {
    return [...this.defs.values()]
  }
  /** 給意圖解析器的可用指令清單 */
  describe(): string {
    return this.list()
      .map((d) => {
        const ps = Object.entries(d.params)
          .map(([k, v]) => `${k}: ${v}`)
          .join('；')
        return `- ${d.type}：${d.description}${ps ? `（參數 ${ps}）` : ''}`
      })
      .join('\n')
  }
}

function findLocation(s: Session, ref: unknown) {
  const key = String(ref ?? '').trim()
  if (!key) return undefined
  return s.world.locations[key] ?? Object.values(s.world.locations).find((l) => l.name === key)
}

export function builtinCommands(): CommandRegistry {
  const reg = new CommandRegistry()
  reg.register({
    type: 'move',
    tier: 1,
    description: '移動到另一個地點',
    params: { to: '目的地的 id 或名稱（見「可前往」）' },
    handle(s, cmd, out) {
      const dest = findLocation(s, cmd.params.to)
      if (!dest) {
        out.rejected.push(`前往「${String(cmd.params.to ?? '')}」：沒有這個地點`)
        return
      }
      if (dest.id === s.state.locationId) return
      const from = s.state.locationId
      const link = s.world.locations[from]?.links?.find((l) => l.to === dest.id)
      const minutes = link?.minutes ?? 15
      out.events.push(emit(s.state, 'time_advanced', { minutes }))
      out.events.push(emit(s.state, 'moved', { from, to: dest.id }))
      out.facts.push(`主角從${locationName(s, from)}來到${dest.name}（約 ${minutes} 分鐘）`)
    },
  })
  reg.register({
    type: 'wait',
    tier: 1,
    description: '花一段時間做某件事、等待或休息',
    params: { minutes: '分鐘數（1–720）', activity: '做什麼' },
    handle(s, cmd, out) {
      const minutes = Math.round(Number(cmd.params.minutes))
      if (!Number.isFinite(minutes) || minutes < 1) {
        out.rejected.push('等待：時間無效')
        return
      }
      const m = Math.min(minutes, 720)
      out.events.push(emit(s.state, 'time_advanced', { minutes: m }))
      const act = String(cmd.params.activity ?? '').trim()
      out.facts.push(`過了 ${m} 分鐘${act ? `（${act}）` : ''}`)
    },
  })
  return reg
}

/** 每一輪沒有明確花時間的行動時，時間仍會前進一點。 */
export const AMBIENT_MINUTES = 5

export function resolveCommands(s: Session, cmds: Command[]): Resolution {
  const out: Resolution = { facts: [], events: [], rejected: [] }
  const before = s.state.time
  for (const cmd of cmds) {
    const def = s.commands.get(cmd.type)
    if (!def) {
      out.rejected.push(`「${cmd.type}」不是可用的行動`)
      continue
    }
    def.handle(s, cmd, out)
  }
  if (s.state.time === before) out.events.push(emit(s.state, 'time_advanced', { minutes: AMBIENT_MINUTES }))
  return out
}
