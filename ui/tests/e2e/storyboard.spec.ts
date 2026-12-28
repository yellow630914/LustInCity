// 分鏡與成人路由（ADR 0081）：假的模型、假的生圖服務；分級只看標籤，內容都是一般的畫面。
import { test, expect, startGame, sendTurn, saveAndReload, shot } from './fixtures'
import type { Page } from '@playwright/test'
import { bodyRating, sceneSemantic, composeScene, extractSceneJson, parseScenes, scenePrompt, sceneMax } from '../../src/services/image/storyboard'
import { BUILTIN_PREPROCESSORS } from '../../src/services/image/imageInfo'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkqPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
const BODY = '她收起傘，走進店裡。\n\n兩個人在窗邊坐下。\n\n雨停了，街上亮起燈。'
const img = (after: number, scene: string, rating = 'general') => ({ after, rating, scene, characters: [{ id: 'pc', position: 'left', prompt: 'black hair, coat' }] })
const reply = (...images: object[]) => JSON.stringify({ images })

interface Ask { model: string; system: string; user: string }
/** 模型 m-general 是一般的來源、m-adult 是成人的；一般用 openai、成人用另一個網址的相容服務（這裡借 comfy 以外最好攔的 openai 格式） */
async function setup(page: Page, answer: (a: Ask, n: number) => string, image: object = {}) {
  const asks: Ask[] = []
  const draws: string[] = []
  await page.addInitScript(([body, image]) => {
    window.__LIC_E2E__ = { replies: { intent: ['{"commands":[]}'], narration: [body as string], extraction: ['{}'] } }
    if (localStorage.getItem('lustincity.image')) return
    const src = (name: string, model: string) => ({ name, provider: 'openai_compatible', configs: { openai_compatible: { apiKey: 'sk-fake', model, baseURL: 'https://openrouter.ai/api/v1' } } })
    localStorage.setItem('lustincity.settings', JSON.stringify({ sources: [src('一般來源', 'm-general'), src('成人來源', 'm-adult')], routes: { tags: 0, tagsAdult: 1 } }))
    localStorage.setItem('lustincity.image', JSON.stringify({ service: 'openai', preprocess: { openai: 'danbooru' }, configs: { openai: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'fake', model: 'm', width: 1024, height: 1024, negative: '' } }, ...(image as object) }))
  }, [BODY, image] as const)
  await page.route(/^https:\/\/openrouter\.ai\//, async (r) => {
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: CORS })
    const b = r.request().postDataJSON() as { model: string; messages: { role: string; content: string | { text: string }[] }[] }
    const text = (role: string) => { const c = b.messages.find((m) => m.role === role)!.content; return typeof c === 'string' ? c : c.map((x) => x.text).join('') }
    const a = { model: b.model, system: text('system'), user: text('user') }
    asks.push(a)
    const chunk = (delta: object, end: string | null) => `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta, finish_reason: end }] })}\n\n`
    await r.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' }, body: chunk({ content: answer(a, asks.length) }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n' })
  })
  await page.route('**/images/generations', (r) => { draws.push(r.request().postDataJSON().prompt); return r.fulfill({ json: { data: [{ b64_json: PNG }] }, headers: CORS }) })
  return { asks, draws }
}
const entry = (page: Page) => page.locator('article.entry').last()
const draw = (page: Page) => entry(page).getByRole('button', { name: /^(插圖|重畫)$/ }).click()

test('讀分鏡：寬鬆的格式、截斷、對不上的編號；MOSS 每人一個框', () => {
  const cast = [{ id: 'pc', name: '小滿' }, { id: 'x', name: '阿哲' }]
  const two = { ...img(1, 's'), characters: [{ id: 'pc', position: 'left', prompt: 'a' }, { id: '阿哲', position: 'left', prompt: 'b' }, { id: '路人', prompt: 'c' }] }
  const [p] = parseScenes('```json\n' + reply(two).replace('"after":1', '"after": "第 1 段"').replace(/}$/, ',}') + '\n```', cast, 3, 1)
  expect(p!.after).toBe(0)
  expect(p!.plan.characters.map((c) => [c.id, c.position])).toEqual([['pc', 'left'], ['x', 'right']])
  const full = reply(img(1, 'one'), img(2, 'two'))
  expect(parseScenes(full.slice(0, -30), cast, 3, 4).map((x) => x.plan.scene)).toEqual(['one'])
  expect(parseScenes(reply(img(9, 'x', '亂寫')), cast, 3, 4)[0]).toMatchObject({ after: 2, plan: { rating: 'general' } })
  // 整段正文的分級：截斷了也讀得到；沒寫、亂寫是一般
  const rated = JSON.stringify({ rating: 'suggestive', images: [img(1, 'one'), img(2, 'two')] })
  expect(bodyRating(rated)).toBe('suggestive')
  expect(bodyRating(rated.slice(0, -30))).toBe('suggestive')
  expect(bodyRating(full)).toBe('general')
  expect(bodyRating(rated.replace('suggestive', '亂寫'))).toBe('general')
  // 不預處理、正文太長：選了後面的段落時，送出的正文留到那一段為止
  const long = Array.from({ length: 40 }, (_, i) => `第${i}號：${'字'.repeat(90)}`).join('\n\n')
  const sent = sceneSemantic({ location: '', time: '', cast: [], body: long }, '畫風', { after: 35, note: '拉遠' })
  expect(sent.split('第35號').length).toBe(3)
  expect(sent).toContain('第34號')
  expect(sent).not.toContain('第0號')
  expect(sceneSemantic({ location: '', time: '', cast: [], body: long }, '畫風')).toContain('第0號')
  expect(() => extractSceneJson('我不能寫這個')).toThrow('我不能寫這個')
  expect(() => extractSceneJson('{"a" b}')).toThrow('讀不懂')
  const moss = JSON.parse(composeScene(p!.plan, 'layout', true, 'anime').prompt)
  expect(moss.caption).toBe('s, anime')
  expect(moss.items.map((i: { label: string; x: number[] }) => [i.label, i.x])).toEqual([['character', [4, 50]], ['character', [50, 96]]])
  expect(sceneMax('4', ['一', '二'])).toBe(2)
  // MOSS 的分鏡不帶形象圖的「只有這一個人」
  const format = BUILTIN_PREPROCESSORS.find((x) => x.output === 'layout')!
  expect(scenePrompt({ input: { location: '', time: '', cast: [], body: BODY }, max: 2, format, multi: true }).system).not.toContain('只有這一個人')
})

test('一段兩張插在各自的段落後面；同分鏡重畫不叫 AI；改分鏡只改這一張', async ({ page }) => {
  const { asks, draws } = await setup(page, (a, n) => (n === 3 ? reply(img(1, 'alone')) : a.user.includes('玩家想改的地方') ? reply(img(3, 'from outside')) : reply(img(3, 'street'), img(1, 'umbrella'))), { sceneCount: '2' })
  await startGame(page)
  await sendTurn(page, '進店')
  await draw(page)
  await expect(entry(page).getByAltText('插圖')).toHaveCount(2)
  expect(asks).toHaveLength(1)
  expect(asks[0]!.model).toBe('m-general')
  expect(asks[0]!.user).toContain('[2] 兩個人在窗邊坐下。')
  expect(draws.sort()).toEqual([expect.stringContaining('street, black hair'), expect.stringContaining('umbrella, black hair')])
  await saveAndReload(page)
  await expect(entry(page).getByAltText('插圖')).toHaveCount(2)
  // 第一張在第 1 段後面、第 2 段前面
  const order = await entry(page).evaluate((e) => [...e.querySelectorAll('.body p, figure')].map((x) => (x.tagName === 'P' ? 'p' : 'f')).join(''))
  expect(order).toBe('pfppf')
  await shot(page, `storyboard-${test.info().project.name}`)

  await entry(page).getByAltText('插圖').first().click()
  const dlg = page.locator('dialog')
  await expect(dlg.getByTestId('image-facts')).toContainText('分級：一般 · 一般路由 · 提示詞：一般來源')
  await dlg.getByTestId('image-redraw').click()
  await expect.poll(() => draws.length).toBe(3)
  await expect(dlg.getByTestId('image-job')).toHaveCount(0)
  expect(asks).toHaveLength(1)
  expect(draws[2]).toContain('umbrella')
  await dlg.getByTestId('image-note').fill('從窗外看進來')
  await shot(page, `storyboard-dialog-${test.info().project.name}`)
  await dlg.getByTestId('image-revise').click()
  await expect.poll(() => draws.length).toBe(4)
  await expect(dlg.getByTestId('image-job')).toHaveCount(0)
  expect(asks[1]!.user).toContain('玩家想改的地方：從窗外看進來')
  expect(asks[1]!.user).toContain('"scene":"umbrella"')
  expect(draws[3]).toContain('from outside')
  await dlg.getByRole('button', { name: '關閉' }).click()
  // 位置不變
  expect(await entry(page).evaluate((e) => [...e.querySelectorAll('.body p, figure')].map((x) => (x.tagName === 'P' ? 'p' : 'f')).join(''))).toBe('pfppf')
  // 整段重畫只剩一張：多的那張拿掉，重新整理也沒有
  await draw(page)
  await expect(entry(page).getByAltText('插圖')).toHaveCount(1)
  await saveAndReload(page)
  await expect(entry(page).getByAltText('插圖')).toHaveCount(1)
})

test('分級標成成人：改用成人的模型來源與寫法重寫，出圖也走成人的路由', async ({ page }) => {
  const { asks, draws } = await setup(page, (a) => reply(img(1, a.model, 'suggestive')), { sceneAdultPreprocess: 'english' })
  await startGame(page)
  await sendTurn(page, '進店')
  await draw(page)
  await expect(entry(page).getByAltText('插圖')).toHaveCount(1)
  expect(asks.map((a) => a.model)).toEqual(['m-general', 'm-adult'])
  expect(asks[1]!.system).toContain('一段給生圖模型')
  expect(draws).toHaveLength(1)
  expect(draws[0]).toContain('m-adult\non the left: black hair, coat')
  await entry(page).getByAltText('插圖').click()
  await expect(page.locator('dialog').getByTestId('image-facts')).toContainText('分級：有性暗示或裸露 · 成人路由 · 提示詞：一般來源 → 成人來源')
  await expect(page.locator('dialog').getByTestId('image-reply')).toContainText('【第 2 次・成人來源】')
})

test('自己選段落：只畫選的那一段；再選時留著沒改的、照要求重畫、取消的刪掉', async ({ page }) => {
  const { asks, draws } = await setup(page, (a, n) => (n === 1 ? reply(img(1, 'first')) : reply(img(3, `street ${n}`), img(2, `window ${n}`), img(1, 'extra'))))
  await startGame(page)
  await sendTurn(page, '進店')
  const open = () => entry(page).getByTestId('scene-spots').click()
  const dlg = page.locator('dialog')
  const spot = (i: number) => dlg.getByTestId('spot').nth(i)
  const order = () => entry(page).evaluate((e) => [...e.querySelectorAll('.body p, figure')].map((x) => (x.tagName === 'P' ? 'p' : 'f')).join(''))
  await open()
  await expect(dlg.getByTestId('spot')).toHaveCount(3)
  await expect(dlg.getByTestId('spots-draw')).toBeDisabled()
  await spot(1).getByRole('button', { name: '畫這一段' }).click()
  await shot(page, `spots-${test.info().project.name}`)
  await dlg.getByRole('button', { name: '畫 1 張' }).click()
  // AI 寫錯編號（第 1 段）：只選一段時照樣放在選的那一段
  await expect(entry(page).getByAltText('插圖')).toHaveCount(1)
  expect(asks[0]!.system).toContain('玩家指定了要畫的段落：第 2 段。')
  expect(await order()).toBe('ppfp')

  // 第 2 段留著、加第 3 段：只畫新的那一張
  await open()
  await expect(spot(1).getByRole('button')).toHaveText('有插圖，留著')
  await spot(2).getByRole('button').click()
  await dlg.getByRole('button', { name: '畫 1 張' }).click()
  await expect(entry(page).getByAltText('插圖')).toHaveCount(2)
  expect(asks[1]!.system).toContain('玩家指定了要畫的段落：第 3 段。')
  expect(asks[1]!.system).toContain('第 2 段已經有插圖，不用畫')
  expect(await order()).toBe('ppfpf')
  expect(draws).toHaveLength(2)

  // 第 2 段取消、第 3 段寫要求重畫、加第 1 段；AI 多畫的不收
  await open()
  await spot(1).getByRole('button').click()
  await spot(2).getByRole('textbox').fill('鏡頭拉遠')
  await spot(0).getByRole('button').click()
  await expect(dlg).toContainText('會刪掉 1 張')
  await dlg.getByRole('button', { name: '畫 2 張' }).click()
  await expect.poll(() => draws.length).toBe(4)
  await expect(entry(page).getByAltText('插圖')).toHaveCount(2)
  expect(asks[2]!.user).toContain('玩家對第 3 段那一張的要求（優先照做）：鏡頭拉遠')
  expect(await order()).toBe('pfppf')
  await saveAndReload(page)
  await expect(entry(page).getByAltText('插圖')).toHaveCount(2)
  expect(await order()).toBe('pfppf')
})

test('整段標成非一般、挑的那一張是一般：照樣走成人的路由', async ({ page }) => {
  const { asks, draws } = await setup(page, (a) => JSON.stringify({ rating: 'suggestive', images: [img(1, a.model)] }))
  await startGame(page)
  await sendTurn(page, '進店')
  await draw(page)
  await expect(entry(page).getByAltText('插圖')).toHaveCount(1)
  expect(asks.map((a) => a.model)).toEqual(['m-general', 'm-adult'])
  expect(draws).toHaveLength(1)
  await entry(page).getByAltText('插圖').click()
  await expect(page.locator('dialog').getByTestId('image-facts')).toContainText('分級：一般 · 成人路由')
})

test('一般的模型沒照格式回：照實寫，玩家可以改走成人路由', async ({ page }) => {
  const { asks, draws } = await setup(page, (a) => (a.model === 'm-general' ? '我不能寫這個。' : reply(img(2, 'window'))))
  await startGame(page)
  await sendTurn(page, '進店')
  await draw(page)
  await expect(entry(page)).toContainText('我不能寫這個。')
  expect(draws).toHaveLength(0)
  await entry(page).getByTestId('scene-adult').click()
  await expect(entry(page).getByAltText('插圖')).toHaveCount(1)
  expect(asks.map((a) => a.model)).toEqual(['m-general', 'm-adult'])
})

test('設定：成人場景的寫法與模型、張數、分鏡規則存得住', async ({ page }) => {
  await setup(page, () => '')
  await startGame(page)
  await page.getByRole('button', { name: '設定' }).first().click()
  const dlg = page.locator('dialog')
  await dlg.getByRole('button', { name: '插圖生成' }).click()
  await dlg.getByTestId('adult-route').locator('select').last().selectOption({ label: '一般來源' })
  await dlg.getByTestId('adult-route').locator('select').first().selectOption({ label: '英文自然語言描述' })
  await dlg.getByTestId('scene-count').selectOption('3')
  await dlg.getByText('正文插圖的分鏡規則').click()
  await dlg.getByTestId('scene-rules').fill('自己的規則')
  await dlg.getByTestId('scene-rules').blur()
  await dlg.getByTestId('adult-route').scrollIntoViewIfNeeded()
  await shot(page, `storyboard-settings-${test.info().project.name}`)
  const saved = await page.evaluate(() => [JSON.parse(localStorage.getItem('lustincity.image')!), JSON.parse(localStorage.getItem('lustincity.settings')!)])
  expect(saved[0]).toMatchObject({ sceneAdultPreprocess: 'english', sceneCount: '3', sceneRules: '自己的規則' })
  expect(saved[1].routes).toMatchObject({ tags: 0, tagsAdult: 0 })
})
