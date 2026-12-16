<script setup lang="ts">
import { computed } from 'vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import { AUTO_SLOT, useGame } from '@/stores/game'
import { useSettings } from '@/stores/settings'
import { useUi } from '@/stores/ui'
import { useWorld } from '@/stores/world'

// 首頁：標題、繼續 / 新遊戲 / 讀檔，以及設定、世界書、提示詞
const game = useGame()
const ui = useUi()
const settings = useSettings()
const world = useWorld()
const VERSION = __APP_VERSION__

const latest = computed(() => [...game.saves].sort((a, b) => b.savedAt - a.savedAt)[0])

async function continueGame() {
  const s = latest.value
  if (!s) return
  const err = await game.load(s.slot)
  if (err) return ui.notify(err)
  ui.screen = 'game'
}
const when = (t: number) => new Date(t).toLocaleString('zh-TW', { hour12: false })
</script>

<template>
  <main class="home">
    <div class="skyline" aria-hidden="true">
      <span v-for="i in 28" :key="i" :style="{ height: `${18 + ((i * 37) % 62)}%`, animationDelay: `${(i % 7) * 0.6}s` }" />
    </div>
    <section class="hero">
      <p class="eyebrow">{{ world.merged.meta.city || '滬海市' }} · {{ world.merged.meta.era }}</p>
      <h1>魔都迷途</h1>
      <p class="tagline">一棟樓就是一座城市。樓層即階層，門禁卡決定你能去哪裡。</p>

      <nav class="menu">
        <button v-if="latest && game.savesReady" class="primary big" @click="continueGame">
          <GameIcon name="play" />繼續遊戲
          <small>{{ latest.slot === AUTO_SLOT ? '自動存檔' : latest.title }} · 第 {{ latest.turn }} 輪 · {{ latest.location }}</small>
        </button>
        <button :class="latest || !game.savesReady ? 'big' : 'primary big'" @click="ui.screen = 'newGame'"><GameIcon name="sparkles" />新遊戲</button>
        <button class="big" :disabled="!game.savesReady || !game.saves.length" @click="ui.open('saves', { mode: 'load' })"><GameIcon name="load" />讀取存檔</button>
      </nav>

      <nav class="tools">
        <button class="ghost" @click="ui.open('settings')"><GameIcon name="settings" />設定</button>
        <button class="ghost" @click="ui.screen = 'world'"><GameIcon name="globe" />世界書</button>
        <button class="ghost" @click="ui.screen = 'prompts'"><GameIcon name="notes" />提示詞</button>
      </nav>

      <p v-if="!settings.ready()" class="hint">
        <GameIcon name="info" :size="15" /> 還沒設定 AI 服務：到「設定」填入 API key 與模型，才能開始敘事。
      </p>
      <p v-if="latest" class="small muted">上次存檔：{{ when(latest.savedAt) }}</p>
    </section>
    <footer class="ver small muted">v{{ VERSION }} · 所有角色皆為成年人（18 歲以上）</footer>
  </main>
</template>

<style scoped>
.home {
  position: relative; min-height: 100%; display: grid; place-items: center; overflow: hidden;
  background: radial-gradient(ellipse at 50% 120%, #ff5fa233, transparent 60%), radial-gradient(ellipse at 80% -10%, #4fd6e022, transparent 50%), var(--bg);
}
.skyline { position: absolute; inset: auto 0 0 0; height: 46%; display: flex; align-items: flex-end; gap: 6px; padding: 0 2%; opacity: 0.55; pointer-events: none; }
.skyline span {
  flex: 1; background: linear-gradient(180deg, #2a1d3d, #120c1b);
  border-top: 2px solid #ff5fa255;
  background-image: radial-gradient(#ffd27a 1px, transparent 1.5px);
  background-size: 9px 13px;
  background-color: #160f22;
  animation: flicker 6s infinite;
}
@keyframes flicker { 0%, 100% { filter: brightness(1); } 50% { filter: brightness(0.7); } }
.hero { position: relative; text-align: center; padding: 40px 24px 120px; max-width: 560px; }
.eyebrow { letter-spacing: 0.4em; color: var(--accent-2); font-size: var(--fs-sm); margin: 0; }
h1 {
  font-size: clamp(3rem, 10vw, 5.5rem); margin: 4px 0; letter-spacing: 0.15em;
  color: #ffe6f1; text-shadow: 0 0 18px #ff5fa2, 0 0 42px #ff5fa288;
}
.tagline { color: var(--muted); margin-bottom: 28px; }
.menu { display: grid; gap: 10px; justify-items: stretch; max-width: 340px; margin: 0 auto 18px; }
.big { justify-content: center; padding: 10px 18px; font-size: var(--fs-lg); flex-direction: row; flex-wrap: wrap; }
.big small { width: 100%; font-size: var(--fs-xs); font-weight: 400; opacity: 0.8; }
.tools { display: flex; justify-content: center; gap: 8px; flex-wrap: wrap; }
.hint { color: var(--warn); font-size: var(--fs-sm); margin-top: 18px; display: flex; gap: 6px; align-items: center; justify-content: center; }
.ver { position: absolute; bottom: 10px; width: 100%; text-align: center; }
</style>
