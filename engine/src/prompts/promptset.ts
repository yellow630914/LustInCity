// 提示詞組的讀取、合併與輸出清理。
// 玩家的提示詞組疊在預設之上：缺的欄位用預設補；locked 規則一律還原為預設內容並保持開啟。
// 這裡只做結構消毒，不審查玩家寫的內容（D19）。

import { defaultPromptSet } from './defaults'
import {
  PROMPTSET_FORMAT,
  TASK_IDS,
  type BlockPosition,
  type CleanTag,
  type CustomBlock,
  type PromptSet,
  type RegexRule,
  type RuleEntry,
  type StyleEntry,
  type TaskId,
  type TaskPrompt,
} from './types'

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown, d: string): string => (typeof v === 'string' ? v : d)
const POSITIONS: BlockPosition[] = ['system_end', 'user_start', 'user_end']
/** 第 1 版提示詞組的預設篇幅 */
const OLD_DEFAULT_LENGTH = { min: 600, max: 1500 }
/** 第 2 版以前意圖解析的預設輸出格式（沒有回想線索 recall；ADR 0010） */
const OLD_INTENT_OUTPUT =
  '只輸出一個 JSON 物件，不要其他文字：\n{"commands":[{"type":"指令","params":{}}],"summary":"一句話描述玩家這輪想做什麼"}\n沒有指令時 commands 為空陣列；重大行動的話有歧義時，那個指令加上 "ask": true。'

/** M2 收尾以前 summarization 的預設前言（沒有提到已知事實的整理；ADR 0027）：沒改過的換成現在的預設 */
const OLD_SUMMARIZATION_PREAMBLE = '你是文字遊戲的記錄員，負責把一段時間的回合紀要整理成章節摘要，或把一個人物的筆記整理得更精簡。只根據提供的內容。'

/**
 * 以前的預設規則文字（沒鎖定的規則）：玩家存下的提示詞組裡還是這段文字（沒改過）時，換成現在的預設。
 * 介面存提示詞組時整組一起存，沒有這一步，改過的預設規則到不了舊玩家手上。玩家自己改過的照舊
 */
const OLD_RULE_TEXTS: Partial<Record<TaskId, Record<string, string[]>>> = {
  intent: {
    // M5 白箱以前（沒說空輸入時 commands 給空陣列；M5-WB-02、ADR 0043）
    I3: ['純粹的對話、表情、小動作不需要指令，交給正文處理；只有會改變地點、時間或其他狀態的行動才產生指令。'],
    I4: [
      // wait 加上 until 以前（只說估計分鐘數；白箱複驗問題 3、ADR 0037 補充 2）
      '玩家說要等待、休息、做一段時間的事時，用 wait 指令並估計分鐘數。',
      // M5 白箱以前（沒說跨夜的睡眠由遊戲算、等待不包含上班；M5 白箱 D1、ADR 0043）
      '玩家說要等待、休息、做一段時間的事時，用 wait 指令：玩家說了要等到哪一天幾點，就照玩家的話寫 until（不自己換算），否則估計分鐘數。',
      // carry_on 以前（照常上班時只等到下一班；AI-05、AI-57、ADR 0066）
      '玩家說要等待、休息、做一段時間的事時，用 wait 指令：玩家說了要等到哪一天幾點，就照玩家的話寫 until（不自己換算），否則估計分鐘數。等待是主角照常過日子的一段時間：跨過整夜時遊戲會算主角每晚照常睡覺，不用另外送睡覺的指令；但等待不包含上班這類有自己指令的行動。玩家要跳過一段時間又說照常上班時，wait 只等到下一次上班開始（不知道幾點就照玩家的話等到下一次），那一次的班交給上班的指令，不要用一個 wait 跳過中間的班。',
    ],
    // M4 白箱以前（沒說推門走進眼前的房間也是移動；M4 白箱 Q3）
    I5: [
      '玩家要去「所有地點」裡沒有的地方：這個地方在這個世界合理存在、主角知道怎麼去（附近的店、某條街、公共場所），先用 create_location 照玩家的描述建立（估計從目前的地點過去幾分鐘），再用 move 前往；同一個地方已經在清單上（叫法不同）就直接 move 過去。不合理的（這個世界不存在、主角不知道在哪裡）不要建立，照玩家的話用 move，遊戲會判定去不了。',
      // 沒說去某處做沒有指令的事也要移動、住處裡的房間不用移動（AI-08、AI-02）
      '玩家要去「所有地點」裡沒有的地方：這個地方在這個世界合理存在、主角知道怎麼去（附近的店、某條街、公共場所），先用 create_location 照玩家的描述建立（估計從目前的地點過去幾分鐘），再用 move 前往；同一個地方已經在清單上（叫法不同）就直接 move 過去。不合理的（這個世界不存在、主角不知道在哪裡）不要建立，照玩家的話用 move，遊戲會判定去不了。玩家說推門進去、走進、鑽進眼前一個清單上沒有的房間、店面、角落，也是要去那裡：一樣先 create_location（parentId 寫目前所在的地點 id），再 move。',
    ],
    I6: [
      // M2 白箱以前的回想線索（例子有人名「房東」，沒說不要只寫人名；M2-WB-02）
      '玩家這一輪提到、或要接續的過去的人、事、約定、物品，列在 recall，遊戲會依它們想起相關的舊事：最多 5 個，每個是 20 字以內的短詞（例：「房東」「欠的錢」「上週的飯局」）；沒有就省略 recall。',
      // ADR 0032 的版本（線索寫「和那個人有關的那件事」，常寫得太長、帶著名字；M2-WB-12）
      '玩家這一輪提到、或要接續的過去的事（事件、約定、物品、地方），列在 recall，遊戲會依它們想起相關的舊事：最多 5 個，每個是 20 字以內的短詞。回想線索寫要想起的那件事，不要只寫人名：在場與被提到的人遊戲已經會帶上他們的檔案，線索寫和那個人有關的那件事（例：「欠房東的房租」「上週的飯局」「借走的雨傘」「和室友約好的週末」）；沒有就省略 recall。',
      // ADR 0033 的版本（例子正好是白箱長局的情節，被照抄成線索；M2-WB-14）
      '玩家這一輪提到、或要接續的過去的事（事件、約定、物品、地方），列在 recall，遊戲會用它們去找相關的舊事：一件事一條，最多 5 個。每條只寫那件事的關鍵詞，越短越好，通常 2–8 個字、最長 20 字；不加細節與說明，也不必加人名（例：「借的兩百元」「留貨的風衣」「送走的貓」「上週的飯局」「房租」）。在場與被提到的人遊戲已經會帶上他們的檔案，只寫人名的線索沒有用；沒有就省略 recall。',
    ],
  },
  narration: {
    // M2 白箱重跑以前（沒說先寫完玩家要做的事，正文停在還書之前；M2-WB-09）
    N5: ['正文結束在一個讓玩家可以接著行動的時刻。'],
    // 正文不能替主角做重大決定的時候（ADR 0068 以前）
    N4: ['不替主角說出玩家沒有給的台詞，也不替主角做重大決定；可以描寫主角的感官與下意識反應。'],
    N10: [
      // 沒說買東西要寫到付完錢（AI-01）
      '玩家這一輪說主角要做的事，正文寫成主角做了、寫到有結果（說要還書，就寫到書還掉）；判定摘要寫成沒有發生、失敗或等玩家回答的行動，和結果裡沒有的重大決定，照判定摘要寫。不替主角改變、拖延或放棄玩家的意圖。上一段正文停在半途、玩家說過要做的事，這一輪玩家沒有再提時，當作照玩家原本說的做完了，帶過即可（例：「還完書之後」），不寫成主角改了主意。',
      // 結果裡沒有的重大決定要照判定摘要寫（ADR 0068 以前）
      '玩家這一輪說主角要做的事，正文寫成主角做了、寫到有結果（說要還書，就寫到書還掉）；判定摘要寫成沒有發生、失敗或等玩家回答的行動，和結果裡沒有的重大決定，照判定摘要寫。不替主角改變、拖延或放棄玩家的意圖。上一段正文停在半途、玩家說過要做的事，這一輪玩家沒有再提時，當作照玩家原本說的做完了，帶過即可（例：「還完書之後」），不寫成主角改了主意。玩家說去買某樣東西，這一輪就寫到付了錢、拿到手；店裡沒有、錢不夠時，寫清楚沒買成。不要停在選貨或結帳之前。',
    ],
  },
}

/** 以前的預設輸出格式：沒改過的換成現在的預設 */
const OLD_OUTPUT_SPECS: Partial<Record<TaskId, string[]>> = {
  intent: [
    // 意圖解析第 3 版的 recall 說明寫「需要回想的人、事、約定」（M2-WB-02）
    '只輸出一個 JSON 物件，不要其他文字：\n{"commands":[{"type":"指令","params":{}}],"summary":"一句話描述玩家這輪想做什麼","recall":["需要回想的人、事、約定（可省略）"]}\n沒有指令時 commands 為空陣列；重大行動的話有歧義時，那個指令加上 "ask": true。',
    // ADR 0032 的版本（「要想起的事、約定、物品」；M2-WB-12 改成寫關鍵詞、一件事一條）
    '只輸出一個 JSON 物件，不要其他文字：\n{"commands":[{"type":"指令","params":{}}],"summary":"一句話描述玩家這輪想做什麼","recall":["要想起的事、約定、物品（可省略）"]}\n沒有指令時 commands 為空陣列；重大行動的話有歧義時，那個指令加上 "ask": true。',
    // 沒有 ask 的完整例子（AI-51）
    '只輸出一個 JSON 物件，不要其他文字：\n{"commands":[{"type":"指令","params":{}}],"summary":"一句話描述玩家這輪想做什麼","recall":["那件事的關鍵詞（一件事一條，可省略）"]}\n沒有指令時 commands 為空陣列；重大行動的話有歧義時，那個指令加上 "ask": true。',
  ],
}

function tasksOf(v: unknown, d: TaskId[]): TaskId[] {
  if (!Array.isArray(v)) return d
  return v.filter((t): t is TaskId => (TASK_IDS as readonly string[]).includes(t as string))
}

function mergeRules(base: RuleEntry[], raw: unknown, old: Record<string, string[]> = {}): RuleEntry[] {
  const user = Array.isArray(raw) ? raw.filter(isRecord) : []
  const out: RuleEntry[] = base.map((b) => {
    const u = user.find((x) => x.id === b.id)
    if (b.locked || !u) return { ...b }
    const text = str(u.text, b.text)
    return { ...b, name: str(u.name, b.name), text: old[b.id]?.includes(text) ? b.text : text, on: u.on !== false }
  })
  for (const u of user) {
    if (typeof u.id !== 'string' || base.some((b) => b.id === u.id)) continue
    out.push({ id: u.id, name: str(u.name, u.id), text: str(u.text, ''), on: u.on !== false })
  }
  return out
}

function mergeTask(task: TaskId, base: TaskPrompt, raw: unknown): TaskPrompt {
  const r = isRecord(raw) ? raw : {}
  const outputSpec = str(r.outputSpec, base.outputSpec)
  const own = isRecord(r.preambles) ? r.preambles : {}
  return {
    preamble: str(r.preamble, base.preamble),
    ...(base.preambles ? { preambles: Object.fromEntries(Object.entries(base.preambles).map(([k, v]) => [k, str(own[k], v)])) } : {}),
    rules: mergeRules(base.rules, r.rules, OLD_RULE_TEXTS[task]),
    outputSpec: OLD_OUTPUT_SPECS[task]?.includes(outputSpec) ? base.outputSpec : outputSpec,
  }
}

/** 讀取玩家的提示詞組（JSON），與預設合併。 */
export function loadPromptSet(raw: unknown): PromptSet {
  const base = defaultPromptSet()
  if (!isRecord(raw)) return base
  const rawTasks = isRecord(raw.tasks) ? raw.tasks : {}
  const tasks = Object.fromEntries(TASK_IDS.map((t) => [t, mergeTask(t, base.tasks[t], rawTasks[t])])) as Record<TaskId, TaskPrompt>
  // 第 2 版以前、意圖解析的輸出格式沒改過（還是舊預設）：換成現在的預設（加上回想線索；ADR 0010）。玩家自訂過的照舊
  const before3 = typeof raw.version !== 'number' || raw.version < 3
  if (before3 && tasks.intent.outputSpec === OLD_INTENT_OUTPUT) tasks.intent.outputSpec = base.tasks.intent.outputSpec
  if (tasks.summarization.preamble === OLD_SUMMARIZATION_PREAMBLE) tasks.summarization.preamble = base.tasks.summarization.preamble
  const list = (v: unknown) => (Array.isArray(v) ? v.filter(isRecord) : null)

  const styles: StyleEntry[] =
    list(raw.styles)?.map((s, i) => ({
      id: str(s.id, `style${i + 1}`),
      name: str(s.name, `文風 ${i + 1}`),
      text: str(s.text, ''),
      on: s.on !== false,
      tasks: tasksOf(s.tasks, ['narration']),
    })) ?? base.styles
  const blocks: CustomBlock[] =
    list(raw.blocks)?.map((b, i) => ({
      id: str(b.id, `block${i + 1}`),
      name: str(b.name, `區塊 ${i + 1}`),
      text: str(b.text, ''),
      on: b.on !== false,
      position: POSITIONS.includes(b.position as BlockPosition) ? (b.position as BlockPosition) : 'system_end',
      tasks: tasksOf(b.tasks, ['narration']),
    })) ?? base.blocks
  const regex: RegexRule[] =
    list(raw.regex)?.map((x, i) => ({
      id: str(x.id, `regex${i + 1}`),
      name: str(x.name, ''),
      pattern: str(x.pattern, ''),
      flags: str(x.flags, 'g'),
      replace: str(x.replace, ''),
      on: x.on !== false,
    })) ?? base.regex
  const cleanTags: CleanTag[] =
    list(raw.cleanTags)
      ?.filter((c) => typeof c.tag === 'string' && c.tag)
      .map((c) => ({ tag: String(c.tag), mode: c.mode === 'unwrap' ? 'unwrap' : 'strip', on: c.on !== false })) ??
    base.cleanTags
  const vars: Record<string, string> = isRecord(raw.vars)
    ? Object.fromEntries(Object.entries(raw.vars).filter(([, v]) => typeof v === 'string')) as Record<string, string>
    : {}
  const len = isRecord(raw.narrationLength) ? raw.narrationLength : {}
  // 第 1 版的預設篇幅（600–1500）是沒改過的預設值，不是玩家的選擇：換成現在的預設（P-4、ADR 0019）
  const oldDefault = (typeof raw.version !== 'number' || raw.version < 2) && len.min === OLD_DEFAULT_LENGTH.min && len.max === OLD_DEFAULT_LENGTH.max

  return {
    format: PROMPTSET_FORMAT,
    version: base.version,
    id: str(raw.id, base.id),
    name: str(raw.name, base.name),
    language: str(raw.language, base.language),
    perspective: str(raw.perspective, base.perspective),
    tasks,
    styles,
    blocks,
    regex,
    cleanTags,
    vars,
    narrationLength: oldDefault
      ? { ...base.narrationLength }
      : {
          min: typeof len.min === 'number' ? len.min : base.narrationLength.min,
          max: typeof len.max === 'number' ? len.max : base.narrationLength.max,
        },
  }
}

export function exportPromptSet(set: PromptSet): string {
  return JSON.stringify(set, null, 2)
}

/** 清理 AI 輸出：先處理標籤，再套正規表示式。錯誤的正規表示式略過，不中斷遊戲。 */
export function cleanOutput(text: string, set: PromptSet): string {
  let out = text
  for (const c of set.cleanTags) {
    if (!c.on) continue
    const t = c.tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (c.mode === 'strip') {
      out = out.replace(new RegExp(`<${t}\\b[^>]*>[\\s\\S]*?</${t}>`, 'gi'), '')
      // 未閉合的開頭標籤（串流中斷或模型忘了關）：刪到結尾
      out = out.replace(new RegExp(`<${t}\\b[^>]*>[\\s\\S]*$`, 'i'), '')
    } else {
      out = out.replace(new RegExp(`</?${t}\\b[^>]*>`, 'gi'), '')
    }
  }
  for (const r of set.regex) {
    if (!r.on || !r.pattern) continue
    try {
      out = out.replace(new RegExp(r.pattern, r.flags), r.replace)
    } catch {
      // 玩家寫錯的正規表示式：略過
    }
  }
  return out.trim()
}
