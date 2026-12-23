// 觸控沒有滑鼠移上去的說明：工具列與頂部只有圖示的按鈕，長按顯示它的 aria-label，放開不算按
import { onMounted, onScopeDispose } from 'vue'
import { useUi } from '@/stores/ui'

const HOLD = 500

export function useLongPressTip() {
  const ui = useUi()
  let timer: ReturnType<typeof setTimeout> | undefined
  let held: Element | null = null
  const cancel = () => clearTimeout(timer)
  function down(e: PointerEvent) {
    cancel()
    held = null
    if (e.pointerType === 'mouse') return
    const button = (e.target as Element).closest?.('.topbar button[aria-label], .tools button[aria-label]')
    if (!button) return
    timer = setTimeout(() => {
      held = button
      ui.notify(button.getAttribute('aria-label')!)
    }, HOLD)
  }
  function click(e: MouseEvent) {
    if (!held || !held.contains(e.target as Node)) return
    held = null
    e.preventDefault()
    e.stopPropagation()
  }
  const menu = (e: Event) => { if (held) e.preventDefault() }
  const events = [['pointerdown', down], ['pointerup', cancel], ['pointercancel', cancel], ['click', click], ['contextmenu', menu]] as const
  onMounted(() => events.forEach(([n, f]) => document.addEventListener(n, f as EventListener, true)))
  onScopeDispose(() => {
    cancel()
    events.forEach(([n, f]) => document.removeEventListener(n, f as EventListener, true))
  })
}
