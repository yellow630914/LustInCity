// 給玩家看的和寫給 AI 的分兩欄（INV-135、ADR 0071）；對玩家沒有差別的拒絕不列在本輪變化，只給檢視。
// 「寫給 AI 的話不出現在玩家看得到的地方」每個用 testSession 開的局都會自動檢查（helpers.ts 的 afterEach），這裡只驗檢查本身抓得到。

import { describe, expect, it } from 'vitest'
import type { ChatRequest } from '../src/ai/types'
import type { StoryHook } from '../src/core/types'
import { moot } from '../src/kernel'
import type { GameModule, Resolution } from '../src/kernel/types'
import { auditTurn } from '../src/pipeline/audit'
import { recordAgain, turnChanges, unlistedChanges } from '../src/pipeline/changes'
import { runRoutine } from '../src/pipeline/routine'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { lustincity } from '../src/worlds/lustincity'
import { aiOnlyShown, dataPath, readJson, saveAndLoad, testSession, unwatched } from './helpers'

const any = (x: unknown) => x as any
const mod = (m: object): GameModule => any({ name: '測試', tier: 'common', ...m })
const promptOf = (r: ChatRequest | undefined) => `${r?.system}\n${r?.user}`
const EMPTY = JSON.stringify({ narrativeLine: '過了一會兒' })

describe('鉤子要寫兩句（型別）', () => {
  it('只寫一句、或整個寫成字串都編譯不過（tsc 檢查這個檔）', () => {
    const out: Pick<Resolution, 'hooks'> = { hooks: [] }
    // @ts-expect-error 不能只給一個字串
    out.hooks.push('正文寫對方怎麼拒絕')
    // @ts-expect-error 少了給玩家看的
    out.hooks.push({ ai: '正文寫對方怎麼拒絕' })
    // @ts-expect-error 少了寫給 AI 的
    out.hooks.push({ player: '對方不肯' })
    const whole: StoryHook = { ai: '正文寫對方怎麼拒絕', player: '對方不肯' }
    out.hooks.push(whole)
    expect(out.hooks).toHaveLength(4)
  })
})

describe('世界資料：有寫給正文的方向，就要有給玩家看的一句', () => {
  it('每一筆 hook 旁邊都有 text，而且不是同一句', () => {
    const bad: string[] = []
    let n = 0
    const walk = (x: any, path: string) => {
      if (!x || typeof x !== 'object') return
      const said = (v: unknown) => typeof v === 'string' && v.trim() !== ''
      if (!Array.isArray(x)) {
        const hooks: unknown[] = [...(x.hook !== undefined ? [x.hook] : []), ...(x.hooks && !Array.isArray(x.hooks) && typeof x.hooks === 'object' ? Object.values(x.hooks) : [])]
        n += hooks.length
        if (hooks.length && (!said(x.text) || hooks.includes(x.text))) bad.push(path)
      }
      for (const [k, v] of Object.entries(x)) walk(v, `${path}.${k}`)
    }
    walk(readJson(dataPath('base.json')).modules, 'modules')
    expect(n).toBeGreaterThan(10)
    expect(bad).toEqual([])
  })
})

describe('自動檢查抓得到漏出去的', () => {
  const AI = '門鈴響了：這一段寫主角要不要去開門'
  const game = (facts: string[], summary?: string) =>
    testSession({ intent: '{"commands":[]}', narration: '門鈴響了。', extraction: EMPTY }, [
      mod({
        id: 'x.bell',
        events: { rang: { reduce: () => {}, summary: () => summary ?? null } },
        ticks: [{ id: 'x.bell.ring', interval: 'on_time_advance', run: (ctx: any, _sp: unknown, out: Resolution) => {
          ctx.emit('rang')
          out.facts.push(...facts)
          out.hooks.push({ ai: AI, player: '門鈴響了' })
        } }],
      }),
    ]).session

  it('分得開：正文看到整句，玩家看到的只有短的那一句', async () => {
    const s = game(['門鈴響了'], '門鈴響了')
    const r = await runTurn(s, '看書')
    expect([r.brief.hooks, r.brief.happened]).toEqual([[AI], ['門鈴響了']])
    expect(aiOnlyShown(s)).toEqual([])
  })

  it('把寫給 AI 的推進事實、或寫成事件摘要：抓得到', async () => {
    for (const s of [game([AI]), game([`剛剛${AI}`]), game([], AI)]) {
      await runTurn(unwatched(s), '看書')
      expect(aiOnlyShown(s)).toEqual([AI])
    }
  })
})

describe('真的世界包', () => {
  const WANTED: [string, object, string, string][] = [
    ['應徵名單上沒有的店', { type: 'apply_job', params: { org: '巷口那家咖啡店' } }, '去巷口那家咖啡店應徵', '去巷口那家咖啡店應徵；對方怎麼回答、職稱、薪水、上班的日子由正文寫清楚'],
    ['問名單上沒有的房子', { type: 'ask_lease', params: { place: '走廊盡頭那間' } }, '問了走廊盡頭那間的租約', '問了走廊盡頭那間的租約；對方願不願意租、月租多少、押金多少、先付幾個月，由正文寫清楚'],
  ]
  for (const [name, command, player, ai] of WANTED)
    it(`${name}：正文與萃取看到整句，紀要、本輪變化與下一輪都沒有那半句`, async () => {
      const cmds: object[] = [command]
      const { session: s, fake } = testSession({ intent: () => JSON.stringify({ commands: cmds.splice(0) }), narration: '對方想了想。', extraction: EMPTY }, lustincity.modules as GameModule[])
      const r = await runTurn(s, '去問問')
      expect(r.rejected).toEqual([])
      for (const task of ['narration', 'extraction']) expect(promptOf(fake.calls.find((c) => c.task === task)), task).toContain(`- ${ai}`)
      expect(r.record.facts).toContain(player)
      expect(r.record.text).toContain(player)
      const half = ai.slice(player.length + 1)
      expect([r.record.text, ...r.record.facts, ...r.changes.map((c) => c.text)].filter((t) => t.includes(half))).toEqual([])
      // 之後的正文看得到這件事（紀要），不會再叫它寫一次對方怎麼回答
      const n = fake.calls.length
      await runTurn(s, '等一等')
      expect(promptOf(fake.calls.slice(n).find((c) => c.task === 'narration'))).not.toContain(half)
    })

  it('照常過停下來：理由是事件的那一句，不是寫給 AI 的說明', async () => {
    const TEXT = '工作中發生了不愉快的事'
    const { session: s, fake } = testSession({ intent: '{"commands":[]}', narration: '有人把手搭上她的椅背。', extraction: EMPTY }, lustincity.modules as GameModule[], {
      world: (w) => {
        const x = structuredClone(any(w))
        for (const e of x.modules.organization.events) e.chance = e.id === 'workplace_incident' ? 1 : 0
        for (const e of x.modules.courses.interruptions) e.chance = 0
        for (const t of x.modules.encounters.tables) t.chance = 0
        return x
      },
    })
    const q = (name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
    const XQ = 'org_xingqiao'
    const o = q('organization.get', XQ)
    const p = o.positions.find((y: any) => y.id === 'assistant')
    const params = { template: p.contract, party: XQ, partyName: o.name, position: 'assistant', positionTitle: p.title, terms: q('organization.terms', XQ) }
    s.kernel.resolve(moduleCtx(s), [any({ id: 'sys.offer', type: 'offer_contract', params, source: 'system', tier: 2 })])
    await runTurn(s, '', { commands: [{ type: 'sign_contract', params: { offer: q('contract.offers').find((y: any) => y.party === XQ).id } }] })
    const r = await runRoutine(s, { days: 3 })
    expect(r.stopped).toBe(TEXT)
    const hook = readJson(dataPath('base.json')).modules.organization.events.find((e: any) => e.id === 'workplace_incident').hook
    expect(promptOf(fake.calls.filter((c) => c.task === 'narration').at(-1))).toContain(hook)
    expect(r.last!.brief.happened).toHaveLength(r.last!.brief.hooks!.length)
  })
})

describe('舊存檔', () => {
  it('上一輪帶過來的鉤子是一個字串：正文照樣看得到，停下的理由退回「有事發生」', async () => {
    const { session, fake } = testSession({ intent: '{"commands":[]}', narration: '電話響了。', extraction: EMPTY }, lustincity.modules as GameModule[])
    await runTurn(session, '看書')
    const OLD = '房租逾期了：房東可能會找上門'
    const s = saveAndLoad(session, (d) => {
      const e = d.state.events.filter((x) => x.type === 'record_written').at(-1)!
      e.payload.carry = { facts: [], hooks: [OLD] }
    })
    const r = await runRoutine(s, { days: 1 })
    expect(promptOf(fake.calls.filter((c) => c.task === 'narration').at(-1))).toContain(`- ${OLD}`)
    expect(r.last!.brief).toMatchObject({ hooks: [OLD], happened: [''] })
    expect(r.stopped).toBe('有事發生')
  })
})

describe('對玩家沒有差別的拒絕（moot）', () => {
  const lamp = mod({
    id: 'x.lamp',
    commands: [
      { type: 'light', tier: 1, label: '開燈', description: '開燈', sources: ['intent', 'extraction'], params: {}, validate: () => moot('燈已經亮著'), resolve: () => {} },
      { type: 'pay', tier: 1, label: '付錢', description: '付錢', sources: ['extraction'], params: {}, validate: (_c: any, c: any) => (c.again ? { ok: true } : { ok: false, severity: 'reject', reason: '看起來記過了', data: { moot: true, same: true } }), resolve: () => {} },
      { type: 'open', tier: 1, label: '開門', description: '開門', sources: ['intent'], params: {}, validate: () => ({ ok: false, severity: 'reject', reason: '門鎖著' }), resolve: () => {} },
    ],
  })
  async function game() {
    const g = testSession(
      {
        intent: JSON.stringify({ commands: [{ type: 'light', params: {} }, { type: 'open', params: {} }] }),
        narration: '燈亮著。',
        extraction: (r: ChatRequest) => (r.user.includes('可能漏掉的') ? '{"missed":[]}' : JSON.stringify({ narrativeLine: '燈亮著', commands: [{ type: 'light', params: {} }, { type: 'pay', params: {} }] })),
      },
      [lamp],
    )
    return { ...g, r: await runTurn(g.session, '開燈，開門') }
  }

  it('不列在本輪變化，在檢視看得到；沒做成的、可以補記的照列；事件日誌都有', async () => {
    const { session: s, r } = await game()
    expect(r.changes.filter((c) => c.kind === 'rejected').map((c) => [c.text, c.again])).toEqual([
      ['沒有發生：開門：門鎖著', undefined],
      ['付錢：看起來記過了', true],
    ])
    const hidden = ['沒有發生：開燈：燈已經亮著', '沒有記錄：開燈：燈已經亮著']
    expect(r.unlisted).toEqual(hidden)
    expect(unlistedChanges(s)).toEqual(hidden)
    expect(s.state.events.filter((e) => e.type === 'command_rejected')).toHaveLength(4)
    // 補記照舊
    const line = r.changes.find((c) => c.again)!
    expect(recordAgain(s, line.eventId).reason).not.toBe('這一行不能補記')
  })

  it('給 AI 的一個字都不少：判定摘要的「沒有發生的行動」、覆盤的「看過、沒有記的」照樣有', async () => {
    const { session: s, fake, r } = await game()
    expect(r.brief.rejected).toEqual(['開燈：燈已經亮著', '開門：門鎖著'])
    expect(promptOf(fake.calls.find((c) => c.task === 'narration'))).toContain('- 開燈：燈已經亮著')
    s.ai.config.extractionAudit = true
    await auditTurn(s)
    const asked = promptOf(fake.calls.filter((c) => c.user.includes('可能漏掉的')).at(-1))
    expect(asked).toContain('- 沒有記錄：開燈：燈已經亮著')
    expect(turnChanges(s).some((c) => c.text.includes('燈已經亮著'))).toBe(false)
  })

  const said = async (command: object, first?: (s: Session) => void) => {
    const { session: s } = testSession({ intent: '{"commands":[]}', narration: '她點點頭。', extraction: JSON.stringify({ narrativeLine: '她點點頭', commands: [command] }) }, lustincity.modules as GameModule[])
    first?.(s)
    const r = await runTurn(s, '聊天')
    return { listed: r.changes.filter((c) => c.kind === 'rejected').map((c) => c.text), unlisted: r.unlisted ?? [] }
  }
  it('真的模組：已經在聯絡人裡不列；名單上沒有的人照列', async () => {
    expect(await said({ type: 'add_contact', params: { person: 'roommate_zhou' } })).toEqual({ listed: [], unlisted: [expect.stringMatching(/^沒有記錄：加聯絡人：.+已經在聯絡人裡$/)] })
    expect(await said({ type: 'add_contact', params: { person: '沒見過的人' } })).toEqual({ listed: [expect.stringContaining('沒有記錄：加聯絡人：不認得')], unlisted: [] })
  })
})
