<script setup lang="ts">
import { computed, ref } from 'vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import Hint from '@/components/ui/Hint.vue'
import { MINUTES_PER_DAY } from '@engine/core/types'
import { useWorld } from '@/stores/world'
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'

// 開新局：主角的名字、年齡、稱呼與外貌（分部位的文字欄，15 章），開局地點與時間
const world = useWorld()
const game = useGame()
const ui = useUi()
const w = world.world()
const start = w.start

const locations = Object.values(w.locations)
const name = ref(start?.protagonist.name ?? '')
const age = ref(start?.protagonist.age ?? 22)
const pronouns = ref(start?.protagonist.pronouns ?? '她')
const locationId = ref(start?.locationId ?? locations[0]?.id ?? '')
const day = ref(Math.floor((start?.time ?? 540) / MINUTES_PER_DAY) + 1)
const hour = ref(Math.floor(((start?.time ?? 540) % MINUTES_PER_DAY) / 60))

// 預設角色的描述整段放在「其他」，玩家也可以分欄填
const fields = ref({ height: '', body: '', skin: '', features: '', background: start?.protagonist.description ?? '' })
const FIELDS: { id: keyof typeof fields.value; label: string; placeholder: string; rows?: number }[] = [
  { id: 'height', label: '身高', placeholder: '例：165 公分' },
  { id: 'body', label: '體型', placeholder: '例：纖細，腿很長' },
  { id: 'skin', label: '膚色', placeholder: '例：白皙' },
  { id: 'features', label: '特徵', placeholder: '髮型、五官、氣質、讓人記得的地方', rows: 2 },
  { id: 'background', label: '背景與其他', placeholder: '來歷、處境、個性、為什麼會在這座城市', rows: 5 },
]
const description = computed(() => {
  const f = fields.value
  return [
    f.height && `身高：${f.height}`,
    f.body && `體型：${f.body}`,
    f.skin && `膚色：${f.skin}`,
    f.features && `特徵：${f.features}`,
    f.background,
  ].filter(Boolean).join('\n')
})

const error = ref('')
const autoStart = ref(game.aiReady)

function cancel() {
  ui.screen = game.session ? 'game' : 'home'
}

async function start_() {
  error.value = ''
  if (!name.value.trim()) {
    error.value = '請填主角的名字'
    return
  }
  const err = game.newGame({
    name: name.value.trim(),
    age: Number(age.value),
    pronouns: pronouns.value.trim() || '她',
    description: description.value,
    locationId: locationId.value,
    time: (Math.max(1, day.value) - 1) * MINUTES_PER_DAY + Math.min(23, Math.max(0, hour.value)) * 60,
  })
  if (err) {
    error.value = err
    return
  }
  ui.screen = 'game'
  if (autoStart.value && game.aiReady) await game.send('')
}
</script>

<template>
  <div class="page"><div class="page-inner narrow">
    <header class="page-head"><h2><GameIcon name="sparkles" :size="20" />新的故事</h2></header>
    <p class="muted small">{{ w.meta.name }}：{{ w.meta.description }}</p>
    <div class="grid">
      <div class="row">
        <label class="lab grow">名字<input v-model="name" /></label>
        <label class="lab">年齡<input v-model.number="age" type="number" min="18" max="99" class="num" /></label>
        <label class="lab">稱呼<select v-model="pronouns"><option>她</option><option>他</option><option>祂</option></select></label>
      </div>
      <label v-for="f in FIELDS" :key="f.id" class="lab">{{ f.label }}
        <textarea v-if="f.rows" v-model="fields[f.id]" :rows="f.rows" :placeholder="f.placeholder" />
        <input v-else v-model="fields[f.id]" :placeholder="f.placeholder" />
      </label>
      <div class="row">
        <label class="lab grow">開局地點<select v-model="locationId"><option v-for="l in locations" :key="l.id" :value="l.id">{{ l.name }}</option></select></label>
        <label class="lab">第幾天<input v-model.number="day" type="number" min="1" class="num" /></label>
        <label class="lab">幾點<input v-model.number="hour" type="number" min="0" max="23" class="num" /></label>
      </div>
      <label class="check small"><input v-model="autoStart" type="checkbox" :disabled="!game.aiReady" />開局後直接寫出第一段
        <Hint :text="game.aiReady ? '不勾的話，進入遊戲後自己輸入第一個行動。' : '還沒設定 AI 服務，進入遊戲後再設定。'" />
      </label>
    </div>
    <footer class="page-foot">
      <span v-if="error" class="warn-text small grow">{{ error }}</span>
      <button class="ghost" @click="cancel()">取消</button>
      <button class="primary" @click="start_"><GameIcon name="play" :size="15" />開始</button>
    </footer>
  </div></div>
</template>

<style scoped>
.grid { gap: 10px; }
.num { width: 80px; }
textarea { width: 100%; resize: vertical; }
</style>
