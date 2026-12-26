// M8-stage-data 的驗收測試（dev/work/M8-stage-data.md；04 章 §4、§12；07 章 §4.2、§4.4；世界書 v2 條目 28；ADR 0048 §5）：
// B3 前廳與會員區、會籍、可以談療程的地點、條目 28 拆成兩條、培訓班的氛圍條目、前廳的諮詢師。
// 工單完成前會失敗（資料還不存在）；型別上用 any 存取，讓 typecheck 照樣通過。
// 跑法（engine/）：npx vitest run tests/M8-stage-data.test.ts

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkAge } from '../src/core/validate'
import { moduleCtx } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { importSillyTavern } from '../src/world/st'
import type { World } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { dataPath, readJson, testSession } from './helpers'

const ROOT = resolve(import.meta.dirname, '..')
const any = (x: unknown) => x as any
const base = () => any(readJson(dataPath('base.json')))
const book = () => any(readJson(dataPath('worldbook.json')))
const mod = (name: string) => any(base().modules?.[name] ?? {})
const loc = (id: string) => any(base().locations.find((l: any) => l.id === id))
const lore = (id: string) => any([...base().lore, ...book().lore].find((l: any) => l.id === id))
const at = (h: number) => 6 * 24 * 60 + h * 60
const XU = 'resident_xu'

/** 魔都迷途的一局，主角在 where、下午兩點；沒有偶遇、沒有主動的訊息 */
function stage(where: string, patch: (w: any) => void = () => {}) {
  const next: { intent: unknown[]; narration: string; extraction: Record<string, unknown> } = { intent: [], narration: '她在沙發上坐了一會兒。', extraction: {} }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.start = { ...x.start, locationId: where, time: at(14) }
    for (const t of x.modules.encounters.tables) t.chance = 0
    x.modules.phone.proactive = { ...x.modules.phone.proactive, perDay: 0 }
    patch(x)
    return x
  }
  const { session: s, fake } = testSession({ intent: () => JSON.stringify({ commands: next.intent.splice(0) }), narration: () => next.narration, extraction: () => JSON.stringify(next.extraction) }, lustincity.modules, { world })
  const prompt = (task: string) => {
    const c = fake.calls.filter((y) => y.task === task).at(-1)!
    return `${c.system}\n${c.user}`
  }
  return { s, next, prompt }
}

describe('地點', () => {
  it('B3 前廳：在大樓底下、從 B1 搭電梯兩分鐘、人人可進；描述寫治療室在這一側、會員區是另一道門', () => {
    expect(loc('fsic_b3')).toMatchObject({ parentId: 'fsic', level: -3 })
    expect(loc('fsic_b3').name).toContain('塞壬生命美學中心')
    expect(loc('fsic_b3').links).toContainEqual(expect.objectContaining({ to: 'fsic_b1', minutes: 2, via: '電梯' }))
    expect(loc('fsic_b1').links).toContainEqual(expect.objectContaining({ to: 'fsic_b3', minutes: 2 }))
    const d = loc('fsic_b3').description as string
    for (const t of ['診間', '治療室', '會員區', '刷卡', '門']) expect(d, t).toContain(t)
    expect(mod('access').places.fsic_b3).toBeUndefined()
  })

  it('B3 會員區：在前廳底下；兩個地點的描述都不寫內情、不寫沒有訊號', () => {
    expect(loc('fsic_b3_inner')).toMatchObject({ name: 'B3 會員區', parentId: 'fsic_b3', level: -3 })
    expect(loc('fsic_b3_inner').links).toContainEqual(expect.objectContaining({ to: 'fsic_b3', minutes: 1 }))
    expect(loc('fsic_b3').links).toContainEqual(expect.objectContaining({ to: 'fsic_b3_inner', minutes: 1 }))
    for (const id of ['fsic_b3', 'fsic_b3_inner']) for (const t of ['性服務', '喀邁拉', '改造', '成品', '記號', '試鏡', '訊號', '信號', '收訊']) expect(`${loc(id).name}${loc(id).description}`, `${id}：${t}`).not.toContain(t)
  })

  it('大學：描述不再有「（09 章）」，別名「滬海城市大學」', () => {
    expect(loc('university').description).not.toMatch(/\d+ ?章/)
    expect(loc('university').aliases).toContain('滬海城市大學')
  })

  it('前廳有營業時段與氛圍；其他模組的資料檢查沒有問題', () => {
    expect(mod('hours').places.fsic_b3.open.length).toBeGreaterThan(0)
    expect(Object.keys(mod('hours').places.fsic_b3.ambiance ?? {}).length).toBeGreaterThan(0)
    const { s } = stage('fsic_b3')
    expect(s.kernel.dataProblems(s.world)).toEqual([])
  })
})

describe('療程的地點（modules.treatment.clinics）', () => {
  it('前廳、會員區、醫院的價錢；會員區附一句要定期回來保養', () => {
    const { clinics } = mod('treatment')
    expect(clinics.fsic_b3.prices).toEqual([3000, 30000])
    expect(clinics.fsic_b3_inner.prices).toEqual([20000, 300000])
    expect(clinics.fsic_b3_inner.note).toContain('定期回來')
    expect(clinics.hospital.prices).toEqual([3000, 30000])
    for (const id of Object.keys(clinics)) expect(loc(id), id).toBeDefined()
  })
})

describe('會籍與門禁', () => {
  it('等級 b3_member、會員卡、會籍範本與櫃台', () => {
    const access = mod('access')
    expect(access.levels.find((l: any) => l.id === 'b3_member').denied).toBe('裡面只接待會員：要會員卡，或由會員帶進去')
    expect(access.places.fsic_b3_inner).toBe('b3_member')
    expect(access.holders[XU]).toEqual(expect.arrayContaining(['resident', 'b3_member']))
    const cards = mod('inventory').items.filter((i: any) => i.components?.access?.grants?.includes('b3_member'))
    expect(cards).toHaveLength(1)
    const t = mod('contract').templates.find((x: any) => x.id === 'b3_membership')
    expect(t.grants).toEqual([cards[0].id])
    expect(t.clauses.find((c: any) => c.type === 'fee').params.amount).toBe(50000)
    expect(t.clauses.some((c: any) => !c.type && c.text.includes('擔保'))).toBe(true)
    expect(mod('contract').desks).toContainEqual(expect.objectContaining({ place: 'fsic_b3_inner', template: 'b3_membership' }))
  })

  it('沒有會員卡進不去；許曼青在場帶就進得去', async () => {
    const { s, next } = stage('fsic_b3')
    next.intent = [{ type: 'move', params: { to: 'B3 會員區' } }]
    const r = await runTurn(s, '往裡面走')
    expect(s.state.locationId).toBe('fsic_b3')
    expect(r.rejected.join('\n')).toContain('裡面只接待會員')
    next.extraction = { characters: [{ id: XU, name: '許曼青', role: 'present' }] }
    await runTurn(s, '和許曼青打招呼')
    next.intent = [{ type: 'move', params: { to: 'fsic_b3_inner', with: [XU] } }]
    const r2 = await runTurn(s, '跟她進去')
    expect(r2.rejected).toEqual([])
    expect(s.state.locationId).toBe('fsic_b3_inner')
  })

  it('移除許曼青（世界包裡刪掉她）：資料檢查與遊玩都不丟錯（INV-82）', async () => {
    const { s } = stage('fsic_b3', (x) => void delete x.characters[XU])
    expect(() => s.kernel.dataProblems(s.world)).not.toThrow()
    await runTurn(s, '在櫃台前面看看')
    expect(any(moduleCtx(s)).query('access.holders', 'b3_member')).not.toContain('許曼青')
  })
})

describe('條目 28 拆成兩條', () => {
  const lines = (t: string) => t.split('\n').map((l) => l.trim()).filter(Boolean)
  /** 原文（照匯入的轉繁與改名），不看匯入腳本 */
  const original = () => {
    const src = readJson(resolve(ROOT, '../source/worldbook_v2_四季國際中心.json'))
    const pack = importSillyTavern(src, any({ id: 'x', name: 'x', city: '滬海市', nameMap: { 中華人民共和國上海市: '滬海市', 上海市: '滬海市', 上海: '滬海', 杭州: '錢塘' } }))
    return lines(pack.lore.find((l) => l.id === 'st28')!.content)
  }

  it('兩條都只給敘事；關鍵詞：st28 照舊，st28_inner 只有「B3 會員區」', () => {
    for (const id of ['st28', 'st28_inner']) expect(lore(id), id).toMatchObject({ audience: 'narrator', enabled: true, constant: false })
    expect(lore('st28_inner').keys).toEqual(['B3 會員區'])
    expect(lore('st28').keys).toEqual(expect.arrayContaining(['塞壬生命美學中心', 'B3', '醫美診所']))
    expect(lore('st28').keys).toHaveLength(15)
  })

  it('整行搬、不改字：原文每一行剛好在其中一條（zones: 這種標題行可以兩邊都有），沒有多出來的', () => {
    const [a, b] = [lines(lore('st28').content), lines(lore('st28_inner').content)]
    const all = original()
    for (const l of all) {
      const count = [a, b].filter((x) => x.includes(l)).length
      if (l.endsWith(':') || l.startsWith('# 二')) expect(count, l).toBeGreaterThanOrEqual(1)
      else expect(count, l).toBe(1)
    }
    for (const l of [...a, ...b]) expect(all, l).toContain(l)
    const has = (x: string[], t: string) => x.some((l) => l.includes(t))
    for (const t of ['institution_name', 'facade', '一、掩護與門檻', '會員制', 'B3-01 前廳與門診']) expect([has(a, t), has(b, t)], t).toEqual([true, false])
    for (const t of ['表面是高端醫美診所', 'true_business', 'affiliation', 'B3-02', 'B3-06', '三、商業模式', '四、與樓內生態的關係']) expect([has(a, t), has(b, t)], t).toEqual([false, true])
    expect(b[0]).toContain('表面是高端醫美診所')
  })

  it('其他條目和原本一字不差', () => {
    // st14（瀏覽小紅書）、st16（刷抖音）之後停用、加了停用的理由（手機的 App 取代它）：還原那兩欄再比
    const replaced = ['st14', 'st16']
    const rest = book().lore.filter((l: any) => !l.id.startsWith('st28')).map(({ note, ...l }: any) => (replaced.includes(l.id) ? { ...l, enabled: true } : { ...l, ...(note === undefined ? {} : { note }) }))
    expect(createHash('sha256').update(JSON.stringify(rest)).digest('hex')).toBe('d11a2be406b5c18a5bf663fc47c48f4d0cd32a5c67edd577aca68b7bf30ae5f3')
  })

  it('worldbook.json 是匯入腳本產生的（沒有手改）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lic-wb-'))
    try {
      const out = join(dir, 'worldbook.json')
      execFileSync(process.execPath, [resolve(ROOT, 'node_modules/tsx/dist/cli.mjs'), resolve(ROOT, 'scripts/import-worldbook.ts'), resolve(ROOT, '../source/worldbook_v2_四季國際中心.json'), out], { cwd: ROOT })
      expect(readFileSync(out, 'utf8') === readFileSync(dataPath('worldbook.json'), 'utf8')).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('剛到前廳只送 st28；人在會員區兩條都送；意圖解析與萃取都沒有', async () => {
    // 條目照小節切段送（world/knowledge.ts）：第一段一定在，其餘看相關度。所以各看第一段的一行
    const OUTER = 'institution_name'
    const INNER = ['true_business', 'affiliation', 'B3-02', 'B3-06', '三、商業模式', '四、與樓內生態的關係']
    const hall = stage('fsic_b3')
    await runTurn(hall.s, '四處看看')
    expect(hall.prompt('narration')).toContain(OUTER)
    for (const t of INNER) expect(hall.prompt('narration').includes(t), `前廳：${t}`).toBe(false)
    const inner = stage('fsic_b3_inner')
    await runTurn(inner.s, '四處看看')
    for (const t of [OUTER, INNER[0]!]) expect(inner.prompt('narration'), t).toContain(t)
    for (const x of [hall, inner]) for (const task of ['intent', 'extraction']) for (const t of [OUTER, ...INNER]) expect(x.prompt(task).includes(t), `${task}：${t}`).toBe(false)
  })
})

describe('培訓班的條目（siren_training）', () => {
  it('只給正文、主角不知道；關鍵詞；400 字以內', () => {
    const e = lore('siren_training')
    expect(e).toMatchObject({ audience: 'narrator', tasks: ['narration'] })
    expect([...e.keys].sort()).toEqual(['培訓', '學員', '形象課', 'B3 會員區'].sort())
    expect([...e.content].length).toBeLessThanOrEqual(400)
  })

  it('寫了課程模板與氛圍：對外的名稱、五類課、手機收在櫃子裡、隨時可以走；不寫沒有訊號、不寫成數值', () => {
    const t = lore('siren_training').content as string
    for (const w of ['形象與職能培訓', '儀態', '妝容', '說話', '情境', '脫身', '手機', '櫃子', '隨時可以走', '結業']) expect(t, w).toContain(w)
    for (const w of ['訊號', '信號', '收訊', '等級', '經驗值', '熟練度']) expect(t, w).not.toContain(w)
  })
})

describe('前廳的諮詢師', () => {
  it('葉映真，32 歲，在前廳上班；別的資料沒有引用她（M7 D10）', () => {
    const b = base()
    const ye = b.characters.find((c: any) => c.name === '葉映真')
    expect(ye).toMatchObject({ age: 32 })
    expect(ye.schedule.some((x: any) => x.locationId === 'fsic_b3')).toBe(true)
    expect(checkAge(ye.age)).toEqual({ ok: true })
    expect(ye.description.length).toBeGreaterThan(0)
    const others = JSON.stringify({ ...b, characters: b.characters.filter((c: any) => c !== ye), locations: b.locations.filter((l: any) => l.id !== ye.locationId) })
    expect(others.includes(ye.id)).toBe(false)
    expect(others.includes('葉映真')).toBe(false)
  })
})
