// 世界包（engine/src/world）：內建的預設世界與匯入的世界書、玩家匯入的世界包，加上一份「玩家修改」。
// 玩家在世界書畫面改的條目、新增的角色都寫進「玩家修改」這個 addon 包，疊在最上面；內建資料本身不動，可以隨時還原。

import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { lustincity } from '@engine/worlds'
import { exportWorldPack, mergePacks, sanitizeWorldPack, type PackProblem } from '@engine/world/pack'
import { WORLD_PACK_FORMAT, WORLD_PACK_VERSION, type CharacterDef, type LoreEntry, type World, type WorldPack } from '@engine/world/types'
import { checkAge } from '@engine/core/validate'
import { worldProblems } from '@engine/pipeline/session'

const KEY = 'lustincity.worlds'
const OVERRIDES_ID = 'user-overrides'

/** 匯入 SillyTavern 世界書時的地名替換（D14） */
export const DEFAULT_NAME_MAP: Record<string, string> = { 中華人民共和國上海市: '滬海市', 上海市: '滬海市', 上海: '滬海' }

export interface PackSlot {
  id: string
  name: string
  kind: WorldPack['kind']
  builtin: boolean
  enabled: boolean
  count: { lore: number; locations: number; characters: number }
}

interface Saved {
  enabled: Record<string, boolean>
  userPacks: WorldPack[]
  overrides: WorldPack
  order: string[]
}

/** 目前的世界觀（engine/src/worlds）的內建世界包 */
export const WORLD_DEF = lustincity
const BUILTIN: WorldPack[] = WORLD_DEF.packs.map((p) => sanitizeWorldPack(p).pack)

function emptyOverrides(): WorldPack {
  return {
    format: WORLD_PACK_FORMAT,
    version: WORLD_PACK_VERSION,
    kind: 'addon',
    meta: { id: OVERRIDES_ID, name: '玩家修改', city: '', era: '', description: '世界書畫面裡的修改' },
    setting: '',
    lore: [],
    locations: [],
    characters: [],
  }
}

function load(): Saved {
  const base: Saved = { enabled: {}, userPacks: [], overrides: emptyOverrides(), order: [] }
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return base
    const s = JSON.parse(raw) as Partial<Saved>
    return {
      enabled: s.enabled ?? {},
      userPacks: (s.userPacks ?? []).map((p) => sanitizeWorldPack(p).pack),
      overrides: s.overrides ? { ...sanitizeWorldPack(s.overrides).pack, kind: 'addon' } : emptyOverrides(),
      order: s.order ?? [],
    }
  } catch {
    return base
  }
}

export const useWorld = defineStore('world', () => {
  const saved = load()
  const enabled = ref(saved.enabled)
  const userPacks = ref<WorldPack[]>(saved.userPacks)
  const overrides = ref<WorldPack>(saved.overrides)

  watch([enabled, userPacks, overrides], () => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ enabled: enabled.value, userPacks: userPacks.value, overrides: overrides.value }))
    } catch {
      // 寫不進去（容量滿了）：只在本次有效
    }
  }, { deep: true })

  const allPacks = computed<WorldPack[]>(() => [...BUILTIN, ...userPacks.value])
  const isOn = (id: string) => enabled.value[id] !== false

  const slots = computed<PackSlot[]>(() =>
    allPacks.value.map((p) => ({
      id: p.meta.id,
      name: p.meta.name,
      kind: p.kind,
      builtin: BUILTIN.includes(p),
      enabled: isOn(p.meta.id),
      count: { lore: p.lore.length, locations: p.locations.length, characters: p.characters.length },
    })),
  )

  /** 目前啟用的世界包（依序疊加，玩家修改放最後） */
  function activePacks(): WorldPack[] {
    const list = allPacks.value.filter((p) => isOn(p.meta.id))
    if (!list.some((p) => p.kind === 'base')) list.unshift(BUILTIN[0]!)
    return JSON.parse(JSON.stringify([...list, overrides.value])) as WorldPack[]
  }

  /** 合併後的世界（給引擎用的乾淨物件） */
  function world(): World {
    return mergePacks(activePacks())
  }

  /** 畫面顯示用：合併後的世界（響應式） */
  const merged = computed(() => world())

  /** 某個條目被玩家修改過嗎 */
  const isOverridden = (kind: 'lore' | 'characters', id: string) => overrides.value[kind].some((x) => x.id === id)

  function saveLore(entry: LoreEntry) {
    const list = overrides.value.lore
    const i = list.findIndex((e) => e.id === entry.id)
    const copy = JSON.parse(JSON.stringify(entry)) as LoreEntry
    if (i >= 0) list[i] = copy
    else list.push(copy)
  }

  function resetLore(id: string) {
    overrides.value.lore = overrides.value.lore.filter((e) => e.id !== id)
  }

  function newLoreId(): string {
    let n = overrides.value.lore.length + 1
    while (merged.value.lore.some((e) => e.id === `user${n}`)) n++
    return `user${n}`
  }

  function saveCharacter(c: CharacterDef): string | null {
    const age = checkAge(c.age)
    if (!age.ok) return age.reason ?? '年齡不合格'
    const list = overrides.value.characters
    const i = list.findIndex((x) => x.id === c.id)
    const copy = JSON.parse(JSON.stringify(c)) as CharacterDef
    if (i >= 0) list[i] = copy
    else list.push(copy)
    return null
  }

  function resetCharacter(id: string) {
    overrides.value.characters = overrides.value.characters.filter((x) => x.id !== id)
  }

  // ---- 停用單一角色（ADR 0046 §6）：寫進「玩家修改」的 removeCharacters，不動原本的資料 ----

  function disableCharacter(id: string) {
    overrides.value.removeCharacters = [...new Set([...(overrides.value.removeCharacters ?? []), id])]
  }

  function enableCharacter(id: string) {
    const rest = (overrides.value.removeCharacters ?? []).filter((x) => x !== id)
    if (rest.length) overrides.value.removeCharacters = rest
    else delete overrides.value.removeCharacters
  }

  /** 被「玩家修改」停用的人物（含改過的內容）。所屬的世界包也關掉時不列 */
  const disabledCharacters = computed<CharacterDef[]>(() => {
    const off = new Set(overrides.value.removeCharacters ?? [])
    if (!off.size) return []
    const packs = activePacks()
    delete packs.at(-1)!.removeCharacters
    return Object.values(mergePacks(packs).characters).filter((c) => off.has(c.id))
  })

  /** 這個角色只存在「玩家修改」裡（玩家自己新增的） */
  const isOwnCharacter = (id: string) => isOverridden('characters', id) && !allPacks.value.some((p) => p.characters.some((c) => c.id === id))

  /** 世界資料的問題（只提醒，不擋任何操作）；畫面用到時才算 */
  const problems = computed(() => worldProblems(merged.value, WORLD_DEF.modules))

  function setEnabled(id: string, on: boolean) {
    enabled.value[id] = on
  }

  /** 匯入：SillyTavern 世界書（有 entries）或世界包；回傳問題清單 */
  async function importJson(text: string, fileName = ''): Promise<{ pack: WorldPack; problems: PackProblem[] }> {
    const raw = JSON.parse(text) as Record<string, unknown>
    let pack: WorldPack
    let problems: PackProblem[] = []
    if (raw && typeof raw === 'object' && 'entries' in raw && !('format' in raw)) {
      const { importSillyTavern } = await import('@engine/world/st')
      const name = (typeof raw.name === 'string' && raw.name) || fileName.replace(/\.json$/i, '') || '匯入的世界書'
      pack = importSillyTavern(raw, { id: `st-${Date.now().toString(36)}`, name, nameMap: DEFAULT_NAME_MAP })
    } else {
      ;({ pack, problems } = sanitizeWorldPack(raw))
      if (BUILTIN.some((b) => b.meta.id === pack.meta.id)) pack.meta.id = `${pack.meta.id}-${Date.now().toString(36)}`
    }
    const i = userPacks.value.findIndex((p) => p.meta.id === pack.meta.id)
    if (i >= 0) userPacks.value[i] = pack
    else userPacks.value.push(pack)
    enabled.value[pack.meta.id] = true
    return { pack, problems }
  }

  function removePack(id: string) {
    userPacks.value = userPacks.value.filter((p) => p.meta.id !== id)
    delete enabled.value[id]
  }

  function exportPack(id: string): string {
    const p = id === OVERRIDES_ID ? overrides.value : allPacks.value.find((x) => x.meta.id === id)
    if (!p) throw new Error('找不到這個世界包')
    return exportWorldPack(p)
  }

  function resetOverrides() {
    overrides.value = emptyOverrides()
  }

  return {
    slots, merged, overrides, world, activePacks, isOverridden, saveLore, resetLore, newLoreId, saveCharacter, resetCharacter,
    disableCharacter, enableCharacter, disabledCharacters, isOwnCharacter, problems,
    setEnabled, importJson, removePack, exportPack, resetOverrides, OVERRIDES_ID,
  }
})
