// 遊戲裡的拒答（使用者 2026-12-23，原話在 dev/status.md；ADR 0052）：
// - 不自動換模型；服務回傳的拒答當成錯誤，照原文給玩家看，這一輪不成立（寫了一半的也不留）；
// - 模型寫在文字裡的拒答就是正文，不偵測、不改寫、不加警告；
// - 萃取、整理記憶、旁人的聲音被拒：同一個原則，不影響正文。

import { afterEach, describe, expect, it, vi } from 'vitest'
import { AiHttpError, AiRefusal, errorBrief } from '../src/ai/errors'
import { AiRouter, createProvider, defaultAiConfig } from '../src/ai/router'
import type { ChatRequest, Provider } from '../src/ai/types'
import { runCrowd } from '../src/pipeline/crowd'
import { runTurn } from '../src/pipeline/turn'
import { BOARD_FIXTURE_ID, boardFixture, mailboxFixture, panelFixture, type BoardFixtureState } from '../src/testing/fixtures'
import { coreOf, testSession } from './helpers'

const any = (x: unknown) => x as any
const REQ: ChatRequest = { task: 'narration', model: 'claude-opus-5-5', system: '規則', user: '走走', maxTokens: 100 }
const CATEGORY = 'general_harms'
const WHY = 'This request was declined.'

const sse = (lines: string[]) => new Response(lines.join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } })
/** Anthropic 的串流：寫了 text 之後以 stop 結束 */
function anthropicStream(text: string, stop: string, details: unknown = null) {
  const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
  return sse([
    ev('message_start', { message: { id: 'm1', type: 'message', role: 'assistant', model: REQ.model, content: [], stop_reason: null, stop_sequence: null, stop_details: null, usage: { input_tokens: 1, output_tokens: 1 } } }),
    ...(text ? [ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }), ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text } }), ev('content_block_stop', { index: 0 })] : []),
    ev('message_delta', { delta: { stop_reason: stop, stop_sequence: null, stop_details: details }, usage: { output_tokens: 5 } }),
    ev('message_stop', {}),
  ])
}
const openaiStream = (...choices: object[]) => sse([...choices.map((c) => `data: ${JSON.stringify({ model: 'x', choices: [c] })}\n\n`), 'data: [DONE]\n\n'])

/** 換掉網路；回傳送出的請求 */
function network(reply: () => Response) {
  const sent: { url: string; headers: Headers; body: any }[] = []
  vi.stubGlobal('fetch', async (url: any, init: any) => {
    sent.push({ url: String(url?.url ?? url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) })
    return reply()
  })
  return sent
}
afterEach(() => vi.unstubAllGlobals())

const refused = async (p: Promise<unknown>): Promise<Error> => {
  const e = await p.then(() => null, (x) => x)
  expect(e).toBeInstanceOf(AiRefusal)
  return e
}

describe('服務', () => {
  it('Anthropic：不送備援模型（舊設定寫了 fallback 也不看）；refusal 當成錯誤，欄位照原文，寫了一半也一樣', async () => {
    const sent = network(() => anthropicStream('她推開門，', 'refusal', { type: 'refusal', category: CATEGORY, explanation: WHY }))
    const provider = createProvider(any({ id: 'anthropic', name: 'A', kind: 'anthropic', apiKey: 'k', fallback: true }))
    const got: string[] = []
    const e = await refused(provider.chat({ ...REQ, onText: (t) => got.push(t) }))
    expect(e.message).toBe(`stop_reason: refusal · category: ${CATEGORY} · explanation: ${WHY}`)
    expect(got.join('')).toBe('她推開門，')
    expect(sent).toHaveLength(1)
    expect(sent[0]!.body).not.toHaveProperty('fallbacks')
    expect(sent[0]!.headers.get('anthropic-beta')).toBeNull()
    expect(defaultAiConfig().sources[0]).not.toHaveProperty('fallback')
  })

  it('Anthropic：沒有分類與說明時只有代碼；正常結束不是錯誤', async () => {
    network(() => anthropicStream('', 'refusal'))
    const provider = createProvider({ id: 'anthropic', name: 'A', kind: 'anthropic', apiKey: 'k' })
    expect((await refused(provider.chat(REQ))).message).toBe('stop_reason: refusal')
    vi.unstubAllGlobals()
    network(() => anthropicStream('她推開門。', 'end_turn'))
    expect(await createProvider({ id: 'anthropic', name: 'A', kind: 'anthropic', apiKey: 'k' }).chat(REQ)).toMatchObject({ text: '她推開門。', stopReason: 'end_turn' })
  })

  it('OpenAI 相容：content_filter、放在 refusal 欄位的話，都是錯誤', async () => {
    const provider = () => createProvider({ id: 'o', name: 'O', kind: 'openai-compatible', baseUrl: 'https://example.test/v1' })
    network(() => openaiStream({ delta: { content: '她推開門，' } }, { delta: {}, finish_reason: 'content_filter' }))
    expect((await refused(provider().chat(REQ))).message).toBe('finish_reason: content_filter')
    network(() => openaiStream({ delta: { refusal: "I'm sorry, " } }, { delta: { refusal: 'no.' }, finish_reason: 'stop' }))
    expect((await refused(provider().chat(REQ))).message).toBe("finish_reason: stop · refusal: I'm sorry, no.")
  })

  it('用 HTTP 錯誤回傳的拒答：警告照原文；其他 HTTP 錯誤照舊是簡短中文', () => {
    const raw = 'O: HTTP 400 {"error":{"code":"content_filter","message":"The response was filtered."}}'
    expect(errorBrief(new AiHttpError(raw, 400))).toBe(raw)
    expect(errorBrief(Object.assign(new Error('400 blocked'), { status: 400, code: 'content_policy_violation' }))).toBe('400 blocked')
    expect(errorBrief(new AiHttpError('O: HTTP 400 bad parameter', 400))).toBe('AI 服務拒絕了這個請求')
  })
})

describe('一輪', () => {
  const NAR = '她推開門，走進去。'
  /** 每個任務回什麼：字串，或拒答 */
  function game(replies: Partial<Record<string, string | { refuse: string; after?: string }>>) {
    const { session: s } = testSession({}, [panelFixture, mailboxFixture, boardFixture])
    const provider: Provider = {
      id: 'anthropic',
      async chat(req) {
        const r = replies[req.task] ?? (req.task === 'narration' ? NAR : '{}')
        const text = typeof r === 'string' ? r : (r.after ?? '')
        req.onText?.(text)
        if (typeof r !== 'string') throw new AiRefusal({ stop_reason: 'refusal', category: CATEGORY, explanation: r.refuse })
        return { text, stopReason: 'end_turn', model: req.model, usage: {} }
      },
    }
    s.ai = new AiRouter(defaultAiConfig(), [provider])
    return s
  }
  const RAW = `stop_reason: refusal · category: ${CATEGORY} · explanation: ${WHY}`

  it('正文被服務拒絕（寫了一半）：丟出原文，這一輪不成立，什麼都沒留下', async () => {
    const s = game({ narration: { refuse: WHY, after: '她推開門，' } })
    const before = structuredClone(s.state)
    const got: string[] = []
    await expect(runTurn(s, '走走', { onText: (t) => got.push(t) })).rejects.toThrow(RAW)
    expect(got.join('')).toBe('她推開門，')
    expect(coreOf(s.state)).toEqual(coreOf(before))
    expect(s.state.events).toHaveLength(before.events.length)
    // 再送一次照常
    s.ai = game({}).ai
    expect((await runTurn(s, '走走')).body).toBe(NAR)
  })

  it('模型寫在文字裡的拒答就是正文：照原文進日誌，沒有警告', async () => {
    const words = '抱歉，這一段我沒辦法寫。我們可以換個方向。'
    const s = game({ narration: words })
    const r = await runTurn(s, '走走')
    expect(r).toMatchObject({ turn: 1, body: words, warnings: [] })
    expect(s.state.narrative.at(-1)!.body).toBe(words)
  })

  it('萃取被拒：正文照留，警告是原文，沒有加工', async () => {
    const s = game({ extraction: { refuse: WHY } })
    const r = await runTurn(s, '走走')
    expect(r.body).toBe(NAR)
    expect(r.warnings).toEqual([`萃取失敗：${RAW}`])
  })
})

describe('旁人的聲音', () => {
  const TALK = `${BOARD_FIXTURE_ID}.talk`
  const PAGE = `${BOARD_FIXTURE_ID}.page`
  const line = (text: string) => JSON.stringify({ who: '路人', text })
  const setup = async (reply: (req: ChatRequest) => string) => {
    const { session: s } = testSession({ crowd: line('一') }, [panelFixture, mailboxFixture, boardFixture])
    await runCrowd(s, PAGE, { page: 1 })
    s.ai = new AiRouter(defaultAiConfig(), [{ id: 'anthropic', chat: async (req) => ({ text: reply(req), stopReason: 'end_turn', model: req.model, usage: {} }) }])
    return s
  }

  it('服務拒絕、文字拒絕：沒有假的補上去，什麼都不存，理由是原文；同樣的參數再叫一次就是再試', async () => {
    const s = await setup(() => {
      throw new AiRefusal({ stop_reason: 'refusal', category: CATEGORY })
    })
    const before = structuredClone(s.state)
    expect(await runCrowd(s, TALK, { id: '1-0' })).toMatchObject({ items: [], source: 'none', reason: `stop_reason: refusal · category: ${CATEGORY}` })
    const words = '我不能寫這種對話。\n如果你願意，我可以改寫成別的。'
    s.ai = (await setup(() => words)).ai
    expect(await runCrowd(s, TALK, { id: '1-0' })).toMatchObject({ items: [], source: 'none', reason: words })
    expect(s.state).toEqual(before)
    s.ai = (await setup(() => line('好耶'))).ai
    const again = await runCrowd(s, TALK, { id: '1-0' })
    expect(again).toMatchObject({ items: [{ text: '好耶' }], source: 'ai' })
    expect(again).not.toHaveProperty('reason')
  })

  it('寫了幾則之後才被拒：寫完整的幾則留著，理由照樣是原文', async () => {
    const { session: s } = testSession({}, [panelFixture, mailboxFixture, boardFixture])
    s.ai = new AiRouter(defaultAiConfig(), [
      {
        id: 'anthropic',
        chat: async (req) => {
          req.onText?.(`${line('一')}\n${line('二')}\n{"who":"路`)
          throw new AiRefusal({ finish_reason: 'content_filter' })
        },
      },
    ])
    const r = await runCrowd(s, PAGE, { page: 1 })
    expect(r).toMatchObject({ source: 'ai', reason: 'finish_reason: content_filter' })
    expect((s.state.modules[BOARD_FIXTURE_ID] as BoardFixtureState).pages['1']!.map((n) => n.text)).toEqual(['一', '二', '張貼滿七天的字條會收走。'])
  })
})
