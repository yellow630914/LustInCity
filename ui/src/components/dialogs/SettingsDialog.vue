<script setup lang="ts">
import { computed, ref } from 'vue'
import Dialog from '../ui/Dialog.vue'
import GameIcon from '../ui/GameIcon.vue'
import Hint from '../ui/Hint.vue'
import ModelSourceEditor from '../settings/ModelSourceEditor.vue'
import ImageSettings from '../settings/ImageSettings.vue'
import SwitchList from '../ui/SwitchList.vue'
import StoryPrefFields from '../ui/StoryPrefFields.vue'
import { AI_FEATURES, SOURCE_MAX, useSettings } from '@/stores/settings'
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'
import { useWorld } from '@/stores/world'
import { DEFAULT_SCAN_DEPTH, SCAN_DEPTH_MAX } from '@engine/world/lore'

// 設定：AI 服務（模型來源 + 功能分配，照 ElondiaRPG 的設定頁）、插圖生成、顯示
const emit = defineEmits<{ close: [] }>()
const settings = useSettings()
const game = useGame()
const worldStore = useWorld()
const worldDepth = computed(() => game.view?.world.scanDepth ?? worldStore.world().scanDepth ?? DEFAULT_SCAN_DEPTH)
const useDefaultDepth = computed({
  get: () => settings.scanDepth === null,
  set: (v: boolean) => settings.setScanDepth(v ? null : worldDepth.value),
})
function onDepth(e: Event) {
  const n = (e.target as HTMLInputElement).valueAsNumber
  if (Number.isFinite(n)) settings.setScanDepth(n)
}

const PAGES = computed(() => [
  { id: 'models', label: 'AI 服務', icon: 'settings' },
  { id: 'images', label: '插圖生成', icon: 'image' },
  { id: 'display', label: '顯示', icon: 'eye' },
  ...(game.switches.length || game.storyPrefs ? [{ id: 'game', label: '這一局', icon: 'sliders' } as const] : []),
] as const)
type PageId = 'models' | 'images' | 'display' | 'game'
const page = ref<PageId>('models')
function setSwitch(id: string, on: boolean) {
  const why = game.instant({ type: 'set_switch', params: { id, on } })
  if (why) useUi().notify(why)
}

function dropDirection() {
  const why = game.instant({ type: 'drop_direction', params: {} })
  if (why) useUi().notify(why)
}

const source = ref(0)
function addSource() {
  const i = settings.addSource()
  if (i >= 0) source.value = i
}
function removeSource() {
  const s = settings.sources[source.value]
  if (!s) return
  const used = AI_FEATURES.filter((f) => settings.routes[f.id] === source.value).map((f) => f.name)
  const first = settings.sources[source.value === 0 ? 1 : 0]!.name
  if (!confirm(`刪除「${s.name}」？${used.length ? `用它的功能（${used.join('、')}）會改用「${first}」。` : ''}`)) return
  settings.removeSource(source.value)
  source.value = Math.min(source.value, settings.sources.length - 1)
}
</script>

<template>
  <Dialog title="設定" icon="settings" width="860px" @close="emit('close')">
    <nav class="row tabs pages">
      <button v-for="p in PAGES" :key="p.id" :class="{ active: page === p.id }" @click="page = p.id"><GameIcon :name="p.icon" :size="15" />{{ p.label }}</button>
    </nav>

    <template v-if="page === 'models'">
      <section class="panel">
        <h3 class="head"><GameIcon name="settings" :size="18" />模型來源
          <Hint text="可以設定多個模型來源（例如一個擅長寫作的模型、一個便宜快速的模型），再在下方指定每個功能用哪一個。API key 只存在這個瀏覽器的 localStorage，請求直接從瀏覽器送往你選擇的服務。請勿在共用電腦上保存 key。" />
        </h3>
        <nav class="row tabs">
          <button v-for="(s, i) in settings.sources" :key="i" :class="{ active: source === i }" @click="source = i">
            <span class="dot" :class="{ ready: settings.sourceReady(i) }" :title="settings.sourceReady(i) ? '已設定' : '未設定'" />{{ s.name }}
          </button>
          <button v-if="settings.sources.length < SOURCE_MAX" class="ghost" title="新增一個來源（先複製來源 1 的服務與 key）" @click="addSource">＋ 新增來源</button>
        </nav>
        <ModelSourceEditor :key="`${source}-${settings.sources.length}`" :index="source" />
        <div v-if="settings.sources.length > 1" class="row">
          <button class="ghost small danger" @click="removeSource"><GameIcon name="trash" :size="14" />刪除「{{ settings.sources[source]?.name }}」</button>
        </div>
      </section>

      <section class="panel">
        <h3 class="head"><GameIcon name="shuffle" :size="18" />功能分配
          <Hint text="只有「敘事正文」會寫出正文，適合用寫作能力好的模型；其他功能只輸出 JSON，可以改用便宜、快速的模型。請確認來源的使用政策允許成人內容，不允許時模型可能拒絕生成。" />
        </h3>
        <table class="routes small">
          <tbody>
            <tr v-for="f in AI_FEATURES" :key="f.id">
              <td class="name"><GameIcon :name="f.prose ? 'edit' : 'code'" :size="14" /> {{ f.name }}</td>
              <td>
                <select v-model.number="settings.routes[f.id]">
                  <option v-for="(s, i) in settings.sources" :key="i" :value="i">{{ s.name }}{{ settings.sourceReady(i) ? '' : '（未設定）' }}</option>
                </select>
              </td>
              <td class="muted">{{ f.desc }}</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section class="panel">
        <h3 class="head"><GameIcon name="book" :size="18" />世界書</h3>
        <label class="row small"><input v-model="useDefaultDepth" type="checkbox" data-testid="scan-depth-default" />用世界的預設（{{ worldDepth }}）</label>
        <label class="lab small">掃描最近幾輪正文
          <input type="number" :min="0" :max="SCAN_DEPTH_MAX" step="1" :value="settings.scanDepth ?? worldDepth" :disabled="useDefaultDepth" data-testid="scan-depth" @change="onDepth" />
        </label>
        <p class="small muted">世界書的關鍵字會在玩家這一輪的話、回想線索、目前地點，以及最近幾輪的正文裡找。0＝不看正文；數字越大越容易觸發，也越佔 prompt。</p>
      </section>
    </template>

    <ImageSettings v-else-if="page === 'images'" />

    <section v-else-if="page === 'game'" class="panel">
      <h3 class="head"><GameIcon name="sliders" :size="18" />這一局</h3>
      <p class="small muted">跟著這一局的存檔，改了立刻生效，只影響之後的判定。</p>
      <SwitchList :items="game.switches" @set="setSwitch" />
      <template v-if="game.storyPrefs">
        <h3 class="head"><GameIcon name="sparkles" :size="18" />故事偏好</h3>
        <StoryPrefFields :value="game.storyPrefs" @change="game.setStoryPrefs" />
        <details class="direction small" data-testid="story-direction">
          <summary>目前的方向（會劇透）</summary>
          <template v-if="game.storyPrefs.direction">
            <p>{{ game.storyPrefs.direction.text }}</p>
            <button class="small" @click="dropDirection">拿掉</button>
          </template>
          <p v-else class="muted">現在沒有。</p>
        </details>
      </template>
    </section>

    <section v-else class="panel">
      <h3 class="head"><GameIcon name="eye" :size="18" />顯示</h3>
      <label class="lab">正文字體大小：{{ settings.fontSize }}px
        <input v-model.number="settings.fontSize" type="range" min="13" max="26" step="1" />
      </label>
      <p class="sample" :style="{ fontSize: `${settings.fontSize}px` }">霓虹在雨裡暈開，四季國際中心的玻璃幕牆映著整條街的燈。</p>
      <h3 class="head"><GameIcon name="map" :size="18" />地圖</h3>
      <label class="row small"><input v-model="settings.travelNarration" type="checkbox" data-testid="travel-narration" />移動時寫抵達描寫</label>
      <p class="small muted">點地圖移動時寫一段抵達的正文（會呼叫 AI）。關掉時由系統直接記錄抵達，遇到需要描寫的偶遇仍會寫。</p>
      <h3 class="head"><GameIcon name="play" :size="18" />直播</h3>
      <label class="row small"><input v-model="settings.liveChatAi" type="checkbox" data-testid="live-chat-ai" />聊天室由 AI 寫</label>
      <p class="small muted">關掉時觀眾的留言用通用的句子，不呼叫 AI。打賞與平台訊息照樣出現。下一段生效。</p>
      <h3 class="head"><GameIcon name="briefcase" :size="18" />工作</h3>
      <label class="row small"><input v-model="settings.workNarration" type="checkbox" data-testid="work-narration" />上班、上課時寫正文</label>
      <p class="small muted">按「上班」「上課」這類按鈕時寫一段正文（會呼叫 AI）。關掉時由系統直接記錄上了幾個小時的班與收入、到課幾次；被打斷、要回答時仍會寫正文。</p>
    </section>
  </Dialog>
</template>

<style scoped>
.pages { margin-bottom: 12px; }
.direction { margin-top: 10px; }
.direction summary { cursor: pointer; color: var(--muted); }
.panel { margin-bottom: 12px; }
h3.head { margin: 0 0 10px; font-size: var(--fs-md, 1rem); }
.panel > * + h3.head { margin-top: 20px; }
.routes { border-collapse: collapse; width: 100%; }
.routes td { border-bottom: 1px solid var(--border); padding: 6px 8px 6px 0; vertical-align: top; }
.routes .name { white-space: nowrap; font-weight: 600; }
.sample { font-family: var(--font-story); line-height: 1.9; }
@media (max-width: 640px) {
  .routes, .routes tbody { display: block; }
  .routes tr { display: grid; grid-template-columns: auto minmax(0, 1fr); column-gap: 8px; align-items: center; border-bottom: 1px solid var(--border); padding: 6px 0; }
  .routes td { border-bottom: none; padding: 0; }
  .routes td.muted { grid-column: 1 / -1; padding-top: 4px; }
}
</style>
