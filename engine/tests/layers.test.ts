// 分層檢查（dev/architecture.md §2）：用 import 關係確保「換一套世界觀只要換 worlds/」。
//
// core → infra（ai、prompts、world）→ kernel → pipeline → 模組（core / common / world）→ worlds
// - 下層不 import 上層；框架（core、infra、kernel、pipeline、modules）不知道 worlds/ 存在。
// - 模組只 import kernel 的公開入口（kernel/index.ts）與自己資料夾裡的檔案；模組之間不直接 import。
// - 登錄檔（各層的 index.ts）負責把模組串起來。
// - 框架的程式碼（註解以外）不可以出現特定世界觀的名詞。
// - testing/（測試用模組）和模組一樣只 import kernel 的公開入口；框架與模組都不 import 它（只給測試與介面的測試模式用）。
// - 字串也算依賴（ADR 0017）：core / infra / kernel / pipeline 的程式碼不寫死模組 id 與「模組 id.查詢名」；
//   core / infra / kernel 也不寫死模組登記的實體種類。kernel 要用模組的東西走 GameModule.services。

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { COMMON_MODULES } from '../src/modules/common'
import { CORE_MODULES } from '../src/modules/core'
import { ALL_FIXTURE_MODULES, shopFixture } from '../src/testing/fixtures'
import { WORLDS } from '../src/worlds'

const SRC = resolve(import.meta.dirname, '../src')

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : []
  })
}

const rel = (p: string) => relative(SRC, p).replace(/\\/g, '/')

/** 檔案所在的區：模組以「種類/名稱」為一個單位 */
function zoneOf(file: string): string {
  const r = rel(file)
  const parts = r.split('/')
  if (parts[0] === 'index.ts') return 'entry'
  if (['ai', 'prompts', 'world'].includes(parts[0]!)) return 'infra'
  if (['core', 'kernel', 'pipeline', 'testing'].includes(parts[0]!)) return parts[0]!
  if (parts[0] === 'modules') {
    if (parts.length === 3 && parts[2] === 'index.ts') return `registry:${parts[1]}`
    return `unit:${parts[1]}/${parts[2]!.replace(/\.ts$/, '')}`
  }
  if (parts[0] === 'worlds') {
    if (parts.length === 2) return 'registry:worlds'
    const w = parts[1]
    if (parts[2] === 'modules') {
      if (parts.length === 4 && parts[3] === 'index.ts') return `registry:world:${w}`
      return `unit:world:${w}/${parts[3]!.replace(/\.ts$/, '')}`
    }
    if (parts[2] === 'data') return `data:${w}`
    return `registry:world:${w}`
  }
  return 'other'
}

function importsOf(file: string): string[] {
  const text = readFileSync(file, 'utf8')
  const out: string[] = []
  for (const m of text.matchAll(/(?:import|export)[^'"]*?from\s+['"]([^'"]+)['"]/g)) out.push(m[1]!)
  for (const m of text.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push(m[1]!)
  return out.filter((x) => x.startsWith('.')).map((x) => resolve(dirname(file), x))
}

function targetFile(abs: string): string {
  for (const cand of [abs, `${abs}.ts`, join(abs, 'index.ts')]) {
    try {
      if (statSync(cand).isFile()) return cand
    } catch {
      // 不存在
    }
  }
  return abs
}

/** from 區可以 import 的目標區 */
function allowed(from: string, to: string, toFile: string): boolean {
  if (from === to) return true
  const kernelEntry = rel(toFile) === 'kernel/index.ts'
  switch (true) {
    case from === 'core':
      return false
    case from === 'infra':
      return to === 'core'
    case from === 'kernel':
      return to === 'core' || to === 'infra'
    case from === 'pipeline':
      return ['core', 'infra', 'kernel', 'registry:core'].includes(to)
    case from === 'testing':
      return kernelEntry
    case from.startsWith('unit:world:'): {
      const w = from.slice('unit:world:'.length).split('/')[0]
      return kernelEntry || to === `data:${w}`
    }
    case from.startsWith('unit:'):
      return kernelEntry
    case from === 'registry:core':
      return kernelEntry || to.startsWith('unit:core/')
    case from === 'registry:common':
      return kernelEntry || to.startsWith('unit:common/')
    case from.startsWith('registry:world:'): {
      const w = from.slice('registry:world:'.length)
      return kernelEntry || to === 'registry:common' || to.startsWith('unit:common/') || to === `registry:world:${w}` || to.startsWith(`unit:world:${w}/`) || to === `data:${w}`
    }
    case from === 'registry:worlds':
      return kernelEntry || to.startsWith('registry:world:')
    case from === 'entry':
      return true
    default:
      return false
  }
}

const files = walk(SRC)

/** 一行程式碼（去掉行尾註解）裡的字串常值；樣板字串只取 ${…} 之外的片段 */
function literalsOf(line: string): string[] {
  const code = line.replace(/\/\/.*$/, '')
  const out: string[] = []
  for (const m of code.matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)) {
    if (m[3] !== undefined) out.push(...m[3].split(/\$\{[^}]*\}/))
    else out.push(m[1] ?? m[2] ?? '')
  }
  return out
}

/** 註解以外的每一行 */
function codeLines(f: string): { line: string; no: number }[] {
  return readFileSync(f, 'utf8')
    .split('\n')
    .map((line, i) => ({ line, no: i + 1 }))
    .filter(({ line }) => {
      const t = line.trim()
      return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*'))
    })
}

/** 所有已知的模組（核心、題材、每一套世界觀、測試用）的 id 與它們登記的實體種類 */
const KNOWN_MODULES: GameModule[] = [...CORE_MODULES, ...Object.values(COMMON_MODULES), ...Object.values(WORLDS).flatMap((w) => w.modules), ...ALL_FIXTURE_MODULES, shopFixture]
const MODULE_IDS = [...new Set(KNOWN_MODULES.map((m) => m.id))]
const ENTITY_KINDS = [...new Set(KNOWN_MODULES.flatMap((m) => (m.entities ?? []).map((k) => k.kind)))]

/** 這個字串常值點名了哪個模組（模組 id，或「模組 id.查詢名」）或實體種類 */
function namesModule(v: string, kinds: boolean): string | null {
  for (const id of MODULE_IDS) if (v === id || v.startsWith(`${id}.`)) return id
  if (kinds && ENTITY_KINDS.includes(v)) return v
  return null
}

/** 指令的來源（core/types.ts 的 CommandSource）：從型別讀，不另外抄一份 */
const SOURCES = literalsOf(codeLines(join(SRC, 'core/types.ts')).find(({ line }) => line.startsWith('export type CommandSource ='))!.line)

/**
 * 這一行是來源的清單（型別的聯集、sources: […]）：兩個以上的字串，而且全部是來源。模組可以和某個來源同名（例：director），
 * 這時清單裡的那個字串指的是來源。只要混了別的字串、或只有它自己（例：ctx.has('director')）就不算
 */
function listsSources(line: string): boolean {
  const all = literalsOf(line)
  return all.length > 1 && all.every((v) => SOURCES.includes(v))
}

describe('分層', () => {
  it('每一個 import 都符合分層規則', () => {
    const bad: string[] = []
    for (const f of files) {
      const from = zoneOf(f)
      for (const imp of importsOf(f)) {
        const t = targetFile(imp)
        const to = zoneOf(t)
        if (!allowed(from, to, t)) bad.push(`${rel(f)}（${from}）→ ${rel(t)}（${to}）`)
      }
    }
    expect(bad).toEqual([])
  })

  it('框架的程式碼不出現特定世界觀的名詞（只檢查註解以外）', () => {
    // 固定清單：世界、城市、場所、組織的專名（組織的簡稱也擋，例：「星橋」「棉花糖」；M5 審查建議-9）。
    // 內建世界包的人物名字（含主角）另外從資料收，新加的人物不必記得來這裡登記（別名不收：常是「房東」「曼姐」這類一般稱呼）
    const FIXED = ['四季國際', '塞壬', '夜蝶', '滬海', '魔都迷途', '林夏', '周以寧', '星橋', '棉花糖', '方若瑜', '邵芷安']
    const named = Object.values(WORLDS)
      .flatMap((w) => [...w.packs, ...(w.extras ?? [])] as { characters?: { name?: unknown }[]; start?: { protagonist?: { name?: unknown } } }[])
      .flatMap((p) => [...(p.characters ?? []).map((c) => c.name), p.start?.protagonist?.name])
      .filter((n): n is string => typeof n === 'string' && [...n.trim()].length >= 2)
      .map((n) => n.trim())
    expect(named).toEqual(expect.arrayContaining(['林夏', '方若瑜', '邵芷安']))
    const WORDS = new RegExp([...new Set([...FIXED, ...named])].map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'))
    const bad: string[] = []
    for (const f of files) {
      const r = rel(f)
      if (r.startsWith('worlds/') || r === 'index.ts') continue
      readFileSync(f, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          const t = line.trim()
          if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return
          if (WORDS.test(line.replace(/\/\/.*$/, ''))) bad.push(`${r}:${i + 1}`)
        })
    }
    expect(bad).toEqual([])
  })

  it('INV-17：重播確定性：引擎不使用未種子化的亂數與系統時間（只有 core/rng.ts 的 newSeed 可以）', () => {
    // 01 章 §5.2、§12：handler 必須是純函數；亂數一律用 ModuleContext.rng（存檔種子 + 事件序號，ADR 0005）
    const BAD = /Math\.random\s*\(|Date\.now\s*\(|new\s+Date\s*\(\s*\)|performance\.now\s*\(|crypto\.(?:getRandomValues|randomUUID)\s*\(/
    const bad: string[] = []
    for (const f of files) {
      const r = rel(f)
      if (r === 'core/rng.ts' || r.startsWith('worlds/') && r.includes('/data/')) continue
      readFileSync(f, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          const t = line.trim()
          if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return
          if (BAD.test(line.replace(/\/\/.*$/, ''))) bad.push(`${r}:${i + 1}`)
        })
    }
    expect(bad).toEqual([])
  })

  it('INV-30：kernel 不認得具體的模組：core / infra / kernel / pipeline 不寫死模組 id 與查詢名稱，core / infra / kernel 不寫死實體種類（ADR 0017）', () => {
    expect(MODULE_IDS).toEqual(expect.arrayContaining(['core.space', 'core.people']))
    expect(ENTITY_KINDS).toEqual(expect.arrayContaining(['npc', 'location']))
    const bad: string[] = []
    for (const f of files) {
      const zone = zoneOf(f)
      if (!['core', 'infra', 'kernel', 'pipeline'].includes(zone)) continue
      // 管線可以 import 核心模組的登錄檔（用它匯出的常數與函式），所以實體種類只對更下層檢查
      const kinds = zone !== 'pipeline'
      for (const { line, no } of codeLines(f))
        for (const v of literalsOf(line)) {
          // 提示詞段落的 id（{ id: 'body', title: … }）是管線自己的字串，和模組 id 同名（例：body 模組）不算點名模組
          if (line.includes(`id: '${v}', title:`)) continue
          if (listsSources(line)) continue
          const hit = namesModule(v, kinds)
          if (hit) bad.push(`${rel(f)}:${no}「${v}」`)
        }
    }
    expect(bad).toEqual([])
  })

  it('分區規則本身：測試用的例子', () => {
    expect(zoneOf(join(SRC, 'modules/common/body/index.ts'))).toBe('unit:common/body')
    expect(zoneOf(join(SRC, 'modules/core/time.ts'))).toBe('unit:core/time')
    expect(zoneOf(join(SRC, 'worlds/lustincity/modules/building/index.ts'))).toBe('unit:world:lustincity/building')
    expect(allowed('unit:common/body', 'unit:common/economy', join(SRC, 'modules/common/economy/index.ts'))).toBe(false)
    expect(allowed('pipeline', 'registry:world:lustincity', join(SRC, 'worlds/lustincity/index.ts'))).toBe(false)
    expect(zoneOf(join(SRC, 'testing/fixtures.ts'))).toBe('testing')
    expect(allowed('pipeline', 'testing', join(SRC, 'testing/fixtures.ts'))).toBe(false)
    expect(allowed('unit:common/body', 'testing', join(SRC, 'testing/fixtures.ts'))).toBe(false)
    // 字串依賴的抓法
    expect(literalsOf(`const here = ctx.query<LocationDef>('core.space.find', id) // 'core.people'`)).toEqual(['core.space.find'])
    expect(literalsOf('const k = `${m.id}.${name}`; const x = "core.time"')).toEqual(['', '.', '', 'core.time'])
    expect(namesModule('core.space.find', false)).toBe('core.space')
    expect(namesModule('core.spaces', false)).toBeNull()
    // 和指令來源同名的模組：只放過來源的清單
    expect(SOURCES).toEqual(expect.arrayContaining(['ui', 'intent', 'extraction', 'system']))
    expect(listsSources("  sources: ['ui', 'intent', 'system', 'director'],")).toBe(true)
    for (const line of ["if (ctx.has('director')) return", "const ids = ['director', 'economy']", "const level = ctx.query('director.prefs')", "sources: ['ui', 'director', 'director.prefs']"]) {
      expect(listsSources(line), line).toBe(false)
      expect(literalsOf(line).some((v) => namesModule(v, false) === 'director'), line).toBe(true)
    }
    expect(namesModule('npc', true)).toBe('npc')
    expect(namesModule('npc', false)).toBeNull()
  })
})
