// 地圖（04 章 §6、ADR 0038 §7）：給介面的入口。
//
// - mapView：所有知道的地點（Kernel.mapNodes：層級、標籤、各模組的註記、從這裡過去的路程）＋目前地點＋灰掉的理由。
//   灰掉的理由用 Kernel.preview 試算 go 的指令（來源 ui）：和真的送出時被拒絕的理由相同（INV-54）。介面只畫，不自己判斷。
// - runTravel：點地圖前往。送 go 的指令（介面來源，不經意圖解析）；預設是安靜的一輪（不呼叫正文與萃取，正文是判定摘要的
//   系統紀錄；判定後在場景模式、被拒絕、要確認時改寫正文）。describe: true 寫一般的正文（設定「移動時寫抵達描寫」）。
//   和 runAction 一樣是一整輪：進時間線、可以撤銷、重新判定、重生成正文。

import type { MapNode } from '../kernel/types'
import type { Session } from './session'
import { moduleCtx } from './session'
import { runTurn, type TurnCallbacks, type TurnResult } from './turn'

/** 介面拿到的一個地點 */
export interface MapNodeView extends MapNode {
  /** 目前的地點 */
  here: boolean
  /** 有值時灰掉，這是理由（不含行動名稱）；送出時被拒絕的那一行是 Kernel.rejectionText(go.type, disabled)。目前地點與不能前往的是 null */
  disabled: string | null
}

/** 地圖：mapNodes ＋ 目前地點 ＋ 灰掉的理由（Kernel.preview，來源 ui）。只讀 */
export function mapView(s: Session): MapNodeView[] {
  const ctx = moduleCtx(s)
  const here = s.state.locationId
  // 別人的住家：認識他（人物清單裡有他），或來過這裡，才列出來。只管地圖；玩家寫出來、正文寫到都照樣去得了
  const secret = (id: string) => {
    const who = s.world.locations[id]?.homeOf
    return !!who && id !== here && !s.state.npcs[who] && !s.state.records.some((r) => r.location === id)
  }
  return s.kernel.mapNodes(ctx).filter((n) => !secret(n.id)).map((n) => ({ ...n, here: n.id === here, disabled: n.go ? s.kernel.preview(ctx, n.go, 'ui') : null }))
}

/** 點地圖前往的一輪的輸入（給正文與萃取看；介面的小標籤也用它） */
export const travelLabel = (name: string) => `前往${name}`

/**
 * 點地圖前往：不認得 → 丟「沒有這個地點」；目前地點 → 丟「已經在這裡」；不能前往（沒有 go）→ 丟「現在不能從地圖前往這裡」；
 * 灰掉的 → 丟 rejectionText(go.type, disabled)（和送出時被拒絕的那一行相同），都不開始這一輪。
 * describe：寫一般的正文（呼叫 AI）；省略或 false 時是安靜的一輪
 */
export async function runTravel(s: Session, to: string, opts: TurnCallbacks & { describe?: boolean } = {}): Promise<TurnResult> {
  const { describe, ...cb } = opts
  const node = mapView(s).find((n) => n.id === to)
  if (!node) throw new Error('沒有這個地點')
  if (node.here) throw new Error('已經在這裡')
  if (!node.go) throw new Error('現在不能從地圖前往這裡')
  if (node.disabled) throw new Error(s.kernel.rejectionText(node.go.type, node.disabled))
  const label = travelLabel(node.name)
  return runTurn(s, label, { ...cb, commands: [{ type: node.go.type, params: structuredClone(node.go.params), label }], intent: false, quiet: !describe })
}
