// 命令列試玩：直接在終端機跑 AI 管線。
//
//   npm run play                 使用 Anthropic（金鑰取自 ANTHROPIC_API_KEY 或 `ant auth login`）
//   npm run play -- --fake       不呼叫 AI，用假回應檢查流程
//
// 選用的設定檔（放在 engine/ 底下的 *.local.json 不會被提交）：
//   LIC_AI=ai.local.json            模型來源與任務路由（AiConfig）
//   LIC_PROMPTS=prompts.local.json  提示詞組（PromptSet）
//   LIC_WORLD=a.json,b.json         疊加在預設世界之上的世界包
//
// 指令：/state 狀態、/prompt intent|narration|extraction|summarization 看上一輪送出的 prompt、/quit 離開
//       /changes 本輪變化、/undo <事件 id> 撤銷、/pending 等待確認、/yes <id> 確認、/no <id> 拒絕
//       執行前要挑怎麼做的（CommandHandler.choose）會列出選項：打數字，0 是先不要，直接按 Enter 是標好的那一個
//       /regen 重生成正文、/rejudge 重新判定、/again 再記一次（正文不變）、/side 側欄沒寫出來時再試一次、/versions 這一輪的版本、/switch <版本 id> 切換版本

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { createFakeProvider } from '../src/ai/fake'
import { AiRouter, defaultAiConfig } from '../src/ai/router'
import type { AiConfig } from '../src/ai/types'
import { formatGameTime } from '../src/core/types'
import { loadPromptSet } from '../src/prompts/promptset'
import { createSession, locationName } from '../src/pipeline/session'
import { WORLDS } from '../src/worlds'
import type { ChoiceDraft } from '../src/kernel/types'
import type { ChoiceAnswer } from '../src/pipeline/choice'
import { reextractTurn, regenerateTurn, rejudgeTurn, runTurn, switchVersion, turnVersions, type TurnOptions, type TurnResult } from '../src/pipeline/turn'
import { answerCommand, turnChanges, undoChange } from '../src/pipeline/changes'
import { rerunSide } from '../src/pipeline/side'
import { loadWorld } from '../src/world/load'

const here = dirname(fileURLToPath(import.meta.url))
const readJson = (p: string) => JSON.parse(readFileSync(resolve(p), 'utf8'))
const fake = process.argv.includes('--fake')

const extraWorlds = (process.env.LIC_WORLD ?? '').split(',').filter(Boolean)
// 世界觀：LIC_WORLD_DEF 選 engine/src/worlds 裡的哪一套（預設魔都迷途）
const def = WORLDS[process.env.LIC_WORLD_DEF ?? 'lustincity']
if (!def) throw new Error(`沒有世界觀「${process.env.LIC_WORLD_DEF}」；可用：${Object.keys(WORLDS).join('、')}`)
const { world, problems } = loadWorld([...def.packs, ...extraWorlds.map(readJson)])
for (const p of problems) console.warn(`[世界包] ${p.where}：${p.message}`)

const prompts = loadPromptSet(process.env.LIC_PROMPTS ? readJson(process.env.LIC_PROMPTS) : undefined)
const config: AiConfig = process.env.LIC_AI ? { ...defaultAiConfig(), ...readJson(process.env.LIC_AI) } : defaultAiConfig()
const providers = fake
  ? config.sources.map((s) =>
      createFakeProvider(
        {
          intent: '{"commands":[]}',
          narration: (req) => `（假正文）你照著想法行動。prompt 長度：system ${req.system.length} 字、user ${req.user.length} 字。`,
          extraction: '{"narrativeLine":"主角做了一件事","characters":[],"facts":[]}',
          // 章節摘要（每 15 輪或跨一個遊戲週，02 章 §2.3）
          summarization: '{"text":"（假的章節摘要）主角這段時間做了幾件事。","keyFacts":[]}',
        },
        s.id,
      ),
    )
  : []
const session = createSession({ world, prompts, ai: new AiRouter(config, providers), modules: def.modules })

const status = () =>
  `【${formatGameTime(session.state.time)}｜${locationName(session)}】${session.state.protagonist.name}`

console.log(`${world.meta.name}（${world.meta.city}）${fake ? '— 假回應模式' : ''}`)
console.log(status())
const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: '\n> ' })
let last: TurnResult | null = null

rl.prompt()
for await (const raw of rl) {
  const line = raw.trim()
  if (line === '/quit') break
  await handle(line)
  rl.prompt()
}
rl.close()

async function handle(line: string): Promise<void> {
  if (line === '/state') {
    console.log(JSON.stringify({ ...session.state, events: session.state.events.length, narrative: session.state.narrative.length }, null, 2))
    return
  }
  if (line.startsWith('/prompt')) {
    const arg = line.split(/\s+/)[1] ?? 'narration'
    // summarization：這一輪整理記憶時送出的第一個 prompt（章節摘要；到期的那一輪才有）
    const p = arg === 'summarization' ? last?.memoryPrompts?.[0] : last?.prompts[arg as keyof TurnResult['prompts']]
    console.log(p ? `===== system =====\n${p.system}\n\n===== user =====\n${p.user}\n\n(${p.pack.totalTokens} tokens 估計)` : '還沒有 prompt')
    return
  }
  const [cmd, arg = ''] = line.split(/\s+/)
  if (cmd === '/changes') return printChanges()
  if (cmd === '/undo') {
    const r = undoChange(session, arg)
    console.log(r.ok ? '已撤銷' : `不能撤銷：${r.reason}`)
    return printChanges()
  }
  if (cmd === '/pending') {
    for (const p of session.state.pending) console.log(`${p.id}　${p.title}：${p.summary}${p.consequences.length ? `（${p.consequences.join('、')}）` : ''}`)
    if (!session.state.pending.length) console.log('沒有等待確認的事')
    return
  }
  if (cmd === '/versions') {
    for (const v of turnVersions(session)) console.log(`${v.current ? '*' : ' '} ${v.versionId}（${v.kind}，分支 ${v.branchId}）`)
    return
  }
  if (cmd === '/switch') {
    switchVersion(session, arg)
    console.log(`${status()}\n${session.state.narrative.at(-1)?.body ?? ''}`)
    return
  }
  const cb: TurnOptions = {
    onStage: (s) => s !== 'narration' && process.stderr.write(`[${s}] `),
    onText: (d) => process.stdout.write(d),
    // 場景的側欄（直播的聊天室……）
    onChoice: pick,
    onSide: (l) => process.stdout.write(`\n  ${l.who}${l.who ? '：' : ''}${l.text}${l.amount ? ` ${l.amount}` : ''}`),
  }
  try {
    process.stdout.write('\n')
    if (cmd === '/side') {
      const { reason } = await rerunSide(session, cb)
      return console.log(reason ?? '')
    }
    if (cmd === '/regen') last = await regenerateTurn(session, cb)
    else if (cmd === '/rejudge') last = await rejudgeTurn(session, cb)
    else if (cmd === '/again') last = await reextractTurn(session, cb)
    else if (cmd === '/yes' || cmd === '/no') last = await runTurn(session, '', { ...cb, commands: [answerCommand(arg, cmd === '/yes' ? 'confirm' : 'decline')] })
    else last = await runTurn(session, line, cb)
    console.log(`\n\n${status()}\n紀要：${last.record.text}`)
    for (const w of last.warnings) console.warn(`⚠ ${w}`)
    if (last.pending.length) console.log(`等待確認：${last.pending.map((p) => `${p.id} ${p.title}`).join('；')}（/yes 或 /no；直接輸入下一句也可以，沒有回答的下一輪作廢）`)
    printChanges()
  } catch (e) {
    console.error(`\n這一輪失敗，狀態已還原：${(e as Error).message}`)
  }
}

/** 執行前請玩家挑怎麼做 */
async function pick(d: ChoiceDraft): Promise<ChoiceAnswer | null> {
  console.log(`\n${d.title}${d.text ? `\n${d.text}` : ''}`)
  d.options.forEach((o, i) => console.log(`  ${i + 1}${o.id === d.preset ? '*' : ' '} ${o.label}${o.hint ? `：${o.hint}` : ''}`))
  console.log(`  0  ${d.none.label}`)
  const said = (await rl.question('挑一個：')).trim()
  const option = said ? d.options[Number(said) - 1] : d.options.find((o) => o.id === d.preset)
  if (!option) return null
  if (!d.field) return { option: option.id }
  if (d.field.hint) console.log(d.field.hint)
  const value = (await rl.question(`${d.field.label}${d.field.value === undefined ? '' : `（Enter 是 ${d.field.value}，- 清掉）`}：`)).trim()
  const field = value ? Number(value) : d.field.value
  return { option: option.id, ...(field !== undefined && Number.isFinite(field) ? { field } : {}) }
}

function printChanges(): void {
  for (const c of turnChanges(session)) {
    // 被拒絕的文字本身就寫了「沒有發生／沒有記錄」；正文替主角做的重大決定：可以 /regen 重寫正文
    const mark = c.kind === 'pending' ? '（等待確認，只到下一輪）' : c.kind === 'decision' ? '　[/regen 重寫正文]' : c.undone ? '（已撤銷）' : ''
    console.log(`  · ${c.text}${mark}${c.undoable ? `　[/undo ${c.eventId}]` : ''}`)
  }
}
