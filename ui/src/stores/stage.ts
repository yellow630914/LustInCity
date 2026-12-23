// 場景畫面（直播這類有自己畫面的場景模式）：要不要顯示、聊天室每一則什麼時候出現。
// 畫面內容全部來自引擎（sceneView）；出現的間隔照引擎的 releaseOffsets，這裡只管計時。

import { defineStore } from 'pinia'
import { computed, onScopeDispose, ref, watch } from 'vue'
import { sceneView } from '@engine/pipeline/device'
import { releaseOffsets } from '@engine/pipeline/side'
import type { NarrativeEntry, SideLine } from '@engine/core/types'
import { useDevice } from './device'
import { useGame } from './game'

export const useStage = defineStore('stage', () => {
  const game = useGame()
  const device = useDevice()

  const view = computed(() => {
    void game.view
    void game.mid
    return game.session ? sceneView(game.session) : null
  })
  const last = () => game.session?.state.narrative.at(-1)

  /** 玩家按「回到故事」收掉的結算 */
  const closed = ref('')
  const keyOf = () => `${game.gameId}:${view.value?.turn}:${last()?.versionId}`
  const on = computed(() => !!view.value && !(view.value.over && closed.value === keyOf()))
  const dismiss = () => void (closed.value = keyOf())

  // 開播、進直播間：裝置收起來
  watch(on, (now) => { if (now && device.isOpen) device.close() })

  // ---- 聊天室一則一則跳 ----

  /** 正在跳的那一版出現了幾則 */
  const shown = ref(0)
  let version = ''
  let start = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  /** 正在跳的那一版的全部（寫完之後以存下來的為準） */
  const incoming = computed(() => {
    void game.view
    const s = game.side
    if (!s) return null
    const saved = game.session?.state.narrative.find((e) => e.versionId === s.versionId)?.side
    // 再試一次寫到一半時，存下來的還是舊的
    const done = saved && saved.source !== 'none' && !game.sideRetrying
    return { versionId: s.versionId, lines: done ? saved.lines : s.lines, pace: saved?.pace ?? 0.5 }
  })

  function tick() {
    clearTimeout(timer)
    const x = incoming.value
    if (!x) return
    const offsets = releaseOffsets(x.lines, x.pace, x.versionId)
    const elapsed = Date.now() - start
    while (shown.value < x.lines.length && offsets[shown.value]! <= elapsed) shown.value++
    if (shown.value < x.lines.length) timer = setTimeout(tick, Math.max(30, offsets[shown.value]! - elapsed))
  }

  watch(() => game.side, (now, before) => {
    if (!now) return
    // 換了一版，或同一版重新要（清掉舊的重跳）
    if (now.versionId !== version || now.lines.length < (before?.lines.length ?? 0) || (game.sideRetrying && now.lines.length === 1)) {
      version = now.versionId
      shown.value = 0
      start = Date.now()
    }
  })
  watch(incoming, tick)
  onScopeDispose(() => clearTimeout(timer))

  const waiting = computed(() => !!incoming.value && shown.value < incoming.value.lines.length)
  function showAll() {
    clearTimeout(timer)
    shown.value = Number.MAX_SAFE_INTEGER
  }
  // 玩家送出下一步：剩下的立刻全部出現
  watch(() => !!game.pending, (busy) => { if (busy) showAll() })

  /** 這一段的聊天室現在看得到幾則 */
  function linesOf(entry: NarrativeEntry): SideLine[] {
    const x = incoming.value
    if (x && x.versionId === entry.versionId) return x.lines.slice(0, shown.value)
    return entry.side?.lines ?? []
  }

  /** 最新一段的聊天室還在跳時，已經出現的那幾則帶的數字加起來（上方的數字從 from 起跟著加）；跳完是 null，照引擎給的 */
  const revealed = computed(() => {
    const x = incoming.value
    if (!x || x.versionId !== last()?.versionId) return null
    if (shown.value >= x.lines.length && !game.pending && !game.sideRetrying) return null
    return x.lines.slice(0, shown.value).reduce((n, l) => n + (l.value ?? 0), 0)
  })
  /** 正文還在寫、這一段的聊天室還沒開始 */
  const beforeSide = computed(() => {
    void game.mid
    const p = game.pending
    return !!p && !p.replace && !p.reextract && game.side?.versionId !== last()?.versionId
  })

  return { view, on, dismiss, shown, waiting, showAll, linesOf, revealed, beforeSide }
})
