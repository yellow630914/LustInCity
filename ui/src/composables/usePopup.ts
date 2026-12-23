import { inject, onBeforeUnmount, watch, type InjectionKey } from 'vue'
import { useDevice } from '@/stores/device'

/** 這一棵元件樹畫在裝置裡 */
export const IN_DEVICE: InjectionKey<boolean> = Symbol('inDevice')
export const useInDevice = () => inject(IN_DEVICE, false)

/** 裝置裡彈出的東西（問句框、確認）：返回鍵先關掉它。裝置外不登記 */
export function usePopup(isOpen: () => boolean, close: () => void) {
  if (!useInDevice()) return
  const device = useDevice()
  let off: (() => void) | undefined
  const release = () => {
    off?.()
    off = undefined
  }
  watch(isOpen, (on) => {
    release()
    if (on) off = device.addPopup(close)
  }, { immediate: true })
  onBeforeUnmount(release)
}
