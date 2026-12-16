// core.facts：已確認的事實（01 章 §4、02 章）。prompt 會列出「已確定的事實」，避免正文與事實矛盾。

import type { GameModule } from '../../kernel'

const textOf = (p: Record<string, unknown>) => String(p.text ?? '').trim()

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
}
