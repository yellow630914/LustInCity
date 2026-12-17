// 工單 dev/work/M2-knowledge.md 的驗收測試：世界書的知識條目切成片段，被觸發時只送相關的片段；只給敘事的知識標明主角不知道（ADR 0010）。
// 跑法（engine/）：npx vitest run tests/M2-knowledge.test.ts
//
// 用一個自己寫的小世界包（港口小城，不是魔都迷途）驗證：切法只看格式，換一套世界觀照樣能用。

import { describe, expect, it } from 'vitest'
import { AiRouter, defaultAiConfig } from '../src/ai/router'
import { createFakeProvider } from '../src/ai/fake'
import type { GameModule } from '../src/kernel/types'
import { defaultPromptSet } from '../src/prompts/defaults'
import { createSession, newGameFromWorld } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { loadWorld } from '../src/world/load'
import { exportWorldPack, sanitizeWorldPack } from '../src/world/pack'
import type { LoreEntry } from '../src/world/types'
import { CHUNK_MAX, CHUNK_MIN, chunkLore, knowledgeChunks } from '../src/world/knowledge'
import { recallMemory } from '../src/pipeline/memory'
import { NARRATOR_ONLY_NOTE } from '../src/world/lore'

/* eslint-disable @typescript-eslint/no-explicit-any */
const any = (x: unknown) => x as any
const len = (t: string) => [...t].length
const isHeading = (l: string) => l.trimStart().startsWith('#')

// ---- 小世界包：港口小城 ----

const lines = (tag: string, n: number, body: string) => Array.from({ length: n }, (_, i) => `${tag}第${i + 1}條：${body}`)
const HARBOR = [
  '# 一、概述',
  ...lines('概述', 3, '銀港是一座靠海的小城，商船來來去去。'),
  '# 二、船塢',
  ...lines('船塢', 28, '東邊的船塢停著漁船與商船，搬運工從清晨忙到深夜。'),
  '# 三、規費',
  ...lines('規費', 3, '進港的船按噸位繳港稅，稅吏住在燈塔旁邊。'),
  '# 四、燈塔',
  ...lines('燈塔', 5, '燈塔的火每晚由看守點亮，霧大時會敲鐘。'),
].join('\n')

const lore = (o: Partial<LoreEntry> & { id: string }) => ({ name: o.id, category: 'knowledge', keys: [], content: '', constant: false, enabled: true, order: 100, ...o })
const PACK = {
  format: 'lic-world',
  version: 1,
  kind: 'base',
  meta: { id: 'silverport', name: '銀港', city: '銀港', era: '帆船時代', description: '測試用的港口小城' },
  setting: '銀港是一座靠海的小城。',
  scanDepth: 2,
  locations: [
    { id: 'inn', name: '海鷗旅店', description: '港邊的旅店', links: [{ to: 'market', minutes: 10 }] },
    { id: 'market', name: '魚市', description: '清晨的魚市', links: [{ to: 'inn', minutes: 10 }] },
  ],
  characters: [{ id: 'keeper', name: '老瑪莎', age: 60, description: '海鷗旅店的老闆娘', locationId: 'inn' }],
  start: { locationId: 'inn', time: 480, protagonist: { name: '艾琳', age: 20, pronouns: '她', description: '剛到銀港的旅人' }, npcIds: ['keeper'] },
  lore: [
    lore({ id: 'rules', name: '守則', category: 'directive', constant: true, content: '只寫銀港裡發生的事。' }),
    lore({ id: 'harbor', name: '港口', keys: ['港口', '碼頭'], content: HARBOR, order: 10 }),
    lore({ id: 'guild', name: '商會', keys: ['商會'], content: '商會管著魚市的攤位，會長每月收一次攤費。', order: 20 }),
    lore({ id: 'secret', name: '黑市', keys: ['黑市'], content: '黑市在旅店地窖，老瑪莎是中間人。', audience: 'narrator', tasks: ['narration', 'intent'], order: 30 } as any),
    lore({ id: 'off', name: '停用的條目', keys: ['碼頭'], content: '停用的條目不會被觸發。', enabled: false, order: 40 }),
    lore({ id: 'empty', name: '空條目', keys: ['碼頭'], content: '', order: 50 }),
  ],
}

const { world, problems } = loadWorld([PACK])
const entry = (id: string) => world.lore.find((e) => e.id === id)!

type Chunk = { id: string; entryId: string; title: string; text: string; keys: string[]; audience: string; tasks: string[] }
/** 片段的內容行（去掉第一行〈名稱〉） */
const bodyLines = (c: Chunk) => c.text.split('\n').slice(1)

function session(modules: GameModule[] = [], replies: Record<string, string> = {}) {
  const fake = createFakeProvider({ intent: '{"commands":[]}', narration: '海風從窗縫灌進來。', extraction: '{}', ...replies }, 'anthropic')
  return { session: createSession({ world, prompts: defaultPromptSet(), ai: new AiRouter(defaultAiConfig(), [fake]), modules, state: newGameFromWorld(world, { seed: 1 }) }), fake }
}

describe('M2-knowledge：切片段（chunkLore）', () => {
  it('小世界包載入沒有問題（audience 是合法欄位）', () => {
    expect(problems).toEqual([])
    expect(any(entry('secret')).audience).toBe('narrator')
  })

  it('常數', () => {
    expect(CHUNK_MAX).toBe(800)
    expect(CHUNK_MIN).toBe(200)
  })

  it('短條目一段：id、名稱、關鍵字、對象、任務', () => {
    const cs = chunkLore(entry('guild')) as Chunk[]
    expect(cs).toHaveLength(1)
    expect(cs[0]).toMatchObject({ id: 'kn:guild#0', entryId: 'guild', title: '商會', keys: ['商會'], audience: 'all', tasks: ['narration'] })
    expect(cs[0]!.text).toBe('〈商會〉\n商會管著魚市的攤位，會長每月收一次攤費。')
  })

  it('長條目依小節切成多段：每段不超過上限，順序不變、不遺失、不重複；接續的段補上小節標題', () => {
    const cs = chunkLore(entry('harbor')) as Chunk[]
    expect(cs.length).toBeGreaterThanOrEqual(3)
    expect(cs.map((c) => c.id)).toEqual(cs.map((_, i) => `kn:harbor#${i}`))
    for (const c of cs) {
      expect(c.text.startsWith('〈港口〉\n')).toBe(true)
      // 一段正文（不含〈名稱〉與小節標題）不超過 CHUNK_MAX
      expect(len(bodyLines(c).filter((l) => !isHeading(l)).join('\n'))).toBeLessThanOrEqual(CHUNK_MAX)
    }
    // 依序串起來（接續段開頭補上的標題不算）等於原文的非空行
    const out: string[] = []
    let heading = ''
    for (const c of cs) {
      bodyLines(c).forEach((l, j) => {
        if (j === 0 && isHeading(l) && l.trim() === heading) return
        if (!l.trim()) return
        out.push(l.trim())
        if (isHeading(l)) heading = l.trim()
      })
    }
    expect(out).toEqual(HARBOR.split('\n').map((l) => l.trim()).filter(Boolean))
    // 船塢一節超過上限 → 至少兩段有船塢的內容，第二段以「# 二、船塢」開頭
    const dock = cs.filter((c) => c.text.includes('船塢第'))
    expect(dock.length).toBeGreaterThanOrEqual(2)
    expect(bodyLines(dock[1]!)[0]).toBe('# 二、船塢')
    // 概述在第 0 段
    expect(cs[0]!.text).toContain('概述第1條')
  })

  it('太短的小節和下一節合併（規費 + 燈塔在同一段）', () => {
    const cs = chunkLore(entry('harbor')) as Chunk[]
    const fee = cs.find((c) => c.text.includes('規費第1條'))!
    expect(fee.text).toContain('燈塔第1條')
  })

  it('單一行超過上限時硬切，串起來等於原文', () => {
    const long = '浪'.repeat(2000)
    const cs = chunkLore(any(lore({ id: 'wave', name: '浪', keys: ['浪'], content: long }))) as Chunk[]
    expect(cs.length).toBeGreaterThanOrEqual(3)
    for (const c of cs) expect(len(bodyLines(c).join(''))).toBeLessThanOrEqual(CHUNK_MAX)
    expect(cs.map((c) => bodyLines(c).join('')).join('')).toBe(long)
  })

  it('沒有內容的條目沒有片段；directive 不切（整條一段）', () => {
    expect(chunkLore(entry('empty'))).toEqual([])
    const big = any(lore({ id: 'd', name: '大守則', category: 'directive', content: HARBOR }))
    expect(chunkLore(big)).toHaveLength(1)
  })

  it('只給敘事的條目：audience narrator，任務只有 narration', () => {
    const [c] = chunkLore(entry('secret')) as Chunk[]
    expect(c).toMatchObject({ audience: 'narrator', tasks: ['narration'] })
  })

  it('knowledgeChunks：只有會被觸發的條目（enabled、不是常駐）有片段；同一個世界只算一次', () => {
    const all = knowledgeChunks(world) as Chunk[]
    const entries = new Set(all.map((c) => c.entryId))
    expect([...entries].sort()).toEqual(['guild', 'harbor', 'secret'])
    expect(knowledgeChunks(world)).toBe(all)
  })
})

describe('M2-knowledge：檢索', () => {
  it('被觸發的大條目只送相關的片段（概述 + 最相關的，最多 3 段），不再整條送；沒被觸發的不送', async () => {
    const { session: s } = session()
    const r = await runTurn(s, '我想去碼頭問問港稅怎麼算')
    const mem = r.prompts.narration.pack.memory
    const harbor = mem.filter((u) => u.id.startsWith('kn:harbor#'))
    expect(harbor.map((u) => u.id)).toContain('kn:harbor#0')
    expect(harbor.length).toBeLessThanOrEqual(3)
    expect(harbor.some((u) => u.text.includes('規費第1條'))).toBe(true)
    expect(mem.some((u) => u.id.startsWith('lore:'))).toBe(false)
    expect(mem.some((u) => u.id.startsWith('kn:guild'))).toBe(false)
    expect(mem.some((u) => u.id.startsWith('kn:off'))).toBe(false)
    // 不是整條：送出的字數比條目全文少
    expect(harbor.reduce((a, u) => a + len(u.text), 0)).toBeLessThan(len(HARBOR))
    const why = any(r.prompts.narration).recall.items.find((x: { id: string }) => x.id === 'kn:harbor#0')
    expect(why.kind).toBe('knowledge')
    expect(why.reasons.join('、')).toContain('被關鍵字觸發：碼頭')
  })

  it('回想線索也會觸發條目（玩家沒說出關鍵字，意圖解析提到了）', async () => {
    const { session: s } = session([], { intent: '{"commands":[],"summary":"打聽","recall":["商會"]}' })
    const r = await runTurn(s, '我向老瑪莎打聽魚市攤位的事')
    expect(r.prompts.narration.pack.memory.map((u) => u.id)).toContain('kn:guild#0')
  })

  it('只給敘事的知識：送給正文時前面加上「主角不知道」的提示；不給其他任務', async () => {
    const { session: s } = session()
    const r = await runTurn(s, '我想打聽黑市在哪裡')
    const unit = r.prompts.narration.pack.memory.find((u) => u.id === 'kn:secret#0')!
    expect(typeof NARRATOR_ONLY_NOTE).toBe('string')
    expect(unit.text.startsWith(`${NARRATOR_ONLY_NOTE}\n〈黑市〉`)).toBe(true)
    expect(r.prompts.narration.user).toContain(NARRATOR_ONLY_NOTE)
    // 其他任務（例：意圖解析）拿不到
    const forIntent = recallMemory(s, 'intent', { text: '黑市' }).ranked.map((x: { item: { id: string } }) => x.item.id)
    expect(forIntent).not.toContain('kn:secret#0')
  })

  it('模組的過濾掛點可以把只給敘事的知識打開（知識解鎖），也可以擋掉', async () => {
    const unlock = {
      id: 'test.unlock',
      name: '知識解鎖（測試）',
      tier: 'common',
      memory: [{ id: 'unlock', filter: (_c: unknown, it: { audience?: string; id: string }) => (it.id.startsWith('kn:guild') ? null : it.audience === 'narrator' ? { ...it, audience: 'all' } : it) }],
    } as unknown as GameModule
    const { session: s } = session([unlock])
    const r = await runTurn(s, '我想打聽黑市和商會')
    const mem = r.prompts.narration.pack.memory
    const secret = mem.find((u) => u.id === 'kn:secret#0')!
    expect(secret.text.startsWith('〈黑市〉')).toBe(true)
    expect(r.prompts.narration.user).not.toContain(NARRATOR_ONLY_NOTE)
    expect(mem.some((u) => u.id.startsWith('kn:guild'))).toBe(false)
  })
})

describe('M2-knowledge：世界包的 audience', () => {
  it('消毒只接受 narrator 與 all，其他值丟掉並回報；匯出保留', () => {
    const raw = { ...PACK, lore: [lore({ id: 'a', content: 'a', audience: 'narrator' } as any), lore({ id: 'b', content: 'b', audience: 'everyone' } as any), lore({ id: 'c', content: 'c' })] }
    const { pack, problems: ps } = sanitizeWorldPack(raw)
    const byId = (id: string) => any(pack.lore.find((e) => e.id === id))
    expect(byId('a').audience).toBe('narrator')
    expect(byId('b').audience).toBeUndefined()
    expect(byId('c').audience).toBeUndefined()
    expect(ps.some((p) => p.where.includes('lore') && p.message.includes('audience'))).toBe(true)
    expect(JSON.parse(exportWorldPack(pack)).lore.find((e: { id: string }) => e.id === 'a').audience).toBe('narrator')
  })
})

describe('M2-knowledge：切法的細節（ADR 0023）', () => {
  it('最後一組只有標題行（結尾的註解）：併進前一段，不自成一段', () => {
    const content = ['# 一、詞彙', ...lines('詞', 12, '碼頭工人說的行話，外人聽不懂。'), '# 二、注意事項', '# - 同一個詞在不同碼頭可能有不同意思。'].join('\n')
    const cs = chunkLore(any(lore({ id: 'tail', name: '行話', keys: ['行話'], content }))) as Chunk[]
    expect(cs).toHaveLength(1)
    expect(cs[0]!.text.endsWith('# 二、注意事項\n# - 同一個詞在不同碼頭可能有不同意思。')).toBe(true)
  })
})
