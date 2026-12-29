// AI-98：排進下一輪的小標籤要帶那一列的名稱（畫面的小標籤與意圖解析看到的都是它）。
// 守門：真的世界包把有資料的面板都畫出來，排進下一輪、帶參數的按鈕一定要有 name。

import { describe, expect, it } from 'vitest'
import { availablePanels, stagedLabel } from '../src/pipeline/panels'
import { resolveCommands } from '../src/pipeline/resolve'
import type { Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import type { PanelButtonView, PanelView } from '../src/kernel/types'
import { loadWorld } from '../src/world/load'
import { lustincity } from '../src/worlds'
import { testSession, fullPacks } from './helpers'

const any = (x: unknown) => x as any

function stage(location = 'fsic_b1_cvs') {
  const world = structuredClone(any(loadWorld(fullPacks() as any).world))
  world.start = { ...world.start, locationId: location, time: 14 * 60 }
  return testSession({ intent: '{"commands":[]}', narration: '她照著話做了。', extraction: '{}' }, lustincity.modules, { world: () => world })
}

/** 每一個面板都放一點東西 */
function seed(s: Session): Session {
  const send = (type: string, params: Record<string, unknown>, source = 'system') =>
    expect(resolveCommands(s, [any({ id: `seed.${type}.${s.state.events.length}`, tier: 2, source, type, params })], { ambient: false }).rejected, type).toEqual([])
  const m = any(s.state.modules)
  m.economy.bills.push({ id: 'b1', name: '水電費', amount: 200, due: s.state.time })
  m.economy.debts.push({ id: 'd1', creditor: '阿明', amount: 500, principal: 500, since: s.state.time })
  m.economy.expenses.push({ id: 'e1', name: '健身房', amount: 300, every: 'month', account: m.economy.accounts[0].id })
  send('create_item', { name: '飯糰', kind: '消耗品', quantity: 2 })
  send('create_item', { name: '白色襯衫', kind: '衣物', wear: '上衣' })
  send('create_item', { name: '黑色長裙', kind: '衣物', wear: '下身' })
  send('create_item', { name: '舊外套', kind: '衣物', wear: '外套' })
  const coat = m.inventory.items.find((i: any) => i.name === '舊外套')
  send('equip', { item: coat.id }, 'ui')
  m.wardrobe.extras.push({ id: 'x9', label: '貓耳髮箍', position: '頭上' })
  send('save_outfit_preset', { name: '上班裝' }, 'ui')
  send('offer_contract', { template: 'lease_2307', party: 'manager_gu' })
  send('add_calendar_entry', { title: '和阿明吃飯', start: s.state.time + 24 * 60 })
  m.treatment.items.push({ id: 'tr9', name: '鼻型微調', status: 'proposed', at: s.state.time, price: 2000, changedTurn: 0 })
  m.courses.items.push({ id: 'c90', name: '素描入門', status: 'proposed', attended: 0, held: 0, changedTurn: 0 }, { id: 'c91', name: '游泳課', status: 'taking', joined: s.state.time, attended: 0, held: 0, changedTurn: 0 })
  m.occupation.own = [
    { id: 'job9-a', name: '街角咖啡', title: '店員', place: 'fsic_1f', pay: { amount: 100, per: 'hour' }, when: 'shift', hours: 4, since: s.state.time },
    { id: 'job9-b', name: '花店', title: '幫手', place: 'fsic_1f', pay: { amount: 80, per: 'hour' }, when: 'shift', hours: 4, since: s.state.time, offered: s.state.time + 7 * 24 * 60 },
  ]
  m.organization.members.push({ org: 'org_xingqiao', title: '助理', occupation: 'assistant', since: s.state.time })
  return s
}

const rowsOf = (panels: PanelView[]) => panels.flatMap((p) => p.sections.flatMap((sec) => sec.rows.map((row) => ({ panel: p.id, row }))))
const staged = (s: Session) =>
  rowsOf([...availablePanels(s), ...availablePanels(s, 'person', 'pc')]).flatMap(({ panel, row }) =>
    (row.buttons ?? []).filter((b) => !b.instant && !b.app && Object.keys(b.command.params).length).map((b) => ({ panel, row: row.id, b })),
  )

describe('守門：排進下一輪、帶參數的按鈕都有名稱', () => {
  it('每一個都有，而且該出現的面板都在（漏掉新面板的名稱會在這裡失敗）', () => {
    const list = [...staged(seed(stage().session)), ...staged(seed(stage('old_compound').session))]
    expect(list.filter((x) => !x.b.name).map((x) => `${x.panel}/${x.row}/${x.b.label}`)).toEqual([])
    const commands = new Set(list.map((x) => x.b.command.type))
    for (const type of ['buy', 'pay_bill', 'repay', 'remove_expense', 'set_lifestyle', 'use_item', 'discard_item', 'move_item', 'unequip', 'equip', 'remove_extra_wear', 'equip_outfit', 'delete_outfit_preset', 'enroll_course', 'drop_course', 'take_job', 'quit_job', 'leave_job', 'sign_contract', 'decline_offer', 'accept_treatment', 'decline_treatment', 'cancel_calendar_entry'])
      expect(commands, type).toContain(type)
  })

  it('名稱寫的是那一樣東西，不是欄位名', () => {
    const list = staged(seed(stage().session))
    const name = (command: string) => list.find((x) => x.b.command.type === command)!.b.name
    expect(name('buy')).toBeTruthy()
    expect(name('pay_bill')).toBe('水電費')
    expect(name('repay')).toBe('阿明')
    expect(name('use_item')).toBe('飯糰')
    expect(name('unequip')).toBe('舊外套')
    expect(name('equip_outfit')).toBe('上班裝')
    expect(name('leave_job')).not.toBe('職位')
    expect(name('sign_contract')).not.toContain('等你回覆')
  })
})

describe('stagedLabel', () => {
  const b = (label: string, name?: string, ask?: PanelButtonView['ask']): PanelButtonView => ({ label, command: { type: 'x', params: {} }, ...(name ? { name } : {}), ...(ask ? { ask } : {}) })
  const ASK = { param: 'detail', label: '顏色', optional: true }

  it('名稱、填的值都帶', () => {
    expect(stagedLabel(b('買', '後開衩及膝窄裙'))).toBe('買：後開衩及膝窄裙')
    expect(stagedLabel(b('買', '後開衩及膝窄裙', ASK), '紅色')).toBe('買：後開衩及膝窄裙（紅色）')
    expect(stagedLabel(b('還錢', '阿明', { param: 'amount', label: '還多少', kind: 'number' }), '500')).toBe('還錢：阿明，500')
    expect(stagedLabel(b('買', '後開衩及膝窄裙', ASK), '  ')).toBe('買：後開衩及膝窄裙')
  })

  it('沒有名稱的照舊', () => {
    expect(stagedLabel(b('整理衣著'))).toBe('整理衣著')
    expect(stagedLabel(b('記下目前的穿搭', undefined, { param: 'name', label: '套裝名稱' }), '上班裝')).toBe('記下目前的穿搭：上班裝')
  })

  it('只按按鈕送出的一輪：玩家那一行就是帶名稱的標籤', async () => {
    const { session: s, fake } = stage()
    const buy = staged(s).find((x) => x.b.command.type === 'buy')!
    const label = stagedLabel(buy.b)
    await runTurn(s, label, { commands: [{ type: 'buy', params: buy.b.command.params, label }], intent: false })
    expect(fake.calls.filter((c) => c.task === 'narration').at(-1)!.user).toContain(label)
  })
})
