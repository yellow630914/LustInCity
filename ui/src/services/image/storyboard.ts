// 分鏡（ADR 0081）：正文 → 要畫的幾張圖。照 ElondiaRPG 的 narrator/sceneInfo.ts 改寫：一次寫完畫面、每個人的位置與描述、分級。
// 這裡只組請求、讀回覆、組成生圖的提示詞；呼叫 AI 與出圖在 stores/gallery.ts。不用 @/ 的值匯入，測試可以直接讀。

import { CAMERA_FIRST_RULES, MOSS_LAYOUT_RULES, MOSS_WRITING_RULES, type ImagePreprocessor } from './imageInfo'
import { layoutText, positionBox, sanitizeItem, type LayoutItem } from './mossLayout'

/** 分級：只是標示，用來決定走一般還是成人的路由；不改寫、不擋 */
export const SCENE_RATINGS = ['general', 'suggestive', 'explicit'] as const
export type SceneRating = (typeof SCENE_RATINGS)[number]
export const RATING_NAME: Record<SceneRating, string> = { general: '一般', suggestive: '有性暗示或裸露', explicit: '性行為' }

export type ScenePosition = 'left' | 'center' | 'right'
const POSITIONS: ScenePosition[] = ['left', 'center', 'right']

/** 可以登場的人 */
export interface SceneCastMember {
  id: string
  name: string
  age: number
  appearance: string
  /** 不在主角身邊、正文裡寫到的人（例：雙視角的另一邊） */
  aside?: boolean
}

export interface ScenePlan {
  rating: SceneRating
  /** 整體畫面（MOSS 的 caption） */
  scene: string
  characters: { id: string; name: string; position: ScenePosition; prompt: string; x?: [number, number]; y?: [number, number] }[]
  items?: LayoutItem[]
  negative?: string
}

/** 一張插圖：插在第 after 段之後（從 0 起算） */
export interface SegmentPlan {
  after: number
  plan: ScenePlan
}

export interface SceneInput {
  location: string
  time: string
  cast: SceneCastMember[]
  body: string
}

/** 畫面上最多幾個人 */
export const SCENE_MAX_CHARACTERS = 4
/** 一段正文最多幾張 */
export const SCENE_MAX = 4
/** 玩家改分鏡的一句話上限 */
export const SCENE_NOTE_MAX = 200

/** 玩家自己選的段落（從 0 起算）；notes 是對那一張的要求；kept 是已經有圖、這次不畫的段落 */
export interface SceneSpots {
  after: number[]
  notes?: Record<number, string>
  kept?: number[]
}

export type SceneCount = '1' | 'length' | '2' | '3' | '4'
export const SCENE_COUNTS: SceneCount[] = ['1', 'length', '2', '3', '4']
export const SCENE_COUNT_NAME: Record<SceneCount, string> = { 1: '1 張', length: '依長度（約每 400 字一張）', 2: '最多 2 張', 3: '最多 3 張', 4: '最多 4 張' }

/** 正文的段落：畫面（Prose.vue）與分鏡用同一種切法，編號才對得上 */
export const paragraphsOf = (body: string): string[] => body.split(/\n+/).map((p) => p.trim()).filter(Boolean)

/** 這次最多幾張：不超過段落數 */
export function sceneMax(setting: SceneCount, paragraphs: string[]): number {
  const want = setting === 'length' ? Math.round(paragraphs.reduce((s, p) => s + p.length, 0) / 400) : Number(setting)
  return Math.max(1, Math.min(SCENE_MAX, paragraphs.length || 1, want || 1))
}

/** 每段標上編號（從 1 起算），太長的截短 */
function numbered(paragraphs: string[]): string {
  const per = Math.max(200, Math.floor(6000 / Math.max(1, paragraphs.length)))
  return paragraphs.map((p, i) => `[${i + 1}] ${p.length > per ? `${p.slice(0, per)}……` : p}`).join('\n')
}

/** 分鏡的規則：玩家可以在設定裡改。輸出格式、張數、寫法由程式另外接 */
export const DEFAULT_SCENE_RULES = [
  '你是插圖的分鏡師。依使用者給的正文設計插在段落之間的插圖，交給 AI 生圖。',
  '1. characters 只放畫面上看得清楚的人，從「可以登場的人」裡選；其他人（路人、背景的人）寫在 scene 裡。',
  '2. scene：人數（例如 2girls, 1boy）、地點與背景、時段與光線、氣氛、鏡頭與構圖。不要寫各角色的外貌細節。',
  '3. 每個角色的 prompt：照提供的外貌與穿著（髮色、眼睛、體型不要改；正文寫這一刻換了穿著時照正文），加上表情、動作與姿勢；要和其他人的位置與互動對得上。',
  '4. position 是角色在畫面上的位置；兩個人時通常一左一右。',
  '5. 不要寫出角色名字、地名或作品名稱。',
  '6. 每一張都照這個順序設計：先依這一刻決定鏡頭（距離、角度）與每個人的位置、朝向；再排每個人最自然的姿勢與彼此的互動（簡單合理，一處接觸只做一件事）；最後才依鏡頭篩選外貌素材。',
  '7. 同一個角色在每一張的外貌寫法（髮色、眼睛、體型）要一字不差；服裝、表情、動作照那一刻寫。',
  CAMERA_FIRST_RULES,
].join('\n')

const RATING_RULE = '- rating：照這張圖的內容標示。general 是一般；suggestive 是有性暗示或裸露；explicit 是性行為。這只用來決定交給哪一個生圖服務，不影響畫面怎麼設計。每一張分開標。'
const BODY_RATING_RULE = '- 最外層的 rating：整段正文裡程度最高的內容，用同樣的三種標示。主角不在場、寫別人視角的段落也算，和你挑了哪幾個時刻無關。'
const SPOT_RATING_RULE = '- 最外層的 rating：這次指定的段落裡程度最高的內容，用同樣的三種標示。'
const VIEW_RULE = '- 正文插了別人視角的段落時，那一段和主角的段落一樣可以挑。每一張只畫那一刻同在一個地方的人。'

/** 這個服務的寫法：內建的 MOSS 版面只給寫法與框的規則；其他的整份附上，形象圖專用的規定不算 */
function writing(format: ImagePreprocessor): string {
  if (format.builtin && format.output === 'layout') return `scene 是整張圖的描述（caption），照下面的寫法；每個角色的 prompt 寫這個人的外貌、服裝、表情與姿勢，並寫 x、y（這個人佔畫面的範圍）；臉、手、道具與重要的場景元素寫在 items；這張圖專屬的負面標籤寫在 negative：\n${MOSS_WRITING_RULES}\n${MOSS_LAYOUT_RULES}`
  return `scene 與每個角色的 prompt 照下面這份指示的寫法寫。只套用寫法：輸出仍然是上面的 JSON；它是給單人形象圖用的，裡面關於人數、面向觀眾、置中的規定在這裡不算數。\n${format.instructions.trim()}`
}

export interface SceneRequest {
  input: SceneInput
  max: number
  format: ImagePreprocessor
  /** 能分開描述每個人（NovelAI V4、MOSS 版面） */
  multi: boolean
  rules?: string
  /** 玩家自己選了要畫哪幾段 */
  spots?: SceneSpots
  /** 改分鏡：原本的分鏡與玩家想改的地方 */
  revise?: { plan: ScenePlan; after: number; note: string }
}

export function scenePrompt(o: SceneRequest): { system: string; user: string } {
  const paragraphs = paragraphsOf(o.input.body)
  const names = (list: number[]) => list.map((a) => `第 ${a + 1} 段`).join('、')
  const layout = o.format.output === 'layout'
  const char = `{"id": "可以登場的人的 id", "position": "left | center | right", ${layout ? '"x": [左, 右], "y": [上, 下], ' : ''}"prompt": "這個角色"}`
  const one = `{"after": 段落編號, "rating": "general | suggestive | explicit", "scene": "整體畫面", "characters": [${char}]${layout ? ', "items": [{"label": "object", "caption": "她的右手……", "x": [左, 右], "y": [上, 下]}], "negative": "這張圖專屬的負面標籤"' : ''}}`
  const what = o.revise
    ? '- 玩家要改一張已經畫好的插圖：照「原本的分鏡」改寫，只改玩家要求的部分，以及跟著要改的地方（位置、互動、鏡頭要對得上），其他照原本的。只畫這一張。'
    : o.spots
      ? `- 玩家指定了要畫的段落：${names(o.spots.after)}。每一段畫一張，after 照寫那一段的編號。畫那一段正在發生的事；太短或只有對話時，參考前後幾段補足場景。不要改畫別段的內容。${o.spots.kept?.length ? `${names(o.spots.kept)}已經有插圖，不用畫。` : ''}`
    : o.max === 1
      ? '- 挑出最能代表這段正文的一刻，畫一張。'
      : `- 挑出 1～${o.max} 個畫面差別最大的時刻，每個時刻一張，依時間順序。不要兩張畫同一件事；正文短、場面單純時少畫幾張。`
  const system = [
    (o.rules?.trim() || DEFAULT_SCENE_RULES),
    '這次的要求：',
    what,
    `- 每張最多 ${SCENE_MAX_CHARACTERS} 個人。after 是那一刻所在段落的編號，只寫數字。`,
    ...(o.revise || o.spots ? [] : [VIEW_RULE]),
    RATING_RULE,
    ...(o.revise ? [] : [o.spots ? SPOT_RATING_RULE : BODY_RATING_RULE]),
    '- 畫風、畫師與畫質詞由程式另外接，不要寫。',
    o.multi ? '' : '- 這個生圖服務不能分開描述每個人：scene 也要簡短交代每個人在哪裡、在做什麼（例如 on the left, on the right）。',
    '只輸出一個 JSON 物件，不要任何說明或程式碼框：',
    o.revise ? `{"images": [${one}]}` : `{"rating": "general | suggestive | explicit", "images": [${one}]}`,
    '',
    writing(o.format),
  ].filter((x, i, a) => x || a[i - 1]).join('\n')
  const user = [
    o.input.location && `地點：${o.input.location}`,
    o.input.time && `時間：${o.input.time}`,
    `\n正文（已分段）：\n${numbered(paragraphs)}`,
    o.input.cast.length ? `\n可以登場的人：\n${o.input.cast.map((c) => `- id: ${c.id}｜${c.name}（${c.age} 歲，成年人${c.aside ? '；正文寫到，不在主角身邊' : ''}）：${c.appearance}`).join('\n')}` : '\n沒有指定要登場的人：characters 留空，人物寫在 scene 裡。',
    ...(o.spots?.after ?? []).filter((a) => o.spots!.notes?.[a]).map((a) => `\n玩家對第 ${a + 1} 段那一張的要求（優先照做）：${o.spots!.notes![a]!.trim().slice(0, SCENE_NOTE_MAX)}`),
    o.revise ? `\n原本的分鏡（在第 ${o.revise.after + 1} 段之後）：\n${planJson(o.revise.plan)}\n\n玩家想改的地方：${o.revise.note.trim().slice(0, SCENE_NOTE_MAX)}` : '',
  ].filter(Boolean).join('\n')
  return { system, user }
}

/** 交給 AI 看的分鏡（和它寫的格式一樣，不給名字） */
export function planJson(p: ScenePlan): string {
  return JSON.stringify({
    rating: p.rating, scene: p.scene,
    characters: p.characters.map((c) => ({ id: c.id, position: c.position, ...(c.x && c.y ? { x: c.x, y: c.y } : {}), prompt: c.prompt })),
    ...(p.items?.length ? { items: p.items } : {}), ...(p.negative ? { negative: p.negative } : {}),
  })
}

// ---- 讀回覆 ----

/** 從 start 起找配對的右括號（略過字串裡的）；找不到是 -1 */
function closing(text: string, start: number): number {
  let depth = 0
  let quoted = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!
    if (quoted) {
      if (ch === '\\') i++
      else if (ch === '"') quoted = false
    } else if (ch === '"') quoted = true
    else if (ch === '{' || ch === '[') depth++
    else if ((ch === '}' || ch === ']') && --depth === 0) return i
  }
  return -1
}

/** 取出 JSON：容忍程式碼框、前後的說明、after 寫成「第 7 段」、多餘的逗號；被截斷時留下寫完的那幾張 */
export function extractSceneJson(text: string): unknown {
  if (!text.trim()) throw new Error('寫分鏡的 AI 回覆是空的：可能是模型拒絕，或輸出額度被思考用完')
  const start = text.indexOf('{')
  if (start < 0) throw new Error(`寫分鏡的 AI 沒有照格式回覆：「${text.trim().slice(0, 120)}」`)
  const body = text.slice(start)
    .replace(/"after"\s*:\s*("?)[^\d",}\n]*?(\d+)[^,}\n]*?\1(?=\s*[,}\n])/g, '"after": $2')
    .replace(/,(\s*[}\]])/g, '$1')
  const end = closing(body, 0)
  if (end >= 0) {
    try {
      return JSON.parse(body.slice(0, end + 1))
    } catch {
      throw new Error(`寫分鏡的 AI 回覆的 JSON 讀不懂：「${text.trim().slice(0, 120)}」`)
    }
  }
  const images: unknown[] = []
  const list = /"images"\s*:\s*\[/.exec(body)
  for (let i = list ? list.index + list[0].length : -1; i >= 0;) {
    const open = body.indexOf('{', i)
    const close = open < 0 ? -1 : closing(body, open)
    if (close < 0) break
    try {
      images.push(JSON.parse(body.slice(open, close + 1)))
    } catch {
      break
    }
    i = close + 1
  }
  if (images.length) return { images, rating: /^\{\s*"rating"\s*:\s*"(\w+)"/.exec(body)?.[1] }
  throw new Error('寫分鏡的 AI 回覆被截斷了：可以調高模型來源的輸出上限，或少畫幾張')
}

/** 沒標、標錯：當成一般 */
const ratingOf = (v: unknown): SceneRating => SCENE_RATINGS.find((x) => x === v) ?? 'general'

const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)

function parsePlan(r: Record<string, unknown>, cast: readonly { id: string; name: string }[]): ScenePlan | undefined {
  const scene = typeof r.scene === 'string' ? r.scene.trim() : ''
  if (!scene) return undefined
  const characters: ScenePlan['characters'] = []
  for (const raw of Array.isArray(r.characters) ? r.characters : []) {
    const c = obj(raw)
    const who = cast.find((m) => m.id === c?.id || m.name === c?.id)
    if (!c || !who || characters.length >= SCENE_MAX_CHARACTERS || characters.some((x) => x.id === who.id) || typeof c.prompt !== 'string' || !c.prompt.trim()) continue
    const box = c.x !== undefined && c.y !== undefined ? sanitizeItem({ caption: c.prompt, x: c.x, y: c.y }) : undefined
    characters.push({ id: who.id, name: who.name, position: POSITIONS.includes(c.position as ScenePosition) ? (c.position as ScenePosition) : 'center', prompt: c.prompt.trim(), ...(box ? { x: box.x, y: box.y } : {}) })
  }
  // 兩個人站在同一邊時拉開
  if (characters.length === 2 && characters[0]!.position === characters[1]!.position) {
    characters[0]!.position = 'left'
    characters[1]!.position = 'right'
  }
  const items = (Array.isArray(r.items) ? r.items : []).map(sanitizeItem).filter((x): x is LayoutItem => !!x).slice(0, 16)
  const negative = (Array.isArray(r.negative) ? r.negative.filter((x) => typeof x === 'string').join(', ') : typeof r.negative === 'string' ? r.negative : '').trim().slice(0, 600)
  const rating = ratingOf(r.rating)
  return { rating, scene, characters, ...(items.length ? { items } : {}), ...(negative ? { negative } : {}) }
}

/** 整段正文的分級（含別人視角的段落）：選路由用；沒寫是一般 */
export function bodyRating(text: string): SceneRating {
  const r = obj(extractSceneJson(text))
  return Array.isArray(r?.images) ? ratingOf(r.rating) : 'general'
}

/** 讀分鏡的回覆：編號對不上的放在最後一段之後、同一段重複與沒有畫面的略過；依段落順序，最多 max 張。
 * only：玩家指定的段落；只指定一段時一定放在那裡，指定好幾段時對不上的略過 */
export function parseScenes(text: string, cast: readonly { id: string; name: string }[], count: number, max: number, only?: readonly number[]): SegmentPlan[] {
  const r = obj(extractSceneJson(text)) ?? {}
  const list = Array.isArray(r.images) ? r.images : [r]
  const out: SegmentPlan[] = []
  for (const x of list) {
    const o = obj(x)
    const plan = o && parsePlan(o, cast)
    if (!plan) continue
    const n = Number(o.after) - 1
    const after = only?.length === 1 ? only[0]! : Number.isInteger(n) && n >= 0 && n < count ? n : Math.max(0, count - 1)
    if (only && !only.includes(after)) continue
    if (!out.some((p) => p.after === after)) out.push({ after, plan })
  }
  if (!out.length) throw new Error('寫分鏡的 AI 沒有寫出畫面')
  return out.slice(0, max).sort((a, b) => a.after - b.after)
}

// ---- 組成生圖的請求 ----

const POSITION_TEXT: Record<ScenePosition, string> = { left: 'on the left', center: 'in the center', right: 'on the right' }
const POSITION_X: Record<ScenePosition, number> = { left: 0.3, center: 0.5, right: 0.7 }

/** 畫風照原樣接在最後。multi：NovelAI V4 以後每個人分開送 */
export function composeScene(p: ScenePlan, output: ImagePreprocessor['output'], multi: boolean, style: string): { prompt: string; characters?: { prompt: string; x: number; y: number }[] } {
  const s = style.trim()
  if (output === 'layout') {
    const n = p.characters.length
    return {
      prompt: layoutText({
        caption: [p.scene, s].filter(Boolean).join(', '),
        items: [...p.characters.map((c) => ({ label: 'character' as const, caption: c.prompt, ...(c.x && c.y ? { x: c.x, y: c.y } : positionBox(c.position, n)) })), ...(p.items ?? [])],
        ...(p.negative ? { negative: p.negative } : {}),
      }),
    }
  }
  if (multi && p.characters.length) return { prompt: [p.scene, s].filter(Boolean).join(', '), characters: p.characters.map((c) => ({ prompt: c.prompt, x: POSITION_X[c.position], y: 0.5 })) }
  if (output === 'tags') return { prompt: [p.scene, ...p.characters.map((c) => c.prompt), s].filter(Boolean).join(', ') }
  return { prompt: [p.scene, ...p.characters.map((c) => `${POSITION_TEXT[c.position]}: ${c.prompt}`), ...(s ? [`Art style: ${s}`] : [])].join('\n') }
}

/** 不預處理的服務：描述直接送出（沒有分鏡） */
export function sceneSemantic(o: SceneInput, style: string, spot?: { after: number; note?: string }): string {
  const at = spot && paragraphsOf(o.body)[spot.after]
  const cast = o.cast.map((c) => `- ${c.name}（${c.age} 歲，成年人）：${c.appearance}`).join('\n')
  // 太長時截短；指定了段落就留到那一段為止的內容
  const till = at ? paragraphsOf(o.body).slice(0, spot.after + 1).join('\n\n').length : 0
  const from = Math.max(0, till - 2400)
  const body = o.body.length > 2400 ? `${from ? '……' : ''}${o.body.slice(from, from + 2400)}${from + 2400 < o.body.length ? '……' : ''}` : o.body
  return [
    o.location || o.time ? `場景：${[o.location, o.time].filter(Boolean).join('，')}。` : '',
    cast ? `登場角色：\n${cast}` : '',
    `正文：\n${body}`,
    at ? `請畫出這一刻：${at}${spot.note ? `\n要求：${spot.note}` : ''}\n畫風：${style}` : `請畫出正文最有畫面感的一個瞬間。畫風：${style}`,
  ].filter(Boolean).join('\n\n')
}
