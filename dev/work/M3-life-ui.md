# M3-life-ui

- 交給：lic-ui
- 目標：真的 M3 模組在介面上能用、看得懂：狀態欄的身體、經濟、形象、人際；帳務、衣櫃、物品面板；主角與人物的人物頁（身體與經歷、關係）；附錄 C 階段 3 的兩個驗證從介面操作（假 AI）。修正載入真模組後壞掉的既有 e2e。
- 設計書出處：03 章 §6、§7；05 章 §4.4、§5.4；06 章 §2.3；07 章 §2；12 章 §1；附錄 C 階段 3；`dev/work/M3-overview.md` §11
- 層：介面
- 前置：`M3-wiring`、`M3-panels-ui` 已提交（`M3-wiring` 回報的 e2e 失敗清單）。
- 可以改的路徑：
  - `ui/src/components/**`、`ui/src/views/GameView.vue`、`ui/src/components/ui/iconPaths.ts`（只做呈現的調整：圖示、間距、手機版；不寫模組規則）
  - `ui/tests/e2e/life.spec.ts`（新）、既有的 `ui/tests/e2e/*.spec.ts`（只修因為載入真模組而改變的期望；或改用 `fixtures: false`）
- 可以用的介面：同 `M3-panels-ui`；真模組的面板 id：`economy.finance`（帳務）、`wardrobe.closet`（衣櫃）、`inventory.items`（物品）、`body.person`（主角的身體：狀態標籤）、`body.experiences`（主角的經歷時間軸）、`relations.person`（人物的關係）；狀態欄群組 `body`、`economy`、`wardrobe`、`relations`；分頁 `statusTabs`、`personTabs`（`engine/src/pipeline/panels.ts`，ADR 0035，見文末「分頁的接線」）
- 不可以做的事：
  - 不改 `engine/`、不 commit；不為特定模組寫專用元件（全部走通用面板；只能加圖示與 CSS）。
  - 修既有 e2e 時不刪斷言掩蓋回歸；看不懂的失敗寫進回報。

## 要做的事

1. 跑 `npm run e2e:ui`，照 `M3-wiring` 的失敗清單修既有測試（狀態欄多了群組、測試模式同時有 `test.energy` 與真的精力……）。需要只看測試模組的測試改用 `useScript(..., { fixtures: true })` 之外的寫法時，在回報說明。
2. 確認四個狀態欄群組的呈現（03 §7 的樣子）：精力、壓力的數值條與檔位字；「¥3,100｜捉襟見肘」；服裝一行（長的話換行或省略號＋滑鼠移上去看全文）；「人際」預設收起。
3. 圖示：`heart`、`wallet`、`shirt`、`backpack`、`users` 有對應的圖。
4. 手機版：狀態欄、面板、小標籤不超出畫面。

## 驗收測試

- `cd ui && npm run build` 通過；`npm run e2e:ui` 全部通過。
- 下面的 UI 驗收步驟寫成 `ui/tests/e2e/life.spec.ts`（截圖附在回報）。

## UI 驗收步驟（Playwright，e2e 測試模式，`fixtures: false`：只有真的模組）

開局：老小區合租房、9/1 09:00、林夏穿著日常的一套；周以寧在場。

1. 狀態欄：「身體」有精力 75、壓力 35 與檔位字；「經濟」是「¥3,100｜捉襟見肘」；「形象」的服裝有 T 恤（或開局資料的日常上衣名稱）；「人際」收起，展開有周以寧。截圖。
2. 點「形象」標題 → 衣櫃面板：「現在穿著」有日常那套；「套裝」有「上班裝」「休假裝」「睡衣」；按「上班裝」的「換上」→ 小標籤「換上」（或「換上：上班裝」，以按鈕實際的字為準）。
3. 輸入「我換好衣服，出門去濱江金融區面試」送出。劇本的意圖解析回 `{"commands":[{"type":"move","params":{"to":"riverside_office"}}]}`。
   - 「檢視」的敘事正文 prompt 有「白色襯衫」（上班裝的衣物）——**附錄 C 驗證一**。
   - 狀態欄「形象」變成上班裝；時間至少過了 10 分鐘＋路程。
   - 衣櫃面板：日常那套在「不在身邊」（合租房的衣櫃）。截圖。
4. 劇本的意圖解析回 `{"commands":[{"type":"wait","params":{"minutes":41220}}]}`（到 9/30 01:00 左右；以實際開局時間換算到 9/30 00:00 之後），輸入「回家躺著，一直到月底」送出。
   - `inspectBrief(page)` 的事實有「房租」與「逾期」——**附錄 C 驗證二**。
   - 本輪變化有「房租逾期」「生活費」；狀態欄「經濟」有逾期一行；精力或壓力有變化（壓力 +10）。
   - 帳務面板：「逾期帳單」有房租，「付清」灰掉，理由有「錢不夠」。截圖。
5. 劇本的意圖解析回 `{"commands":[{"type":"borrow","params":{"from":"roommate_zhou","amount":1500,"note":"先應急"}}]}`，輸入「我跟周以寧借一千五，說好下個月還」送出 → 帳務面板的「欠款」有周以寧 ¥1,500；周以寧的人物對話框「關係」有籌碼 > 0 與理由「欠她」。
   - （開局在合租房；如果步驟 3 移動了，先用劇本的意圖解析回 `move` 回 `old_compound`，或改成在步驟 3 之前做這一步——以實際能讓周以寧在場為準；借錢不要求在場。）
6. 帳務面板按「付清」→ 小標籤 → 送出（輸入框空著）→ 房租逾期消失；最近收支有「繳清房租 ¥2,500」。
7. 主角的人物頁（如果有入口）：「角色狀態」頁有「身體」（狀態一節）、「經歷」頁有「經歷」（經歷一節）。
8. `saveAndReload(page)` → 狀態欄、帳務、衣櫃與存檔前相同。
9. 手機版截圖：狀態欄、衣櫃面板、帳務面板。

## 使用者追加（2026-12-17）：狀態欄與面板用頁籤分區

使用者原話：「經濟面板類的放一區、角色狀態類的放一區、衣著類的放一區、性經歷/服務經歷的放一區...等等以此類推，用頁簽分開」。

- 狀態欄（與面板入口）改成頁籤：**經濟**（economy：錢、逾期、欠款、帳務面板）、**角色狀態**（body：精力、壓力、狀態標籤）、**衣著**（wardrobe：服裝、配戴、衣著、氣質、衣櫃面板；物品 inventory 可放這頁或另開「物品」頁，你決定並說明）、**經歷**（性經歷、服務經歷；目前只有 body 的經歷時間軸，先預留頁籤，相關系統做到時再補）、**人際**（relations），其他依此類推。
- 分頁依「類別」而不是依模組寫死：引擎的狀態欄群組／面板需要一個分類欄位（例如 `tab` 或 `category`）讓介面分頁；若需要改 engine 的型別，先回報總指揮，交 lic-architect 加欄位（框架不得出現世界觀名詞，分類名稱由模組或世界資料給）。
- 手機與桌機都要可用；頁籤不能擠爆或溢出；記住上次開的頁籤（localStorage，不進存檔）。

### 分頁的接線（lic-architect，ADR 0035；引擎已經做好）

引擎已經加好分頁的欄位與入口，**介面不用、也不可以改 engine**。分頁的名稱、順序、每個群組與面板在哪一頁都由引擎給；介面不寫死分頁 id 或模組 id。

**入口**（`@engine/pipeline/panels`）：

```ts
statusTabs(s: Session): StatusTab[]
// StatusTab = { tab: TabView; groups: StatusGroupView[]; panels: PanelView[]; person: PanelView[] }
//   tab：{ id, title, icon?, order }；groups：這一頁的狀態欄群組（照舊的卡片）；
//   panels：這一頁的遊戲面板（scope game，含工具列的）；person：這一頁的主角人物頁面板（scope person、subject 'pc'）
//   依分頁的 order；三樣都沒有的頁不列
personTabs(s: Session, subject: string): PersonTab[]   // PersonTab = { tab: TabView; panels: PanelView[] }；人物對話框用
```

另外 `s.kernel.status(...)` 的每個群組、`availablePanels(...)` 的每個面板都多了 `tab`（分頁 id，一定有）；`s.kernel.tabs(s.world)` 是全部的分頁定義（含沒有內容的）。預設分頁的 id 是 `DEFAULT_TAB_ID`（`'other'`，「其他」），沒有分類的群組（行事曆、場景、測試模組的）在這裡。

**魔都迷途載入 M3 模組後的分頁**（依順序；介面不要寫死，這裡只是給你對照）：

| 分頁 id | 頁籤 | 圖示 | groups | panels | person |
|---|---|---|---|---|---|
| `condition` | 角色狀態 | heart | `body` | — | `body.person`（身體：狀態標籤） |
| `money` | 經濟 | wallet | `economy` | `economy.finance` | — |
| `clothing` | 衣著 | shirt | `wardrobe` | `wardrobe.closet` | — |
| `items` | 物品 | backpack | — | `inventory.items` | — |
| `history` | 經歷 | hourglass | — | — | `body.experiences`（經歷時間軸） |
| `social` | 人際 | users | `relations`（預設摺疊） | — | — |
| `other` | 其他 | more | `calendar`（有行程時）、`scene`（場景模式中） | — | — |

（測試模式載入 `panelFixture` 時另有「測試」頁（`test`，order 900）：`test.panel` 群組與 `test.panel.main` 面板；`test.panel.person` 在預設分頁。）

**建議的畫法**（照這個做；有更好的版面在回報說明）：

1. `StatusPanel.vue`：主角卡、時間地點卡照舊放在上面；原本 `v-for="g in groups"` 那一段換成頁籤列＋目前這一頁的內容；在場、最近紀要、已知事實照舊放在下面。
2. 頁籤列：`statusTabs(s)` 的每一頁一個按鈕（`tab.icon` 的圖示＋`tab.title`）。只有一頁時不畫頁籤列。手機與窄欄：頁籤列橫向捲動（`overflow-x: auto`、不換行、按鈕不縮字），不能撐破版面。
3. 目前這一頁的內容依序：`groups`（照舊的群組卡片，`panel`、`collapsed`、`note` 都照舊）→ `person`（主角的人物頁面板，每個一張卡片：標題列＋`PanelSections`）→ `panels` 裡**沒有被這一頁任何群組的 `g.panel` 指到**的遊戲面板，畫成入口按鈕（圖示＋標題，點了 `ui.open('panel', { id })`）。被群組指到的面板照舊從群組標題打開，不重複放按鈕。
4. 記住上次開的頁籤：分頁 id 存 localStorage（例：`lustincity.ui.statusTab`，放在 `ui` store，和 `openGroups` 一樣，不進存檔）。記住的頁不在目前的 `statusTabs` 裡（沒有內容了）時，顯示第一頁。
5. 人物對話框（`CharacterDialog.vue`）：`personPanels` 改成 `personTabs(s, sel)`；兩頁以上時畫頁籤（同樣的元件與樣式），一頁時照舊。主角的對話框是「角色狀態」「經歷」兩頁；人物是「人際」一頁（測試模式另有「其他」）。
6. 工具列（`toolbarPanels`）照舊。

**UI 驗收步驟（追加到 `ui/tests/e2e/life.spec.ts`，`fixtures: false`）**：

- 開局：狀態欄有頁籤「角色狀態」「經濟」「衣著」「物品」「經歷」「人際」，順序如上（「其他」有行程時才出現，不要寫死它在不在）。預設開第一頁：看得到「身體」群組（精力、壓力）、主角的「身體」卡片（「沒有特別的狀況」）；看不到「經濟」群組。
- 點「經濟」：看得到「¥3,100｜捉襟見肘」；點群組標題打開帳務面板（和原本一樣）。
- 點「物品」：有「物品」入口按鈕，點了打開物品面板。
- 點「經歷」：有「經歷」卡片，內容「還沒有」。
- 重新整理頁面（或 `saveAndReload`）：仍然開在上次的頁籤。
- 主角的人物對話框：頁籤「角色狀態」「經歷」；周以寧的對話框：「關係」面板（只有一頁時沒有頁籤列）。
- 手機版截圖：頁籤列沒有撐破版面（`document.documentElement.scrollWidth <= innerWidth`）。

**已知會影響既有 e2e 的地方**：主角的人物對話框多了一個面板（`body.experiences`），用 `person-panel` 的數量或嚴格模式定位的測試要跟著改；狀態欄改成頁籤後，不在目前這一頁的群組不在畫面上，原本直接找 `status-group` 的測試要先點對應的頁籤（用頁籤的字或 `data-id`＝分頁 id 找，不要寫死順序）。

