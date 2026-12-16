// core.people：人物的建檔、別名、筆記與最後出現的輪次（02 章 §2.4 實體記憶的最小版本；ADR 0009）。
// 關係數值（12 章）是題材模組，不在這裡。
//
// - 人物是 L3 實體（種類 npc）：名字、別名、年齡、描述。新建一律經過 create_npc 的結構檢查（schema、年齡）。
//   年齡缺少、看不懂或未滿 18 時照 18 歲建立（ADR 0015）。
// - 同名的兩個人可以並存（sameName: allow），以 id 區分；萃取要明確說「是新的人」才另外建立（ADR 0009）。
//   新人物和既有人物（名字或別名）或主角同名時，本輪變化多一行提示（npc_name_shared，不擋；ADR 0015）。
// - 別名：世界包寫的，加上正文用過的其他稱呼（萃取回報、記帳時加上）。辨識時名字與別名都先正規化（簡繁、全形、空白）。
// - 主角不是人物實體；正文對主角用的其他稱呼記在 state.protagonist.aliases，辨識人物時排除主角。

import type { EntityKind, EntityRef, GameModule, GameTime, MemoryItem, ModuleContext, NpcState } from '../../kernel'
import { sameName } from '../../kernel'

export const PEOPLE_ID = 'core.people'
/** 主角在人物名單上的 id（萃取用它回報主角的其他稱呼） */
export const PROTAGONIST_ID = 'pc'
/**
 * 人物名字與別名、描述的長度安全網（ADR 0021）：只擋失控的超長輸出。要寫多短寫在提示詞（萃取「角色」一段的格式說明），
 * 不是故事上的限制
 */
export const NPC_NAME_MAX = 40
export const NPC_DESC_MAX = 600
/** 名單上給 AI 分辨同名人物的描述長度 */
const HINT_MAX = 16

const npcOf = (p: Record<string, unknown>) => p.npc as NpcState
const noteOf = (p: Record<string, unknown>) => String(p.note ?? '').trim()
const aliasOf = (p: Record<string, unknown>) => String(p.alias ?? '').trim()
const clip = (t: string, n: number) => ([...t].length > n ? `${[...t].slice(0, n).join('')}…` : t)
const hintOf = (age: number, description: string) => [`${age} 歲`, ...(description ? [clip(description, HINT_MAX)] : [])].join('，')
const nameOf = (ctx: ModuleContext, id: string) => ctx.state.npcs[id]?.name ?? ctx.world.characters[id]?.name ?? id

/** 人物（npc）：世界包的角色（還沒登場的也在名單上）與敘事生成的角色 */
export const npcKind: EntityKind = {
  kind: 'npc',
  label: '人物',
  nameMax: NPC_NAME_MAX,
  sameName: 'allow',
  segment: 'people',
  fields: {
    age: { type: 'age', label: '年齡' },
    description: { type: 'text', label: '描述', max: NPC_DESC_MAX },
  },
  list(ctx) {
    const out: EntityRef[] = Object.values(ctx.state.npcs).map((n) => ({
      id: n.id,
      name: n.name,
      aliases: [...(n.aliases ?? [])],
      hint: hintOf(n.age, n.description),
      origin: n.origin,
      // 最近出現的優先；建了檔還沒出場的在後面
      rank: n.lastSeenTurn ?? -1,
    }))
    for (const c of Object.values(ctx.world.characters)) {
      if (!ctx.state.npcs[c.id]) out.push({ id: c.id, name: c.name, aliases: [...(c.aliases ?? [])], hint: hintOf(c.age, c.description), origin: 'world', rank: -2 })
    }
    return out
  },
}

/** 這個名字是不是主角（名字或正文用過的稱呼） */
export function isProtagonist(ctx: ModuleContext, name: unknown): boolean {
  const pc = ctx.state.protagonist
  return typeof name === 'string' && [pc.name, ...(pc.aliases ?? [])].some((n) => sameName(n, name))
}

/**
 * 給人看的人物名稱：同名的有好幾位時，後面加上描述分辨（例：「小雅（25 歲，咖啡店店員）」）。
 */
export function personLabel(ctx: ModuleContext, id: string): string {
  const name = nameOf(ctx, id)
  const twins = ctx.entities.find('npc', name).filter((e) => sameName(e.name, name))
  if (twins.length < 2) return name
  return `${name}（${twins.find((e) => e.id === id)?.hint ?? id}）`
}

/**
 * 人物檔案：「名字（年齡）：描述」加上筆記。prompt 的「在場人物」與記憶檢索的人物段共用同一個寫法。
 * 還沒登場的世界角色用世界包的描述。
 */
export function personProfile(ctx: ModuleContext, id: string): string {
  const n = ctx.state.npcs[id]
  const def = ctx.world.characters[id]
  const age = n?.age ?? def?.age
  const lines = [`${nameOf(ctx, id)}（${age} 歲）：${n?.description || def?.description || ''}`]
  if (n?.notes.length) lines.push(...n.notes.map((x) => `- ${x}`))
  return lines.join('\n')
}

/** 最後一次出現（任何角色標籤）的紀要時間；沒有時 undefined */
function lastSeenAt(ctx: ModuleContext, id: string): GameTime | undefined {
  const records = ctx.state.records
  for (let i = records.length - 1; i >= 0; i--) if (records[i]!.characters.some((c) => c.id === id)) return records[i]!.time
  return undefined
}

export const peopleModule: GameModule = {
  id: PEOPLE_ID,
  name: '人物',
  tier: 'core',
  chapter: '02 章 §2.4',
  entities: [npcKind],
  events: {
    npc_created: {
      reduce(state, e) {
        const npc = structuredClone(npcOf(e.payload))
        npc.aliases ??= []
        state.npcs[npc.id] = npc
      },
      // 世界設定的角色第一次登場不算變化；敘事生成的新角色列出來，可以撤銷（萃取可能誤建）
      summary: (e) => (npcOf(e.payload).origin === 'narrative' ? `新人物：${npcOf(e.payload).name}（${npcOf(e.payload).age} 歲）` : null),
      icon: 'userPlus',
      undo: (ctx, e) => void ctx.emit('npc_removed', { npcId: npcOf(e.payload).id }),
      canUndo: (ctx, e) => npcOf(e.payload).origin === 'narrative' && !!ctx.state.npcs[npcOf(e.payload).id],
    },
    npc_removed(state, e) {
      delete state.npcs[String(e.payload.npcId)]
    },
    /**
     * 新人物和既有人物（名字或別名）或主角同名：{ npcId, name, with: 'npc' | 'pc' }（ADR 0015）。
     * 只是提示（本輪變化的一行），不改狀態、不擋建立、不能撤銷（撤銷新人物時這一行留著，說的是建立當時的事）
     */
    npc_name_shared: {
      reduce: () => {},
      summary: (e) => `新人物「${String(e.payload.name)}」和${e.payload.with === 'pc' ? '主角' : '既有人物'}同名`,
      icon: 'users',
    },
    /** 正文對這個人用了新的稱呼：{ npcId, alias }（ADR 0009） */
    npc_alias_added: {
      reduce(state, e) {
        const npc = state.npcs[String(e.payload.npcId)]
        const alias = aliasOf(e.payload)
        if (npc && alias && !(npc.aliases ?? []).includes(alias)) npc.aliases = [...(npc.aliases ?? []), alias]
      },
      summary: (e, ctx) => `${nameOf(ctx, String(e.payload.npcId))}又叫「${aliasOf(e.payload)}」`,
      icon: 'link',
      undo: (ctx, e) => void ctx.emit('npc_alias_removed', { npcId: e.payload.npcId, alias: aliasOf(e.payload) }),
      canUndo: (ctx, e) => !!ctx.state.npcs[String(e.payload.npcId)]?.aliases?.includes(aliasOf(e.payload)),
    },
    npc_alias_removed(state, e) {
      const npc = state.npcs[String(e.payload.npcId)]
      if (npc) npc.aliases = (npc.aliases ?? []).filter((a) => a !== aliasOf(e.payload))
    },
    /** 正文對主角用了新的稱呼：{ alias }。之後辨識人物時，這個稱呼指的是主角 */
    pc_alias_added: {
      reduce(state, e) {
        const alias = aliasOf(e.payload)
        const pc = state.protagonist
        if (alias && !(pc.aliases ?? []).includes(alias)) pc.aliases = [...(pc.aliases ?? []), alias]
      },
      summary: (e, ctx) => `${ctx.state.protagonist.name}又叫「${aliasOf(e.payload)}」`,
      icon: 'link',
      undo: (ctx, e) => void ctx.emit('pc_alias_removed', { alias: aliasOf(e.payload) }),
      canUndo: (ctx, e) => !!ctx.state.protagonist.aliases?.includes(aliasOf(e.payload)),
    },
    pc_alias_removed(state, e) {
      state.protagonist.aliases = (state.protagonist.aliases ?? []).filter((a) => a !== aliasOf(e.payload))
    },
    npc_noted: {
      reduce(state, e) {
        const npc = state.npcs[String(e.payload.npcId)]
        const note = noteOf(e.payload)
        if (npc && note && !npc.notes.includes(note)) npc.notes.push(note)
      },
      summary: (e, ctx) => `${nameOf(ctx, String(e.payload.npcId))}：${noteOf(e.payload)}`,
      icon: 'notes',
      undo: (ctx, e) => void ctx.emit('npc_note_removed', { npcId: e.payload.npcId, note: noteOf(e.payload) }),
      canUndo: (ctx, e) => !!ctx.state.npcs[String(e.payload.npcId)]?.notes.includes(noteOf(e.payload)),
    },
    npc_note_removed(state, e) {
      const npc = state.npcs[String(e.payload.npcId)]
      if (npc) npc.notes = npc.notes.filter((n) => n !== noteOf(e.payload))
    },
    npc_seen(state, e) {
      const npc = state.npcs[String(e.payload.npcId)]
      if (npc) npc.lastSeenTurn = e.turn
    },
  },
  commands: [
    {
      // L3 新實體（01 章 §3.3）：正文裡第一次出現的角色。萃取的「角色」一段用它建檔（記帳時送出）
      type: 'create_npc',
      tier: 3,
      label: '新人物',
      description: '正文裡第一次出現、有名字的角色',
      params: { name: '名字', age: '年齡', description: '外貌與身分', aliases: '其他稱呼（清單）' },
      // 用法寫在萃取的「角色」一段；意圖解析不必建人物
      unlisted: true,
      validate(ctx, cmd) {
        // 結構檢查：名字、別名、描述的長度，年齡（16 章 §1：缺少、看不懂或未滿 18 時照 18 歲，ADR 0015）
        const r = ctx.entities.check('npc', cmd.params)
        if (!r.ok) return { ok: false, severity: 'reject', reason: r.reason }
        const { name, aliases, fields } = r.draft
        const fixed = { name, age: fields.age, description: fields.description ?? '', aliases }
        return JSON.stringify(fixed) === JSON.stringify(cmd.params) ? { ok: true } : { ok: false, severity: 'clamp', reason: '整理人物資料', fixed: { ...cmd, params: fixed } }
      },
      resolve(ctx, cmd) {
        // id 用事件序號（整個存檔唯一，不會和其他分支撞號）
        let n = ctx.state.nextSeq
        let id: string
        do id = `npc_${(n++).toString(36)}`
        while (ctx.state.npcs[id] || ctx.world.characters[id])
        const p = cmd.params
        const name = String(p.name)
        // 同名提示（建立之前查，才不會找到自己）
        const shared = isProtagonist(ctx, name) ? 'pc' : ctx.entities.find('npc', name).length ? 'npc' : null
        ctx.emit('npc_created', {
          npc: { id, name, aliases: [...((p.aliases as string[]) ?? [])], age: Number(p.age), description: String(p.description ?? ''), notes: [], origin: 'narrative' },
        })
        if (shared) ctx.emit('npc_name_shared', { npcId: id, name, with: shared })
      },
    },
  ],
  queries: {
    /** 依 id、名字或別名找人物（同名的全部回傳，最近出現的在前） */
    find: (ctx, ref) => ctx.entities.find('npc', ref),
    /** 給人看的名稱（同名的加上描述分辨） */
    label: (ctx, id) => personLabel(ctx, String(id)),
    /** 這個名字是不是主角 */
    isProtagonist: (ctx, name) => isProtagonist(ctx, name),
  },
  // kernel 與管線要用的人物名稱（ADR 0017）：不認得的 id 回傳 undefined，由 kernel 退回 id
  services: {
    personLabel: (ctx, id) => (ctx.state.npcs[id] || ctx.world.characters[id] ? personLabel(ctx, id) : undefined),
  },
  memory: [
    {
      // 被提到、不在場的人物的檔案（02 章 §2.4、§3）。在場的已經在狀態區（保護類），不重複
      id: 'people',
      collect(ctx, q) {
        return q.mentioned
          .filter((id) => !q.present.includes(id) && (ctx.state.npcs[id] || ctx.world.characters[id]))
          .map((id): MemoryItem => {
            const time = lastSeenAt(ctx, id)
            return { id: `ent:${id}`, kind: 'entity', text: personProfile(ctx, id), importance: 3, ...(time !== undefined ? { time } : {}), entities: [id] }
          })
      },
    },
  ],
}
