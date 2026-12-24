// 櫃台（world.modules.contract.desks）：在哪個地點可以要哪一份合約，和地點動作的按鈕。
// 只看世界資料寫的地點（含底下的地點），不讀地點標籤（INV-56）。

import type { ActionDef, ModuleContext } from '../../../kernel'
import { DESK_SLOTS, dataOf } from './data'
import { stateOf } from './rules'
import type { ContractDesk } from './types'

const inPlace = (ctx: ModuleContext, place: string) => ctx.query<boolean>('core.space.within', ctx.state.locationId, place) ?? ctx.state.locationId === place

/** 主角現在的位置用得到的櫃台（依資料順序） */
export const desksHere = (ctx: ModuleContext): ContractDesk[] => (dataOf(ctx.world).desks ?? []).filter((d) => inPlace(ctx, d.place))

/** 這份已經要過或簽了（給人看的理由）；沒有時 null。offer_contract 與 ask_contract 共用。update：邀約要換新的，只看簽了沒 */
export function takenReason(ctx: ModuleContext, template: string, party: string, subject: string, update = false): string | null {
  const s = stateOf(ctx)
  const same = (x: { template: string; party: string; subject?: string }) => x.template === template && x.party === party && (x.subject ?? '') === subject
  if (!update && s.offers.some(same)) return '已經有這份邀約'
  if (s.contracts.some((c) => c.status === 'active' && same(c))) return '已經簽了這份合約'
  return null
}

/** 這裡還可以要的 */
export const openDesks = (ctx: ModuleContext) => desksHere(ctx).filter((d) => !takenReason(ctx, d.template, d.party, d.subject ?? ''))

/** 地點動作：動作要事先登錄，所以是固定的幾格，第 i 格是這裡第 i 張還可以要的櫃台 */
export const deskActions: ActionDef[] = Array.from({ length: DESK_SLOTS }, (_, i): ActionDef => ({
  id: `contract.desk${i}`,
  label: (ctx) => openDesks(ctx)[i]?.label ?? '',
  command: 'ask_contract',
  icon: 'file',
  order: 33,
  when: (ctx) => !!openDesks(ctx)[i],
  params: (ctx) => ({ template: openDesks(ctx)[i]?.template ?? '' }),
  hint: () => '只拿到邀約，看過再決定簽不簽',
}))

/** ask_contract 不列在指令清單：用法與 template 寫什麼在這裡說，只在有櫃台可以要的地方出現 */
export function deskLine(ctx: ModuleContext): string | null {
  const open = openDesks(ctx)
  return open.length ? `這裡可以要的合約（主角要一份來看時用 ask_contract，params 寫 {"template": 方括號裡的 id}；只拿到邀約，不會簽字）：${open.map((d) => `[${d.template}] ${d.label}`).join('、')}` : null
}
