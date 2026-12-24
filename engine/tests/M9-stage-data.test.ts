// M9-stage-data A 段（社群、相簿、固定收入的世界資料）：結構與引用檢查。行為在 tests/M9-stage-a.test.ts。
import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { dataOf, staffText } from '../src/modules/common/organization/data'
import { lustincity } from '../src/worlds/lustincity'
import { testSession } from './helpers'

const any = (x: unknown) => x as any
/** 和 age-words.test.ts 同一份（不 import 那個檔，免得整組測試跟著跑一次） */
const NEGATIVE_AGE_WORDS = ['未成年', '幼態', '兒童', '蘿莉', '未滿']
const stage = () => testSession({}, lustincity.modules as GameModule[]).session

describe('M9 A 段世界資料', () => {
  const s = stage()
  const m = any(s.world.modules)

  it('資料沒有問題', () => {
    expect(s.kernel.dataProblems(s.world)).toEqual([])
  })

  it('引用的 id 都在：帳號、路人貼文、私訊的平台與畫面類型，工作室帳號的平台', () => {
    const platforms = new Map<string, any>(m.platform.platforms.map((p: any) => [p.id, p]))
    const pics = new Set(m.photos.scenes.map((x: any) => x.id))
    expect(platforms.has(m.platform.studio.platform)).toBe(true)
    for (const a of m.feed.accounts) {
      expect(platforms.has(a.platform), a.id).toBe(true)
      if (a.npc) expect(s.world.characters[a.npc]!.age, a.npc).toBeGreaterThanOrEqual(18)
      if (a.live) expect(platforms.get(a.platform).live, a.id).toBe(true)
    }
    expect(new Set(m.feed.accounts.map((a: any) => a.id)).size).toBe(m.feed.accounts.length)
    for (const p of m.feed.starters) {
      expect(platforms.get(p.platform)?.post, p.who).toBe(true)
      expect(pics.has(p.pic), p.pic).toBe(true)
    }
    for (const r of m.feed.recipes) for (const p of r.platforms ?? []) expect(platforms.has(p), p).toBe(true)
  })

  it('數量：每個能發文的平台六則寫好的貼文；同城至少 24 句、約四分之一是消息；朋友圈題目至少 30 個', () => {
    for (const p of m.platform.platforms.filter((x: any) => x.post)) expect(m.feed.starters.filter((x: any) => x.platform === p.id), p.id).toHaveLength(6)
    for (const p of m.platform.platforms) expect(p.voice?.length ?? 0, p.id).toBeLessThanOrEqual(300)
    expect(m.feed.city.length).toBeGreaterThanOrEqual(24)
    expect(m.feed.city.filter((c: any) => c.clue).length / m.feed.city.length).toBeCloseTo(0.25, 1)
    expect(m.feed.circle.topics.length).toBeGreaterThanOrEqual(30)
    for (const r of m.feed.recipes) {
      expect(r.people.length).toBeGreaterThanOrEqual(16)
      expect(r.topics.length).toBeGreaterThanOrEqual(24)
      expect(r.tones.length).toBeGreaterThanOrEqual(10)
    }
    expect(m.director.themes.length).toBeGreaterThanOrEqual(10)
    expect(m.director.themes.length).toBeLessThanOrEqual(12)
  })

  it('陌生私訊「騙子」有分類的現成第一句，三十句以上、不重複', () => {
    const lines = Object.values(m.feed.dms.find((d: any) => d.kind === '騙子').lines as Record<string, string[]>).flat()
    expect(lines.length).toBeGreaterThanOrEqual(30)
    expect(new Set(lines).size).toBe(lines.length)
  })

  it('助理每月發薪、發薪日 28 日；主播照舊當場；沒有反面年齡字眼', () => {
    expect(m.economy.payday).toBe(28)
    const occ = Object.fromEntries(m.occupation.occupations.map((o: any) => [o.id, o.pay.when]))
    expect([occ.studio_assistant, occ.streamer]).toEqual(['month', undefined])
    const text = JSON.stringify([m.platform, m.photos, m.feed, m.director])
    expect(NEGATIVE_AGE_WORDS.filter((w) => text.includes(w))).toEqual([])
  })
})

describe('組織的工作人員（world.modules.organization.staff）', () => {
  const s = stage()
  const d = dataOf(s.world)
  const text = (id: string) => staffText(d, d.orgs.find((o) => o.id === id)!)

  it('直播工作室：和搬進資料之前一字不差', () => {
    expect(text('org_xingqiao')).toBe('老闆娘（管理）、運營小姐姐（藝人運營、客戶維護）、場控哥（場控）、攝影化妝（製作）、招募專員（招募、培訓）、財務（財務）、小助理（後勤）')
    expect(text('org_studio_b')).toBe('老闆娘（管理、藝人運營、招募、財務）、場控哥（場控、製作、後勤）')
  })

  it('每個組織都有自己的一份；不是工作室的沒有直播的職能', () => {
    for (const o of d.orgs) {
      expect(text(o.id), o.name).not.toBe('')
      if (o.type !== 'studio') expect(text(o.id), o.name).not.toMatch(/直播|藝人|運營|場控|製作/)
    }
    for (const id of ['org_neon', 'org_yunshang']) for (const t of ['帶班', '前台', '吧檯', '保全']) expect(text(id), id).toContain(t)
  })
})
