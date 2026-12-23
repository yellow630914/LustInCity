<script setup lang="ts">
import type { AppBlock, AppButton } from '@engine/kernel/device'

defineProps<{ block: Extract<AppBlock, { kind: 'profile' }>; editing?: boolean }>()
const emit = defineEmits<{ press: [button: AppButton] }>()
</script>

<template>
  <section class="profile" data-testid="profile">
    <span class="av" aria-hidden="true">{{ block.name.slice(0, 1) }}</span>
    <h4>{{ block.name }}</h4>
    <p v-if="block.text" class="small">{{ block.text }}</p>
    <button v-if="block.link" class="ghost small link" @click="emit('press', block.link)">{{ block.link.label }}</button>
    <dl>
      <div v-for="c in block.counts" :key="c.label" :data-testid="`profile-${c.label}`"><dt class="xs muted">{{ c.label }}</dt><dd>{{ c.value }}</dd></div>
    </dl>
    <p v-if="block.buttons?.length" class="btns">
      <template v-for="(b, i) in block.buttons" :key="i">
        <button v-if="editing || b.run !== 'edit'" class="small" :class="[b.tone, { off: b.disabled }]" @click="emit('press', b)">{{ b.label }}</button>
      </template>
    </p>
  </section>
</template>

<style scoped>
.profile { display: grid; justify-items: center; gap: 4px; text-align: center; }
.av { display: grid; place-items: center; width: 62px; height: 62px; border-radius: 50%; background: var(--panel-2); border: 2px solid var(--accent); color: var(--title); font-size: 24px; font-weight: 700; }
h4 { margin: 2px 0 0; color: var(--title); }
p { margin: 0; overflow-wrap: anywhere; }
.link { border: 0; color: var(--accent-2); }
dl { display: flex; flex-wrap: wrap; justify-content: center; gap: 4px 22px; margin: 4px 0; }
dl div { display: flex; flex-direction: column-reverse; }
dd { margin: 0; font-weight: 700; font-variant-numeric: tabular-nums; }
.btns { display: flex; flex-wrap: wrap; gap: 6px; justify-content: center; }
.off { opacity: 0.45; }
</style>
