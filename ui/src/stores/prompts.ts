// 提示詞組（engine/src/prompts）：存在 localStorage，可以匯出、匯入、還原預設。

import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { defaultPromptSet } from '@engine/prompts/defaults'
import { exportPromptSet, loadPromptSet } from '@engine/prompts/promptset'
import type { PromptSet } from '@engine/prompts/types'

const KEY = 'lustincity.prompts'

function load(): PromptSet {
  try {
    const raw = localStorage.getItem(KEY)
    return loadPromptSet(raw ? JSON.parse(raw) : undefined)
  } catch {
    return defaultPromptSet()
  }
}

export const usePrompts = defineStore('prompts', () => {
  const set = ref<PromptSet>(load())

  watch(set, () => {
    try {
      localStorage.setItem(KEY, exportPromptSet(set.value))
    } catch {
      // 寫不進去：只在本次有效
    }
  }, { deep: true })

  /** 給引擎用的乾淨副本（引擎不能拿到 Vue 的 Proxy） */
  const snapshot = (): PromptSet => loadPromptSet(JSON.parse(JSON.stringify(set.value)))

  function importJson(text: string) {
    set.value = loadPromptSet(JSON.parse(text))
  }

  function reset() {
    set.value = defaultPromptSet()
  }

  return { set, snapshot, importJson, reset, exportJson: () => exportPromptSet(set.value) }
})
