<script setup lang="ts">
import type { AppBlock } from '@engine/kernel/device'

// 尺度條：幾格、線畫在格與格之間（at＝從第幾格起）、白點是現在
defineProps<{ block: Extract<AppBlock, { kind: 'gauge' }> }>()
</script>

<template>
  <section class="gauge" data-testid="gauge">
    <div class="labs">
      <span v-for="(l, i) in block.lines" :key="i" class="lab xs" :class="l.tone" :style="{ left: `${((l.at - 1) / block.steps) * 100}%` }">{{ l.label }}</span>
    </div>
    <div class="cells" role="img" :aria-label="block.text">
      <i v-for="n in block.steps" :key="n" :class="[...block.lines.filter((l) => n >= l.at).map((l) => l.tone), { last: n === block.steps }]" />
      <b v-for="(l, i) in block.lines" :key="`l${i}`" class="line" :class="l.tone" :style="{ left: `${((l.at - 1) / block.steps) * 100}%` }" />
      <em v-if="block.at" class="now" data-testid="gauge-now" :style="{ left: `${((block.at - 0.5) / block.steps) * 100}%` }" />
    </div>
    <p class="small muted">{{ block.text }}</p>
  </section>
</template>

<style scoped>
.labs { position: relative; height: 1.3em; margin-bottom: 8px; }
.lab { position: absolute; transform: translateX(-50%); white-space: nowrap; }
.lab.warn { color: var(--warn); }
.lab.danger { color: var(--danger); }
.cells { position: relative; display: flex; height: 14px; border-radius: 7px; background: var(--panel-2); overflow: visible; }
i { flex: 1; border-right: 1px solid var(--bg); }
i:first-child { border-radius: 7px 0 0 7px; }
i.last { border-radius: 0 7px 7px 0; border: 0; }
i.warn { background: color-mix(in srgb, var(--warn) 35%, var(--panel-2)); }
i.danger { background: color-mix(in srgb, var(--danger) 45%, var(--panel-2)); }
.line { position: absolute; top: -4px; bottom: -4px; width: 2px; margin-left: -1px; }
.line.warn { background: var(--warn); }
.line.danger { background: var(--danger); }
.now { position: absolute; top: 2px; width: 10px; height: 10px; margin-left: -5px; border-radius: 50%; background: var(--title); box-shadow: 0 0 6px var(--title); }
p { margin: 6px 0 0; }
</style>
