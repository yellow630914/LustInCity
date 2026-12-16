// 分層檢查（dev/architecture.md §2）：用 import 關係確保「換一套世界觀只要換 worlds/」。
//
// core → infra（ai、prompts、world）→ kernel → pipeline → 模組（core / common / world）→ worlds
// - 下層不 import 上層；框架（core、infra、kernel、pipeline、modules）不知道 worlds/ 存在。
// - 模組只 import kernel 的公開入口（kernel/index.ts）與自己資料夾裡的檔案；模組之間不直接 import。
// - 登錄檔（各層的 index.ts）負責把模組串起來。
// - 框架的程式碼（註解以外）不可以出現特定世界觀的名詞。
// - testing/（測試用模組）和模組一樣只 import kernel 的公開入口；框架與模組都不 import 它（只給測試與介面的測試模式用）。

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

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
    const WORDS = /四季國際|塞壬|夜蝶|滬海|魔都迷途|林夏|周以寧/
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

  it('分區規則本身：測試用的例子', () => {
    expect(zoneOf(join(SRC, 'modules/common/body/index.ts'))).toBe('unit:common/body')
    expect(zoneOf(join(SRC, 'modules/core/time.ts'))).toBe('unit:core/time')
    expect(zoneOf(join(SRC, 'worlds/lustincity/modules/building/index.ts'))).toBe('unit:world:lustincity/building')
    expect(allowed('unit:common/body', 'unit:common/economy', join(SRC, 'modules/common/economy/index.ts'))).toBe(false)
    expect(allowed('pipeline', 'registry:world:lustincity', join(SRC, 'worlds/lustincity/index.ts'))).toBe(false)
    expect(zoneOf(join(SRC, 'testing/fixtures.ts'))).toBe('testing')
    expect(allowed('pipeline', 'testing', join(SRC, 'testing/fixtures.ts'))).toBe(false)
    expect(allowed('unit:common/body', 'testing', join(SRC, 'testing/fixtures.ts'))).toBe(false)
  })
})
