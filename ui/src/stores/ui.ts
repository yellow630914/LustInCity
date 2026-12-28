// 畫面切換與對話框：首頁 / 遊戲 / 新遊戲 / 世界書 / 提示詞各自一個畫面，其餘開在對話框裡。

import { defineStore } from 'pinia'
import { ref } from 'vue'
import { useDevice } from './device'
import { useGame } from './game'

export type DialogName = 'settings' | 'saves' | 'character' | 'inspect' | 'image' | 'records' | 'panel' | 'map' | 'routine' | 'hero' | 'spots'

const OPEN_KEY = 'lustincity.ui.openGroups'
function readOpen(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []
  } catch {
    return []
  }
}

const TAB_KEY = 'lustincity.ui.statusTab'
function readTab(): string {
  try {
    return localStorage.getItem(TAB_KEY) ?? ''
  } catch {
    return ''
  }
}

export const useUi = defineStore('ui', () => {
  const screen = ref<'home' | 'game' | 'newGame' | 'world' | 'prompts'>('home')
  const dialog = ref<{ name: DialogName; props: Record<string, unknown> } | null>(null)
  const toast = ref('')
  /** 狀態欄中玩家展開過的摺疊群組（重新整理後保持；不進存檔） */
  const openGroups = ref<string[]>(readOpen())
  function toggleGroup(id: string, open: boolean) {
    const set = new Set(openGroups.value)
    if (open) set.add(id)
    else set.delete(id)
    openGroups.value = [...set]
    try { localStorage.setItem(OPEN_KEY, JSON.stringify(openGroups.value)) } catch { /* 沒有儲存空間就只在這次有效 */ }
  }
  /** 狀態欄目前開的頁籤（分頁 id；重新整理後保持；不進存檔） */
  const statusTab = ref(readTab())
  function setStatusTab(id: string) {
    statusTab.value = id
    try { localStorage.setItem(TAB_KEY, id) } catch { /* 沒有儲存空間就只在這次有效 */ }
  }
  let timer: ReturnType<typeof setTimeout> | undefined

  function open(name: DialogName, props: Record<string, unknown> = {}) {
    // 主角不在人物對話框裡：所有指向主角的入口都開主角頁
    if (name === 'character' && props.id === 'pc') return open('hero')
    dialog.value = { name, props }
  }
  function close() {
    dialog.value = null
  }
  /** 打開一個面板：在裝置裡就開到那個 App，是主角頁的分頁就開主角頁，否則開對話框 */
  function openPanel(id: string) {
    if (useDevice().openPanel(id)) return
    if (useGame().panels('game').some((p) => p.id === id && p.hero)) open('hero', { tab: `panel:${id}` })
    else open('panel', { id })
  }
  /** 主輸入框的文字（裝置的「送出」與「放進輸入框」共用） */
  const draft = ref('')
  function notify(text: string) {
    toast.value = text
    clearTimeout(timer)
    timer = setTimeout(() => (toast.value = ''), 3200)
  }
  return { screen, dialog, toast, openGroups, toggleGroup, statusTab, setStatusTab, open, openPanel, close, draft, notify }
})

/** 下載一段文字成檔案 */
export function downloadText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** 選一個檔案讀成文字 */
export function pickTextFile(accept = '.json,application/json'): Promise<{ name: string; text: string } | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.onchange = async () => {
      const f = input.files?.[0]
      resolve(f ? { name: f.name, text: await f.text() } : null)
    }
    input.click()
  })
}
