// 把 source/ 的 SillyTavern 世界書轉成世界包 src/worlds/lustincity/data/worldbook.json。
// 條目的預設分類與開關依附錄 B（世界書遷移對照表）。
// 用法：npm run import-worldbook [-- 來源.json 輸出.json]

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { exportWorldPack } from '../src/world/pack'
import { importSillyTavern } from '../src/world/st'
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
    } else if (RULE_DISABLED.has(n)) {
      category = 'rule'
      enabled = false
      note = '附錄 B：規則類，由引擎計算；引擎尚未實作前可手動開啟作為敘事參考'
    }
    return { category, constant, enabled, ...(note ? { note } : {}) }
  },
})

writeFileSync(out, exportWorldPack(pack) + '\n')
const count = (f: (e: LoreEntry) => boolean) => pack.lore.filter(f).length
console.log(
  `已輸出 ${out}\n條目 ${pack.lore.length}：常駐 ${count((e) => e.enabled && e.constant)}、觸發 ${count((e) => e.enabled && !e.constant)}、停用 ${count((e) => !e.enabled)}`,
)
