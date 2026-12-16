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
// 指令：/state 狀態、/prompt intent|narration|extraction 看上一輪送出的 prompt、/quit 離開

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
import { runTurn, type TurnResult } from '../src/pipeline/turn'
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
    const task = (line.split(/\s+/)[1] ?? 'narration') as keyof TurnResult['prompts']
    const p = last?.prompts[task]
    console.log(p ? `===== system =====\n${p.system}\n\n===== user =====\n${p.user}\n\n(${p.pack.totalTokens} tokens 估計)` : '還沒有 prompt')
    return
  }
  try {
    process.stdout.write('\n')
    last = await runTurn(session, line, {
      onStage: (s) => s !== 'narration' && process.stderr.write(`[${s}] `),
      onText: (d) => process.stdout.write(d),
    })
    console.log(`\n\n${status()}\n紀要：${last.record.text}`)
    for (const w of last.warnings) console.warn(`⚠ ${w}`)
  } catch (e) {
    console.error(`\n這一輪失敗，狀態已還原：${(e as Error).message}`)
  }
}
