import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'

// 長清單分批畫：box 是捲動的那一格，end 是清單最後的小格；捲到那裡再多畫一批
export function useBatch<T>(rows: Ref<readonly T[]>, batch = 100) {
  const box = ref<HTMLElement>()
  const end = ref<HTMLElement>()
  const limit = ref(batch)
  const shown = computed(() => rows.value.slice(0, limit.value))
  let io: IntersectionObserver | undefined
  // limit 變了重新看一次（那一格可能還在畫面裡）
  watch([end, limit], () => {
    io?.disconnect()
    if (!end.value) return
    io = new IntersectionObserver((e) => {
      if (e.some((x) => x.isIntersecting)) limit.value += batch
    }, { root: box.value ?? null })
    io.observe(end.value)
  }, { flush: 'post' })
  onBeforeUnmount(() => io?.disconnect())
  /** 回到最上面、重新從第一批開始 */
  function top() {
    limit.value = batch
    if (box.value) box.value.scrollTop = 0
  }
  return { box, end, limit, shown, top }
}
