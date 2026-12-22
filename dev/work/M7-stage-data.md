# M7-stage-data

- 交給：lic-data（世界觀資料）
- 目標：大樓裡多兩個人物：洗衣房阿姨、夜班保全。
- 設計書出處：04 章 §8、§8.1；世界書 v2 條目 27（大樓的消息）；`dev/work/M7-overview.md` §5.1 的 D10
- 層：世界觀資料
- 前置：`M7-relations` 做完（它會刪同一個 `base.json` 裡的一行，兩張不要同時開著）。
- 可以改的路徑：
  - `engine/src/worlds/lustincity/data/base.json` 的 `characters`
  - `engine/tests/`：既有測試因為多了人物而變的期望，逐條改並回報（試過，預期沒有）
- 可以用的介面：`CharacterDef`（`engine/src/world/types.ts`）：`id`、`name`、`age`、`description`、`locationId`、`tags?`、`aliases?`
- 不可以做的事：
  - 不寫程式；不改 `worldbook.json`；不改別的欄位。
  - 不用真實的地名、平台、公司名。年齡寫明確的數字；文字不得出現反面的年齡字眼。
  - 新的兩個人不得被任何別的資料引用：偶遇、門禁持有者、手機、開局名單與聯絡人、關係、房東、店主都不寫他們的 id，別的描述也不寫他們的名字。玩家要能隨時改掉、停用、移除他們，其他東西不受影響。
  - 測試不寫死他們的 id 與名字。
  - 名字不和現有人物相近（周以寧、阿Ken、許曼青、顧明遠、蔣知予、方若瑜、邵芷安）。
  - 不 commit。
- 驗收測試：`engine/tests/pending/M7-stage-data.test.ts`；`npm test`、`npm run typecheck` 不變紅。
- 完成時回報：兩筆資料的全文、測試結果，以及下面兩項人工確認。

## 要做的事

加在 `characters` 陣列的**最後面**，格式照現有的人物：

| 人物 | `locationId` | 寫什麼 |
|---|---|---|
| 洗衣房阿姨 | `fsic_b1` | 五十多歲。手腳快、記性好，誰的床單被套換得勤她都知道；話多，全樓的消息都在她那裡轉一圈 |
| 夜班保全 | `fsic_1f` | 年紀自己定（寫數字）。夜裡看得到誰跟誰一起上樓，不主動說，問了也只說一半 |

描述一到兩句，和現有人物差不多長，寫個性與他看得到什麼。不寫進 `start.npcIds`：遇到才登場。

## 人工確認

1. 兩個新人物的 id 與名字在 `engine/src/`、`ui/src/`、`engine/tests/` 裡只出現在他們自己那一筆。
2. 把那兩筆暫時拿掉再跑一次 `npm test`，除了驗收測試的「多兩個人物」，全綠。做完放回來。

驗收測試的第一條（「只在這張工單驗」）由總指揮搬到 `engine/tests/` 時刪掉。
