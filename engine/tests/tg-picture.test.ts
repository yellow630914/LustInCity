// 改名與稱呼、畫圖用的主角資料、照片留當時的樣子（07、10、18 章）。衣物是替身。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { photosModule } from '../src/modules/common/photos'
import { runInstant, turnChanges } from '../src/pipeline/changes'
import { correctionLines } from '../src/pipeline/corrections'
import { moduleCtx, type Session } from '../src/pipeline/session'
import type { World } from '../src/world/types'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const DATA = { gear: [], base: { camera: 50, light: [60, 50, 40] }, scenes: [{ id: 'other', name: '其他' }], subjects: [{ id: 'selfie', label: '自拍', self: true }, { id: 'food', label: '食物', self: false }], clips: [{ seconds: 15, minutes: 10 }] }

function stage() {
  const kit = { outfit: '白襯衫、西裝褲', hidden: '蕾絲內衣', looks: [] as string[] }
  const wardrobe = any({ id: 'wardrobe', name: 'wardrobe', tier: 'common', queries: { appearance: () => ({ outfit: kit.outfit, hidden: kit.hidden, extras: [], looks: [], hiddenLooks: [], exposure: 20 }) }, contributes: { appearance: () => kit.looks.map((text) => ({ text })) } }) as GameModule
  const { session: s } = testSession({ crowd: '{}' }, [wardrobe, photosModule as GameModule], { world: (w: World) => any({ ...w, modules: { ...w.modules, photos: DATA } }) })
  for (const pc of [s.state.protagonist, s.timeline.root.state.protagonist]) Object.assign(pc, { name: '阿哲', pronouns: '他', description: '上班族。', parts: { hair: '黑色短髮', genitals: '不帶出去的字' } })
  return { s, kit }
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const edit = (s: Session, params: Record<string, unknown>) => runInstant(s, { type: 'edit_protagonist', params })
const take = (s: Session, params: object = {}) => {
  expect(runInstant(s, { type: 'take_photo', params: { subject: 'selfie', ...params } })).toEqual({ ok: true })
  return any(s.state.modules.photos).photos.at(-1).id as string
}

describe('改名與稱呼', () => {
  it('立刻生效；舊名留成別名、認得是主角；更正資料寫明同一個人，不說外貌改過', () => {
    const { s } = stage()
    expect(edit(s, { name: '芷晴', pronouns: '她' })).toEqual({ ok: true })
    expect(s.state.protagonist).toMatchObject({ name: '芷晴', pronouns: '她', aliases: ['阿哲'] })
    expect(q(s, 'core.people.isProtagonist', '阿哲')).toBe(true)
    expect(correctionLines(s)).toEqual(['- 主角「阿哲」現在叫「芷晴」，是同一個人'])
    expect(turnChanges(s).at(-1)?.text).toContain('改名叫「芷晴」')
    // 改回舊名：舊名不再是別名
    expect(edit(s, { name: '阿哲' })).toEqual({ ok: true })
    expect(s.state.protagonist).toMatchObject({ name: '阿哲', aliases: ['芷晴'] })
    saveAndLoad(s)
    eachBranchReplays(s)
  })

  it('空白、別人的名字、年齡不能改', () => {
    const { s } = stage()
    expect(edit(s, { name: '  ' }).ok).toBe(false)
    expect(edit(s, { pronouns: '' }).ok).toBe(false)
    expect(edit(s, { age: 30 }).ok).toBe(false)
    s.state.npcs.x = { id: 'x', name: '周姐', age: 30, description: '', facts: [], origin: 'narrative' }
    expect(edit(s, { name: '周姐' })).toEqual({ ok: false, reason: '已經有叫周姐的人' })
  })
})

describe('畫圖用的主角資料', () => {
  it('帶稱呼與看得到的穿著，不帶遮住的與私密部位；「畫圖時的外表」蓋掉稱呼那一行，清空就回來', () => {
    const { s } = stage()
    const d = q(s, 'photos.drawing')
    expect(d.appearance).toContain('稱呼：他')
    expect(d.appearance).toContain('黑色短髮')
    expect(d.appearance).toContain('上班族')
    expect(d.outfit).toBe('白襯衫、西裝褲')
    expect(JSON.stringify(d)).not.toContain('蕾絲內衣')
    expect(JSON.stringify(d)).not.toContain('不帶出去的字')
    expect(edit(s, { drawAs: '年輕女性的樣子' })).toEqual({ ok: true })
    expect(q(s, 'photos.drawing').appearance).toContain('外表（畫圖以這句為準）：年輕女性的樣子')
    expect(q(s, 'photos.drawing').appearance).not.toContain('稱呼：')
    expect(edit(s, { drawAs: '' })).toEqual({ ok: true })
    expect(s.state.protagonist).not.toHaveProperty('drawAs')
  })
})

describe('照片留當時的樣子', () => {
  it('之後換衣服、改外貌，出圖用拍的當下的；一樣的只存一份，刪光就丟；沒入鏡的不帶主角', () => {
    const { s, kit } = stage()
    const a = take(s)
    const b = take(s)
    const shots = () => Object.keys(any(s.state.modules.photos).shots)
    expect(shots()).toHaveLength(1)
    kit.outfit = '紅色洋裝'
    expect(edit(s, { parts: { hair: '長捲髮' } })).toEqual({ ok: true })
    expect(q(s, 'photos.drawing', a)).toMatchObject({ self: true, outfit: '白襯衫、西裝褲', at: any(s.state.modules.photos).photos[0].at })
    expect(q(s, 'photos.drawing', a).appearance).toContain('黑色短髮')
    expect(q(s, 'photos.drawing').outfit).toBe('紅色洋裝')
    expect(q(s, 'photos.get', a)).not.toHaveProperty('shot')
    const food = take(s, { subject: 'food' })
    expect(q(s, 'photos.drawing', food).self).toBe(false)
    for (const id of [a, b]) expect(runInstant(s, { type: 'delete_photo', params: { id } })).toEqual({ ok: true })
    expect(shots()).toHaveLength(0)
    eachBranchReplays(s)
  })

  it('舊照片沒有留當時的樣子：用現在的資料', () => {
    const { s, kit } = stage()
    const id = take(s)
    delete any(s.state.modules.photos).photos[0].shot
    delete any(s.state.modules.photos).shots
    kit.outfit = '紅色洋裝'
    expect(q(s, 'photos.drawing', id)).toMatchObject({ self: true, outfit: '紅色洋裝' })
  })
})
