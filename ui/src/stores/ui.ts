// 畫面切換與對話框：首頁 / 遊戲主畫面，邊緣功能都開在對話框裡。

import { defineStore } from 'pinia'
import { ref } from 'vue'

export type DialogName = 'settings' | 'prompts' | 'world' | 'newGame' | 'saves' | 'character' | 'inspect' | 'image' | 'records'

export const useUi = defineStore('ui', () => {
  const screen = ref<'home' | 'game'>('home')
  const dialog = ref<{ name: DialogName; props: Record<string, unknown> } | null>(null)
  const toast = ref('')
  let timer: ReturnType<typeof setTimeout> | undefined

  function open(name: DialogName, props: Record<string, unknown> = {}) {
    dialog.value = { name, props }
  }
  function close() {
    dialog.value = null
  }
  function notify(text: string) {
    toast.value = text
    clearTimeout(timer)
    timer = setTimeout(() => (toast.value = ''), 3200)
  }
  return { screen, dialog, toast, open, close, notify }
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
