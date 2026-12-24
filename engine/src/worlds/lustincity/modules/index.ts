// 魔都迷途載入的模組：選用的題材模組（modules/common）＋世界觀專屬模組（本資料夾）。
// M5 的四個題材模組 occupation（工作與班）、contract（合約）、organization（組織與職位）、housing（住處）
// 也在這裡載入；M6 的 phone（手機）、shop（商店）、M8 的 treatment（療程）、courses（課程）接在最後；星橋、第二間工作室、老小區與 2307 的資料在世界包（worlds/lustincity/data）。
// 四季國際中心的門禁、營業時段與電梯偶遇（04 章）由題材模組 access / hours / encounters 加世界資料提供，
// 不另建世界觀模組。之後的世界觀模組例：lustincity.siren（塞壬改造，07 章）、lustincity.venue_heat（場所風聲與掃黃，13 章）。

import type { GameModule } from '../../../kernel'
import { COMMON_MODULES } from '../../../modules/common'

// kernel 依 dependencies 排序；照這個順序寫是為了貢獻點的順序穩定（inventory 在 wardrobe 之前）。
export const LUSTINCITY_MODULES: GameModule[] = [
  COMMON_MODULES.inventory!,
  COMMON_MODULES.wardrobe!,
  COMMON_MODULES.body!,
  COMMON_MODULES.economy!,
  COMMON_MODULES.relations!,
  // 貢獻點 placeNote 的順序：門禁在前、營業在後
  COMMON_MODULES.access!,
  COMMON_MODULES.hours!,
  COMMON_MODULES.encounters!,
  // M5：貢獻點 placeNote 接在門禁、營業之後（組織、住處）；shiftTerms 是合約 → 組織
  COMMON_MODULES.occupation!,
  COMMON_MODULES.contract!,
  COMMON_MODULES.organization!,
  COMMON_MODULES.housing!,
  // M6：手機（聯絡人、傳訊息、遠端場景）、商店（實體店與網購）；placeFeatures 的順序：住處 → 商店
  COMMON_MODULES.phone!,
  COMMON_MODULES.shop!,
  // M8：療程（身體的改變由正文帶動）、課程（上課像另一種上班）。沒有療程、不是學生也沒有課時完全安靜
  COMMON_MODULES.treatment!,
  COMMON_MODULES.courses!,
  // M9：相簿（拍照、錄影）、平台（帳號、發文、訂閱）與動態（別人的貼文、留言、私訊、朋友圈）；沒碰手機時完全安靜
  COMMON_MODULES.photos!,
  COMMON_MODULES.platform!,
  COMMON_MODULES.feed!,
  // M9：直播（開播、看直播）；沒有帳號、沒提到直播時完全安靜
  COMMON_MODULES.livestream!,
  // M9：技能（文字卡與加成）；沒有技能時正文與意圖解析的提示詞不變
  COMMON_MODULES.skills!,
  // M10：親密場景；沒有開始時只多意圖解析的開始說明
  COMMON_MODULES.intimacy!,
  // 情趣用品：開關與遙控器；沒有這種東西時安靜
  COMMON_MODULES.toys!,
  // 刺青與紋身：身體位置上的欄位；身上沒有、也沒提到時不加任何提示詞
  COMMON_MODULES.tattoos!,
  // M10：AI 導演與故事偏好（放最後：方向的鉤子在別的模組的時間結算之後給）
  COMMON_MODULES.director!,
]
