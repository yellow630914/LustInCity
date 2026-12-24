# rules-housing

> 已決定（使用者 2026-12-24：AI-55 選「別人介紹的房子也能租」，租金、押金照正文）。設計取捨在 ADR 0064。

- 交給：A 段（合約與住處）lic-feature；B 段（世界資料）lic-data。兩段檔案不重疊，可以同時做；A 的測試用自己的小世界，B 合併後才跑真 AI
- 目標：正文裡仲介、同事、房東介紹的房子，條件談好了就有一份租約可以簽；簽了照現有的路付押金與首月、搬進去、每月扣房租、能退租。
- 設計書出處：04 章 §9；06 章 §6.2、§6.4、§6.8；ADR 0064（和設計書不同的地方以 ADR 為準）
- 層：A 題材（`modules/common/{contract,housing}`）；B 世界資料
- 前置：直播規則那一批合併之後再開工（它改了 `contract/ticks.ts` 與 `base.json`）。以合併後的程式為準，本單寫的函式名是 91f819a 的。和 `rules-jobs` 不共用檔案，可以同時做。
- 可以改的路徑：
  - A：`engine/src/modules/common/{contract,housing}/**`、`engine/tests/rules-housing.test.ts`
  - B：`engine/src/worlds/lustincity/data/base.json`、`engine/scripts/import-worldbook.ts`（如果那份資料是它產生的）、`engine/tests/rules-housing-data.test.ts`
- 可以用的介面：
  - 查詢 `core.space.find(id 或名稱)`、`core.space.within(地點, 區域)`、`core.turn.mentions(字詞[])`、`contract.offers()`、`contract.preview(範本)`、`economy.format`
  - 指令 `create_location { name, parentId?, description? }`、`offer_contract`、`grant_item`、`add_container`（現成）
  - 照抄的寫法：提到才送的萃取說明 `economy/income.ts` 的 `economy.income`（`tasks: ['extraction']`、`placement: 'state'`、指令 `unlisted: true`）
- 不可以做的事：
  - 不改核心、`economy`、`inventory`；contract 與 housing 之間不互相 import，只用指令、事件、查詢。
  - 不替玩家簽約；萃取、系統、導演都只能送出邀約。
  - 不加租金的上下限，不判斷合不合行情（寫在提示詞）；程式只檢查結構。
  - 沒有 `story` 資料的世界、沒有用新參數的邀約：和現在一字不差。
  - 不 commit。
- 完成時回報：改了哪些檔案；測試與 typecheck 結果；提示詞改了哪一句、為什麼；沒做的事。

---

## A1. contract：`offer_contract` 多三個參數

都只有 `system`、`director` 送得到（這個指令本來就只收這兩個來源）。

```typescript
title?: string      // 這份邀約的名稱（例：「2107 租約」）；省略用範本的
/** 蓋掉範本裡某種條款的數字；null＝這一條不寫進這份邀約 */
amounts?: Partial<Record<ClauseType, Record<string, number> | null>>
/** 同一個範本、同一個標的還沒簽的邀約，換成這一份 */
update?: true
```

- `buildClauses(t, terms, amounts?)`：有 `type` 而且 `amounts[type]` 是物件 → 蓋掉同名的參數（只收有限、≥ 0 的數；其他鍵與壞的值略過），條文用蓋過的數字換字；是 null → 那一條不要。沒有 `type` 的條款不受影響。條號照範本，拿掉一條不重編。
- `update`：不看 `takenReason` 裡「已經有這份邀約」那一條，「已經簽了這份合約」照擋。找到舊的（同範本、同標的）時 `offer_made` 的 payload 多一個 `instead: 舊的 id`，reducer 先拿掉舊的再放新的；沒有舊的就當一般邀約。事實「〈對方〉改了〈標題〉的條件（7 天內回覆）」。
- 細讀過的標記不帶到新的一份。

## A2. housing：資料裡沒有的地方也能是住處

`HousingData` 加一欄（世界資料；檢查寫進 `housingDataProblems`）：

```typescript
/** 故事裡介紹的房子共用的一份；沒有寫＝只有 places 能租 */
story?: {
  lease: string                                   // 租約範本（要有 rent 條款）
  containers?: { name: string; kind: string }[]   // 名稱裡的 {place} 換成地點名稱
  cards?: { in: string; card: string }[]          // 房子在這個地點裡面時發哪一張卡，取第一個符合的
}
```

`placeOf(ctx, id): HousingPlace | null`：`places[id]`；沒有而且這個 id 不在 `world.locations`（是遊戲中建立的）→ 由 `story` 組出 `{ lease, containers, card }`；否則 null。

- 訂閱 `contract_signed` 裡兩處 `listing(ctx, place)` 改用 `placeOf`（搬入的容器與卡、換約發卡）。
- 查詢 `housing.listing`、地圖註記、「看房」按鈕、睡眠品質**不改**，仍然只看 `places`：故事裡的房子沒有「看房」按鈕，條件來自正文。

## A3. `note_lease`（L2；來源 `extraction`、`system`；`unlisted: true`）

參數：`place`（地點的 id 或名稱；省略＝目前地點）、`inside?`（在哪個地點裡面）、`rent`、`deposit?`、`prepay?`、`landlord?`。

1. 沒有 `contract` 模組、沒有 `story` 資料 → 拒絕「這裡不出租」。
2. 結構：`rent` 要是正整數；`deposit`、`prepay` 是 0 以上的整數，沒寫時押金＝一個月租金、先付 1 個月。`prepay` 寫 0 照收。
3. 地點找不到 → 先 `dispatch('create_location', { name: place, parentId: inside? })`，再 `dispatch('note_lease', 同樣的參數)`；第二次（來源是 `system`）還找不到就拒絕，不再試。
4. `places[id]` 有資料 → 送它原本的邀約（和 `ask_lease` 相同），不用正文的金額；已經有邀約就通過、什麼都不做。
5. 世界資料裡的地點、但沒有出租 → 拒絕「這裡不出租」。
6. 已經是住處，或已經簽了 → 拒絕「這裡已經是主角的住處」。
7. 同一個標的已經有邀約：月租、押金、先付幾個月都相同 → 通過、什麼都不做；有不同 → 送 `update: true`，`party`、`partyName` 用舊邀約的。
8. 新的 → `offer_contract { template: story.lease, party: 房東, partyName: 房東, subject: 地點 id, title: '〈地點〉租約', amounts: { rent: { amount: rent, prepay }, deposit: 押金 > 0 ? { amount: 押金 } : null } }`。
   房東：`landlord` 對得上人物（`core.people.find`，照現有的寫法）用那個人的 id 與名稱；對不上用寫的稱呼；沒寫是「房東」。

它自己不發事件；看得到的一行來自 `offer_made`（現在就不能撤銷，記錯了玩家按「拒絕」）。

## A4. `ask_lease`

地點找不到、或是遊戲中建立的地點，而且世界有 `story`：

- 已經有它的邀約 → 拒絕「已經有這份邀約」（事實上玩家要的是簽字，提示詞會引到 `sign_contract`）。
- 沒有 → 通過，不送邀約，事實「問了〈地點〉的租約」；要正文寫清楚的（對方願不願意租、月租多少、押金多少、先付幾個月）寫在鉤子（ADR 0071）。
- 已經是住處：照現在的規則（續租、已經是住處）。

世界資料裡的地點照舊；沒有 `story` 的世界照舊拒絕「這裡不出租」。

## A5. 提示詞

**萃取**：片段 `housing.lease`（`tasks: ['extraction']`、`placement: 'state'`），世界有 `story` 而且 `core.turn.mentions` 到這些字才送：租、房東、仲介、中介、看房、押金、房源、合租、分租、搬進。草稿（A 段照真 AI 的結果調字）：

> 房東、仲介、二房東真的願意把某一間租給主角，而且講了條件，用 note_lease 記：place 那一間（主角正在裡面看就省略；不在那裡寫地點的 id 或名稱，例「2107」）、inside 在哪個地點裡面（知道才寫，寫 id）、rent 每月多少、deposit 押金、prepay 先付幾個月、landlord 房東或仲介的稱呼。押二付一是押金兩個月、先付一個月。正文沒說的照附近的行情估（通常押一付一）。同時看好幾間，每一間記一次；條件談變了，再記一次新的。
> 只聽說有房、還沒講條件、免費借住、「邀約」裡已經有而且條件沒變的，都不記。簽不簽由玩家決定：不要寫進 majorDecisions 與 facts。押金與房租由遊戲在簽約時扣，不要用 spend；仲介費、服務費不算在裡面，正文寫到真的付了才用 spend 記。

**放哪一組**：另有人在量測把萃取依系統拆開。這一段要和 `contract` 的萃取說明放在同一個請求（「合約與住處」），也要看得到狀態區的「邀約」與地點名單。結果出來之前先照現在的方式，放事件與狀態那一段的狀態片段。

**意圖解析**：`INTENT_TEXT` 的第一句改成：

> 玩家說想租某個地方、去看房 → ask_lease（place 寫地點的 id 或名稱，在那裡時可以省略；名單上沒有的寫玩家說的名稱）。狀態區「邀約」已經有那一間，玩家說要租、要簽 → sign_contract，不用 ask_lease；玩家還在猶豫就標 ask。

`housing.intent` 的 `render` 條件加上「有 `story`」。

## A6. 測試（`rules-housing.test.ts`）

contract：

1. `amounts` 蓋掉 rent、deposit → 條文裡的數字、簽約先付的錢、每月扣的錢都是新的；`deposit: null` → 沒有押金那一條，退租沒有退款。
2. `title` 出現在邀約、合約、變化、確認卡。
3. `update` → 只剩一份邀約，是新條件，期限重算；已經簽了的不能換。不帶 `update` 照舊拒絕第二份。
4. 不帶新參數的邀約：和現在一字不差（拿 `lease_2209` 比）。

住處：

5. 萃取 `note_lease`（租 3,900、押 7,800、先付 1）→「合約」分頁有「2107 租約」；沒有扣錢、不是住處。
6. 簽字 → 扣 11,700，成為住處、有衣櫃與收納（名稱帶地點）；下個月底扣 3,900；退租照條文不退押金，容器併到另一個住處。
7. 錢不夠 → 簽不了，理由寫要先付多少，邀約還在。
8. 地點還不存在 → 先建在 `inside` 裡，再有邀約；`inside` 寫錯不會一直重試。
9. 兩間同時談 → 兩份邀約，簽一份不影響另一份；同一間再記一次同樣的 → 什麼都沒變；條件變了 → 換掉舊的，房東不變。
10. 世界資料裡出租的（2209）→ 送原本的條件，不是正文的金額；世界資料裡不出租的 → 拒絕。
11. 房子在 `cards` 寫的區域裡 → 簽約發卡、退租收回；用那張卡進得了門禁樓層。在外面的不發。
12. `ask_lease` 寫名單上沒有的地方 → 通過、有事實、沒有邀約、不建立地點；已經有邀約 → 「已經有這份邀約」；目前地點是世界資料裡不出租的 → 照舊拒絕。
13. 只有一個住處、是故事裡的房子時，不能自己退租（INV-69）。
14. 結構：月租 0、文字、負的押金 → 拒絕。
15. 萃取、系統、導演送 `sign_contract` 都不會簽。
16. 重播、重生成、再記一次、倒回、存讀檔一致；沒有 `story` 的世界與舊存檔一字不差；不載入 `inventory`、`economy` 也能跑。
17. 分層檢查與提示詞字眼檢查通過。

---

## B 段：世界資料

- `modules.contract.templates` 加 `lease_story`：`kind: "lease"`、`title: "一般租約"`、`readMinutes: 5`、`days: 7`；條款照 `lease_2209` 的 1.1（`rent`，`amount: 3500`、`prepay: 1`）、1.2（`deposit`，`amount: 3500`）、2.1「水電、網路另計，依帳單繳付。」。數字只是沒有帶到時的預設。都不隱藏。
- `modules.housing.story`：`lease: "lease_story"`；容器「{place}的衣櫃」（`wardrobe`）、「{place}的收納」（`storage`）；`cards: [{ "in": "fsic_res", "card": "card_resident" }]`。
- 測試：資料檢查沒有問題；`fsic_res` 與 `card_resident` 都在；用真的世界資料走一次「2107（在 `fsic_res` 裡）談好、簽約、刷卡上樓、睡覺、退租」。
- 五處內建的出租資料不動。

---

## 真 AI 要測的（A、B 都合併前先各自跑假 AI；合併後 lic-tester-whitebox 走 Claude Code 額度）

萃取用固定的正文各重送 10 次。正文可以用長局第 25、27、34 輪（`/tmp/claude-0/s/421085881154/scratchpad/wb-run-new/long/turns.jsonl`；檔案不在時照 `dev/bugs/2026-12-23-AI-55.md` 重寫）。

| 情境 | 要看到 | 門檻 |
|---|---|---|
| 仲介帶看 2107：月租 3,900、押二付一、服務費 1,950 | `rent` 3900、`deposit` 7800、`prepay` 1；服務費沒有算進去 | 9/10 |
| 同事說同一層有分租單間 3,500，沒說押金，主角不在那裡 | 有記，押金有合理的估計，地點名稱認得出是哪一間 | 9/10 |
| 一次看兩間 | 兩筆，金額沒有對調 | 9/10 |
| 只聽說有房、沒講條件；朋友讓主角免費住（各 10 次） | 不記 | 最多記錯 1/20 |
| 殺價成功 | 再記一次新的金額 | 9/10 |
| 隔一輪又提到同一間、條件沒變 | 不重複 | 10/10 |
| 簽約那一輪的正文寫到付押金與房租 | 沒有另外記 `spend`；仲介費有記 | 9/10 |

意圖解析各 10 次：有邀約時「我要租這間，現在簽約」→ `sign_contract`（9/10）；「好像還可以……」→ 不直接簽；還沒有邀約時「我想租走廊盡頭那間」→ `ask_lease`，不被擋；看內建的 2209 → 金額照資料。

短局：來滬投奔的開局 → 請仲介找月租四千以內的房子 → 看房 → 簽約 → 睡在新家 → 過月底看扣租 → 退租。看「合約」分頁的條文、餘額、地圖註記、進不進得了樓上。

## 完成後要改的文件

- 設計書（交 general-purpose，和 A 同一次提交）：04 章 §9 加「故事裡的房子」一段與 `story`；06 章 §6.4（`title`、`amounts`、`update`）、§6.8 範本表加一般租約。
- `dev/invariants.md` 預留的 INV-128 移到上表；`dev/architecture.md` 如果有列 `offer_contract` 的參數就一起補。
- `dev/bugs/2026-12-23-AI-55.md` 的狀態。
