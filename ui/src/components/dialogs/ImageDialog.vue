<script setup lang="ts">
import { computed, ref } from 'vue'
import Dialog from '../ui/Dialog.vue'
import GameIcon from '../ui/GameIcon.vue'
import { imageServiceInfo, type ImageServiceId } from '@/services/image/imageInfo'
import { RATING_NAME, SCENE_NOTE_MAX } from '@/services/image/storyboard'
import { jobMeta, useGallery, type ImageMeta } from '@/stores/gallery'
import { useImageSettings } from '@/stores/image'

// 看大圖，以及生成的過程：送去的描述、AI 的思考過程與原始回覆、送給生圖服務的提示詞。
// imgKey 是圖庫裡的一張（可以重畫、改分鏡）；只有 meta 的是失敗的一張
const props = defineProps<{ title?: string; imgKey?: string; meta?: Partial<ImageMeta> }>()
const emit = defineEmits<{ close: [] }>()
const gallery = useGallery()
const image = useImageSettings()

const src = computed(() => (props.imgKey ? gallery.urls[props.imgKey] : null))
const job = computed(() => (props.imgKey ? gallery.jobs[props.imgKey] : undefined))
const rec = computed<Partial<ImageMeta> | undefined>(() => (job.value?.stage === 'error' ? { ...jobMeta(job.value) } : props.imgKey ? gallery.records[props.imgKey] : props.meta))
const own = computed(() => (props.imgKey ? gallery.records[props.imgKey] : undefined))
const working = computed(() => !!job.value && job.value.stage !== 'error')
const canRedraw = computed(() => own.value?.from === 'generate' && !!own.value.prompt)
const serviceName = (id: string) => imageServiceInfo(id as ImageServiceId).name
const canRevise = computed(() => !!own.value?.plan && !!own.value.input && !!image.sceneRoute(!!own.value.adult).pre)
const note = ref('')
async function revise() {
  const text = note.value
  await gallery.revise(props.imgKey!, text)
  if (!job.value) note.value = ''
}
</script>

<template>
  <Dialog :title="title ?? '圖片'" icon="image" width="1000px" @close="emit('close')">
    <img v-if="src" :src="src" :alt="title" class="big" />
    <div v-if="canRedraw" class="acts">
      <button class="small" :disabled="working" data-testid="image-redraw" title="不重寫提示詞，用現在的生圖設定（模型、LoRA）再畫一次" @click="gallery.redraw(imgKey!)"><GameIcon name="refresh" :size="14" />{{ own?.plan ? '同一份分鏡重畫' : '同一份提示詞重畫' }}</button>
      <form v-if="canRevise" class="revise" @submit.prevent="revise">
        <input v-model="note" :maxlength="SCENE_NOTE_MAX" :disabled="working" aria-label="想改的地方" placeholder="想改的地方，例如：改成從窗外看進來" data-testid="image-note" />
        <button class="small" :disabled="working || !note.trim()" data-testid="image-revise">改分鏡</button>
      </form>
    </div>
    <p v-if="job" class="small" :class="working ? 'muted' : 'warn-text'" data-testid="image-job">
      <template v-if="working">{{ job.stage === 'tags' ? '改寫分鏡中…' : '生成中…' }} <button class="small ghost" @click="gallery.cancel(imgKey!)">取消</button></template>
      <template v-else>沒有畫成，留著原本的圖：{{ job.error }}</template>
    </p>
    <p v-if="rec?.service || rec?.plan || rec?.source" class="small muted" data-testid="image-facts">
      <template v-if="rec.plan">分級：{{ RATING_NAME[rec.plan.rating] }} · </template><template v-if="rec.adult !== undefined">{{ rec.adult ? '成人' : '一般' }}路由 · </template><template v-if="rec.source">提示詞：{{ rec.source }}</template><template v-if="rec.service"> · {{ serviceName(rec.service) }}</template><template v-if="rec.seed !== undefined"> · seed {{ rec.seed }}</template>
    </p>
    <details v-if="rec?.semantic" class="small"><summary>給 AI 的描述</summary><p class="pre">{{ rec.semantic }}</p></details>
    <details v-if="rec?.thinking" class="small" data-testid="image-thinking" :open="!src"><summary>AI 的思考過程</summary><p class="pre">{{ rec.thinking }}</p></details>
    <p v-else-if="rec?.reply !== undefined" class="small muted" data-testid="image-no-thinking">這次 AI 沒有回傳思考過程。要看的話，在「插圖提示詞預處理」用的模型來源打開思考與「顯示思考過程」；有些模型本來就不回傳。</p>
    <details v-if="rec?.reply && rec.reply.trim() !== rec.prompt" class="small" data-testid="image-reply" :open="!src"><summary>AI 的原始回覆</summary><p class="pre mono">{{ rec.reply }}</p></details>
    <details v-if="rec?.prompt" class="small" data-testid="image-prompt"><summary>送出的提示詞</summary><p class="pre mono">{{ rec.prompt }}</p></details>
  </Dialog>
</template>

<style scoped>
.big { display: block; max-width: 100%; max-height: 72vh; margin: 0 auto 10px; border-radius: 8px; }
.pre { white-space: pre-wrap; word-break: break-word; }
.acts, .revise { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.acts button { display: inline-flex; align-items: center; gap: 4px; }
.revise { flex: 1 1 280px; flex-wrap: nowrap; }
.revise input { flex: 1; min-width: 0; }
</style>
