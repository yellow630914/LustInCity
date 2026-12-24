// 給萃取的片段：record_post 是 unlisted，用法寫在這裡；沒提到平台、發文、朋友圈時一個字都不送。

import type { ModuleContext, PromptFragment } from '../../../kernel'
import { circleName, recentSentence } from './circle'
import { platforms } from './logic'

const WORDS = ['發文', '動態', '貼文']

function record(ctx: ModuleContext): string | null {
  const circle = circleName(ctx)
  const names = platforms(ctx)
    .filter((p) => !p.in)
    .flatMap((p) => [p.name, ...(p.aliases ?? [])])
  if (!ctx.query<boolean>('core.turn.mentions', [...names, ...WORDS, ...(circle ? [circle] : [])])) return null
  const posted = recentSentence(ctx)
  return [
    circle
      ? `正文裡某個人這時才發了動態、${circle}時用 record_post（主角滑手機看到的已經在手機裡，不記）：who、platform、text 一句話。主角自己發的平台貼文不用；主角發了${circle}才用，who 寫主角、platform 寫${circle}。`
      : '正文裡某個人這時才發了動態時用 record_post（主角滑手機看到的已經在手機裡，不記）：who、platform、text 一句話。主角自己發的不用。',
    '上面這些用指令記了的，不要再寫進 facts。',
    ...(posted ? [`${posted}（已經記過的，不要再記）`] : []),
  ].join('\n')
}

export const recordFragment: PromptFragment = { id: 'feed.record', title: '動態怎麼記', tasks: ['extraction'], group: 'story', placement: 'state', order: 75, render: record }
