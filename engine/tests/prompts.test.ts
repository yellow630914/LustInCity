import { describe, expect, it } from 'vitest'
import { renderTemplate } from '../src/prompts/template'
import { packContext, type PackUnit } from '../src/prompts/packer'
import { cleanOutput, loadPromptSet } from '../src/prompts/promptset'
import { defaultPromptSet } from '../src/prompts/defaults'
import { composePrompt } from '../src/prompts/compose'

const unit = (id: string, n: number, category: 'memory' | 'recent' = 'memory'): PackUnit => ({ id, category, text: id, tokens: n })

describe('template', () => {
  it('替換已知變數、保留未知變數', () => {
    expect(renderTemplate('{{player}} 在 {{ city }}，{{nope}}', { player: '林夏', city: '滬海市' })).toBe('林夏 在 滬海市，{{nope}}')
  })
})

describe('packer（01 章 §10）', () => {
  it('跨過門檻的那一段完整保留，之後停止', () => {
    // R = 100；memory 門檻 40、recent 門檻 60
    const r = packContext([], [unit('m1', 30), unit('m2', 30), unit('m3', 30)], [unit('r1', 50, 'recent'), unit('r2', 50, 'recent')], {
      budget: 1000,
      shares: { memory: 0.04, recent: 0.06 },
    })
    // recent：r1 50 < 60 → 再載入 r2（跨過門檻的那一段保留）→ 100，停止
    expect(r.recent.map((u) => u.id)).toEqual(['r2', 'r1'])
    // memory：m1 30 < 40 → 再載入 m2 → 60，停止；m3 不載入
    expect(r.memory.map((u) => u.id)).toEqual(['m1', 'm2'])
    expect(r.stoppedAt.memory).toBe('m3')
  })

  it('最新一段一律載入、recent 依時間反轉回閱讀順序', () => {
    const r = packContext([], [], [unit('new', 10, 'recent'), unit('old', 10, 'recent')], { budget: 100, shares: { memory: 0.4, recent: 0.6 } })
    expect(r.recent.map((u) => u.id)).toEqual(['old', 'new'])
  })

  it('門檻與回流', () => {
    // R=100, Tr=60, Tm=40；recent 只有 10，用不完的 50 回流給 memory
    const mem = [unit('a', 30), unit('b', 30), unit('c', 30), unit('d', 30)]
    const r = packContext([], mem, [unit('r', 10, 'recent')], { budget: 100, shares: { memory: 0.4, recent: 0.6 } })
    expect(r.memory.map((u) => u.id)).toEqual(['a', 'b', 'c'])
    expect(r.stoppedAt.memory).toBe('d')
    expect(r.totalTokens).toBeLessThanOrEqual(100)
  })

  it('不超過硬上限', () => {
    const r = packContext([], [unit('big', 500)], [unit('r', 10, 'recent')], { budget: 100, shares: { memory: 0.4, recent: 0.6 } })
    expect(r.memory).toEqual([])
  })

  it('去重', () => {
    const r = packContext([], [{ id: 'x', category: 'memory', text: '同一段' }, { id: 'y', category: 'memory', text: '同一段' }], [], {
      budget: 1000,
      shares: { memory: 0.4, recent: 0.6 },
    })
    expect(r.memory).toHaveLength(1)
  })

  it('保護類過大時警告', () => {
    const r = packContext(['字'.repeat(80)], [], [], { budget: 100, shares: { memory: 0.4, recent: 0.6 } })
    expect(r.warnings.length).toBe(1)
  })
})

describe('promptset', () => {
  it('locked 規則不能被關掉或改寫', () => {
    const set = loadPromptSet({ tasks: { narration: { rules: [{ id: 'N3', text: '改掉', on: false }, { id: 'N4', on: false }] } } })
    const n3 = set.tasks.narration.rules.find((r) => r.id === 'N3')!
    expect(n3.on).toBe(true)
    expect(n3.text).toBe(defaultPromptSet().tasks.narration.rules.find((r) => r.id === 'N3')!.text)
    expect(set.tasks.narration.rules.find((r) => r.id === 'N4')!.on).toBe(false)
  })

  it('玩家可以加入自己的規則、文風與區塊', () => {
    const set = loadPromptSet({
      tasks: { narration: { rules: [{ id: 'my1', text: '多寫天氣' }] } },
      styles: [{ id: 's', text: '冷硬派' }],
      blocks: [{ text: '尾端提醒', position: 'user_end' }],
    })
    expect(set.tasks.narration.rules.at(-1)!.text).toBe('多寫天氣')
    const p = composePrompt({ task: 'narration', set, vars: {}, setting: [], state: [], memory: [], recent: [], input: [], budget: 10000 })
    expect(p.system).toContain('多寫天氣')
    expect(p.system).toContain('冷硬派')
    expect(p.user).toContain('尾端提醒')
  })

  it('預設提示詞不含反面年齡字眼（16 章 §1.2）', () => {
    const all = JSON.stringify(defaultPromptSet())
    for (const w of ['未成年', '幼態', '兒童', '蘿莉', '未滿']) expect(all).not.toContain(w)
    expect(all).toContain('18 歲以上')
  })

  it('清理標籤與正規表示式', () => {
    const set = loadPromptSet({ regex: [{ pattern: '\\*\\*', flags: 'g', replace: '' }, { pattern: '(', flags: 'g' }] })
    expect(cleanOutput('<think>想一下</think>**你好**', set)).toBe('你好')
    expect(cleanOutput('正文<think>沒有關', set)).toBe('正文')
  })

  it('system 只放穩定內容，玩家輸入在 user', () => {
    const set = defaultPromptSet()
    const p = composePrompt({
      task: 'narration',
      set,
      vars: { player: '林夏', city: '滬海市', world: '魔都迷途' },
      setting: [{ id: 'w', title: '世界', text: '滬海' }],
      state: [{ id: 's', title: '狀態', text: '第 1 天' }],
      memory: [],
      recent: [],
      input: [{ id: 'i', title: '玩家這一輪的行動', text: '出門' }],
      budget: 10000,
    })
    expect(p.system).toContain('林夏')
    expect(p.system).not.toContain('第 1 天')
    expect(p.user).toContain('出門')
    expect(p.user.trim().endsWith(set.tasks.narration.outputSpec)).toBe(true)
  })
})
