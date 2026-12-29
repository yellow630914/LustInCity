// 冒煙測試（dev/test-harness.md「冒煙」）：假的 AI 服務，跑主幹流程。
// 世界觀定義 → 開局 → 幾輪輸入（含移動）→ 存檔（JSON）→ 讀檔 → 再一輪 → 事件日誌重播一致
// → 玩家確認（話有歧義時才問；存讀檔後還在、確認後執行）→ 重生成正文與重新判定（判定不變、版本可切換）
// → 行事曆（萃取記下約定、到時提醒）與亂數（存檔種子 + 事件序號；重生成不重擲、重新判定重擲）
// → 萃取照正文記錄地點與時間（新地點照正文新建、時間不設上限）、正文替主角做的重大決定不記錄、玩家的話直接執行
// → L3 實體（ADR 0009、0011）：新人物、換稱呼（別名）、只寫稱呼也認得；新地點的別名；玩家要去世界裡沒有的地方
// → 事件訂閱與後續指令（ADR 0012）、地點動作的按鈕（ADR 0013）、場景模式（ADR 0014）
// → 新人物缺年齡照 18 歲建立（可撤銷）、同名另建檔並提示（不能撤銷）（ADR 0015）
// → 整理記憶：章節摘要（M2-chapter，ADR 0010、0023）；M2 記憶：知識關鍵字、人物筆記整理、回想線索（ADR 0010、0022、0024）。
// → M3 掛點（ADR 0030）：模組的世界資料沒有問題（checkData）；面板的按鈕在場景模式中灰掉、排進下一輪（runStaged）。
// → 裝置（ADR 0052）與旁人的聲音、App 動作（ADR 0052）：在一輪之外寫一頁、按讚、收起時排一件事進下一輪。
// → 有自己的畫面與側欄的場景（ADR 0051）：從 App 開始、一段一段、結算。

import { describe, expect, it } from 'vitest'
import { AiRouter, defaultAiConfig } from '../../src/ai/router'
import { createFakeProvider, inSequence } from '../../src/ai/fake'
import { defaultPromptSet } from '../../src/prompts/defaults'
import { createSession, newGameFromWorld } from '../../src/pipeline/session'
import { answerCommand, runInstant, turnChanges, undoChange } from '../../src/pipeline/changes'
import { runCrowd } from '../../src/pipeline/crowd'
import { saveGame } from '../../src/pipeline/timeline'
import { reextractTurn, regenerateTurn, rejudgeTurn, runTurn, switchVersion, turnVersions } from '../../src/pipeline/turn'
import { rngUnit } from '../../src/core/rng'
import { CALENDAR_ID, MEMORY_ID, type CalendarState, type MemoryState } from '../../src/modules/core'
import { moduleCtx, personAliases, sceneOf } from '../../src/pipeline/session'
import type { LocationDef } from '../../src/world/types'
import { loadWorld } from '../../src/world/load'
import { WORLDS } from '../../src/worlds'
import { COMMON_MODULES } from '../../src/modules/common'
import { ALL_FIXTURE_MODULES, BOARD_FIXTURE_ID, ENERGY_FIXTURE_ID, FIXTURE_MODULES, MAILBOX_FIXTURE_ID, MAILBOX_OFFICE, SCHEDULE_FIXTURE_ID, type EnergyFixtureState } from '../../src/testing/fixtures'
import { availableActions, runAction } from '../../src/pipeline/actions'
import { appView, deviceTab, deviceViews, leaveDevice, sceneView } from '../../src/pipeline/device'
import type { AppBlock } from '../../src/kernel/device'
import { availablePanels, runStaged } from '../../src/pipeline/panels'
import type { GameState } from '../../src/core/state'

const core = (st: GameState) => ({ turn: st.turn, time: st.time, locationId: st.locationId, facts: st.facts, npcs: st.npcs, records: st.records, narrative: st.narrative, pending: st.pending, scene: st.scene, seed: st.seed, modules: st.modules })
const pad = (n: number) => String(n).padStart(2, '0')
const roundTrip = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T
/** 所有可能載入的模組（題材模組全部＋各世界觀的模組）：Kernel.dataProblems 的目錄 */
const MODULE_CATALOG = [...Object.values(COMMON_MODULES), ...Object.values(WORLDS).flatMap((w) => w.modules)]

describe('冒煙：每一套世界觀的主幹流程', () => {
  for (const def of Object.values(WORLDS)) {
    it(`${def.name}（${def.id}）`, async () => {
      // 1. 世界觀定義可以載入
      expect(loadWorld(def.packs).problems).toEqual([])
      const { world } = loadWorld([...def.packs, ...(def.extras ?? [])])
      const ai = () => {
        let n = 0
        const fake = createFakeProvider({
          intent: () => (++n === 2 ? JSON.stringify({ commands: [{ type: 'move', params: { to: Object.keys(world.locations).find((id) => id !== world.start?.locationId) } }] }) : '{"commands":[]}'),
          narration: '霓虹在雨裡暈開。'.repeat(10),
          extraction: '{"narrativeLine":"一輪過去","characters":[],"facts":["測試事實"]}',
        }, 'anthropic')
        return new AiRouter(defaultAiConfig(), [fake])
      }
      // 2. 開局；模組的世界資料沒有問題（ADR 0030）。給全部模組當目錄：世界包的 tabs.assign 打錯的分頁也抓得到（ADR 0035「選載的模組」）
      const s = createSession({ world, prompts: defaultPromptSet(), ai: ai(), modules: def.modules, state: newGameFromWorld(world) })
      expect(s.kernel.dataProblems(world, MODULE_CATALOG)).toEqual([])
      const base = structuredClone(s.state) // 開局狀態（含模組狀態），重播的起點
      const t0 = s.state.time
      // 3. 三輪（第二輪移動）
      for (const input of ['看看四周', '換個地方', '']) await runTurn(s, input)
      expect(s.state.turn).toBe(3)
      expect(s.state.narrative).toHaveLength(3)
      expect(s.state.records).toHaveLength(3)
      expect(s.state.locationId).not.toBe(world.start?.locationId)
      expect(s.state.time).toBeGreaterThan(t0)
      // 4. 存檔 → 讀檔 → 再一輪
      const saved = roundTrip(saveGame(s))
      const s2 = createSession({ world, prompts: defaultPromptSet(), ai: ai(), modules: def.modules, ...saved })
      await runTurn(s2, '繼續')
      expect(s2.state.turn).toBe(4)
      // 5. 事件日誌重播得到一樣的狀態（輪次、正文、紀要、人物、模組）
      expect(core(s2.kernel.replay(base, s2.state.events))).toEqual(core(s2.state))
    })

    it(`${def.name}（${def.id}）：玩家確認、撤銷、重生成正文與重新判定`, async () => {
      const { world } = loadWorld([...def.packs, ...(def.extras ?? [])])
      const fake = createFakeProvider({
        intent: inSequence('{"commands":[{"type":"test_sign_contract","params":{},"ask":true}]}', '{"commands":[]}'),
        narration: inSequence('第一版正文。'.repeat(10), '第二版正文。'.repeat(10), '第三版正文。'.repeat(10)),
        extraction: '{"narrativeLine":"一輪過去","characters":[],"facts":["測試事實"],"commands":[{"type":"modify_energy","params":{"delta":-10}}]}',
      }, 'anthropic')
      const modules = [...def.modules, ...FIXTURE_MODULES]
      const s = createSession({ world, prompts: defaultPromptSet(), ai: new AiRouter(defaultAiConfig(), [fake]), modules, state: newGameFromWorld(world) })
      const base = structuredClone(s.state)
      // 6. 玩家的話有歧義（意圖解析標 ask）：簽約存成請求，存讀檔後還在
      const r1 = await runTurn(s, '好吧……')
      expect(r1.pending).toHaveLength(1)
      const s2 = createSession({ world, prompts: defaultPromptSet(), ai: s.ai, modules, ...roundTrip(saveGame(s)) })
      expect(s2.state.pending).toEqual(s.state.pending)
      // 7. 確認後執行；本輪變化列出萃取的精力變化，可以撤銷
      const r2 = await runTurn(s2, '', { commands: [answerCommand(s2.state.pending[0]!.id, 'confirm')] })
      expect(r2.brief.facts).toContain('簽了約')
      expect(s2.state.pending).toEqual([])
      const drop = r2.changes.find((c) => c.text === '精力 -10')!
      expect(drop.undoable).toBe(true)
      expect(undoChange(s2, drop.eventId).ok).toBe(true)
      expect(turnChanges(s2).find((c) => c.eventId === drop.eventId)!.undone).toBe(true)
      // 8. 重生成正文：判定不變；重新判定：新的版本；版本可以切換
      const resolved = s2.state.events.filter((e) => e.turn === 2 && e.seq <= s2.state.events.find((x) => x.type === 'turn_resolved' && x.turn === 2)!.seq).map((e) => e.id)
      const r3 = await regenerateTurn(s2)
      expect(s2.state.events.filter((e) => e.turn === 2).slice(0, resolved.length).map((e) => e.id)).toEqual(resolved)
      expect(r3.brief).toEqual(r2.brief)
      await rejudgeTurn(s2)
      expect(turnVersions(s2).map((v) => v.kind)).toEqual(['original', 'regenerate', 'rejudge'])
      switchVersion(s2, turnVersions(s2)[0]!.versionId)
      expect(s2.state.narrative.at(-1)!.body).toContain('第二版正文')
      // 再記一次：只多叫一次萃取，正文與版本不變（ADR 0060）
      const told = [structuredClone(s2.state.narrative), turnVersions(s2).map((v) => v.versionId), fake.calls.length]
      await reextractTurn(s2)
      expect([s2.state.narrative, turnVersions(s2).map((v) => v.versionId), fake.calls.length - 1]).toEqual(told)
      // 9. 目前分支的事件日誌重播一致
      expect(core(s2.kernel.replay(base, s2.state.events))).toEqual(core(s2.state))
    })

    it(`${def.name}（${def.id}）：行事曆與亂數`, async () => {
      const { world } = loadWorld([...def.packs, ...(def.extras ?? [])])
      const start = newGameFromWorld(world)
      // 兩小時後的約定（不管開局是幾點、跨不跨日）
      const when = start.time + 5 + 120
      const entry = { type: 'add_calendar_entry', params: { title: '和朋友見面', day: Math.floor(when / 1440) + 1, time: `${pad(Math.floor((when % 1440) / 60))}:${pad(when % 60)}` } }
      const fake = createFakeProvider({
        intent: inSequence('{"commands":[]}', '{"commands":[{"type":"wait","params":{"minutes":100}}]}', '{"commands":[{"type":"try_luck","params":{}}]}'),
        narration: inSequence('第一版正文。'.repeat(10), '第二版正文。'.repeat(10), '第三版正文。'.repeat(10), '第四版正文。'.repeat(10)),
        extraction: inSequence(JSON.stringify({ narrativeLine: '約好了', characters: [], facts: [], commands: [entry] }), '{}'),
      }, 'anthropic')
      const s = createSession({ world, prompts: defaultPromptSet(), ai: new AiRouter(defaultAiConfig(), [fake]), modules: [...def.modules, ...FIXTURE_MODULES], state: start })
      const base = structuredClone(s.state)
      const entries = () => (s.state.modules[CALENDAR_ID] as CalendarState).entries
      // 10. 萃取記下約定（L2）；時間推進到提醒時間：提醒一次、進判定摘要的劇情鉤子
      const r1 = await runTurn(s, '約朋友')
      expect(entries()).toHaveLength(1)
      expect(r1.changes.some((c) => c.text.includes('和朋友見面') && c.undoable)).toBe(true)
      const r2 = await runTurn(s, '等一下')
      expect(r2.changes.some((c) => c.text.startsWith('提醒：和朋友見面'))).toBe(true)
      expect(r2.brief.hooks?.[0]).toContain('和朋友見面')
      expect(r2.prompts.narration.user).toContain('和朋友見面')
      // 11. 亂數（L1 try_luck）：點數 = f(存檔種子, 事件序號)；重生成不重擲、重新判定在新的序號上重擲
      await runTurn(s, '碰碰運氣')
      const roll = () => s.state.events.filter((e) => e.type === 'luck_rolled').at(-1)!
      const first = roll()
      expect(first.payload.roll).toBe(1 + Math.floor(rngUnit(s.state.seed, first.seq, 0) * 100))
      await regenerateTurn(s)
      expect(roll()).toBe(first)
      await rejudgeTurn(s)
      expect(roll().seq).toBeGreaterThan(first.seq)
      expect(roll().payload.roll).toBe(1 + Math.floor(rngUnit(s.state.seed, roll().seq, 0) * 100))
      // 12. 存讀檔後重播一致（種子、行事曆、擲骰的結果）
      const s2 = createSession({ world, prompts: defaultPromptSet(), ai: s.ai, modules: [...def.modules, ...FIXTURE_MODULES], ...roundTrip(saveGame(s)) })
      expect(s2.state.seed).toBe(s.state.seed)
      expect(core(s2.kernel.replay(base, s2.state.events))).toEqual(core(s2.state))
    })

    it(`${def.name}（${def.id}）：萃取照正文記錄地點與時間、正文替主角做的決定照記並通知`, async () => {
      const { world } = loadWorld([...def.packs, ...(def.extras ?? [])])
      const fake = createFakeProvider({
        intent: inSequence('{"commands":[]}', '{"commands":[{"type":"test_sign_contract","params":{}}]}'),
        narration: '雨一直下，你沿著河走了很久。'.repeat(6),
        extraction: inSequence(
          JSON.stringify({ narrativeLine: '走到河邊', scene: { location: '河邊的舊倉庫', description: '鐵門半掩的倉庫', minutes: 1000 }, commands: [{ type: 'test_sign_contract', params: {} }] }),
          '{"narrativeLine":"簽了","commands":[{"type":"test_sign_contract","params":{}}]}',
        ),
      }, 'anthropic')
      const modules = [...def.modules, ...FIXTURE_MODULES]
      const s = createSession({ world, prompts: defaultPromptSet(), ai: new AiRouter(defaultAiConfig(), [fake]), modules, state: newGameFromWorld(world) })
      const base = structuredClone(s.state)
      // 13. 萃取照正文：新地點照正文新建並到達；時間照正文推進（不設上限）；正文替主角做的重大決定照記、通知玩家（ADR 0068）
      const r1 = await runTurn(s, '出去走走')
      expect(r1.changes.map((c) => c.text)).toEqual(expect.arrayContaining(['新地點：河邊的舊倉庫', '來到河邊的舊倉庫', '簽下測試合約']))
      expect(r1.changes.flatMap((c) => c.notice ?? [])).toEqual(['簽下測試合約'])
      expect(r1.record.text).toContain('河邊的舊倉庫')
      expect(s.state.time).toBe(r1.brief.time + 1000)
      expect(s.state.pending).toEqual([])
      // 14. 存讀檔後地點與簽的約還在；玩家又說要簽：判定擋下（已經簽過了），正文又寫一次也不多記
      const s2 = createSession({ world, prompts: defaultPromptSet(), ai: s.ai, modules, ...roundTrip(saveGame(s)) })
      const r2 = await runTurn(s2, '我簽')
      expect(r2.brief.location).toBe('河邊的舊倉庫')
      expect(r2.brief.rejected).toEqual(['簽約：已經簽過了'])
      expect(s2.state.events.filter((e) => e.type === 'test_contract_signed')).toHaveLength(1)
      expect(r2.pending).toEqual([])
      expect(core(s2.kernel.replay(base, s2.state.events))).toEqual(core(s2.state))
    })

    it(`${def.name}（${def.id}）：新人物與別名、新地點與別名、玩家要去世界裡沒有的地方`, async () => {
      const { world } = loadWorld([...def.packs, ...(def.extras ?? [])])
      let su = ''
      let step = 0
      const extraction = [
        () => JSON.stringify({ narrativeLine: '遇見蘇曼', scene: { location: '河邊的舊倉庫', aliases: ['舊倉庫'], description: '鐵門半掩的倉庫' }, characters: [{ new: true, name: '蘇曼', age: 31, description: '穿套裝的女人', role: 'present' }] }),
        () => JSON.stringify({ narrativeLine: '聊了幾句', characters: [{ id: su, role: 'present', aliases: ['曼姐'] }] }),
        () => JSON.stringify({ narrativeLine: '回到倉庫', scene: { location: '舊倉庫' }, characters: [{ name: '曼姐', role: 'present' }] }),
      ]
      const fake = createFakeProvider({
        intent: inSequence(
          '{"commands":[]}',
          JSON.stringify({ commands: [{ type: 'create_location', params: { name: '街角的便利店', description: '二十四小時營業', minutes: 6 } }, { type: 'move', params: { to: '街角的便利店' } }] }),
          '{"commands":[]}',
        ),
        narration: '蘇曼在倉庫門口等你。'.repeat(6),
        extraction: () => extraction[Math.min(step++, extraction.length - 1)]!(),
      }, 'anthropic')
      const s = createSession({ world, prompts: defaultPromptSet(), ai: new AiRouter(defaultAiConfig(), [fake]), modules: def.modules, state: newGameFromWorld(world) })
      const base = structuredClone(s.state)
      const place = (ref: string) => moduleCtx(s2).query<LocationDef>('core.space.find', ref)
      // 15. 新人物照正文建檔；新地點帶別名
      const r1 = await runTurn(s, '出去走走')
      su = Object.values(s.state.npcs).find((n) => n.name === '蘇曼')!.id
      expect(r1.record.characters).toEqual([{ id: su, name: '蘇曼', role: 'present' }])
      // 16. 玩家要去世界裡沒有的地方：意圖解析照玩家的描述建立再前往；萃取寫 id 與新的稱呼 → 別名
      const r2 = await runTurn(s, '去街角的便利店')
      expect(r2.brief.facts).toContain('新地點：街角的便利店')
      expect(r2.brief.location).toBe('街角的便利店')
      expect(r2.changes.map((c) => c.text)).toContain('蘇曼又叫「曼姐」')
      // 17. 存讀檔後：只寫稱呼也認得同一個人；用別名回到同一個地點
      const s2 = createSession({ world, prompts: defaultPromptSet(), ai: s.ai, modules: def.modules, ...roundTrip(saveGame(s)) })
      const r3 = await runTurn(s2, '回倉庫')
      expect(r3.record.characters).toEqual([{ id: su, name: '蘇曼', role: 'present' }])
      expect(Object.values(s2.state.npcs).filter((n) => n.name === '蘇曼')).toHaveLength(1)
      expect(personAliases(s2, su)).toEqual(['曼姐'])
      expect(s2.state.locationId).toBe(place('河邊的舊倉庫')!.id)
      expect(place('舊倉庫')!.aliases).toEqual(['舊倉庫'])
      expect(place('街角的便利店')).toBeDefined()
      expect(core(s2.kernel.replay(base, s2.state.events))).toEqual(core(s2.state))
    })

    it(`${def.name}（${def.id}）：事件訂閱、地點動作的按鈕、場景模式、面板、裝置、旁人的聲音`, async () => {
      const { world } = loadWorld([...def.packs, ...(def.extras ?? [])])
      const fake = createFakeProvider({
        intent: '{"commands":[]}',
        narration: '你推開門，屋裡的燈有點暗。'.repeat(6),
        extraction: inSequence(JSON.stringify({ narrativeLine: '遇見蘇曼', characters: [{ new: true, name: '蘇曼', age: 31, description: '穿套裝的女人', role: 'present' }] }), '{}'),
        crowd: '{"who":"路人","text":"有人撿到貓嗎"}\n{"who":"阿姨","text":"在三樓"}',
      }, 'anthropic')
      const modules = [...def.modules, ...ALL_FIXTURE_MODULES]
      const s = createSession({ world, prompts: defaultPromptSet(), ai: new AiRouter(defaultAiConfig(), [fake]), modules, state: newGameFromWorld(world) })
      const base = structuredClone(s.state)
      const energy = () => (s.state.modules[ENERGY_FIXTURE_ID] as EnergyFixtureState).energy
      const intents = () => fake.calls.filter((c) => c.task === 'intent').length
      // 18. 事件訂閱：簽約 → 排班模組（不 import 合約的模組）用後續指令排進行事曆
      const r1 = await runTurn(s, '', { commands: [{ type: 'test_sign_contract' }] })
      expect(r1.changes.map((c) => c.text)).toEqual(expect.arrayContaining(['簽下測試合約', '排班：第一次上工']))
      expect((s.state.modules[CALENDAR_ID] as CalendarState).entries).toEqual([expect.objectContaining({ title: '第一次上工', owner: SCHEDULE_FIXTURE_ID })])
      // 19. 地點動作的按鈕：送 L1 指令、不經意圖解析，照樣扣精力
      const [e0, n0] = [energy(), intents()]
      await runAction(s, 'test.work')
      expect(energy()).toBeLessThan(e0)
      expect(intents()).toBe(n0)
      // 20. 場景模式：按「約會」進入；模式中只剩模式允許的按鈕；一輪由模式推進；按「結束約會」回到一般正文
      await runAction(s, 'test.start_date')
      expect(sceneOf(s)?.label).toBe('約會')
      expect(availableActions(s).map((a) => a.id)).toEqual(['test.hold_hands', 'end_scene'])
      // 面板（ADR 0030）：模式中不開放的指令，按鈕照樣列出但灰掉（理由和送出時被拒絕的相同）
      const spend = () => availablePanels(s).find((p) => p.id === 'test.panel.main')!.sections.flatMap((x) => x.rows.flatMap((r) => r.buttons ?? [])).find((b) => b.label === '花掉 1 枚')!
      expect(spend().disabled).toBe('約會中不能這樣做')
      const r2 = await runTurn(s, '聊聊天')
      expect(r2.brief.sceneMode).toBe('test_date')
      expect(r2.prompts.narration.user).toContain('約會的第 1 回合')
      await runAction(s, 'end_scene')
      expect(sceneOf(s)).toBeNull()
      // 21. 面板的按鈕排進下一輪（ADR 0030）：沒有打字時不做意圖解析，按鈕的標籤當這一輪的行動
      expect(spend().disabled).toBeUndefined()
      const n1 = intents()
      const r3 = await runStaged(s, '', [{ label: spend().label, command: spend().command }])
      expect(intents()).toBe(n1)
      expect(r3.brief.facts).toContain('花掉 1 枚硬幣')
      // 裝置（ADR 0052）：桌面上的每一個 App 都打得開；在 App 裡送出一句話＝立刻跑一輪，對方的話是那一輪的正文
      for (const d of deviceViews(s)) for (const a of d.apps) expect('tab' in a.open ? deviceTab(s, a.open.tab) : appView(s, a.open.panel, a.open.key === undefined ? {} : { key: a.open.key }), a.id).not.toBeNull()
      const letter = () => appView(s, `${MAILBOX_FIXTURE_ID}.letters`, { page: 'letter', id: MAILBOX_OFFICE })!.blocks[0] as Extract<AppBlock, { kind: 'chat' }>
      const { send } = letter()
      const r4 = await runStaged(s, '', [{ label: send!.label, command: { type: send!.command!, params: { ...send!.params, [send!.param]: '請問還收委託嗎' } } }])
      expect(r4.brief.facts).toContain('寄信給委託所')
      expect(letter().rounds).toMatchObject([{ turn: s.state.turn, me: '請問還收委託嗎', lines: [{ who: 'them' }] }])
      // 旁人的聲音與 App 動作（ADR 0052）：在一輪之外請便宜的 AI 寫一頁、存回；按讚立刻生效；收起時排一件事進下一輪
      const wall = () => appView(s, `${BOARD_FIXTURE_ID}.wall`)!.blocks[0] as Extract<AppBlock, { kind: 'cards' }>
      const turn = s.state.turn
      const { crowd, params } = wall().more!
      expect(await runCrowd(s, crowd, params)).toMatchObject({ source: 'ai' })
      const like = wall().cards[0]!.buttons![0]!
      expect(runInstant(s, { type: like.command!, params: like.params })).toEqual({ ok: true })
      expect(wall().cards[0]!.liked).toBe(true)
      expect(s.state.turn).toBe(turn)
      const r5 = await runStaged(s, '', leaveDevice(s, 'mailbox'))
      expect(r5.brief.facts).toContain('看了 5 分鐘的布告欄')
      // 有自己的畫面與側欄的場景（ADR 0051）：從 App 的按鈕開始；側欄屬於那一輪的正文；離開的那一輪是結算
      const go = appView(s, `${BOARD_FIXTURE_ID}.wall`)!.bar!.find((b) => b.command === 'test_tale_start')!
      await runStaged(s, '', [{ label: go.label, command: { type: go.command!, params: {} } }])
      expect(s.state.narrative.at(-1)!.side).toMatchObject({ source: 'ai' })
      const { buttons, stats } = sceneView(s)!
      expect(stats.length).toBeGreaterThan(0)
      const r6 = await runStaged(s, '', [{ label: buttons![0]!.label, command: { type: buttons![0]!.command!, params: {} } }])
      expect(r6.brief.facts.join()).toContain('說完了')
      expect(sceneView(s)).toMatchObject({ over: true })
      // 22. 存讀檔後重播一致（訂閱不重跑、模式只經由事件改變）
      const s2 = createSession({ world, prompts: defaultPromptSet(), ai: s.ai, modules, ...roundTrip(saveGame(s)) })
      expect(core(s2.kernel.replay(base, s2.state.events))).toEqual(core(s2.state))
    })

    it(`${def.name}（${def.id}）：新人物缺年齡照 18 歲建立（可撤銷）、同名另建檔並提示（不能撤銷）、撤銷後重播一致`, async () => {
      const { world } = loadWorld([...def.packs, ...(def.extras ?? [])])
      const fake = createFakeProvider({
        intent: '{"commands":[]}',
        narration: '巷口有人影走過。'.repeat(6),
        extraction: inSequence(
          JSON.stringify({ narrativeLine: '遇見小雅', characters: [{ new: true, name: '小雅', age: 25, description: '咖啡店店員', role: 'present' }] }),
          JSON.stringify({ narrativeLine: '走進大樓', characters: [{ new: true, name: '保全', role: 'present' }, { new: true, name: '小雅', age: 40, description: '房東太太', role: 'mentioned' }] }),
        ),
      }, 'anthropic')
      const s = createSession({ world, prompts: defaultPromptSet(), ai: new AiRouter(defaultAiConfig(), [fake]), modules: def.modules, state: newGameFromWorld(world) })
      const base = structuredClone(s.state)
      const named = (st: GameState, n: string) => Object.values(st.npcs).filter((p) => p.name === n)
      // 同名：第一個小雅存在；第二輪同名另建一個，以 id 分開
      await runTurn(s, '買咖啡')
      expect(named(s.state, '小雅')).toHaveLength(1)
      const r2 = await runTurn(s, '走進大樓')
      expect(named(s.state, '小雅')).toHaveLength(2)
      const same = r2.changes.find((c) => c.text === '新人物「小雅」和既有人物同名')!
      expect(same.undoable).toBe(false)
      // 缺年齡：照 18 歲建立，變化面板有「新人物：保全（18 歲）」，可以撤銷
      expect(named(s.state, '保全')[0]!.age).toBe(18)
      const guard = r2.changes.find((c) => c.text === '新人物：保全（18 歲）')!
      expect(guard.undoable).toBe(true)
      expect(r2.changes.some((c) => c.text.includes('缺少年齡'))).toBe(false)
      expect(undoChange(s, guard.eventId).ok).toBe(true)
      expect(named(s.state, '保全')).toEqual([])
      expect(turnChanges(s).find((c) => c.eventId === guard.eventId)!.undone).toBe(true)
      // 存讀檔後重播一致（撤銷也是事件）
      const s2 = createSession({ world, prompts: defaultPromptSet(), ai: s.ai, modules: def.modules, ...roundTrip(saveGame(s)) })
      expect(named(s2.state, '小雅')).toHaveLength(2)
      expect(core(s2.kernel.replay(base, s2.state.events))).toEqual(core(s2.state))
    })

    it(`${def.name}（${def.id}）：整理記憶（章節摘要）、存讀檔、重播不呼叫 AI`, async () => {
      const { world } = loadWorld([...def.packs, ...(def.extras ?? [])])
      const fake = createFakeProvider({
        intent: '{"commands":[]}',
        narration: '窗外的車聲漸漸稀了。'.repeat(6),
        // 每輪約兩天：第 5 輪跨過一個遊戲週，第 6 輪的最後壓縮成一章（最新一輪不壓縮）
        extraction: '{"narrativeLine":"過了兩天","characters":[],"facts":[],"scene":{"minutes":2880}}',
        summarization: '{"text":"主角過了平靜的一週。","keyFacts":["這一週沒有出門"]}',
      }, 'anthropic')
      const s = createSession({ world, prompts: defaultPromptSet(), ai: new AiRouter(defaultAiConfig(), [fake]), modules: def.modules, state: newGameFromWorld(world) })
      const base = structuredClone(s.state)
      const chapters = (st: GameState) => (st.modules[MEMORY_ID] as MemoryState).chapters
      const stages: string[] = []
      for (let i = 0; i < 6; i++) await runTurn(s, '在家休息', { onStage: (x) => stages.push(x) })
      // 23. 第 6 輪最後整理記憶，記下第 1–5 輪的一章（AI 的輸出在事件 payload）
      expect(stages.at(-1)).toBe('memory')
      expect(chapters(s.state)).toMatchObject([{ id: 'ch1', fromTurn: 1, toTurn: 5, text: '主角過了平靜的一週。' }])
      // 24. 下一輪的正文記憶帶著這一章（最近的章節一律帶入）
      const r7 = await runTurn(s, '出門走走')
      expect(r7.prompts.narration.pack.memory[0]!.id).toBe('ch:ch1')
      // 25. 存讀檔後章節還在；重播一致、不呼叫 AI
      const s2 = createSession({ world, prompts: defaultPromptSet(), ai: s.ai, modules: def.modules, ...roundTrip(saveGame(s)) })
      expect(chapters(s2.state)).toEqual(chapters(s.state))
      const calls = fake.calls.length
      expect(core(s2.kernel.replay(base, s2.state.events))).toEqual(core(s2.state))
      expect(fake.calls.length).toBe(calls)
    })

    it(`${def.name}（${def.id}）：M2 記憶：世界知識關鍵字觸發、人物筆記超過 12 條整理、回想線索、重播一致`, async () => {
      const { world } = loadWorld([...def.packs, ...(def.extras ?? [])])
      const kn = world.lore.find((l) => l.enabled && !l.constant && l.content.trim() && l.keys.length > 0)
      const kid = kn?.keys[0] ?? ''
      let who = ''
      let t = 0 // 萃取送出的次數（即輪數）
      const fake = createFakeProvider({
        intent: (req) => (req.user.includes('還記得那件事') ? JSON.stringify({ commands: [], recall: ['那件事'] }) : '{"commands":[]}'),
        narration: '窗外的雨下個不停。'.repeat(8),
        extraction: () => {
          t++
          const first = t === 1
          return JSON.stringify({
            narrativeLine: `第${t}輪的小事`,
            characters: first ? [{ new: true, name: '林夏', age: 27, description: '隔壁的房客', role: 'present' }] : [{ id: who, role: 'present' }],
            ...(first ? {} : { npcNotes: [{ id: who, name: '林夏', note: `第${t}輪聊到她的工作`, importance: 2 }] }),
          })
        },
        summarization: '{"facts":[{"text":"林夏常聊工作","importance":3}]}',
      }, 'anthropic')
      const s = createSession({ world, prompts: defaultPromptSet(), ai: new AiRouter(defaultAiConfig(), [fake]), modules: def.modules, state: newGameFromWorld(world) })
      const base = structuredClone(s.state)
      // 26. 世界知識片段：用關鍵字觸發，只送相關的片段（M2-knowledge，ADR 0010）
      await runTurn(s, '第一輪')
      who = Object.values(s.state.npcs).find((n) => n.name === '林夏')!.id
      const rk = await runTurn(s, kid ? `我想聊聊${kid}` : '隨便聊')
      if (kn) expect(rk.prompts.narration.pack.memory.map((u) => u.id)).toContain(`kn:${kn.id}#0`)
      // 27. 人物筆記超過 12 條觸發整理（M2-entity，ADR 0024）：整理後的事實帶 supersededBy
      for (let i = 0; i < 13; i++) await runTurn(s, '聊工作')
      expect(s.state.events.some((e) => e.type === 'npc_facts_merged')).toBe(true)
      // 28. 回想線索（第 30 輪）：意圖解析給的線索進檢索的理由（M2-retrieval，ADR 0022）
      while (s.state.turn < 29) await runTurn(s, '過一天')
      const r30 = await runTurn(s, '還記得那件事嗎')
      expect(r30.brief.recall).toEqual(['那件事'])
      // 29. 存讀檔、重播一致（記憶整理與知識都不重呼叫 AI）
      const s2 = createSession({ world, prompts: defaultPromptSet(), ai: s.ai, modules: def.modules, ...roundTrip(saveGame(s)) })
      const calls = fake.calls.length
      expect(core(s2.kernel.replay(base, s2.state.events))).toEqual(core(s2.state))
      expect(fake.calls.length).toBe(calls)
    })
  }
})
