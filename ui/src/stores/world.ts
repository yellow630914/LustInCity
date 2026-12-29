// 世界包（engine/src/world）：內建的預設世界與匯入的世界書、玩家匯入的世界包，加上一份「玩家修改」。
// 玩家在世界書畫面改的條目、新增的角色都寫進「玩家修改」這個 addon 包，疊在最上面；內建資料本身不動，可以隨時還原。

import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { lustincity } from '@engine/worlds'
import { exportWorldPack, mergePacks, sanitizeWorldPack, type PackProblem } from '@engine/world/pack'
import { WORLD_PACK_FORMAT, WORLD_PACK_VERSION, type CharacterDef, type LocationDef, type LoreEntry, type StartEdit, type World, type WorldPack } from '@engine/world/types'
import { checkPlace } from '@engine/world/places'
import { checkAge } from '@engine/core/validate'
import { worldLists, worldProblems } from '@engine/pipeline/session'
import { packCounts, removeEntry, restoreEntry, saveEntry, type ListTarget, type ModuleList } from '@engine/world/lists'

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
  /** 件數，一段一個（0 的不寫） */
  counts: string[]
}

/** 一局用的完整世界（kind: base）；名稱只給提醒用 */
export interface GameWorld {
  id: string
  name: string
}

interface Saved {
  enabled: Record<string, boolean>
  userPacks: WorldPack[]
  overrides: WorldPack
  order: string[]
}

/** 目前的世界觀（engine/src/worlds）的內建世界包 */
export const WORLD_DEF = lustincity
const CORE: WorldPack[] = WORLD_DEF.packs.map((p) => sanitizeWorldPack(p).pack)
/** 附帶的世界包：預設不勾（ADR 0085） */
const EXTRAS: WorldPack[] = (WORLD_DEF.extras ?? []).map((p) => sanitizeWorldPack(p).pack)
const BUILTIN: WorldPack[] = [...CORE, ...EXTRAS]
/** 模組宣告的、玩家可以編輯的清單 */
const LISTS = worldLists(WORLD_DEF.modules)

/** 一個世界包裡有什麼：條目、地點、角色、各份清單 */
export function countsOf(p: WorldPack): string[] {
  const own = [[p.lore.length, '條條目'], [p.locations.length, '個地點'], [p.characters.length, '個角色']] as const
  return [...own.flatMap(([n, unit]) => (n ? [`${n} ${unit}`] : [])), ...packCounts(p, LISTS).map((c) => c.text), ...(p.startEdits?.length ? [`改過 ${p.startEdits.length} 個劇情節點`] : [])]
}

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

  /** 寫不進瀏覽器（容量滿了）：修改只在本次有效，世界書畫面要說 */
  const saveFailed = ref(false)
  watch([enabled, userPacks, overrides], () => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ enabled: enabled.value, userPacks: userPacks.value, overrides: overrides.value }))
      saveFailed.value = false
    } catch {
      saveFailed.value = true
    }
  }, { deep: true })

  const allPacks = computed<WorldPack[]>(() => [...BUILTIN, ...userPacks.value])
  const isOn = (id: string) => enabled.value[id] ?? !EXTRAS.some((p) => p.meta.id === id)

  const slots = computed<PackSlot[]>(() =>
    allPacks.value.map((p) => ({
      id: p.meta.id,
      name: p.meta.name,
      kind: p.kind,
      builtin: BUILTIN.includes(p),
      enabled: isOn(p.meta.id),
      counts: countsOf(p),
    })),
  )

  /** 目前啟用的世界包（依序疊加，玩家修改放最後） */
  function activePacks(own?: readonly GameWorld[]): WorldPack[] {
    return JSON.parse(JSON.stringify([...packsBelow(own), overrides.value])) as WorldPack[]
  }

  /** own：這一局自己的完整世界（ADR 0076）；省略就照勾選。擴充包一律照勾選 */
  function packsBelow(own?: readonly GameWorld[]): WorldPack[] {
    const list = allPacks.value.filter((p) => (own && p.kind === 'base' ? own.some((w) => w.id === p.meta.id) : isOn(p.meta.id)))
    if (!list.some((p) => p.kind === 'base')) list.unshift(BUILTIN[0]!)
    return list
  }

  /** 不含「玩家修改」的世界：列商品、還原時要和它比 */
  const below = computed(() => mergePacks(JSON.parse(JSON.stringify(packsBelow())) as WorldPack[]))

  /** 合併後的世界（給引擎用的乾淨物件） */
  function world(own?: readonly GameWorld[]): World {
    return mergePacks(activePacks(own))
  }

  // ---- 每一局記住自己的完整世界（ADR 0076）----

  /** 現在勾選的完整世界（開新遊戲時記下） */
  const gameWorlds = (): GameWorld[] => packsBelow().filter((p) => p.kind === 'base').map((p) => ({ id: p.meta.id, name: p.meta.name }))

  /** 以前的存檔沒有記：匯入的完整世界看名單上有沒有它自己的人，內建的照勾選。連名單都沒有就照勾選 */
  function guessWorlds(cast: readonly { id: string }[] | undefined): GameWorld[] {
    if (!cast) return withExtras(gameWorlds(), cast)
    const ids = new Set(cast.map((c) => c.id))
    const shared = new Set(BUILTIN.flatMap((p) => p.characters.map((c) => c.id)))
    const own = allPacks.value
      .filter((p) => p.kind === 'base' && !EXTRAS.includes(p) && (CORE.includes(p) ? isOn(p.meta.id) : p.characters.some((c) => !shared.has(c.id) && ids.has(c.id))))
      .map((p) => ({ id: p.meta.id, name: p.meta.name }))
    return withExtras(own, cast)
  }

  /** 人物搬出內建世界之前的存檔：名單上有附帶世界包的人（沒有名單的更舊存檔一定有），就接上那一包，住處與公司才不會缺（ADR 0085） */
  function withExtras(own: readonly GameWorld[], cast: readonly { id: string }[] | undefined): GameWorld[] {
    // 這一局別的包、玩家修改自己帶的人不算
    const other = new Set([...allPacks.value.filter((p) => own.some((w) => w.id === p.meta.id)), overrides.value].flatMap((p) => p.characters.map((c) => c.id)))
    const need = EXTRAS.filter((p) => !own.some((w) => w.id === p.meta.id) && (!cast || p.characters.some((c) => !other.has(c.id) && cast.some((x) => x.id === c.id))))
    return [...own, ...need.map((p) => ({ id: p.meta.id, name: p.meta.name }))]
  }

  /** 這一局要用、但已經不在清單裡的完整世界 */
  const missingWorlds = (own: readonly GameWorld[]) => own.filter((w) => !allPacks.value.some((p) => p.meta.id === w.id))

  /** 畫面顯示用：合併後的世界（響應式） */
  const merged = computed(() => world())

  /** 某個條目被玩家修改過嗎 */
  const isOverridden = (kind: 'lore' | 'characters' | 'locations', id: string) => overrides.value[kind].some((x) => x.id === id)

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

  // ---- 地點（ADR 0085）----

  /** 回傳不能存的理由 */
  function saveLocation(l: LocationDef): string | null {
    const res = checkPlace(Object.values(merged.value.locations), JSON.parse(JSON.stringify(l)) as LocationDef)
    if (!res.ok) return res.reason
    const list = overrides.value.locations
    const i = list.findIndex((x) => x.id === l.id)
    if (i >= 0) list[i] = res.place
    else list.push(res.place)
    return null
  }

  /** 還原內建的；自己新增的就是刪掉 */
  function resetLocation(id: string) {
    overrides.value.locations = overrides.value.locations.filter((x) => x.id !== id)
  }

  /** 帶上時間：刪掉再新增不會和存檔裡舊的那一個撞在一起 */
  function newLocationId(): string {
    const at = `place_${Date.now().toString(36)}`
    let id = at
    for (let n = 2; merged.value.locations[id]; n++) id = `${at}_${n}`
    return id
  }

  /** 只存在「玩家修改」裡的地點 */
  const isOwnLocation = (id: string) => isOverridden('locations', id) && !allPacks.value.some((p) => p.locations.some((x) => x.id === id))

  // ---- 劇情節點（ADR 0086）：開局資料裡的一份清單，改過的那幾筆寫進「玩家修改」 ----

  type StartList = Pick<StartEdit, 'option' | 'module' | 'list'>
  const isStart = (e: StartEdit, at: StartList, id: string) => e.world === merged.value.meta.id && e.option === at.option && e.module === at.module && e.list === at.list && e.id === id

  /** 新增、修改；item 是 null 就拿掉 */
  function saveStartEntry(at: StartList, id: string, item: StartEdit['item']) {
    const rest = (overrides.value.startEdits ?? []).filter((e) => !isStart(e, at, id))
    overrides.value.startEdits = [...rest, { world: merged.value.meta.id, option: at.option, module: at.module, list: at.list, id, item }]
  }

  /** 還原世界包的；自己新增的就是刪掉 */
  function resetStartEntry(at: StartList, id: string) {
    const rest = (overrides.value.startEdits ?? []).filter((e) => !isStart(e, at, id))
    if (rest.length) overrides.value.startEdits = rest
    else delete overrides.value.startEdits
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
      // 匯入別人（或自己匯出）的「玩家修改」也換一個 id，不和自己的那一份搞混
      if (pack.meta.id === OVERRIDES_ID || BUILTIN.some((b) => b.meta.id === pack.meta.id)) pack.meta.id = `${pack.meta.id}-${Date.now().toString(36)}`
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

  // ---- 商品（模組宣告的清單，ADR 0072）：只把改過的那一筆寫進「玩家修改」的 edits ----

  function writeEdits(edits: NonNullable<WorldPack['edits']>) {
    if (edits.length) overrides.value.edits = JSON.parse(JSON.stringify(edits)) as NonNullable<WorldPack['edits']>
    else delete overrides.value.edits
  }

  /** 存一筆；of 是存完之後那一筆的識別（新增、改名後選得回來） */
  function saveGoods(list: ModuleList, at: ListTarget, draft: Record<string, unknown>): { ok: true; of: string } | { ok: false; reason: string } {
    const res = saveEntry(list, below.value, overrides.value, at, draft)
    if (!res.ok) return res
    writeEdits(res.edits)
    return { ok: true, of: res.of }
  }

  function removeGoods(list: ModuleList, at: Required<ListTarget>) {
    writeEdits(removeEntry(list, below.value, overrides.value, at))
  }

  /** 回傳不能還原的理由 */
  function restoreGoods(list: ModuleList, at: Required<ListTarget>): string | null {
    const res = restoreEntry(list, below.value, overrides.value, at)
    if (!res.ok) return res.reason
    writeEdits(res.edits)
    return null
  }

  /** 「玩家修改」裡有什麼 */
  const overrideCounts = computed(() => countsOf(overrides.value))

  function resetOverrides() {
    overrides.value = emptyOverrides()
  }

  return {
    slots, merged, overrides, world, activePacks, isOverridden, saveLore, resetLore, newLoreId, saveCharacter, resetCharacter,
    disableCharacter, enableCharacter, disabledCharacters, isOwnCharacter, problems,
    saveStartEntry, resetStartEntry, saveLocation, resetLocation, newLocationId, isOwnLocation,
    setEnabled, importJson, removePack, exportPack, resetOverrides, OVERRIDES_ID,
    gameWorlds, guessWorlds, withExtras, missingWorlds,
    lists: LISTS, below, saveGoods, removeGoods, restoreGoods, overrideCounts, saveFailed,
  }
})
