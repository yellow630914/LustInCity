<script setup lang="ts">
import { computed, ref } from 'vue'
import Dialog from '../ui/Dialog.vue'
import GameIcon from '../ui/GameIcon.vue'
import { paragraphsOf, SCENE_MAX, SCENE_NOTE_MAX } from '@/services/image/storyboard'
import { sceneKey, useGallery } from '@/stores/gallery'
import { useGame } from '@/stores/game'

// 自己選要畫哪幾段（ADR 0083，照 ElondiaRPG 的手動分段插圖）。已經有圖的預先選好；
// 只畫新選的，寫了要求的重畫，取消的刪掉
const props = defineProps<{ versionId: string }>()
const emit = defineEmits<{ close: [] }>()
const game = useGame()
const gallery = useGallery()

const paragraphs = computed(() => paragraphsOf(game.view?.state.narrative.find((n) => n.versionId === props.versionId)?.body ?? ''))
const key = sceneKey(game.gameId, props.versionId)
const have = [...gallery.spotsOf(key, paragraphs.value.length).keys()]
const picked = ref<number[]>([...have])
const notes = ref<Record<number, string>>({})
const noted = (i: number) => !!notes.value[i]?.trim()
const on = (i: number) => picked.value.includes(i)
const full = computed(() => picked.value.length >= SCENE_MAX)
const draws = computed(() => picked.value.filter((i) => !have.includes(i) || noted(i)).length)
const removed = computed(() => have.filter((i) => !on(i)).length)

function toggle(i: number) {
  if (on(i)) picked.value = picked.value.filter((x) => x !== i)
  else if (!full.value) picked.value = [...picked.value, i]
}
const label = (i: number) => (!on(i) ? (have.includes(i) ? '會刪掉，按一下留著' : '畫這一段') : !have.includes(i) ? '會畫這一段' : noted(i) ? '有插圖，照要求重畫' : '有插圖，留著')
function draw() {
  void game.drawScene(props.versionId, undefined, { after: [...picked.value], notes: Object.fromEntries(picked.value.filter(noted).map((i) => [i, notes.value[i]!.trim()])) })
  emit('close')
}
</script>

<template>
  <Dialog title="選要畫的段落" icon="image" @close="emit('close')">
    <p class="small muted">一段畫一張，最多 {{ SCENE_MAX }} 張。</p>
    <ol class="paras">
      <li v-for="(p, i) in paragraphs" :key="i" :class="{ on: on(i) }" data-testid="spot">
        <p>{{ p }}</p>
        <button type="button" class="small" :class="{ primary: on(i) && !have.includes(i) }" :aria-pressed="on(i)" :disabled="!on(i) && full" @click="toggle(i)"><GameIcon :name="on(i) ? 'check' : 'image'" :size="14" />{{ label(i) }}</button>
        <input v-if="on(i)" v-model="notes[i]" class="small" :maxlength="SCENE_NOTE_MAX" :aria-label="`第 ${i + 1} 段想怎麼畫`" :placeholder="have.includes(i) ? '想重畫就寫一句，例如：改成從背後看' : '（可不填）想怎麼畫，例如：鏡頭拉遠'" />
      </li>
    </ol>
    <template #footer>
      <span class="small muted sum">已選 {{ picked.length }} 段<template v-if="removed">，會刪掉 {{ removed }} 張</template></span>
      <button class="primary small" data-testid="spots-draw" :disabled="!draws && !removed" @click="draw">{{ draws ? `畫 ${draws} 張` : '套用' }}</button>
    </template>
  </Dialog>
</template>

<style scoped>
.paras { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 8px; }
li { padding: 8px 12px; border: 1px solid var(--border); border-radius: 8px; display: flex; flex-wrap: wrap; gap: 6px 8px; align-items: center; }
li.on { border-color: var(--accent); }
li p { margin: 0; flex: 1 1 100%; line-height: 1.7; overflow-wrap: anywhere; }
li button { display: inline-flex; align-items: center; gap: 4px; }
li input { flex: 1 1 220px; min-width: 0; }
.sum { margin-right: auto; }
</style>
