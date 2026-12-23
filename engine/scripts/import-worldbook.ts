// 把 source/ 的 SillyTavern 世界書轉成世界包 src/worlds/lustincity/data/worldbook.json。
// 條目的預設分類與開關依附錄 B（世界書遷移對照表）。
// 用法：npm run import-worldbook [-- 來源.json 輸出.json]

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { exportWorldPack } from '../src/world/pack'
import { importSillyTavern, toTraditional } from '../src/world/st'
import type { LoreCategory, LoreEntry } from '../src/world/types'

const here = dirname(fileURLToPath(import.meta.url))
const src = resolve(process.argv[2] ?? resolve(here, '../../source/worldbook_v2_四季國際中心.json'))
const out = resolve(process.argv[3] ?? resolve(here, '../src/worlds/lustincity/data/worldbook.json'))

/** D14：真實地名改為架空名。鍵為轉繁後的寫法。 */
const NAME_MAP: Record<string, string> = {
  中華人民共和國上海市: '滬海市',
  上海市: '滬海市',
  上海: '滬海',
  杭州: '錢塘',
}

/** 附錄 B：指令類常駐；規則類已由引擎接手（或已被取代），預設停用；19 正文格式已由 D12 取代。 */
const DIRECTIVE = new Set([0, 12, 26])
const RULE_DISABLED = new Set([1, 2, 3, 4, 5, 10])
const SUPERSEDED = new Set([19])
/** 和手機的 App 衝突（叫正文自己生成貼文或短影片、扣精力），預設停用：條目 → 取代它的 App。 */
const REPLACED_BY_APP = new Map([[14, '小紅書'], [16, '抖音']])
/** 02 §2.5、附錄 B：28 塞壬在主角發現前只給敘事（audience: narrator）。 */
const NARRATOR_ONLY = new Set([28])

/**
 * 條目 12（敘事推演思維鏈）依 01 §4.1、14 §1 改寫：刪去自行概率檢定、自行歸檔數值、
 * 「健康」系統與摘要輸出，改為依「判定摘要」（NarrativeBrief）撰寫，只留文風、視角、NPC 知情權與節奏。
 * 重新匯入時以此取代原文，不會回到舊內容。
 */
const CHAIN_OF_THOUGHT_ENTRY = 12

/**
 * 條目 26（文風基調）只講文風：把引用已停用《正文格式規範》與舊推演流程的兩句，
 * 改成與新條目 12 一致的寫法；其餘文字保持原樣。找不到原句時匯入直接失敗，避免來源變動後悄悄失效。
 */
const STYLE_ENTRY = 26
const STYLE_REPLACEMENTS: Array<[string, string]> = [
  [
    'no_format_conflict: 本條目只管文風與氛圍，不改變《正文格式規範》條目規定的回覆結構，也不改變《核心邏輯》的推演流程。',
    'style_only: 本條目只管文風與氛圍，不涉及回覆結構；回覆只輸出正文，其餘由遊戲處理。',
  ],
  [
    '與「敘事推演思維鏈」互補：思維鏈負責「推演什麼」——照舊現實、照舊有代價、照舊會痛；本條目負責「怎麼說」——',
    '與「敘事撰寫準則」互補：結果與代價由引擎決定、照舊現實、照舊會痛；本條目只負責「怎麼說」——',
  ],
  ['把推演出來的殘酷包進喜劇外核', '把發生的殘酷包進喜劇外核'],
]
const CHAIN_OF_THOUGHT_REWRITE = [
  '# 本條目定義「魔都求生」的敘事撰寫準則。事件是否發生、行動成敗、金錢與數值變化都由遊戲引擎決定，並以「判定摘要」交給你；你只負責把它寫成好看的正文。',
  '',
  '# 使用原則',
  '- 思考在正式回覆之前完成，保持簡潔，不要把思考過程輸出到正文。',
  '- 正文必須與「判定摘要」及已注入的狀態快照一致：不自行擲骰或檢定、不自行決定事件是否觸發、不自行增減金錢、精力、關係或狀態標籤，也不改寫已被引擎拒絕或決定的結果。',
  '- 堅持現實主義與因果一致：判定摘要給出的結果要寫得有依據（物理、經濟、法律、人際）。**殘酷照舊成立，只是不外露。**',
  '- 黑暗一律用《文風基調》的喜劇外核包裝：先想「這一段怎麼寫才好看好笑」，再想「代價怎麼藏」。代價藏進具體細節、制度流程、旁人態度與事後餘味。',
  '',
  '# 撰寫流程（按序）',
  '1. 讀取情境：確認{{user}}本次行動的意圖，以及判定摘要中的時間、地點、結果與在場人物；盤點可寫的喜劇載體（瑣事、帳單、小梗、場面道具）。',
  '2. NPC 行為：NPC 只能依據自己知道的信息行動，嚴禁全知視角（如是否知道{{user}}的秘密職業、財務狀況、行業黑話）。從慾望、恐懼與矛盾推演最可能的言行；NPC 的荒唐要來自他自己認真的一套邏輯，而不是作者的調侃。',
  '3. 後果呈現：判定摘要給出的後果要客觀真實，不因{{user}}是主角而特殊對待。每個後果選一種呈現：①用一個荒謬到具體的細節露一角；②由旁人習以為常的態度帶過；③留待後面幾輪再發作。**禁止**用旁白或 NPC 的嘴直接總結「這意味著什麼」。',
  '4. 敘事生成：先定本輪用哪一兩個喜劇裝置（冷麵旁白／情緒錯位／流程喜劇／荒謬細節／小梗節拍），再確定敘述重點（事件、NPC 行動、環境變化、{{user}}行為的後果）。',
  '5. 自我檢查：通讀草稿，有沒有一句把殘酷直接說出來？有沒有預告式沉重（「她還不知道」「回不去了」「最後一次」）？有就改成細節、動作或刪掉。',
  '6. 「禁止替代」審查：不描述{{user}}未明確表達的主觀心理活動；不替{{user}}做出任何主動行為或對話。允許描述{{user}}的被動感官體驗（如「你感到肩膀微痛」）、對其行為的客觀複述（如「你接過了那杯酒」）、客觀形象描述。',
  '',
  '# 輸出要求',
  '- 只輸出正文：環境、NPC 與後果用第三人稱描述；{{user}}的行動與對話保持客觀轉述。',
  '- 不輸出狀態欄、場景行、摘要、選項、標題或數值結算；這些由遊戲處理。世界的冰冷交給狀態結算與狀態欄呈現，正文不必複述、提醒或評論。',
  '- 正文的語氣依《文風基調》：喜劇外核在外，殘酷藏在細節與餘味裡。',
  '- 結尾優先收在喜劇節拍、日常動作或一個「笑完才覺得不對」的小細節上；重量留給事後，不留給提問。',
  '',
].join('\n')

/**
 * 觸發字覆寫（bug M2-WB-03）：匯入的 keys 比對是子字串且不分大小寫，原書的泛用詞
 * （倒水、打掃、追劇、看招聘、去酒吧喝一杯都會命中）會讓性產業條目每輪被送進 prompt。
 * remove：從 keys 拿掉的詞（以繁體寫，簡體變體一併移除；拉丁字母不分大小寫）；
 * add：補上的較具體詞。找不到要移除的詞時匯入直接失敗，避免來源變動後悄悄失效。
 */
const KEY_OVERRIDES: Record<number, { remove: string[]; add?: string[] }> = {
  6: { remove: ['助眠', '高薪', '洗耳'] },
  7: { remove: ['會所', '技師', '保健', '泰式'], add: ['私人會所', '按摩技師', '足浴技師', '泰式按摩'] },
  8: { remove: ['酒吧', '公主', '包廂', '夜店', '蹦迪', '果盤', '點歌'], add: ['KTV公主'] },
  9: { remove: ['cos', '陪逛街', '陪吃飯', '地陪', '搭子', '角色扮演', '二次元', '私房'] },
  11: {
    remove: ['面試', '招聘', '應聘', '求職', '入職', '簡歷', '崗位', 'HR', '人事', '話術', '篩選', '底薪', '提成', '業績壓力'],
    add: ['紅線試探'],
  },
  13: { remove: ['筆記', '攻略', '探店', '種草'], add: ['小紅書筆記'] },
  14: { remove: ['筆記', '攻略', '探店', '種草'], add: ['小紅書筆記'] },
  15: { remove: ['短視頻', '直播間', '帶貨', '熱榜', '刷視頻'], add: ['刷抖音', '抖音熱榜', '抖音直播'] },
  16: { remove: ['短視頻', '直播間', '帶貨', '熱榜', '刷視頻'], add: ['刷抖音', '抖音熱榜', '抖音直播'] },
  17: { remove: ['術語', '切口'] },
  18: { remove: ['價格', '價目表', '多少錢', '服務費'], add: ['行情價', '性服務價格', '出臺價格'] },
  20: { remove: ['禮儀小姐', '模特', '演員', '網紅', '經紀人', '通告', '試鏡'], add: ['外圍模特', '私人模特'] },
  21: { remove: ['X', '福利', '引流', '推文', '互關', '開車', '暗號'], add: ['X平臺', 'X平台', 'X地下'] },
  22: { remove: ['TG', '頻道', '群組', '拉群', '中介', '中間人', '騙子'], add: ['TG群', '電報群', '電報頻道'] },
  23: { remove: ['LF', 'QM', '開課', '喝茶', '上門', '過夜', '快餐', '開房'], add: ['樓鳳接客', '快餐價'] },
  24: { remove: ['OF', '訂閱', '訂閱制', '訂閱費', '付費內容', '付費牆', '寫真集', '會員制'], add: ['OnlyFans訂閱'] },
  25: { remove: ['彈幕', '投幣', '硬幣', '充電', '二創'], add: ['B站彈幕', 'B站充電'] },
  28: { remove: ['醫美', '整容', '整形', '微整', '培訓', '改造', '療程'] },
}

const keyNorm = (k: string) => toTraditional(k).toLowerCase()
function overrideKeys(n: number, keys: string[]): string[] {
  const o = KEY_OVERRIDES[n]
  if (!o) return keys
  const drop = new Set(o.remove.map(keyNorm))
  const seen = new Set(keys.map(keyNorm))
  for (const r of drop) if (!seen.has(r)) throw new Error(`條目 ${n} 找不到要移除的觸發字：${r}`)
  const kept = keys.filter((k) => !drop.has(keyNorm(k)))
  return [...new Set([...kept, ...(o.add ?? [])])]
}

/**
 * 條目 28 拆成兩條（M8；07 章 §4.2；dev/work/M8-stage-data.md）。整行搬、不改字：
 * - st28（照舊的關鍵詞）：第一行說明、institution_name、facade、「一、掩護與門檻」整段、分區的 B3-01。
 * - st28_inner（只有「B3 會員區」）：第二行說明當開頭，接 location、true_business、affiliation、B3-02 之後的分區、三、四。
 * 在套完 overrideKeys 之後才拆（拆出來的那一條沒有舊關鍵詞）。找不到分界行時匯入直接失敗。
 */
function splitSiren(lore: LoreEntry[]): void {
  const at = lore.findIndex((e) => e.id === 'st28')
  const entry = lore[at]
  if (!entry) throw new Error('找不到條目 28')
  const lines = entry.content.split('\n')
  const find = (start: string) => {
    const i = lines.findIndex((l) => l.trimStart().startsWith(start))
    if (i < 0) throw new Error(`條目 28 找不到分界行：${start}`)
    return i
  }
  const [tagline, name, location, facade, access, zones, front, second] = [
    '# 表面是', 'institution_name:', 'location:', 'facade:', '# 一、', '# 二、', '- zone: B3-01', '- zone: B3-02',
  ].map(find) as [number, number, number, number, number, number, number, number]
  const zoneHead = lines.slice(zones, front) // 「# 二」與 zones: 兩條都有
  const trimEnd = (l: string[]) => l.join('\n').trimEnd()
  const outer = trimEnd([...lines.slice(0, tagline), lines[name]!, lines[facade]!, '', ...lines.slice(access, second)])
  const inner = trimEnd([lines[tagline]!, lines[location]!, ...lines.slice(facade + 1, access), ...zoneHead, ...lines.slice(second)])
  const note = '世界書條目 28 拆成兩條（M8-stage-data；07 章 §4.2）'
  lore.splice(
    at,
    1,
    { ...entry, content: outer, note },
    { ...entry, id: 'st28_inner', name: `${entry.name}（會員區）`, keys: ['B3 會員區'], content: inner, note },
  )
}

const pack = importSillyTavern(JSON.parse(readFileSync(src, 'utf8')), {
  id: 'worldbook-v2',
  name: '四季國際中心世界書（v2）',
  city: '滬海市',
  nameMap: NAME_MAP,
  classify(e: LoreEntry): Partial<LoreEntry> {
    const n = Number(e.sourceEntry)
    let category: LoreCategory = 'knowledge'
    let constant = false
    let enabled = true
    let note: string | undefined
    if (DIRECTIVE.has(n)) {
      category = 'directive'
      constant = true
    } else if (SUPERSEDED.has(n)) {
      category = 'directive'
      enabled = false
      note = '附錄 B：輸出格式已由 D12 取代（AI 只輸出正文）'
    } else if (REPLACED_BY_APP.has(n)) {
      enabled = false
      note = `${REPLACED_BY_APP.get(n)}由手機的 App 呈現（10 章 §6）：本條目叫正文自己生成內容、扣精力，和 App 衝突`
    } else if (RULE_DISABLED.has(n)) {
      category = 'rule'
      enabled = false
      note = '附錄 B：規則類，由引擎計算；引擎尚未實作前可手動開啟作為敘事參考'
    }
    if (n === CHAIN_OF_THOUGHT_ENTRY) {
      note = '01 §4.1、14 §1：已改寫，刪去自行檢定、歸檔數值、健康與摘要輸出，改為依判定摘要撰寫；覆寫設定在 import-worldbook.ts'
      return { category, constant, enabled, content: CHAIN_OF_THOUGHT_REWRITE, note }
    }
    if (n === STYLE_ENTRY) {
      let content = e.content
      for (const [from, to] of STYLE_REPLACEMENTS) {
        if (!content.includes(from)) throw new Error(`條目 26 找不到要改寫的句子：${from}`)
        content = content.replace(from, to)
      }
      note = '文風條目只講文風：已移除對《正文格式規範》與舊推演流程的引用（覆寫設定在 import-worldbook.ts）'
      return { category, constant, enabled, content, note }
    }
    return { category, constant, enabled, ...(note ? { note } : {}), ...(NARRATOR_ONLY.has(n) ? { audience: 'narrator' as const } : {}) }
  },
})

for (const e of pack.lore) e.keys = overrideKeys(Number(e.sourceEntry), e.keys)
splitSiren(pack.lore)

writeFileSync(out, exportWorldPack(pack) + '\n')
const count = (f: (e: LoreEntry) => boolean) => pack.lore.filter(f).length
console.log(
  `已輸出 ${out}\n條目 ${pack.lore.length}：常駐 ${count((e) => e.enabled && e.constant)}、觸發 ${count((e) => e.enabled && !e.constant)}、停用 ${count((e) => !e.enabled)}`,
)
