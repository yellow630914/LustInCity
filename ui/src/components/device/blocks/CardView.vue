<script setup lang="ts">
import { computed } from 'vue'
import type { AppButton, AppCard } from '@engine/kernel/device'
import GameIcon from '@/components/ui/GameIcon.vue'
import PicView from '../PicView.vue'

// 一則內容。版面只改樣子：tile（雙欄、房間）、full（清單、單篇）、reel（一屏一則）、thumb（格子）
const props = defineProps<{ card: AppCard; variant: 'tile' | 'full' | 'reel' | 'thumb'; editing?: boolean }>()
const emit = defineEmits<{ press: [button: AppButton]; open: [] }>()
const buttons = computed(() => (props.card.buttons ?? []).filter((b) => props.editing || b.run !== 'edit'))
const counts = computed(() => {
  const c = props.card.counts ?? {}
  return ([['view', 'eye'], ['like', 'heart'], ['comment', 'message'], ['share', 'share']] as const)
    .filter(([k]) => c[k] !== undefined)
    .map(([k, icon]) => ({ k, icon: icon === 'share' ? ('redo' as const) : icon, n: c[k]!.toLocaleString() }))
})
const openIt = () => { if (props.card.open && !props.card.locked) emit('open') }
</script>

<template>
  <article class="card" :class="[variant, { link: card.open }]" data-testid="card" :data-id="card.id" :tabindex="card.open ? 0 : undefined" @click="openIt" @keydown.enter.self="openIt">
    <header v-if="card.who && (variant === 'full' || variant === 'reel')" class="who">
      <span class="av" aria-hidden="true">{{ card.who.name.slice(0, 1) }}</span>
      <span class="grow"><b>{{ card.who.name }}</b><span class="xs muted">{{ [card.at, card.who.text].filter(Boolean).join('・') }}</span></span>
    </header>
    <div v-if="card.pic" class="media" :class="{ locked: card.locked }">
      <PicView :pic="card.pic" :thumb="variant === 'thumb'" :bare="variant === 'thumb' || variant === 'reel' || card.pic.text === card.text" :ratio="variant === 'full' ? '16 / 11' : variant === 'thumb' ? '1 / 1' : variant === 'reel' ? 'auto' : '4 / 5'" />
      <span v-if="card.live !== undefined" class="live" :class="{ low: card.pic.badge }"><i />直播中 {{ card.live }}</span>
      <div v-if="card.locked" class="lock">
        <GameIcon name="lock" :size="22" />
        <button class="small" :class="{ off: card.locked.disabled }" @click.stop="emit('press', card.locked)">{{ card.locked.label }}</button>
      </div>
    </div>
    <div class="meta">
      <span v-if="card.live !== undefined && !card.pic" class="live flat"><i />直播中 {{ card.live }}</span>
      <p v-if="card.text && variant !== 'thumb'" class="text">{{ card.text }}</p>
      <p v-if="card.tags?.length && variant !== 'thumb'" class="tags xs">{{ card.tags.map((t) => `#${t}`).join(' ') }}</p>
      <p v-if="card.who && variant === 'tile'" class="by xs muted"><span class="av sm" aria-hidden="true">{{ card.who.name.slice(0, 1) }}</span><span class="name">{{ card.who.name }}</span><span>{{ card.at }}</span></p>
      <p v-if="variant !== 'thumb' && (counts.length || buttons.length || card.liked || (card.at && !card.who))" class="acts xs">
        <span v-if="card.at && !card.who" class="muted">{{ card.at }}</span>
        <span v-for="c in counts" :key="c.k" class="count muted" :class="{ liked: c.k === 'like' && card.liked }" :data-count="c.k"><GameIcon :name="c.icon" :size="12" />{{ c.n }}</span>
        <button v-for="(b, i) in buttons" :key="i" class="small ghost act" :class="[b.tone, { off: b.disabled }]" :aria-disabled="b.disabled ? 'true' : undefined" @click.stop="emit('press', b)">{{ b.label }}</button>
      </p>
    </div>
  </article>
</template>

<style scoped>
.card { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; overflow: hidden; min-width: 0; }
.link { cursor: pointer; }
.card:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
p { margin: 0; overflow-wrap: anywhere; }
.who { display: flex; align-items: center; gap: 8px; padding: 8px 10px 6px; }
.grow { min-width: 0; flex: 1; }
.grow > * { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.av { display: inline-grid; place-items: center; flex: none; width: 30px; height: 30px; border-radius: 50%; background: var(--panel-2); border: 1px solid var(--border); color: var(--title); font-size: var(--fs-sm); font-weight: 700; }
.av.sm { width: 18px; height: 18px; font-size: 10px; }
.media { position: relative; }
.locked :deep(.art), .locked :deep(img) { filter: blur(14px) brightness(0.6); }
.locked :deep(.cap) { display: none; }
.tile :deep(.cap) { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.lock { position: absolute; inset: 0; display: grid; place-content: center; justify-items: center; gap: 8px; }
.live { position: absolute; left: 6px; top: 6px; display: inline-flex; align-items: center; gap: 4px; font-size: var(--fs-xs); background: #000a; padding: 0 7px; border-radius: 4px; }
.live.low { top: 30px; }
.live.flat { position: static; }
.live i { width: 6px; height: 6px; border-radius: 50%; background: var(--danger); }
.meta { padding: 5px 8px 6px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 3px; }
.text { font-size: var(--fs-sm); line-height: 1.45; white-space: pre-wrap; }
.tile .text { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.tags { color: var(--accent-2); }
.by { display: flex; align-items: center; gap: 5px; }
.name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.acts { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; }
.count { display: inline-flex; align-items: center; gap: 3px; }
.count.liked { color: var(--accent); }
.act { padding: 1px 6px; font-size: var(--fs-xs); border: 1px solid var(--border); }
.act:first-of-type { margin-left: auto; }
.thumb { border-radius: 4px; }
.thumb .meta { display: none; }
.reel { position: relative; height: 100%; border: 0; border-radius: 0; scroll-snap-align: start; scroll-snap-stop: always; }
.reel .live { top: 52px; }
/* 一屏一則的作者列蓋在圖上緣：出圖按鈕往下讓 */
.reel :deep(.drawbox) { top: 56px; }
.reel .who { position: absolute; top: 0; left: 0; right: 0; z-index: 1; background: linear-gradient(#000a, transparent); }
.reel .media { position: absolute; inset: 0; }
.reel .media :deep(.pic), .reel .media :deep(.frame) { height: 100%; }
.reel .meta { position: absolute; left: 0; right: 0; bottom: 0; z-index: 1; padding: 50px 12px 12px; background: linear-gradient(transparent, #000d); }
.off { opacity: 0.45; }
</style>
