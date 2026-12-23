// 兩個便宜的呼叫（judge：只要一行，第一行不是 JSON 就整個走退路）。素材一律照送，不看尺度；失敗、拒寫不改寫素材再送。
// 判斷類沒有數字就算不下去，所以有退路；退路的那一則帶 guess，下次打開再看一次。提示詞是 M9-prompt 的定稿。

import type { CrowdDef, ModuleContext } from '../../../kernel'
import { dataOf } from './data'
import { clampGrade, clipWords, exposureOf, fallbackLevel, lookKey, lookLines, photoOf, stateOf } from './logic'
import { TEXT_MAX, WHY_MAX, type Photo } from './types'

export const GRADES =
  '尺度分五檔：1 日常（平常的穿著與話題，好好打扮也算）；2 養眼（貼身、偏短，看得出刻意展現身材；健身房的運動服、泳池的泳裝這種場合本來就這樣穿的，姿勢平常時也算這一檔）；3 擦邊（布料很少，姿勢或話裡有暗示）；4 大膽（只穿內衣、幾乎沒穿，或話說得很白）；5 露骨（直接的性內容）。只看穿了什麼、做了什麼，不看人好不好看；介於兩檔之間取低的。'

const CAMERA = 'camera 是這一張有沒有打理好、拍不拍得出來，和尺度無關：1 狼狽（沒睡、哭過、衣服皺了）；2 隨便；3 一般出門的樣子；4 有打理、看得出用心；5 很難得的一張。外貌、穿著、妝髮、狀態一起看。'

function shotTask(ctx: ModuleContext, p: Photo): string {
  const head = p.clip
    ? [`主角剛拍了一段${clipWords(p.clip)}的影片。照下面的資料寫一行：`, '{"text":"影片裡在做什麼，一句話，三十字以內","pic":"畫面類型","level":1,"camera":3,"why":"上鏡的理由，十五字以內"}']
    : ['主角剛拍了一張照片。照下面的資料寫一行：', '{"text":"一句畫面描述，三十字以內","pic":"畫面類型","level":1,"camera":3,"why":"上鏡的理由，十五字以內"}']
  const scenes = dataOf(ctx.world).scenes.map((s) => `${s.id}（${s.name}）`)
  return [...head, `pic 從這些選：${scenes.join('、')}。`, GRADES, `${CAMERA}照片裡沒有主角時寫 3，text 也不要寫到主角。`].join('\n')
}

const LOOK_TASK = ['主角準備開播，看主角現在的樣子。照下面的資料寫一行：', '{"camera":3,"level":1,"why":"…"}', GRADES, CAMERA].join('\n')

const str = (v: unknown, max: number): string => (typeof v === 'string' ? [...v.trim()].slice(0, max).join('') : '')

/** 尺度與上鏡要是數字（夾在 1–5），不然整行不要 */
function judged(raw: unknown) {
  const x = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  if (!Number.isFinite(x.level) || !Number.isFinite(x.camera)) return null
  return { level: clampGrade(x.level as number), camera: clampGrade(x.camera as number), why: str(x.why, WHY_MAX) }
}

/** 要寫的那一張：描述還沒寫好、或用的是退路 */
function waiting(ctx: ModuleContext, id: unknown): Photo | undefined {
  const p = photoOf(ctx, id)
  return p?.seen && (p.pending || p.guess) ? p : undefined
}

const shot: CrowdDef = {
  id: 'photos.shot',
  kind: 'judge',
  save: 'photo_written',
  build(ctx, params) {
    const p = waiting(ctx, params.id)
    return p ? { task: shotTask(ctx, p), context: p.seen!.lines.join('\n'), max: 1 } : null
  },
  parse(ctx, raw) {
    const x = judged(raw)
    if (!x) return null
    const { text, pic } = raw as Record<string, unknown>
    return { ...x, text: str(text, TEXT_MAX), pic: dataOf(ctx.world).scenes.some((s) => s.id === pic) ? pic : 'other' }
  },
  // 描述與畫面類型不動
  fallback: (ctx, params) => {
    const p = waiting(ctx, params.id)
    return p ? [{ guess: true, camera: 3, level: fallbackLevel(p.seen!.exposure) }] : []
  },
}

const look: CrowdDef = {
  id: 'photos.look',
  kind: 'judge',
  save: 'look_written',
  build(ctx) {
    const last = stateOf(ctx).look
    if (last && !last.guess && last.key === lookKey(ctx)) return null
    return { task: LOOK_TASK, context: lookLines(ctx).join('\n'), max: 1 }
  },
  parse: (_ctx, raw) => judged(raw),
  fallback: (ctx) => [{ guess: true, camera: 3, level: fallbackLevel(exposureOf(ctx)) }],
}

export const photoCrowds: CrowdDef[] = [shot, look]
