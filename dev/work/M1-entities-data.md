# M1-entities-data

- 交給：lic-data
- 目標：魔都迷途的世界包給地點與角色加上別名，開局就認得玩家與正文常用的叫法（「大堂」「合租房」「小周」），不必等萃取學。
- 設計書出處：02 章 §2.4（`aliases`：用於關鍵字比對）、04 章（地點）；`dev/adr/0009-L3實體的建立與辨識.md`
- 層：世界包資料
- 前置：M1-entities（引擎，這一批）
- 可以改的路徑：`engine/src/worlds/lustincity/data/base.json`
- 可以用的介面：
  - 地點與角色的 `aliases` 欄位（字串陣列；`engine/src/world/types.ts` 的 `LocationDef.aliases`、`CharacterDef.aliases`，消毒在 `engine/src/world/pack.ts`）：

    ```jsonc
    { "id": "old_compound", "name": "老小區合租房", "aliases": ["合租房", "……"], "description": "…" }
    { "id": "roommate_zhou", "name": "周以寧", "aliases": ["……"], "age": 24, "description": "…" }
    ```

  - 比對規則（引擎已經做好，資料不用處理）：比對前摺掉簡繁、全形、大小寫、空白與間隔號，所以「Ken」「ＫＥＮ」「ken」是同一個；簡體寫法不用另外列。
- 不可以做的事：
  - 不改 `engine/src/` 的程式（只改 base.json）、不動 `ui/`、不 commit。
  - 不寫真實的地名、城區、地標、高校名（CLAUDE.md「撰寫規範」）；城市是「滬海市」。
  - 不加單字的別名（「家」「她」不算，引擎會忽略）；不加和另一個地點或角色重複的別名（地點同名會被當成同一個地點）。
  - 不加主角的名字或稱呼。
- 驗收測試：`engine/tests/pending/M1-entities-data.test.ts`（在 `engine/` 下 `npx vitest run tests/pending/M1-entities-data.test.ts`），必須全部通過；另外 `npx vitest run tests/smoke tests/world.test.ts tests/entities.test.ts` 不能變紅。

## 要做的事

1. 地點（`locations`）：名稱六個字以上的一定要有別名，其餘看需要。挑玩家打字、正文敘述時真的會用的短叫法，例如：
   - `fsic_1f`「四季國際中心 1F 大堂」：大堂、一樓大堂……
   - `fsic_b1`、`fsic_mixed`、`fsic_res`：照樓層的用途取（生活層、地下商場、娛樂層、住宅層……），注意四個樓層之間不要撞名。
   - `old_compound`「老小區合租房」：合租房、出租屋……
   - `riverside_office`「濱江金融區辦公區」：辦公區、金融區……
   - 「大學」「商圈」「醫院」名稱已經夠短，可以不加。
   - 「四季國際中心」整棟樓不要給某一層當別名（四層都在那棟樓裡；玩家只說「四季國際中心」時交給意圖解析問清楚或照上下文判斷）。
2. 角色（`characters`）：每個角色至少一個正文常用的稱呼。
   - `roommate_zhou`「周以寧」：以寧、小周……（照世界書與角色描述的口吻）。
   - `bartender_ken`「阿Ken」：Ken、Ken哥……
3. 每個實體最多 12 個別名，通常 1–4 個就夠。
4. 跑驗收測試、冒煙、`tests/world.test.ts`、`tests/entities.test.ts`（那裡的測試用的叫法刻意和世界包不同，預期會把世界包的別名算進去；加了別名不應該變紅，變紅就回報）。

## 完成時回報

改了哪些檔、每個地點與角色加了哪些別名、測試結果。
