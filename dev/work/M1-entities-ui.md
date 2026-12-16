# M1-entities-ui

- 交給：lic-ui
- 目標：配合 M1-entities（人物與地點的別名、同名的兩個人、玩家要去世界裡沒有的地方）改介面：
  - 人物對話框顯示別名（主角也有），同名的兩個人分得出來。
  - 狀態欄的在場人物、紀要的人物標籤分得出同名的人。
  - 所在地顯示別名。
  - 世界書的角色編輯可以填別名，地點清單顯示別名。
  - 變化面板的新句子「X又叫「Y」」照樣顯示、可以撤銷。
- 設計書出處：01 章 §3.3（L3 新實體）、02 章 §2.4（實體的 aliases）；`dev/adr/0009-L3實體的建立與辨識.md`；`dev/adr/0011-意圖解析新建地點.md`；`dev/architecture.md` §10
- 層：介面
- 前置：引擎已經改好（這一批）；`dev/work/M1-e2e-mode-ui.md`（劇本模式）
- 可以改的路徑：
  - `ui/src/stores/game.ts`
  - `ui/src/components/dialogs/CharacterDialog.vue`
  - `ui/src/components/game/StatusPanel.vue`
  - `ui/src/components/game/StoryEntry.vue`
  - `ui/src/components/dialogs/RecordsDialog.vue`
  - `ui/src/views/WorldView.vue`
  - `ui/tests/e2e/entities.spec.ts`（新）
- 不可以做的事：
  - 不在元件裡比對名字、判斷是不是同一個人或同一個地點（都在引擎：`personName`、`personAliases`、`locationOf`）。
  - 不自己組「同名的分辨」文字（引擎的 `personName` 已經加上了）。
  - 不提供「在介面上直接新增人物或地點」的按鈕（L3 不開放給介面，INV-6）。
  - 不改 `engine/`、不 commit。

## 引擎介面有什麼變了

**入口的簽名都沒有變**：`runTurn`、`turnChanges`、`undoChange`、`answerCommand`、`regenerateTurn`、`locationName`、`locationOf` 照舊。新增與變了的：

| 東西 | 在哪裡 | 說明 |
|---|---|---|
| `personName(session, id): string` | `@engine/pipeline/session` | 人物給人看的名稱。同名的有好幾位時加上描述分辨，例「小雅（25 歲，咖啡店店員）」；只有一位時就是名字。`id` 是 `'pc'` 時回傳主角的名字 |
| `personAliases(session, id): string[]` | `@engine/pipeline/session` | 人物的其他稱呼（世界包寫的，加上正文用過的）；`'pc'` 是主角的稱呼。沒有時是空陣列 |
| `locationOf(session, id).aliases` | `@engine/pipeline/session` | 地點的別名：世界包寫的，加上正文用過的（`undefined` 表示沒有） |
| `NpcState.aliases?`、`Protagonist.aliases?` | `state.npcs[id]`、`state.protagonist` | 狀態裡的別名（舊存檔沒有這個欄位）。介面一律用 `personAliases` 讀，不直接讀欄位 |
| `CharacterDef.aliases?`、`LocationDef.aliases?` | 世界包 | 世界包可以寫別名（字串陣列）；消毒保留它 |
| 變化面板的新句子 | `ChangeLine` | 「周以寧又叫「小周」」「巷口的舊書店又叫「書店」」「林夏又叫「小林」」：`icon: 'link'`，`source: 'extraction'`，最新一輪可以撤銷 |
| 人物標籤裡的未知角色 | `ChangeLine` | 正文寫了名單上沒有的人：照正文建檔，一行「新人物：保全（35 歲）」（`userPlus`，可撤銷）；沒有年齡的不建，一行「沒有記錄：新人物：「保全」缺少年齡」（`kind: 'rejected'`） |
| 意圖解析新建的地點 | `ChangeLine` | 玩家要去世界裡沒有的地方：「新地點：街角的便利店」（`source: 'intent'`；主角還在那裡時不能撤銷）、「來到街角的便利店」（可撤銷） |
| 敘事生成人物的 id | `state.npcs` | 新的人物 id 是 `npc_<36 進位>`（例 `npc_2f`）；舊存檔的 id 照舊。介面不要解析 id |

變化面板照 `ChangeLine` 顯示，應該不用改程式；圖示 `link` 已經在 `iconPaths.ts`。

## 要做的事

1. **store**（`stores/game.ts`）：加三個方法（和 `placeName` 同一種寫法，`session` 不在時退回 id 或空陣列）：
   - `personName(id: string): string` → `personName(session, id)`
   - `personAliases(id: string): string[]` → `personAliases(session, id)`
   - `placeAliases(id: string): string[]` → `locationOf(session, id)?.aliases ?? []`

   用到它們的 `computed` 要依賴 `game.view`（tick 後才會重算）。
2. **人物對話框**（`CharacterDialog.vue`）：
   - 左邊的名單（`.people li`）改用 `game.personName(id)`：同名的兩個人分得出來。主角那一行照舊。
   - 右邊的名字（`h3`）照舊用名字；下面加一行別名（`data-testid="person-aliases"`）：「又叫：小林、阿夏」（`game.personAliases(sel)` 用頓號連接）。沒有別名時不顯示這一行。主角也要顯示。
3. **狀態欄**（`StatusPanel.vue`）：
   - 在場與認識的人（`.person` 按鈕）的文字改用 `game.personName(id)`。
   - 所在地（`.where`）加 `title`：有別名時「又叫：……」，沒有時不加。
4. **紀要的人物標籤**（`StatusPanel.vue` 最新紀要、`StoryEntry.vue`、`RecordsDialog.vue` 的 `#名字` chip）：文字照舊（`#{{ c.name }}`），加 `:title="game.personName(c.id)"`，滑鼠停上去看得出是哪一位。
5. **世界書**（`WorldView.vue`）：
   - 角色編輯：在「標籤」旁邊加「別名」輸入框（和標籤同一種寫法：頓號或逗號分開），存成 `ch.aliases`（空的就刪掉這個欄位）。年齡檢查照舊。
   - 地點清單：有別名的地點在名稱旁邊加一行小字「又叫：……」。
6. 樣式沿用 `style.css` 的變數與共用 class，不寫死色碼。

## 驗收測試

- `cd ui && npm run build` 通過。
- `npm run e2e:ui` 全部通過；新增 `entities.spec.ts`，其他 spec 不應該受影響。
- 下面的 UI 驗收步驟全部做得到（Playwright 截圖附在回報）。

## UI 驗收步驟（Playwright，e2e 劇本模式）

開局用 `startGame(page, { name: '林夏' })`，送出用 `sendTurn(page, 文字)`，存讀檔用 `saveAndReload(page)`，判定摘要用 `inspectBrief(page)`（都在 `ui/tests/e2e/fixtures.ts`）。`NONE = '{"commands":[]}'`。變化面板的行用 `getByTestId('change-line')`，找某一行用 `filter({ hasText })`（劇本模式載入的測試模組可能多出「精力」之類的行，不要數總行數）。

### entities.spec.ts

**A. 同一個人換了稱呼；主角的稱呼**

劇本：

```js
intent: [NONE]
narration: ['蘇曼端著酒杯走過來，笑著叫你小林。', '曼姐在吧台邊坐下。', '曼姐把名片推給你。']
extraction: [
  '{"narrativeLine":"遇見蘇曼","characters":[{"new":true,"name":"蘇曼","age":31,"description":"穿套裝的女人","role":"present"},{"id":"pc","aliases":["小林"]}]}',
  '{"narrativeLine":"聊天","characters":[{"name":"蘇曼","role":"present","aliases":["曼姐"]}]}',
  '{"narrativeLine":"遞名片","characters":[{"name":"曼姐","role":"present"}]}',
]
```

1. `sendTurn(page, '去喝一杯')`。
   - 變化面板有「新人物：蘇曼（31 歲）」（有撤銷鈕）與「林夏又叫「小林」」（連結的圖示，有撤銷鈕）。
   - 狀態欄在場的人有「蘇曼」。
2. `sendTurn(page, '和她聊聊')`。
   - 變化面板有「蘇曼又叫「曼姐」」（連結的圖示，有撤銷鈕）。
3. `sendTurn(page, '收下名片')`。
   - 狀態欄在場的人只有一個「蘇曼」（沒有「曼姐」）。
   - 紀要（`footer.meta .record` 的 title）含「蘇曼」，不含「曼姐」這個人物標籤。
4. 打開人物對話框（點狀態欄的「蘇曼」）：
   - 左邊名單只有一個「蘇曼」。
   - `person-aliases` 是「又叫：曼姐」。
   - 點名單上的主角：`person-aliases` 是「又叫：小林」。
5. `saveAndReload(page)`，再打開人物對話框：步驟 4 的內容都在。

**B. 撤銷別名**（同 A 的劇本，只跑前兩輪）

6. 跑完步驟 1、2 後，點「蘇曼又叫「曼姐」」的撤銷：那一行標「已撤銷」。
7. 打開人物對話框選「蘇曼」：沒有 `person-aliases` 這一行。

**C. 同名的兩個人**

劇本：

```js
intent: [NONE]
narration: ['咖啡店的小雅替你做了拿鐵。', '房東小雅打電話來催房租。']
extraction: [
  '{"narrativeLine":"買咖啡","characters":[{"new":true,"name":"小雅","age":25,"description":"咖啡店店員","role":"present"}]}',
  '{"narrativeLine":"房東來電","characters":[{"new":true,"name":"小雅","age":40,"description":"房東太太","role":"remote"}]}',
]
```

8. `sendTurn(page, '買咖啡')`，`sendTurn(page, '接電話')`。
   - 第二輪的變化面板有「新人物：小雅（40 歲）」。
9. 打開人物對話框：
   - 左邊名單有「小雅（25 歲，咖啡店店員）」與「小雅（40 歲，房東太太）」兩行。
   - 點第二行：右邊的名字是「小雅」，年齡「40 歲」，描述「房東太太」。
10. 最新紀要的人物標籤 chip 是「#小雅」，`title` 是「小雅（40 歲，房東太太）」。

**D. 正文寫了沒有年齡的人**

劇本：

```js
intent: [NONE]
narration: ['保全攔住你，問你找誰。']
extraction: ['{"narrativeLine":"被攔下","characters":[{"name":"保全","role":"present"}]}']
```

11. `sendTurn(page, '走進大樓')`。
    - 變化面板有一行灰色的「沒有記錄：新人物：「保全」缺少年齡」，沒有撤銷鈕。
    - 人物對話框的名單沒有「保全」。

**E. 玩家要去世界裡沒有的地方；地點的別名**

劇本：

```js
intent: ['{"commands":[{"type":"create_location","params":{"name":"街角的便利店","description":"二十四小時營業","minutes":6}},{"type":"move","params":{"to":"街角的便利店"}}]}', NONE]
narration: ['你走進街角的便利店，買了一瓶水。', '你在便利店門口站了一會兒。']
extraction: ['{"narrativeLine":"買水","scene":{"location":"街角的便利店","aliases":["便利店"]}}', '{}']
```

12. `sendTurn(page, '去街角的便利店買水')`。
    - 狀態欄所在地「街角的便利店」（不是 `loc_n…`），`title` 是「又叫：便利店」；時間「第 1 天（週一）09:06」。
    - 判定摘要 `facts` 含「新地點：街角的便利店」與「主角從老小區合租房來到街角的便利店（約 6 分鐘）」。
    - 變化面板有：
      - 「新地點：街角的便利店」（沒有撤銷鈕：主角還在那裡）
      - 「來到街角的便利店」（有撤銷鈕）
      - 「街角的便利店又叫「便利店」」（連結的圖示，有撤銷鈕）
13. `saveAndReload(page)`：所在地仍是「街角的便利店」，`title` 仍是「又叫：便利店」。

**F. 世界書的別名**

14. 到「世界書」→「角色」，選「周以寧」，在「別名」填「小周、以寧」，儲存。
    - 重新選「周以寧」：「別名」欄是「小周、以寧」。
    - 點「還原」後「別名」欄恢復成世界包原本的內容。
15. 「地點」頁：有別名的地點（世界包加了別名之後，見 `dev/work/M1-entities-data.md`）在名稱旁邊顯示「又叫：……」；沒有別名的不顯示。這一步在世界包還沒有別名時略過（`test.skip` 並註明原因）。

## 完成時回報

改了哪些檔、`npm run build` 與 `npm run e2e:ui` 的結果、A–F 的截圖（桌機與手機各一張：A 的人物對話框、C 的名單、E 的變化面板）。
