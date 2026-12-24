// 世界觀：魔都迷途（滬海市、四季國際中心）。
// 這裡只放這個世界觀專屬的東西：內建世界包資料，與要載入的題材模組、世界觀模組。
// 換一套世界觀：在 engine/src/worlds/ 下另開一個資料夾，寫自己的 WorldDefinition，核心框架不用動。

import type { WorldDefinition } from '../../kernel'
import base from './data/base.json'
import clothing from './data/clothing.json'
import tattoos from './data/tattoos.json'
import tech from './data/tech.json'
import toys from './data/toys.json'
import worldbook from './data/worldbook.json'
import { LUSTINCITY_MODULES } from './modules'

export const lustincity: WorldDefinition = {
  id: 'lustincity',
  name: '魔都迷途',
  packs: [base, worldbook, clothing, toys, tech, tattoos],
  modules: LUSTINCITY_MODULES,
}
