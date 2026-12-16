// core.facts：已確認的事實（01 章 §4、02 章）。prompt 會列出「已確定的事實」，避免正文與事實矛盾。
// 狀態區只放最後 STATE_FACTS 條；更早的事實由記憶檢索提供（記憶掛點 facts，ADR 0010）。

import type { GameModule, GameTime, MemoryItem } from '../../kernel'

const textOf = (p: Record<string, unknown>) => String(p.text ?? '').trim()

/** 狀態區（「已知事實」）帶進 prompt 的事實條數：更早的事實是記憶的候選（ADR 0010） */
export const STATE_FACTS = 20

export const factsModule: GameModule = {
  id: 'core.facts',
  name: '事實',
  tier: 'core',
  chapter: '02 章',
  events: {
    fact_added: {
      reduce(state, e) {
        const text = textOf(e.payload)
        if (text && !state.facts.includes(text)) state.facts.push(text)
      },
      // 摘要就是事實本身：撤銷時連帶從回合紀要移除（02 章 §2.2.1）
      summary: (e) => textOf(e.payload),
      icon: 'bookmark',
      undo: (ctx, e) => void ctx.emit('fact_removed', { text: textOf(e.payload) }),
      canUndo: (ctx, e) => ctx.state.facts.includes(textOf(e.payload)),
    },
    fact_removed(state, e) {
      const text = textOf(e.payload)
      state.facts = state.facts.filter((f) => f !== text)
    },
  },
  memory: [
    {
      // 狀態區以外的舊事實（02 章 §3）。紀要文字裡寫到的事實由那一筆紀要蓋掉（coveredBy），不重複載入
      id: 'facts',
      collect(ctx) {
        const facts = ctx.state.facts
        const old = facts.length - STATE_FACTS
        if (old <= 0) return []
        // 事實的時間：最後一個寫入同一句的 fact_added
        const at = new Map<string, GameTime>()
        for (const e of ctx.state.events) if (e.type === 'fact_added') at.set(textOf(e.payload), e.at)
        return facts.slice(0, old).map((text, i): MemoryItem => {
          const time = at.get(text)
          return { id: `fact:${i}`, kind: 'fact', text, importance: 3, ...(time !== undefined ? { time } : {}), coveredBy: [`fact:${text}`] }
        })
      },
    },
  ],
}
