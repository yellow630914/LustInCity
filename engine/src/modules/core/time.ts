// core.time：遊戲時間只由引擎推進（01 章 §4.2）。AI 想跳時間必須轉成 wait 指令，由引擎判定。

import type { GameModule } from '../../kernel'

/** 一次等待的上限（分鐘） */
export const WAIT_MAX = 720

export const timeModule: GameModule = {
  id: 'core.time',
  name: '時間',
  tier: 'core',
  chapter: '01 章 §4.2',
  events: {
    time_advanced(state, e) {
      const m = Number(e.payload.minutes ?? 0)
      if (Number.isFinite(m) && m > 0) state.time += m
    },
  },
  commands: [
    {
      type: 'wait',
      tier: 1,
      description: '花一段時間做某件事、等待或休息',
      params: { minutes: `分鐘數（1–${WAIT_MAX}）`, activity: '做什麼' },
      validate(_ctx, cmd) {
        const m = Math.round(Number(cmd.params.minutes))
        if (!Number.isFinite(m) || m < 1) return { ok: false, severity: 'reject', reason: '時間無效' }
        if (m > WAIT_MAX) return { ok: false, severity: 'clamp', reason: `一次最多 ${WAIT_MAX} 分鐘`, fixed: { ...cmd, params: { ...cmd.params, minutes: WAIT_MAX } } }
        return { ok: true }
      },
      resolve(ctx, cmd, out) {
        const m = Math.round(Number(cmd.params.minutes))
        ctx.emit('time_advanced', { minutes: m })
        const act = String(cmd.params.activity ?? '').trim()
        out.facts.push(`過了 ${m} 分鐘${act ? `（${act}）` : ''}`)
      },
    },
  ],
}
