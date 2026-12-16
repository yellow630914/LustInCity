import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { AiRouter, defaultAiConfig } from '../src/ai/router'
import { createFakeProvider, type FakeReply } from '../src/ai/fake'
import { defaultPromptSet } from '../src/prompts/defaults'
import { createSession } from '../src/pipeline/session'
import { loadWorld } from '../src/world/load'
import type { TaskId } from '../src/prompts/types'

export const dataPath = (p: string) => resolve(import.meta.dirname, '../data/world', p)
export const readJson = (p: string) => JSON.parse(readFileSync(p, 'utf8'))

export function testSession(replies: Partial<Record<TaskId, FakeReply>>) {
  const { world } = loadWorld([readJson(dataPath('base.json')), readJson(dataPath('worldbook.json'))])
  const fake = createFakeProvider(replies, 'anthropic')
  const ai = new AiRouter(defaultAiConfig(), [fake])
  return { session: createSession({ world, prompts: defaultPromptSet(), ai }), fake }
}
