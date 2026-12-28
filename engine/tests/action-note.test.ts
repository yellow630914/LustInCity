// 按鈕帶上輸入框的字（ADR 0082）
import { describe, expect, it } from 'vitest'
import { runAction } from '../src/pipeline/actions'
import { regenerateTurn, rejudgeTurn, typedInput } from '../src/pipeline/turn'
import { energyFixture } from '../src/testing/fixtures'
import { eachBranchReplays, energy, saveAndLoad, testSession } from './helpers'

const BODY = '你換好衣服出門，到了該去的地方。'.repeat(4)
const HOW = '偷懶躲在倉庫滑手機'

describe('按鈕帶上輸入框的字', () => {
  it('接在按鈕的字後面給正文與萃取；不做意圖解析，事情只做一次；重生成、重新判定照樣帶；回到之前拿得回打的字', async () => {
    const { session: s, fake } = testSession({ narration: BODY, extraction: '{}' }, [energyFixture])
    const before = energy(s)
    await runAction(s, 'test.work', { note: `  ${HOW} ` })
    const cost = before - energy(s)
    expect(cost).toBeGreaterThan(0)
    expect(fake.calls.map((c) => c.task)).toEqual(['narration', 'extraction'])
    for (const c of fake.calls) expect(c.user).toContain(`上班：${HOW}`)
    expect(s.state.narrative.at(-1)!.playerInput).toBe(`上班：${HOW}`)
    expect(typedInput(s)).toBe(HOW)
    await regenerateTurn(s)
    await rejudgeTurn(s)
    expect(fake.calls.some((c) => c.task === 'intent')).toBe(false)
    expect(s.state.narrative.at(-1)!.playerInput).toBe(`上班：${HOW}`)
    expect(typedInput(s)).toBe(HOW)
    expect(before - energy(s)).toBe(cost)
    expect(typedInput(saveAndLoad(s))).toBe(HOW)
    eachBranchReplays(s)
  })

  it('安靜的按鈕有打字就寫正文，沒打字照舊', async () => {
    const quiet = { ...energyFixture, actions: energyFixture.actions!.map((a) => ({ ...a, quiet: true })) }
    const { session: s, fake } = testSession({ narration: BODY, extraction: '{}' }, [quiet])
    await runAction(s, 'test.work')
    expect(fake.calls).toHaveLength(0)
    expect(typedInput(s)).toBe('')
    await runAction(s, 'test.work', { note: HOW })
    expect(fake.calls.map((c) => c.task)).toEqual(['narration', 'extraction'])
    await rejudgeTurn(s)
    expect(s.state.narrative.at(-1)!.body).toBe(BODY)
  })
})
