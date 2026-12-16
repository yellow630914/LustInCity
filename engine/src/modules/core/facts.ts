// core.facts：已確認的事實（01 章 §4、02 章）。prompt 會列出「已確定的事實」，避免正文與事實矛盾。

import type { GameModule } from '../../kernel'

export const factsModule: GameModule = {
  id: 'core.facts',
  name: '事實',
  tier: 'core',
  chapter: '02 章',
  events: {
    fact_added(state, e) {
      const text = String(e.payload.text ?? '').trim()
      if (text && !state.facts.includes(text)) state.facts.push(text)
    },
  },
}
