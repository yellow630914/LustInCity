# M9-phone

> 草稿，等使用者決定。

- 交給：lic-feature
- 目標：手機變成介面樞紐：訊息有氣泡畫面，通訊錄、合約、銀行、行事曆、工作、課程收進手機，三種通知。
- 設計書出處：11 章 §2、§3（以 ADR 0052 為準）；`dev/work/M9-overview.md` §2
- 層：題材（`engine/src/modules/common/`）、`modules/core/calendar.ts` 的一個面板、世界資料的分頁設定
- 前置：`M9-core-device`
- 可以改的路徑：`engine/src/modules/common/{phone,relations,economy,shop}/**`、`engine/src/modules/core/calendar.ts`、`engine/src/worlds/lustincity/data/base.json`（只有 `tabs`）、`engine/tests/`
- 不可以做的事：不改任何指令、事件、提示詞、存檔格式；不另存訊息內容；不檢查手機這件物品；不 import 其他模組；不 commit。
- 驗收測試：`engine/tests/pending/M9-phone.test.ts`

## 1. 訊息的 App 畫面

- 分頁 `phone` 的 `layout` 改成 `device`。`phone.messages` 加 `online: true`、`group: 'dock'`、`app`。原本的 `render` 留著（給沒有裝置版面的世界與人物對話框）。
- `at.page` 省略：`rows`，順序照現有的 `messageSections`；`title` 名字、`face` 人物 id、`text` 最後一句（對方的取最後一個氣泡，主角的前面加「你：」；有未讀時「傳來訊息」，不露出理由）、`side` 時間、`badge` 未讀、`open: { page: 'chat', id }`。沒有聯絡人時一句「還沒有聯絡人」。
- `at.page: 'chat'`：`chat` 區塊，最近 20 輪。每輪 `me` 是 `log.text`，`lines` 是 `chatLines(bodyOf(ctx, turn), 〈這個人的名字與稱呼〉)`。`send`：`run: 'turn'`、`send_message { with }`、`param: 'text'`。有未讀時 `open`：`run: 'turn'`、`read_messages { with }`（介面打開這一頁就送，一輪正在跑時等它結束）。不是聯絡人的只看不能傳，`note`「沒有聯絡方式」。
- 移除過的人照現有規則不列。
- `phone.thread`（人物面板）加 `jump`：`{ app: 'phone.messages', to: { page: 'chat', id } }`。

## 2. 通訊錄與行事曆

- `relations` 加遊戲面板 `relations.people`（分頁 `social`，名稱「通訊錄」，圖示 `users`）：一節，每個認識而且還在的人一列（`core.people` 的查詢；沒有關係資料的也列）。`label` 名字、`text` 好感與信任（沒有就省略）、`sub` 怎麼看你的那一句或一行簡介、`person` 人物 id。順序照現有群組。點進去由 `contactView` 組：關係、把柄與人情、「傳訊息」。
- 群組 `relations` 加 `panel: 'relations.people'`。
- `core.calendar` 加面板 `calendar.list`（名稱「行事曆」，圖示 `calendar`，沒有分頁）：今天起十四天，一天一節，一列一項（時間、名稱、地點、衝突）；沒有項目的日子不列；玩家自己的約定有「取消」（現有的 `cancel_calendar_entry`，排進下一輪；`ui` 不在它的來源時加上）。例行的項目照列、沒有按鈕。群組 `calendar` 加 `panel`。

## 3. 通知與不在手上

| 來源 | 什麼時候 | 內容 |
|---|---|---|
| `phone` | 有未讀，一個人一則 | 〈名字〉｜傳來 2 則訊息 → 那個對話 |
| `economy` | 逾期的帳單；三天內要扣、餘額不夠的固定支出 | 〈名稱〉｜¥1,200，明天扣，餘額不夠 → 銀行 |
| `core.calendar` | 兩小時內開始、不是例行的 | 〈名稱〉｜15:00・四季咖啡 → 行事曆 |

- `economy.finance` 加角標：上面那兩種的筆數。合約的角標：等主角回覆的邀約（`contract` 沒有角標時在這張工單加，一行）。
- `phone` 貢獻 `deviceOff`：`body.statuses` 裡有標籤擋了 `send_message` 時，理由是「〈標籤名稱〉，手機不在身上」（例「拘留中，手機不在身上」）。沒有載入 `body` 時永遠是 null。
- `shop.online` 加 `online: true`、`group: 'dock'`。

## 4. 世界資料的分頁設定

```json
"tabs": {
  "defs": [
    { "id": "social",    "title": "人際",   "app": { "on": "phone", "title": "通訊錄", "group": "生活", "order": 10 } },
    { "id": "contracts", "title": "合約",   "app": { "on": "phone", "group": "生活", "order": 20 } },
    { "id": "money",     "title": "經濟",   "app": { "on": "phone", "title": "銀行", "group": "生活", "order": 30 } },
    { "id": "calendar",  "title": "行事曆", "icon": "calendar", "order": 40, "app": { "on": "phone", "group": "生活", "order": 40 } },
    { "id": "work",      "title": "工作",   "app": { "on": "phone", "group": "生活", "order": 50 } },
    { "id": "courses",   "title": "課程",   "icon": "book", "order": 26, "app": { "on": "phone", "group": "生活", "order": 60 } }
  ],
  "assign": {
    "shop.online": "phone", "economy": "condition", "calendar": "calendar", "calendar.list": "calendar",
    "courses.here": "courses", "courses.list": "courses"
  }
}
```

`economy`（群組：錢、逾期、欠款）放到「角色狀態」，所以側欄留得住錢那一行；點標題打開銀行。

## 5. 要測的

1. 氣泡：主角傳一句、對方回兩行；只有「（已讀）」；讀未讀的那一輪；一輪裡先看舊的再回新的；最近 20 輪的界線；改名與別稱；重生成、切換版本、倒回、存讀檔之後都對。
2. 未讀的對話列不露出理由。
3. 通訊錄：沒有關係資料的人、移除過的人、主角自己不在裡面；聯絡人頁有關係、把柄、往來的按鈕，沒有身體那些面板。
4. 行事曆：十四天的界線；衝突；例行的沒有取消。
5. 通知三種各自的成立與消失；同一個人又傳一則時是新的通知；帳單付了就沒有。
6. 分頁設定套上去之後：側欄只剩角色狀態、衣著、物品、經歷（在店裡時加購物）；六個 App 的內容和原本的分頁相同；**不載入 `phone` 時全部留在側欄**。
7. 掛一個擋 `send_message` 的狀態標籤：訊息與網購灰掉、其他照看；標籤消失就恢復。
8. 三種提示詞、存檔、每一個指令的判定和改之前一字不差。
