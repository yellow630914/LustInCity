// 世界觀：魔都迷途（滬海市、四季國際中心）。
// 這裡只放這個世界觀專屬的東西：內建世界包資料，與要載入的題材模組、世界觀模組。
// 換一套世界觀：在 engine/src/worlds/ 下另開一個資料夾，寫自己的 WorldDefinition，核心框架不用動。

import type { WorldDefinition } from '../../kernel'
import base from './data/base.json'
import cast from './data/cast.json'
import clothing from './data/clothing.json'
import tattoos from './data/tattoos.json'
import tech from './data/tech.json'
import toys from './data/toys.json'
import worldbook from './data/worldbook.json'
import { LUSTINCITY_MODULES } from './modules'

/** 原本的 24 個人物、住處與寫到他們的開局；其他照內建世界（ADR 0085）。內建世界本身沒有人物 */
const originalCast = { ...cast, meta: { ...base.meta, ...cast.meta }, setting: base.setting, scanDepth: base.scanDepth, calendar: base.calendar }

export const lustincity: WorldDefinition = {
  id: 'lustincity',
  name: '魔都迷途',
  packs: [base, worldbook, clothing, toys, tech, tattoos],
  extras: [originalCast],
  modules: LUSTINCITY_MODULES,
}
