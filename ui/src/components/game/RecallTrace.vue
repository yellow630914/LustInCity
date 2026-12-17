<script setup lang="ts">
import { computed, ref } from 'vue'
import type { RecallTrace } from '@engine/prompts/compose'
import { RECALL_MIN_SCORE } from '@engine/pipeline/memory'

// 檢視用：每一輪送了哪些記憶給 AI（照引擎給的順序顯示，不重算）
const props = defineProps<{ recall: RecallTrace }>()
const onlyIncluded = ref(false)

const STATUS = { included: '載入', covered: '已涵蓋', low: '分數太低', budget: '預算不夠', filtered: '被過濾' } as const
const KIND: Record<string, string> = { record: '紀要', fact: '事實', entity: '人物', chapter: '章節', knowledge: '知識' }
const loaded = computed(() => props.recall.items.filter((i) => i.status === 'included').length)
const shown = computed(() => (onlyIncluded.value ? props.recall.items.filter((i) => i.status === 'included') : props.recall.items))
const list = (a: string[]) => (a.length ? a.join('、') : '無')
const f2 = (n: number) => n.toFixed(2)
const partsTitle = (p: RecallTrace['items'][number]['parts']) =>
  `相關 ${f2(p.relevance)} · 重要 ${f2(p.importance)} · 新近 ${f2(p.recency)} · 人物 ${f2(p.entity)}`
</script>

<template>
  <details class="brief recall" data-testid="recall" open>
    <summary>送出的記憶（載入 {{ loaded }}／候選 {{ recall.items.length }}）</summary>
    <p class="small muted query" data-testid="recall-query">
      回想線索：{{ list(recall.query.focus) }} · 在場：{{ list(recall.query.present) }} · 提到：{{ list(recall.query.mentioned) }} · 地點：{{ recall.query.location || '無' }}
    </p>
    <label class="small only"><input v-model="onlyIncluded" type="checkbox" /> 只看載入的</label>
    <ol class="items small">
      <li v-for="it in shown" :key="it.id" class="item" :class="it.status" data-testid="recall-item" :data-status="it.status" :data-id="it.id">
        <span class="tag status" :title="it.status === 'low' ? `分數不到 ${RECALL_MIN_SCORE}（RECALL_MIN_SCORE），沒有載入` : undefined">{{ STATUS[it.status] }}<template v-if="it.status === 'filtered' && it.by">（{{ it.by }}）</template></span>
        <span class="tag">{{ KIND[it.kind] ?? it.kind }}</span>
        <span v-if="it.pinned" class="tag">釘選</span>
        <span class="score" :title="partsTitle(it.parts)">{{ f2(it.score) }}</span>
        <span class="preview">{{ it.preview }}</span>
        <span v-if="it.reasons.length" class="reasons muted">{{ it.reasons.join('、') }}</span>
      </li>
    </ol>
  </details>
</template>

<style scoped>
.query { margin: 4px 0; word-break: break-word; }
.only { display: inline-block; margin: 2px 0 6px; }
.items { margin: 0; padding-left: 22px; }
.item { padding: 3px 0; border-bottom: 1px solid var(--border); word-break: break-word; overflow-wrap: anywhere; opacity: .6; }
.item.included { opacity: 1; }
.tag { display: inline-block; margin-right: 6px; padding: 0 5px; border: 1px solid var(--border); border-radius: var(--radius); font-size: var(--fs-sm); }
.included .status { color: var(--accent-2); border-color: var(--accent-2); }
.score { margin-right: 6px; font-variant-numeric: tabular-nums; cursor: help; }
.reasons { display: block; font-size: var(--fs-sm); }
</style>
