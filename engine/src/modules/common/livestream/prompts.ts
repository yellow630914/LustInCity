// 提示詞片段（dev/work/M9-prompt.md §B 的定稿 L0–L4、W1）。沒有在直播時正文與萃取什麼都沒有；
// 開播、看直播、送禮的指令不寫說明在指令上（unlisted），用得到時才在意圖解析的片段裡講（INV-99）。

import type { ExtractionGroupId, ModuleContext, PromptFragment } from '../../../kernel'
import { previousLines, spoken } from './chat'
import { dataOf } from './data'
import { LEVEL_NAMES, accountOf, accountsOf, canLive, commas, hosting, money, onAir, platformOf, stateOf, stopped, watching } from './logic'
import { giftLabel } from './watch'

const SCALE =
  '尺度分五檔：1 日常（平常的穿著與話題，好好打扮也算）；2 養眼（貼身、偏短，看得出刻意展現身材；健身房的運動服、泳池的泳裝這種場合本來就這樣穿的，姿勢平常時也算這一檔）；3 擦邊（布料很少，姿勢或話裡有暗示）；4 大膽（只穿內衣、幾乎沒穿，或話說得很白）；5 露骨（直接的性內容）。只看穿了什麼、做了什麼，不看人好不好看；介於兩檔之間取低的。'

const NARRATION = [
  '正在直播，這一輪大約三十分鐘：挑其中一兩段，寫鏡頭前與房間裡看得到的事，不必從頭寫到尾。',
  '聊天室另外顯示在旁邊：正文引用的留言最多三則，只挑主角會去回應的，每一則自己一行，寫成「> 暱稱：留言」；其他的一句帶過，不引用原話。觀眾人數、誰送了什麼照判定摘要，不另外加；人少就寫人少的樣子。分成與實拿多少是給你知道的，不用寫進正文。唱歌只寫是什麼樣的歌，不寫真實的歌名、歌手與地名。',
  '觀眾可以起鬨、挑剔、要求更大的尺度、約主角見面。主角可以照做，但不超過這一場選的尺度。玩家說了不要的，就是不要：對方可以不高興、可以再問，主角的態度不會軟下來。不替主角下播。',
].join('\n')

const EXTRACTION = '只在聊天室出現一次的網友不記成人物；和主角有來有往、之後還會再出現的才記。'

/** 主角自己開播（含剛下播的那一輪）：錢已經由引擎算好 */
const PAID = '判定摘要裡的打賞與訂閱是平台上的金額，主角實拿的收入已經入帳，不要再用 earn 記。'

/** 主角自己開播中，或這一輪剛下播 */
const paidNow = (ctx: ModuleContext) => {
  const { live, last } = stateOf(ctx)
  return live?.role === 'host' || last?.turn === ctx.state.turn
}

function extractionText(ctx: ModuleContext, group?: ExtractionGroupId): string | null {
  if (paidNow(ctx)) return group ? EXTRACTION : `${EXTRACTION}${PAID}`
  return stateOf(ctx).live ? EXTRACTION : null
}

const ACTING = [
  `stream_act：正在直播時，照玩家這一輪讓主角做的事寫 level 與 effort。${SCALE}effort：0 掛著、沒怎麼理人；1 正常；2 賣力（唱歌跳舞、認真回應每個人、準備了節目）。每一輪都送一個，看他說的事放在哪一檔（慢慢喝水、不想講話是 0；打電話、聊天是 1）；只有「繼續播」「再播一會兒」這種沒說要做什麼的才不用送。直播的時間與打賞由引擎算，直播中不要用 work_shift、wait。`,
  '玩家說要下播、關掉直播，用 end_scene；同一句說了接著去哪裡，move 也要送。',
  '玩家說還要播多久（「再播兩個小時」），stream_act 多寫 minutes（分鐘）；這一輪照樣只算一段。',
  '離開鏡頭一下（下樓買水、上廁所、去拿東西）不用 move；真的要去別的地方才用。',
].join('\n')

function status(ctx: ModuleContext): string | null {
  const live = hosting(ctx)
  const a = live && accountOf(ctx, live.account)
  if (!live || !a) return null
  const segs = live.segments
  const n = segs.at(-1)?.turn === ctx.state.turn ? segs.length : segs.length + 1
  const tips = segs.filter((s) => s.turn < ctx.state.turn).reduce((t, s) => t + s.revenue, 0)
  // 這一輪的尺度定好之後（寫正文時），正文照著寫
  const level = live.act?.turn === ctx.state.turn && live.act.level > 1 ? `這一段的尺度是${LEVEL_NAMES[live.act.level - 1]}。` : ''
  return `正在直播：${platformOf(ctx, a.platform)?.name ?? a.platform}，帳號「${a.name}」，粉絲 ${commas(a.fans)}，用${live.rig ? '電腦' : '手機'}播，第 ${n} 段，這場到上一段為止打賞 ${money(ctx, tips)}。${level}`
}

/** 寫正文時：上一段最後聊天室裡說了什麼（這一輪的正文還沒寫，最後一筆是上一輪） */
function lastChat(ctx: ModuleContext): string | null {
  const live = stateOf(ctx).live
  if (!live) return null
  const entry = ctx.state.narrative.at(-1)
  const since = live.role === 'host' ? live.segments.filter((s) => s.turn < ctx.state.turn).at(-1)?.turn : entry && entry.turn >= (live.since ?? 0) ? entry.turn : undefined
  const lines = previousLines(entry, since)
  return lines.length ? ['上一段最後，聊天室裡：', ...lines.map(spoken)].join('\n') : null
}

function watchText(ctx: ModuleContext): string | null {
  const live = watching(ctx)
  if (!live) return null
  const attitude = live.npc && ctx.has('relations') ? ctx.query<{ attitude?: string } | null>('relations.get', live.npc)?.attitude : undefined
  return [
    `主角在看「${live.name}」直播，大約十五分鐘。寫畫面裡主播在做什麼、主角這邊的樣子；玩家打的字是主角送出的留言，主播可以看到也可以沒看到。聊天室另外顯示。不替主角送禮、追蹤。`,
    ...(attitude ? [`「${live.name}」是主角認識的人，對主角的態度：${attitude}`] : []),
  ].join('\n')
}

function goLiveHint(ctx: ModuleContext): string | null {
  if (stateOf(ctx).live) return null
  const able = accountsOf(ctx).filter((a) => canLive(ctx, a) && !stopped(ctx, a.id))
  if (!able.length) return null
  return [
    'go_live：玩家說主角要開播、上播時用；有說帳號就寫 account 的 id，說用電腦或手機就寫 with（rig／phone）；玩家說不寫過程、直接播完時寫 quick true 與 segments（照玩家說的時間換算成幾段，每段三十分鐘；一次最多播 8 段，玩家說得更久也照實寫，遊戲只先播 8 段）。level（1 日常、2 養眼、3 擦邊、4 大膽、5 露骨）：玩家自己說了要播到什麼程度才寫，沒說就省略。',
    `可以開播的帳號：${able.map((a) => `${a.id}（${platformOf(ctx, a.platform)?.name ?? a.platform}「${a.name}」）`).join('、')}`,
  ].join('\n')
}

function watchHint(ctx: ModuleContext): string | null {
  if (stateOf(ctx).live) return null
  const on = onAir(ctx)
  if (!on.length || !ctx.query<boolean>('core.turn.mentions', ['直播', ...on.map((o) => o.name)])) return null
  return `watch_live：玩家說要看某人直播、進某人的直播間時用，account 寫 id。現在在播：${on.map((o) => `${o.id}（${o.name}，${o.kind}）`).join('、')}\n${TIP_WHILE_OPENING}`
}

// 都是試過的原文（AI-09、AI-85）
const COUNT = '說要送好幾個時加寫 "count"（例：{"gift":"名稱","count":2}）。'
const TIP_WHILE_OPENING = '同一句話又說要送禮時，後面接著送 tip_host：說了禮物名稱寫 {"gift":"名稱"}，沒說是什麼只寫 {"amount":數字}（沒說多少就估一個小的），不用 spend。' + COUNT
const TIP = '看別人直播時，玩家說送禮、打賞、刷禮物 → 一定送 tip_host，不用 spend，也不要留給正文處理（這個指令沒有列在上面的清單，可以直接用）：說了禮物名稱寫 {"gift":"名稱"}，沒說是什麼、只說大概多少錢寫 {"amount":數字}。'

function tipHint(ctx: ModuleContext): string | null {
  if (!watching(ctx)) return null
  return [
    `${TIP}${COUNT}玩家說要離開直播間用 end_scene。`,
    `禮物：${dataOf(ctx.world).gifts.map((g) => giftLabel(ctx, g)).join('、')}`,
  ].join('\n')
}

export const livestreamPrompts: PromptFragment[] = [
  { id: 'livestream.status', title: '直播', placement: 'state', tasks: ['narration', 'intent'], render: status },
  { id: 'livestream.narration', title: '直播的寫法', placement: 'setting', tasks: ['narration'], render: (ctx) => (hosting(ctx) ? NARRATION : null) },
  { id: 'livestream.chat_last', title: '聊天室', placement: 'state', tasks: ['narration'], render: lastChat },
  { id: 'livestream.watching', title: '看直播', placement: 'state', tasks: ['narration'], render: watchText },
  { id: 'livestream.extraction', title: '直播的網友', placement: 'setting', tasks: ['extraction'], group: 'story', render: extractionText },
  // 分組送時「收入已經入帳」在錢與東西那一組；合成一次時上面那段已經有
  { id: 'livestream.paid', title: '直播的收入', placement: 'setting', tasks: ['extraction'], group: 'deals', render: (ctx, group) => (group && paidNow(ctx) ? PAID : null) },
  { id: 'livestream.go', title: '開直播', placement: 'state', tasks: ['intent'], render: goLiveHint },
  { id: 'livestream.acting', title: '直播中', placement: 'state', tasks: ['intent'], render: (ctx) => (hosting(ctx) ? ACTING : null) },
  { id: 'livestream.watch', title: '看別人直播', placement: 'state', tasks: ['intent'], render: (ctx) => watchHint(ctx) ?? tipHint(ctx) },
]
