# M8-treatment

> 試寫（`dev/reviews/whitebox-2026-12-22-M8-prompt.md`）與小重送的結論已寫進來，提示詞是定稿。

- 交給：lic-feature
- 目標：題材模組 `treatment`：一個療程一張卡；玩家說要做、正文寫了就是已接受；慢慢變化的進度交給部位維護任務；保養與回診只提醒。
- 設計書出處：07 章 §4.3（已被 ADR 0048 簡化，以 ADR 為準）；16 章 §2.2、§2.4；`dev/work/M8-overview.md` §4
- 層：題材（`engine/src/modules/common/treatment/`，新）
- 前置：`M8-core`（`bodyChanges`、`core.turn.said`）、`M8-support`（`owe`、`charge` 的 `once`、`debt`）
- 可以改的路徑：`engine/src/modules/common/treatment/**`、`engine/tests/`
- 可以用的介面：
  - 查詢 `core.space.within`、`core.space.find`、`core.turn.said`、`economy.format`、`economy.debts`
  - 後續指令 `charge { amount, what, to, once, debt? }`、`owe { debt, amount }`、`add_calendar_entry`（`start`、`ref`）、`cancel_calendar_entry`
  - 訂閱 `debt_noted`；貢獻點 `bodyChanges`；讀 `ctx.state.pending`、`ctx.state.protagonist.partWork.steps`
  - 沒載入 `economy` 時照跑，只是不扣錢、不核欠款（`ctx.has`）
- 不可以做的事：
  - 不出現世界觀的名詞；不 import 其他模組；不改 `modules/common/index.ts`。
  - 不因為錢不夠、不在某個地點、沒有卡而拒絕。
  - 不加懲罰、標籤、數值、擲骰；沒有 `ticks`。
  - 不讓系統、導演送任何指令；不直接改部位的文字。
  - 醫療與藥物細節不寫進程式的文字與測試。
  - 不 commit。
- 驗收測試：`engine/tests/pending/M8-treatment.test.ts`

資料與狀態的型別在總覽 §4.1。

## 指令

| 指令 | 來源 | 拒絕的理由 | 執行 |
|---|---|---|---|
| `accept_treatment { treatment }` | `ui`、`intent` | 沒寫名稱；已經接受了 | **`confirm` 一定回傳內容，有沒有卡都一樣**（沒有的話，核心不理會意圖解析的 `ask`）。有卡：改成 `accepted`，記時間與輪次。沒有卡：建一張只有名稱的。判定結果：主角決定做「名稱」（有總價就寫） |
| `decline_treatment { treatment }` | `ui`、`intent` | 沒有這張等決定的卡 | 拿掉。判定結果：主角不做「名稱」。**指令帶 `ask` 時什麼都不做**：不拿掉、不寫判定結果、不提示 |
| `record_treatment { id?, name, status, said?, effect?, parts?, price?, paid?, days?, upkeep?, next? }` | `extraction` | 沒有名稱也沒有對得上的 `id` | 見下 |
| `edit_treatment { id, name?, effect?, days?, upkeep? }`、`delete_treatment { id }` | `ui`、`instant` | 沒有要改的 | 照 `CommandHandler.instant` 的規則寫絕對值 |

`record_treatment` 的規則：

1. **找卡**：`id` → 名稱相同（去掉空白、標點與括號裡的字）→ 這一輪剛接受、還沒有 `effect` 的那一張 → 都沒有就建新的。省略的欄位不動。
2. **接受**：已經是 `accepted` 的照舊，也不會被改回 `proposed`。還不是而寫了 `accepted` 時，兩個條件都要成立，否則記成 `proposed`（不拒絕、不丟掉）：
   - 這一輪沒有還在等玩家回答的 `accept_treatment`（`ctx.state.pending`）。猶豫的話就是在這裡擋住的。
   - `core.turn.said(said)` 成立：這句話真的出現在玩家這一輪的輸入裡。它只擋「AI 編出玩家沒說的話」，擋不住猶豫。
3. **付掉的錢**：`paid` 是正整數 → 累加到卡的 `paid`，送 `charge { once: true }`。以前就欠著的（`economy.debts` 裡 `note` 含有療程名稱的那一筆）多帶 `debt`，那筆欠款會一起減少。
4. **核欠款**：這一輪記下的欠款（這一輪的 `debt_noted` 事件），`note` 含有療程名稱、而且卡上有總價與 `paid` 時，金額應該是「總價－累計付掉」。不一樣就送 `owe { debt, amount }` 改成算出來的數字；算出來是 0 以下時不動。兩個時機都要查，因為萃取的順序不一定：`record_treatment` 執行完，以及聽到 `debt_noted`。沒有寫 `paid` 時不核；已經相等就不再送，不會自己觸發自己。總價本身記錯的，這裡核不出來。
5. **回診**：`next` 是幾天後 → 行事曆一筆「回診：名稱」，那天 14:00，`ref` 是卡的 id；原本有一筆就先取消。
6. **寫壞的欄位只略過那一欄**：`parts` 裡不認得的 id；`price`、`paid`、`days`、`next` 不是正整數（「30」「30 天」收成 30，「一個月後回診」略過）。
7. 可撤銷（事件帶改之前的整張卡）。它引起的 `charge`（扣款、減掉的欠款）與回診的行程跟著一起撤銷，由 kernel 處理，模組不用寫（ADR 0050）；萃取另外送的 `owe`、`spend` 是自己的一行，各自撤銷。

`Treatment.paid`（累計付掉多少）只用來核欠款，不顯示。

## 進度

- `step = 沒有 days ? 4 : min(4, floor(4 × 過了幾天 ÷ days))`。`stopped` 停在當時那一格：停的時候把那一格存下來。
- 貢獻 `bodyChanges`：每張已接受、有 `parts`、有 `effect` 的卡一筆，`key` 是卡的 id，`line` 例「大約四分之一（第 15 天／約 60 天）」「完成」。

## 提示詞

全部放狀態區，指令標 `unlisted`。都不成立時回傳 `null`，三種提示詞和沒載入時一字不差。

| 片段 | 什麼時候有 | 給誰 |
|---|---|---|
| P0 清單 | 等決定的（14 天內，或人在可以談的地點）；已接受但部位還沒寫到最後一格的；沒有部位的感受類；缺 `effect` 或 `parts` 的；過了回診 14 天以內的 | 正文、意圖解析、萃取 |
| P1 怎麼寫 | 人在可以談的地點，或有等決定的 | 正文 |
| P2、P3 指令的用法 | 同 P1，或清單上有任何一張 | 意圖解析、萃取 |

P0、P1 用 `dev/work/M8-prompt.md` §2 的原文；P1 的價錢照離主角最近的 `clinics`。P2、P3 用下面的定稿，一字不改。

**P2 意圖解析**

```
accept_treatment（療程）：玩家這一輪說主角要做某個療程時用，treatment 寫清單上的 id；清單上沒有時寫療程的短名稱（例：「鼻型微調」，不寫付款方式與說明）。話裡有猶豫（「好像可以」「應該可以吧」）時標 "ask": true。只是打聽、說聽起來不錯，不用。
decline_treatment：玩家明確說不做清單上的某一項（「不用了」「不做了」）時用。說再想想、考慮一下、改天再說，不是不做：accept_treatment 與 decline_treatment 都不送，那一項會留著。
```

**P3 萃取**

```
療程（醫美、整形、調理身體這類會改變身體的服務）用 record_treatment 記：對方這一輪向主角提出的方案（說了做什麼、多少錢），和主角這一輪接受、開始做的療程。
- 只記主角自己的。同行的人在聽、在挑、在做的療程不記，主角幫忙挑也一樣；同行的人掃碼、刷卡付的錢不是主角花的，不送 spend。
- 一種做法一筆：對方講了三種做法、三個價錢，就記三筆；不合成一筆，也不只挑一種。主角只是來打聽，對方報了做法與價錢，一樣要記（proposed）。
- 清單上已經有的，寫它的 id，名稱不改。清單上那一項還沒寫的（effect、parts、price），這一輪一定要補齊；已經寫了、這一輪沒變的省略。
- name：短名稱。effect：完成之後的樣子或感覺，一句話（寫最後的樣子，不寫「大兩號」這種和現在比的）。parts：會改變哪些部位的 id（見下面，感受類的省略）。price：談好的總價，一個數字（分期的手續費不算進去；報的是範圍時寫較低的）。days：要過幾天才會慢慢變成那樣，只寫數字；做完當天就有樣子、之後只是消腫或拆線的省略。upkeep：之後怎麼維持效果，一句話（多久回來補一次；術後的忌口與注意事項不寫在這裡；沒有就省略）。next：約了幾天後回診，只寫數字（一個月後寫 30；沒約就省略）。
- status：正文寫主角接受了，而且玩家這一輪自己說了要做，寫 "accepted"，並把玩家的那句話照抄在 said。對方提了方案、主角還在想，或正文自己替主角答應的，寫 "proposed"。做到一半停掉的寫 "stopped"。
- 主角這一輪說不要的不記。清潔、小氣泡、補水、敷臉這類護理不算療程，推薦給主角的也不記。
- 療程做出來的樣子只寫在 effect，不要再用 note_body_change 記。
- 錢：這一輪主角為療程付掉的寫在 paid（元），遊戲會從帳戶扣；同一筆不要再送 spend，也不要標成重大決定。還沒付清的，用 owe 記成欠款。金額照正文換成數字：「兩千九百八」是 2980，「一萬二」是 12000，「一萬六千二」是 16200。
部位 id：height 身高、build 體型、skin 膚色膚質、marks 特徵、hair 頭髮、expression 五官（眉眼、鼻子、臉型）、lips 口唇、chest 胸部、waist 腰肢、hips 臀部、genitals 性器、anus 後庭、hands 手部、feet 足部。
```

## 畫面

- 分頁 `condition`（角色狀態）一個面板「療程」：等決定的一張一節，按鈕「同意」「不做」；已接受的寫效果、進度、保養、下次回診，編輯時有「改」「刪」。沒有療程時不顯示。
- 查詢 `treatment.items` → 複本。

## 驗收條件（每一條一個測試）

| # | 做什麼 | 要看到 |
|---|---|---|
| 1 | 意圖解析送 `accept_treatment` 帶 `ask`，有卡、沒有卡各一次 | 只有一張確認卡；療程沒有變成已接受、錢沒少。按確認後才成立 |
| 2 | 1 的那一輪，萃取又寫 `accepted`、`said` 一字不差 | 仍然是等決定 |
| 3 | 意圖解析送 `decline_treatment` 帶 `ask` | 卡還在、判定摘要沒有任何一句；不帶 `ask` 時才拿掉 |
| 4 | 萃取寫 `accepted`：沒有 `said`、`said` 不在輸入裡、這一輪沒有輸入 | 都是等決定 |
| 5 | 萃取寫 `accepted`、`said` 對得上、沒有等回答的 | 已接受 |
| 6 | 清單有「鼻型微調」，萃取不寫 `id`、寫「鼻型微調（山根）」 | 還是一張 |
| 7 | `parts: ["nose","expression"]`、`next: "一個月後回診"`、`days: "30 天"` | 部位只有五官、沒有回診、天數 30；整筆照記 |
| 8 | `paid: 18000` 又送 `spend 18000`，兩種順序 | 帳上只少 18,000 |
| 9 | 總價 18,000、`paid` 2,000、`owe` 17,776，兩種順序 | 欠款 16,000 |
| 10 | 之後一輪 `paid: 16000`；另一次是玩家自己說還錢（`repay` 已經執行），萃取又寫 `paid: 16000` | 兩次都只少 16,000，那筆欠款清掉 |
| 11 | 錢不夠、不在可以談的地點、沒有卡 | 接受照樣成立 |
| 12 | 已接受的卡缺 `effect`、`parts`，下一輪萃取用 `id` 補上（沒有 `said`） | 補上之前一直在清單上；補上後照常算進度、貢獻 `bodyChanges`，仍然是已接受 |
| 13 | 沒有療程、不在可以談的地點 | 三種提示詞和沒載入時一字不差 |

## 審查後的修改（`dev/reviews/review-2026-12-23-M8.md`）

- `paid` 只在玩家接受過的卡（`acceptedAt`）扣；新卡直接寫「停了」之類的不扣。同一輪同金額送兩次只扣一次。
- 做完（走到最後一格、接受超過一天）的療程可以再做：按鈕、玩家的話、萃取寫 `accepted` 附原話（用名稱、不寫 id）都另開「（第二次）」，效果、部位、天數、保養照舊，價錢重新談。
- 沒接受的療程不記欠款：這一輪記下、`what` 寫到療程名稱的欠款用 `void_debt` 收回；同名、接受過而且可能還欠著（沒寫價錢或沒付清）的卡存在時不動。
- P0 清單：沒有部位的感受類、缺 `effect` 或 `parts` 的，做完 3 天後不再列。
- P3：「正文自己替主角答應、還沒動手的」寫 `proposed`；已經做下去的進 `majorDecisions`（提示詞定稿以程式為準）。

## 白箱後的修改（`dev/reviews/whitebox-2026-12-23-M8.md`）

提示詞以程式為準（`treatment/present.ts`）：P2 加「回『好』就是答應」（WB-02）與回診不另外記（WB-04）；P3 的 `paid` 只寫當場付的（WB-01）、`next` 加回診由遊戲排（WB-04）。

- 同一天自己記過回診（標題寫到療程名稱，或回診、複診）就不另外排，卡上的 `next` 照那一筆（WB-04）。
- 付不出的錢不算 `paid`：記成帳單的另記 `billed`（核欠款時一起扣）；付不出的還款什麼都不記。撤銷時帳單一起拿掉（economy 的 `bill_overdue` 可撤銷，新查詢 `economy.chargeable`）。
- `record_treatment` 多一個可省略的 `at`（`HH:MM`），回診照正文約的時間（WB-08）。`spend`／`repay` 的說明寫明付尾款用 `repay`（WB-11，在 `economy`）。
