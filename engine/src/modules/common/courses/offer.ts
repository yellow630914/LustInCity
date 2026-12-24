// 新學期的選修清單請便宜的 AI 開（工單 §5、§6 C5；貢獻點 upkeepJobs，ADR 0049 §5）。
// 一個學期一次；失敗不再試（once），目錄的清單本來就在。

import type { ModuleContext } from '../../../kernel'
import { formatDay } from '../../../kernel'
import { dataOf } from './data'
import { countText } from './events'
import { heldOf, itemsOf, picked, slotsOf, spanOfTerm, stateOf } from './logic'
import { DAY } from './types'

const C5 = `"courses": [{"name": "課名", "time": "週二、週四 19:00-21:00", "note": "在教什麼、老師與班上是什麼樣的人，一兩句"}]：寫這間學校新學期開給主角選的 4 到 6 門選修課。
- 種類分散：和主角的科系有關的、輕鬆好過的、要花力氣的、有點特別的。修過的不再開。
- 一門課一週一到兩次，一次一到三小時，在 08:00 到 22:00 之間，彼此盡量不要撞在一起。time 照上面的寫法。
- 課名與人名自己取，不用真實的學校與人名。不寫會發生什麼事，不寫成績。`

export function offerJob(ctx: ModuleContext) {
  const { school, offer } = stateOf(ctx)
  if (!school || !offer || offer.settled || picked(ctx)) return null
  const data = dataOf(ctx.world)
  const cal = ctx.world.calendar
  const pc = ctx.state.protagonist
  const span = spanOfTerm(ctx, offer.term)
  const past = itemsOf(ctx)
    .filter((c) => c.status !== 'proposed')
    .map((c) => `- ${c.name}：${countText(slotsOf(ctx, c).length > 0, c.attended, heldOf(ctx, c))}。${c.now ? `目前：${c.now}` : ''}`)
  const samples = data.catalog.filter((d) => d.elective).map((d) => `- ${d.name}${d.time ? `（${d.time}）` : ''}：${d.note}`)
  return {
    key: `offer${offer.term}`,
    label: '選修清單',
    input: [
      { title: '學校', text: [data.schools[school.id]?.name, `學籍：${school.note}`].filter(Boolean).join('\n') },
      { title: '主角', text: [pc.name, pc.pronouns ? `稱呼：${pc.pronouns}` : '', pc.description].filter(Boolean).join('\n') },
      { title: '修過的課', text: past.join('\n') || '（沒有）' },
      { title: '這個學期', text: `第 ${offer.term} 學期：${formatDay(cal, span.start)}到${formatDay(cal, span.end - DAY)}` },
      { title: '選修課的範例', text: samples.join('\n') || '（沒有）' },
    ],
    spec: C5,
    command: 'offer_courses',
    params: { term: offer.term },
    once: true as const,
  }
}
