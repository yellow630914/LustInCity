// 魔都迷途載入的模組：選用的題材模組（modules/common）＋世界觀專屬模組（本資料夾）。
// 世界觀模組例：lustincity.building（四季國際中心：門禁、時段、電梯偶遇，04 章）、
// lustincity.siren（塞壬改造，07 章）、lustincity.venue_heat（場所風聲與掃黃，13 章）。

import type { GameModule } from '../../../kernel'
import { COMMON_MODULES } from '../../../modules/common'

// kernel 依 dependencies 排序；照這個順序寫是為了貢獻點的順序穩定（inventory 在 wardrobe 之前）。
export const LUSTINCITY_MODULES: GameModule[] = [
  COMMON_MODULES.inventory!,
  COMMON_MODULES.wardrobe!,
  COMMON_MODULES.body!,
  COMMON_MODULES.economy!,
  COMMON_MODULES.relations!,
]
