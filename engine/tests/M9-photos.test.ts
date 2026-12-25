// M9-photos 的驗收測試（dev/work/M9-photos.md；10 章 §4.3；ADR 0052；INV-120）。
// 衣物、身體、物品、技能都用替身（只回查詢），資料由測試自己帶。型別上用 any 存取狀態。第 1 天是 2025-09-01（週一）。

import { describe, expect, it } from 'vitest'
import { stableUnit } from '../src/kernel'
import type { GameModule } from '../src/kernel/types'
import { photosModule } from '../src/modules/common/photos'
import { runInstant, turnChanges, undoChange } from '../src/pipeline/changes'
import { crowdCard, runCrowd } from '../src/pipeline/crowd'
import { appView, deviceViews } from '../src/pipeline/device'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { reextractTurn, regenerateTurn, rewindTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const DAY = 24 * 60
const ALBUM = 'photos.album'

const DATA = {
  gear: [
    { kind: 'camera', match: ['微單', '相機'], score: 80 },
    { kind: 'light', match: ['補光燈', '環形燈'], score: 85 },
  ],
  base: { camera: 50, light: [60, 50, 40] },
  scenes: [{ id: 'window', name: '窗邊' }, { id: 'cafe', name: '咖啡店' }, { id: 'nude', name: '裸露', adult: true }, { id: 'other', name: '其他' }],
  subjects: [{ id: 'selfie', label: '自拍', self: true }, { id: 'food', label: '食物', self: false }],
  clips: [{ seconds: 15, minutes: 10 }, { seconds: 60, minutes: 15 }],
}

type Kit = { exposure: number; outfit: string; items: { id: string; name: string; near: boolean }[]; statuses: { name: string }[]; bonus: Record<string, number>; inUse: string[]; actions: unknown[] }

const stub = (id: string, queries: Record<string, unknown>, more: object = {}): GameModule => any({ id, name: id, tier: 'common', queries, ...more })

function stage(o: { kit?: Partial<Kit>; bare?: boolean; hour?: number; crowd?: string | (() => string) } = {}) {
  const kit: Kit = { exposure: 20, outfit: '白襯衫、牛仔褲', items: [], statuses: [], bonus: {}, inUse: [], actions: [], ...o.kit }
  const next = { narration: '她照自己的步調過了這段時間。', extraction: {} as Record<string, unknown> }
  const mods = o.bare
    ? []
    : [
        stub('wardrobe', { appearance: () => ({ outfit: kit.outfit, hidden: '', extras: [], looks: [], hiddenLooks: [], styleTags: [], exposure: kit.exposure }) }),
        stub('inventory', { items: () => kit.items, accessible: (_: unknown, id: string) => kit.items.some((i) => i.id === id && i.near) }),
        stub('body', { statuses: () => kit.statuses }),
        stub('skills', { bonus: (_: unknown, k: string) => kit.bonus[k] ?? 0 }),
        stub('x.use', {}, { contributes: { photosInUse: () => kit.inUse, photoActions: () => kit.actions } }),
      ]
  const { session: s, fake } = testSession(
    {
      intent: '{"commands":[]}',
      narration: () => next.narration,
      extraction: () => {
        const out = JSON.stringify(next.extraction)
        next.extraction = {}
        return out
      },
      crowd: typeof o.crowd === 'function' ? o.crowd : (o.crowd ?? shot({})),
    },
    [...mods, photosModule as GameModule],
    { world: (w: World) => any({ ...w, modules: { ...w.modules, photos: DATA }, start: { ...w.start, time: (o.hour ?? 10) * 60 } }) },
  )
  s.state.protagonist.parts = { hair: '黑色長直髮' }
  return { s, fake, kit, next }
}

const shot = (o: object) => JSON.stringify({ text: '逆光的窗邊，她側坐著把頭髮撥到耳後', pic: 'window', level: 1, camera: 4, why: '眼妝完整', ...o })
const st = (s: Session) => any(s.state.modules.photos)
const photos = (s: Session): any[] => st(s).photos
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
/** 拍一張，回傳它的 id */
const snap = (s: Session, params: object = {}) => {
  expect(runInstant(s, { type: 'take_photo', params: { subject: 'selfie', ...params } })).toEqual({ ok: true })
  return photos(s).at(-1).id as string
}
const write = (s: Session, id: string) => runCrowd(s, 'photos.shot', { id })
const luck = (s: Session, id: string) => (stableUnit(s.state.seed, `photo:${id}`) - 0.5) * 24
const expected = (s: Session, id: string, o: { gear?: number; light?: number; look?: number; bonus?: number }) =>
  Math.min(100, Math.max(0, Math.round((o.gear ?? 50) * 0.35 + (o.light ?? 60) * 0.2 + (o.look ?? 3) * 20 * 0.3 + (40 + (o.bonus ?? 0) * 200) * 0.15 + luck(s, id))))
const page = (s: Session, at: object = {}) => any(appView(s, ALBUM, at))
const block = (s: Session, kind: string, at: object = {}) => page(s, at).blocks.find((b: any) => b.kind === kind)
const user = (fake: { calls: any[] }, task = 'crowd') => fake.calls.filter((c) => c.task === task).at(-1).user as string
const prompts = (fake: { calls: any[] }) => fake.calls.filter((c) => c.task !== 'crowd').map((c) => `${c.task}\n${c.system}\n${c.user}`)

describe('拍照與錄影', () => {
  it('立刻進相簿、不算一輪、不花時間；描述隨後補上，分數照實際的上鏡重算', async () => {
    const { s } = stage()
    const id = snap(s, { note: '窗邊的光' })
    expect(photos(s)).toHaveLength(1)
    expect(photos(s)[0]).toMatchObject({ id, at: 600, place: s.state.locationId, subject: 'selfie', self: true, text: '窗邊的光', pending: true, score: expected(s, id, {}) })
    expect(s.state).toMatchObject({ turn: 0, time: 600 })
    await write(s, id)
    expect(photos(s)[0]).toMatchObject({ text: '逆光的窗邊，她側坐著把頭髮撥到耳後', pic: 'window', level: 1, score: expected(s, id, { look: 4 }) })
    for (const k of ['pending', 'guess']) expect(photos(s)[0]).not.toHaveProperty(k)
    expect(st(s).look).toMatchObject({ key: q(s, 'photos.lookKey'), camera: 4 })
    // 畫面類型給別的模組用（feed 放進單子）
    expect(q(s, 'photos.scenes')).toEqual([{ id: 'window', name: '窗邊' }, { id: 'cafe', name: '咖啡店' }, { id: 'nude', name: '裸露', adult: true }, { id: 'other', name: '其他' }])
    // 寫過的不再要
    const again = await write(s, id)
    expect(again).toMatchObject({ source: 'none' })
    expect(again).not.toHaveProperty('reason')
  })

  it('沒寫備註：「在〈地點〉拍的〈主題〉」', () => {
    const { s } = stage()
    snap(s, { subject: 'food' })
    expect(photos(s)[0]).toMatchObject({ self: false, text: `在${s.world.locations[s.state.locationId]!.name}拍的食物` })
  })

  it('影片：同一種資料多一個長度，花比較多分鐘；沒有的長度、沒有的主題拒絕並寫理由', async () => {
    const { s, fake } = stage()
    const a = snap(s)
    const b = snap(s, { clip: 15 })
    const c = snap(s, { clip: 60 })
    const minutes = s.state.events.filter((e) => e.type === 'photo_taken').map((e) => e.payload.minutes)
    expect(minutes).toEqual([5, 10, 15])
    expect(photos(s).map((p) => p.clip)).toEqual([undefined, 15, 60])
    // 分數同一個公式，不另外加分
    for (const id of [a, b, c]) expect(q(s, 'photos.get', id).score).toBe(expected(s, id, {}))
    expect([a, b, c].map((id) => q(s, 'photos.pic', id).clip)).toEqual([undefined, '0:15', '1:00'])
    for (const params of [{ subject: 'selfie', clip: 20 }, { subject: 'selfie', clip: 3600 }, { subject: 'cat' }]) {
      const r = runInstant(s, { type: 'take_photo', params })
      expect(r.ok).toBe(false)
      expect(r.reason).toBeTruthy()
    }
    expect(photos(s)).toHaveLength(3)
    await write(s, a)
    expect(user(fake)).toContain('拍了一張照片')
    await write(s, b)
    expect(user(fake)).toContain('15 秒')
    expect(user(fake)).toContain('影片裡在做什麼')
  })
})

describe('鏡頭分', () => {
  it('器材與燈：拿得到的才算，取最高的；時段的基本光線', () => {
    const near = [{ id: 'i1', name: '二手微單相機', near: true }, { id: 'i2', name: '桌面補光燈', near: true }]
    const cases: [number, Kit['items'], { gear: number; light: number }][] = [
      [10, [], { gear: 50, light: 60 }],
      [6, [], { gear: 50, light: 60 }],
      [16, [], { gear: 50, light: 60 }],
      [17, [], { gear: 50, light: 50 }],
      [20, [], { gear: 50, light: 50 }],
      [21, [], { gear: 50, light: 40 }],
      [3, [], { gear: 50, light: 40 }],
      [22, near, { gear: 80, light: 85 }],
      [22, near.map((i) => ({ ...i, near: false })), { gear: 50, light: 40 }],
    ]
    for (const [hour, items, want] of cases) {
      const { s } = stage({ hour, kit: { items } })
      const id = snap(s)
      expect(q(s, 'photos.get', id).score, `${hour} 點 ${items.length}`).toBe(expected(s, id, want))
    }
  })

  it('上鏡 1 和 5 差 24 分；沒有入鏡的和外貌無關，也不改上鏡', async () => {
    const score = async (camera: number, subject: string) => {
      const { s } = stage({ crowd: shot({ camera }) })
      const id = snap(s, { subject })
      await write(s, id)
      return { score: photos(s)[0].score - luck(s, id), look: st(s).look, want: expected(s, id, {}) - luck(s, id) }
    }
    const [low, high] = [await score(1, 'selfie'), await score(5, 'selfie')]
    expect(Math.abs(high.score - low.score - 24)).toBeLessThanOrEqual(1)
    const food = await score(5, 'food')
    expect(food.score).toBeCloseTo(food.want)
    expect(food.look).toBeNull()
  })

  it('技能「貼文」加分：20% 多 6 分', () => {
    const { s } = stage({ kit: { bonus: { post: 0.2, stream: 0.4 } } })
    const id = snap(s)
    expect(photos(s)[0].score).toBe(expected(s, id, { bonus: 0.2 }))
  })

  it('四檔的字與倍率：39 糊、40 普通、59 普通、60 出片、79 出片、80 神圖；沒有照片 0.85', () => {
    const { s } = stage()
    const id = snap(s)
    for (const [score, word] of [[0, '糊'], [39, '糊'], [40, '普通'], [59, '普通'], [60, '出片'], [79, '出片'], [80, '神圖'], [100, '神圖']] as const) {
      photos(s)[0].score = score
      expect(q(s, 'photos.word', id), String(score)).toBe(word)
      expect(q(s, 'photos.factor', id)).toBeCloseTo(0.7 + (score / 100) * 0.6)
    }
    expect(q(s, 'photos.factor', undefined)).toBe(0.85)
    expect(q(s, 'photos.factor', 'nope')).toBe(0.85)
    expect(q(s, 'photos.pic', 'nope')).toBeUndefined()
  })

  it('開播用的：器材固定用基本值、沒有運氣、光線可以指定、技能看「直播」', async () => {
    const { s, kit } = stage({ kit: { items: [{ id: 'i1', name: '微單相機', near: true }], bonus: { stream: 0.2, post: 0.4 } }, crowd: '{"camera":5,"level":2,"why":"妝很完整"}' })
    const at = (look: number, light: number) => Math.round(50 * 0.35 + light * 0.2 + look * 6 + (40 + 40) * 0.15)
    expect(q(s, 'photos.camera', { skill: 'stream' })).toMatchObject({ score: at(3, 60), camera: 3 })
    await runCrowd(s, 'photos.look')
    expect(q(s, 'photos.camera', { skill: 'stream' })).toMatchObject({ score: at(5, 60), camera: 5 })
    expect(q(s, 'photos.camera', { skill: 'stream', light: 90 }).score).toBe(at(5, 90))
    // 換了衣服：上一次看的不算數
    kit.outfit = '睡衣'
    expect(q(s, 'photos.camera', { skill: 'stream' }).camera).toBe(3)
  })
})

describe('看一眼（便宜的呼叫）', () => {
  it('外觀的鑰匙：部位、穿著、狀態標籤變了才變，時間過了不變；一樣時不再問', async () => {
    const { s, kit, fake } = stage({ crowd: '{"camera":4,"level":2,"why":"有打理"}' })
    const key = () => q(s, 'photos.lookKey')
    const first = key()
    await runCrowd(s, 'photos.look')
    const calls = () => fake.calls.filter((c) => c.task === 'crowd').length
    expect(calls()).toBe(1)
    s.state.time += DAY
    expect(key()).toBe(first)
    expect(await runCrowd(s, 'photos.look')).toMatchObject({ source: 'none' })
    expect(calls()).toBe(1)
    const seen = new Set([first])
    for (const change of [() => (kit.outfit = '細肩帶上衣'), () => (kit.statuses = [{ name: '黑眼圈' }]), () => (s.state.protagonist.parts = { hair: '剪到肩膀' })]) {
      change()
      expect(seen.has(key())).toBe(false)
      seen.add(key())
    }
    await runCrowd(s, 'photos.look')
    expect(calls()).toBe(2)
  })

  it('材料：名字與年齡、寫過的部位、穿著、狀態、地點、時間、備註都有；尺度 1 與 5 送的欄位相同', async () => {
    const { s, fake, kit } = stage({ kit: { statuses: [{ name: '黑眼圈' }] } })
    const pc = s.state.protagonist
    await write(s, snap(s, { note: '剛起床' }))
    const plain = user(fake)
    for (const t of [`${pc.name}`, `${pc.age} 歲`, '黑色長直髮', '白襯衫、牛仔褲', '黑眼圈', s.world.locations[s.state.locationId]!.name, '10:00', '自拍', '剛起床', 'window', '尺度分五檔']) expect(plain, t).toContain(t)
    kit.exposure = 95
    kit.outfit = '一條毛巾'
    await write(s, snap(s, { note: '只圍著毛巾' }))
    const bold = user(fake)
    expect(bold).toContain('一條毛巾')
    expect(bold).toContain('只圍著毛巾')
    expect(bold.replaceAll('一條毛巾', '白襯衫、牛仔褲').replaceAll('只圍著毛巾', '剛起床')).toBe(plain)
  })

  it('讀的時候：夾在 1–5、不認得的畫面是 other、太長的截斷；不是數字的整行不要', async () => {
    const read = async (line: string) => {
      const { s } = stage({ crowd: line })
      await write(s, snap(s))
      return photos(s)[0]
    }
    expect(await read(shot({ pic: 'moon', level: 9, camera: 0, text: '字'.repeat(80) }))).toMatchObject({ pic: 'other', level: 5, text: '字'.repeat(60) })
    expect(await read(shot({ level: '很大膽' }))).toMatchObject({ guess: true })
  })

  it('失敗、拒寫、壞掉：照片還在、用退路，標出是估的；再要一次成功就換掉', async () => {
    let reply: () => string = () => { throw new Error('連不上') }
    const { s } = stage({ kit: { exposure: 80 }, crowd: () => reply() })
    const id = snap(s, { note: '洗完澡' })
    const r = await write(s, id)
    expect(r.source).toBe('fallback')
    expect(r.reason).toBeTruthy()
    expect(photos(s)[0]).toMatchObject({ text: '洗完澡', level: 4, guess: true, score: expected(s, id, {}) })
    expect(photos(s)[0]).not.toHaveProperty('pending')
    expect(st(s).look).toBeNull()
    // 先寫一段拒絕的說明再附一行答案：不採用那一行，原文給玩家看
    reply = () => `我沒辦法描述這張照片。\n${shot({})}`
    expect((await write(s, id)).reason).toContain('我沒辦法描述這張照片')
    expect(photos(s)[0]).toMatchObject({ text: '洗完澡', guess: true })
    reply = () => shot({ level: 3, camera: 5 })
    await write(s, id)
    expect(photos(s)[0]).toMatchObject({ pic: 'window', level: 3, score: expected(s, id, { look: 5 }) })
    expect(photos(s)[0]).not.toHaveProperty('guess')
  })

  it('退路的尺度：暴露度 40 是 1、41 是 2、70 是 2、71 是 4；沒有衣櫃是 1', async () => {
    for (const [exposure, level] of [[0, 1], [40, 1], [41, 2], [70, 2], [71, 4], [100, 4]] as const) {
      const { s } = stage({ kit: { exposure }, crowd: '（不寫）' })
      await write(s, snap(s))
      expect(photos(s)[0].level, String(exposure)).toBe(level)
      await runCrowd(s, 'photos.look')
      expect(st(s).look).toMatchObject({ level, camera: 3, guess: true })
      // 估的不當作看過：下次打開再看一次
      expect((await runCrowd(s, 'photos.look')).source).toBe('fallback')
    }
    const { s } = stage({ bare: true, crowd: '（不寫）' })
    await write(s, snap(s))
    expect(photos(s)[0].level).toBe(1)
  })
})

describe('正文裡的照片（萃取）', () => {
  it('別人拍的：固定 50 分，記下是誰拍的；自己拍的照公式；錄的一段是影片；可以撤銷', async () => {
    const { s, next, fake } = stage()
    next.narration = '阿Ken舉起手機拍了她一張。'
    next.extraction = { commands: [{ type: 'record_photo', params: { text: '她在吧台邊笑', by: '阿Ken拍的，在他手機裡', level: 2 } }] }
    const r = await runTurn(s, '喝酒')
    expect(photos(s)).toHaveLength(1)
    expect(photos(s)[0]).toMatchObject({ text: '她在吧台邊笑', by: '阿Ken拍的，在他手機裡', level: 2, score: 50, self: true })
    expect(photos(s)[0]).not.toHaveProperty('clip')
    expect(user(fake, 'extraction')).toContain('record_photo')
    const line = r.changes.find((c) => c.text.includes('她在吧台邊笑'))!
    expect(line.undoable).toBe(true)
    expect(undoChange(s, line.eventId).ok).toBe(true)
    expect(photos(s)).toHaveLength(0)

    next.narration = '她對著鏡子錄了一小段。'
    next.extraction = { commands: [{ type: 'record_photo', params: { text: '她對著鏡子轉了一圈', level: 1, video: true } }] }
    await runTurn(s, '錄影')
    expect(photos(s)[0]).toMatchObject({ clip: 15 })
    expect(photos(s)[0]).not.toHaveProperty('by')
    expect(photos(s)[0].score).toBe(expected(s, photos(s)[0].id, {}))
    // 時間由正文過，不再加分鐘
    expect(s.state.events.filter((e) => e.type === 'photo_taken').map((e) => e.payload.minutes)).toEqual([0, 0])
  })

  it('沒有照片、沒提到時：三種提示詞和沒載入時一字不差，一輪不多呼叫', async () => {
    const run = async (modules: GameModule[]) => {
      const { session: s, fake } = testSession({ intent: '{"commands":[]}', narration: '她去買了菜。', extraction: '{}' }, modules, { world: (w) => any({ ...w, modules: { ...w.modules, photos: DATA } }) })
      for (const t of ['買菜', '回家', '睡覺']) await runTurn(s, t)
      return prompts(fake)
    }
    expect(await run([photosModule as GameModule])).toEqual(await run([]))
  })

  it('給正文的：平常不送；24 小時內別人拍的送一句，過了就不送；自己拍的不送，玩家提到照片才送最近三張', async () => {
    const { s, next, fake } = stage()
    for (let i = 0; i < 4; i++) snap(s, { note: `第${i}張` })
    await runTurn(s, '發呆')
    expect(user(fake, 'narration')).not.toContain('第3張')
    await runTurn(s, '翻翻手機裡的照片')
    const text = user(fake, 'narration')
    expect([0, 1, 2, 3].filter((i) => text.includes(`第${i}張`))).toEqual([1, 2, 3])
    next.extraction = { commands: [{ type: 'record_photo', params: { text: '她低頭喝酒', by: '阿Ken' } }] }
    await runTurn(s, '拍')
    await runTurn(s, '聊天')
    expect(user(fake, 'narration')).toContain('她低頭喝酒')
    s.state.time += DAY + 60
    await runTurn(s, '走走')
    expect(user(fake, 'narration')).not.toContain('她低頭喝酒')
  })
})

describe('相簿', () => {
  it('成人類別的照片帶 adult（出圖走成人場景的服務），其他類別不帶', () => {
    const { s } = stage()
    const a = snap(s)
    expect(q(s, 'photos.pic', a)).not.toHaveProperty('adult')
    photos(s)[0].pic = 'nude'
    expect(q(s, 'photos.pic', a).adult).toBe(true)
  })

  it('在手機的底列；格子新的在前、影片有長度；空的寫一句；打不開的頁回第一頁', async () => {
    const { s } = stage()
    const phone = deviceViews(s).find((d) => d.tab.id === 'phone')!
    expect(phone.apps.find((a) => a.id === ALBUM)).toMatchObject({ title: '相簿', icon: 'image' })
    expect(page(s).blocks).toMatchObject([{ kind: 'text' }])
    const [a, b] = [snap(s), snap(s, { clip: 15 })]
    await write(s, a)
    expect(block(s, 'cards')).toMatchObject({ layout: 'grid', cards: [{ id: b, pic: { clip: '0:15', photo: b } }, { id: a, pic: { scene: 'window', photo: a } }] })
    expect(block(s, 'cards').cards[1].pic).not.toHaveProperty('clip')
    expect(page(s, { page: 'photo', id: 'nope' }).at).toEqual({})
    expect(page(s, block(s, 'cards').cards[0].open)).toMatchObject({ at: { page: 'photo', id: b }, back: {} })
    expect(block(s, 'form', page(s).bar.find((x: any) => x.label === '拍一張').to)).toMatchObject({ submit: { run: 'app', command: 'take_photo' } })
  })

  it('一張的詳情：還沒寫好或是估的，打開就寫；別的模組給的按鈕、改、刪；改過的在每個版本都在', async () => {
    let reply = '（不寫）'
    const { s, kit } = stage({ crowd: () => reply })
    kit.actions = [{ label: '發到某處', run: 'go', to: { page: 'x' } }]
    const id = snap(s)
    const post = () => block(s, 'post', { page: 'photo', id })
    expect(post().more).toEqual({ crowd: 'photos.shot', params: { id } })
    await runCrowd(s, post().more.crowd, post().more.params)
    expect(post().more).toEqual({ crowd: 'photos.shot', params: { id } })
    // UI-02：同一次打開不會自動再看（有「再試一次」按鈕），說明不寫「再打開一次會再看」
    expect(appView(s, 'photos.album', { page: 'photo', id })!.blocks.find((b) => b.kind === 'text' && b.tone === 'warn')).toMatchObject({ text: '這一張沒有看成，尺度和分數是估的。' })
    reply = shot({})
    const { items } = await runCrowd(s, post().more.crowd, post().more.params)
    expect(items).toHaveLength(1)
    expect(crowdCard(s, 'photos.shot', items[0], { id }) === null || typeof crowdCard(s, 'photos.shot', items[0], { id }) === 'object').toBe(true)
    expect(post()).not.toHaveProperty('more')
    expect(post().card).toMatchObject({ text: '逆光的窗邊，她側坐著把頭髮撥到耳後' })
    const button = (label: string) => post().card.buttons.find((b: any) => b.label.startsWith(label))
    expect(button('發到某處')).toMatchObject({ run: 'go' })
    expect(button('改')).toMatchObject({ run: 'edit' })
    await runTurn(s, '走走')
    expect(runInstant(s, { type: button('改').command, params: { ...button('改').params, [button('改').ask.param]: '我改的描述' } })).toEqual({ ok: true })
    await regenerateTurn(s)
    expect(photos(s)[0].text).toBe('我改的描述')
    const old = turnVersions(s)[0]!.versionId
    switchVersion(s, old)
    expect(photos(s)[0].text).toBe('我改的描述')
    expect(runInstant(s, { type: button('刪').command, params: button('刪').params })).toEqual({ ok: true })
    expect(photos(s)).toHaveLength(0)
    expect(q(s, 'photos.get', id)).toBeUndefined()
  })

  it('重生成、切換版本、倒回、存讀檔後照片都在，分數一樣；重播一致', async () => {
    const { s } = stage()
    await runTurn(s, '出門')
    const id = snap(s)
    await write(s, id)
    const before = structuredClone(photos(s))
    await regenerateTurn(s)
    expect(photos(s)).toEqual(before)
    switchVersion(s, turnVersions(s)[0]!.versionId)
    expect(photos(s)).toEqual(before)
    const loaded = saveAndLoad(s)
    expect(coreOf(loaded.state)).toEqual(coreOf(s.state))
    expect(photos(loaded)).toEqual(before)
    eachBranchReplays(s)
    // 倒回這一輪：在 App 裡拍的留著（每個分支都有）
    await runTurn(s, '走走')
    rewindTurn(s)
    expect(photos(s)).toEqual(before)
  })

  it('滿 200 張：刪最舊、沒有被用到的', () => {
    const { s, kit } = stage()
    const ids = Array.from({ length: 200 }, () => snap(s))
    kit.inUse = [ids[0]!, ids[2]!]
    const more = [snap(s), snap(s)]
    expect(photos(s)).toHaveLength(200)
    const kept = new Set(photos(s).map((p) => p.id))
    expect(ids.slice(0, 5).map((id) => kept.has(id))).toEqual([true, false, true, false, true])
    expect(more.every((id) => kept.has(id))).toBe(true)
  })

  it('其他模組都沒載入：照樣能拍、能看、能寫', async () => {
    const { s } = stage({ bare: true })
    const id = snap(s)
    await write(s, id)
    expect(photos(s)[0]).toMatchObject({ level: 1, score: expected(s, id, { look: 4 }) })
    expect(page(s, { page: 'photo', id }).blocks.length).toBeGreaterThan(0)
  })
})

describe('工單 §6 的其他情形', () => {
  const told = (text: string) => ({ commands: [{ type: 'record_photo', params: { text, by: '阿Ken', level: 2 } }] })

  /** 正文記下一張，玩家改或刪，再記一次（id 不一樣，新的記錄排在玩家改的之後） */
  async function redo(how: typeof reextractTurn, act: 'edit' | 'delete', again: string | null) {
    const { s, next } = stage()
    next.extraction = { narrativeLine: '喝了酒', ...told('她在吧台邊笑') }
    await runTurn(s, '喝酒')
    const first = photos(s)[0].id
    const r = act === 'edit' ? runInstant(s, { type: 'edit_photo', params: { id: first, text: '我改的' } }) : runInstant(s, { type: 'delete_photo', params: { id: first } })
    expect(r).toEqual({ ok: true })
    next.extraction = { narrativeLine: '喝了酒', ...(again === null ? {} : told(again)) }
    const turn = await how(s)
    eachBranchReplays(s)
    return { s, first, warnings: turn.warnings }
  }

  for (const [name, how] of [['再記一次', reextractTurn], ['重生成', regenerateTurn]] as const)
    it(`${name}：正文記的被玩家改過、刪掉又記到同一張，只有玩家那一份`, async () => {
      expect(photos((await redo(how, 'edit', '她在吧台邊笑')).s).map((p) => p.text)).toEqual(['我改的'])
      expect(photos((await redo(how, 'delete', '她在吧台邊笑')).s)).toEqual([])
      // 沒有再記到：改過的那張整條補回來
      const lost = await redo(how, 'edit', null)
      expect(photos(lost.s)).toMatchObject([{ id: lost.first, text: '我改的', by: '阿Ken' }])
      expect(photos((await redo(how, 'delete', null)).s)).toEqual([])
    })

  it('再記一次：在相簿裡拍的留著，順序不動，不當成被改到', async () => {
    const { s, next } = stage()
    next.extraction = { narrativeLine: '喝了酒' }
    await runTurn(s, '喝酒')
    const [a, b] = [snap(s), snap(s)]
    await write(s, a)
    const before = structuredClone(photos(s))
    next.extraction = { narrativeLine: '喝了酒', ...told('她在吧台邊笑') }
    const r = await reextractTurn(s)
    expect(r.warnings).toEqual([])
    expect(photos(s).map((p) => p.id).slice(0, 2)).toEqual([a, b])
    expect(photos(s).slice(0, 2)).toEqual(before)
    expect(photos(s).map((p) => p.text).at(-1)).toBe('她在吧台邊笑')
  })

  it('在相簿裡拍的：刪掉只刪那一張，描述一樣的留著', () => {
    const { s } = stage()
    const [a, b] = [snap(s), snap(s)]
    runInstant(s, { type: 'delete_photo', params: { id: a } })
    expect(photos(s).map((p) => p.id)).toEqual([b])
  })

  it('中止：照片還在，是還沒寫好，數字是估的；下次打開再寫', async () => {
    const { s } = stage({ kit: { exposure: 80 } })
    const id = snap(s, { note: '洗完澡' })
    const stop = new AbortController()
    stop.abort()
    expect((await runCrowd(s, 'photos.shot', { id }, { signal: stop.signal })).source).toBe('none')
    expect(photos(s)[0]).toMatchObject({ text: '洗完澡', level: 4, pending: true, score: expected(s, id, {}) })
    expect(block(s, 'post', { page: 'photo', id }).more).toBeTruthy()
  })

  it('晚一點才寫成：照拍的當下的穿著、時間與光線，不照現在的；舊的不蓋掉現在看到的樣子', async () => {
    let reply = '（不寫）'
    const { s, fake, kit } = stage({ crowd: () => reply })
    const id = snap(s)
    await write(s, id)
    kit.outfit = '睡衣'
    s.state.time += 12 * 60
    reply = '{"camera":2,"level":1,"why":"剛睡醒"}'
    await runCrowd(s, 'photos.look')
    reply = shot({ camera: 5 })
    await write(s, id)
    expect(user(fake)).toContain('白襯衫、牛仔褲')
    expect(user(fake)).toContain('10:00')
    expect(user(fake)).not.toContain('睡衣')
    expect(photos(s)[0].score).toBe(expected(s, id, { look: 5, light: 60 }))
    expect(st(s).look).toMatchObject({ camera: 2 })
  })

  it('玩家改過描述的，之後寫成也不蓋掉', async () => {
    let reply = '（不寫）'
    const { s } = stage({ crowd: () => reply })
    const id = snap(s)
    await write(s, id)
    runInstant(s, { type: 'edit_photo', params: { id, text: '我的描述' } })
    reply = shot({ level: 3 })
    await write(s, id)
    expect(photos(s)[0]).toMatchObject({ text: '我的描述', level: 3, pic: 'window' })
  })

  it('沒有資料也能拍；寫錯的資料回報、一小時以上的長度不收', () => {
    const problems = (data: unknown) => {
      const { s } = stage()
      return photosModule.checkData!(any({ ...s.world, modules: { photos: data } }))
    }
    expect(problems(DATA)).toEqual([])
    expect(problems(undefined)).toEqual([])
    expect(problems({ gear: [{ kind: 'lens' }], clips: [{ seconds: 3600, minutes: 90 }], base: { light: [1] } })).toHaveLength(3)
    const { s } = stage()
    delete any(s.world.modules).photos
    snap(s, { subject: 'body', clip: 180 })
    expect(q(s, 'photos.pic', photos(s)[0].id).clip).toBe('3:00')
  })
})

describe('審查 2026-12-23（M9a-director）', () => {
  it('拍一張之後，那一頁最上面有「剛拍好」；本輪變化不標「你改的」', async () => {
    const { s } = stage()
    await runTurn(s, '出門')
    expect(block(s, 'rows', { page: 'take' })).toBeUndefined()
    const id = snap(s, { clip: 15 })
    expect(block(s, 'rows', { page: 'take' })).toMatchObject({ title: '剛拍好', rows: [{ id, title: '影片', open: { page: 'photo', id } }] })
    expect(turnChanges(s)).toHaveLength(1)
    expect(turnChanges(s)[0]).not.toHaveProperty('manual')
  })

  it('「誰拍的」寫的是人物 id 時顯示名字；萃取說明講明自己拍的不寫 by', async () => {
    const { s, next, fake } = stage()
    s.state.npcs.fan_7 = any({ id: 'fan_7', name: '阿哲', description: '', facts: [] })
    next.narration = '阿哲舉起手機拍了她一張。'
    next.extraction = { commands: [{ type: 'record_photo', params: { text: '她在吧台邊笑', by: 'fan_7拍的，在他手機裡' } }] }
    await runTurn(s, '喝酒')
    expect(block(s, 'text', { page: 'photo', id: photos(s)[0].id }).text).toContain('誰拍的：阿哲拍的，在他手機裡')
    expect(user(fake, 'extraction')).toContain('別人拍的才寫 by（誰拍的、在誰手上）；主角自己拍的不寫 by。')
  })

  it('詳情的地點、誰拍的、影片長度另寫一行，不放標籤', async () => {
    const { s, next } = stage()
    next.extraction = { commands: [{ type: 'record_photo', params: { text: '她在吧台邊笑', by: '阿Ken', video: true } }] }
    await runTurn(s, '喝酒')
    const at = { page: 'photo', id: photos(s)[0].id }
    expect(block(s, 'post', at).card).not.toHaveProperty('tags')
    expect(block(s, 'text', at).text).toMatch(/誰拍的：阿Ken・影片 0:15|誰拍的：阿Ken・影片 /)
  })

  it('再記一次：正文記的照片是同一個 id（發出去的貼文、傳到群裡的接得上）', async () => {
    const { s, next } = stage()
    const told = { commands: [{ type: 'record_photo', params: { text: '她在吧台邊笑', by: '阿Ken' } }] }
    next.extraction = structuredClone(told)
    await runTurn(s, '喝酒')
    const id = photos(s)[0].id
    next.extraction = structuredClone(told)
    await reextractTurn(s)
    expect(photos(s).map((p) => p.id)).toEqual([id])
  })
})
