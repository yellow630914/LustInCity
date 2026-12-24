# story-decides

> 已決定（使用者 2026-12-24）。取捨在 ADR 0068；核心已經在同一個分支做完。

- 交給：§2–§7 lic-feature（可以拆成三份同時做：A＝§2＋§3、B＝§4、C＝§6＋§7；A 先做最好，其他份的測試會用到它）；§5 療程由正在改療程模組的那一位接（只列需求）；§8 lic-ui；§11 lic-feature（等 §2–§7 合併之後再派，它會動到同一批檔案的說明）
- 目標：正文寫主角簽了、借了、辭了、付了、報名了、刺了，就照記一次、扣一次錢、通知玩家；不會因為同一輪又寫、下一輪又提到而記兩次。
- 設計書出處：01 章 §3.6、06 章 §5–§6、07 章 §4.3、08 章 §2、09 章 §4。設計書還沒改，和 ADR 0068 不同的地方以 ADR 為準。
- 層：題材（`engine/src/modules/common/*`）、介面（`ui/`）
- 可以改的路徑：各節寫的模組資料夾，與那一節列的測試。不改 `core`、`kernel`、`pipeline`、`prompts`。
- 可以用的介面（說明在 `dev/architecture.md` §41）：
  - `CommandHandler.confirm(ctx, cmd)` → `{ title, summary, standing? }` 或 null（`kernel/types.ts`）
  - `EventDef.notice(e, ctx, told)`：`told`＝正文替主角決定的
  - `ValidationResult.data: { same: true }`、`Command.again`
  - 貢獻點 `standing`（ctx → `Standing[]`）
  - 面板按鈕 `fields`（`AppField[]`，和 App 的表單欄位一樣）
- 基底：`w-batch3`（aac1041：第二批的錢與帳戶、改名與圖片、開局衣櫃都在）。核心的補丁直接套得上。§2–§7、§11 的引擎部分在這個基底上粗做過一次（原型，不合併），驗收測試全過；所以照著做做得到，做不到時多半是漏了一處。
- 註解寫著舊規則的（「萃取不能記」「由玩家決定」「記成未記錄」；搜 `重大決定`）跟著改。
- 不可以做的事：模組不 import 別的模組；不在程式裡判斷正文寫得對不對、合不合理；不加新的提示詞規則（這張工單的字只能變少）；不改直播尺度、17 章親密場景、`org_ask`；不改 18 歲的檢查；不 commit。
- 驗收：`engine/tests/pending/story-decides.test.ts`（單跑 `npx vitest run tests/pending/story-decides.test.ts`，可以加 `-t 借錢`）全過；§9 列的既有測試改好、全套通過；typecheck 通過。**pending 全過才能合併這個分支**：核心已經放開限制，模組還沒接上時會記兩次。合併時把這個檔案移到 `engine/tests/`。
- 順序（使用者定的）：防重複（§2–§9）→ 分組（§11）→ 覆盤的畫面（§12）。每一步量過（§10）再決定要不要打開下一步。
- 完成時回報：改了哪些檔案；測試結果；提示詞前後的字數；沒做的事。

---

## 1. 核心已經替你做的（照著用，不要重做）

萃取送來、`confirm` 有回傳草稿的指令，kernel 依序看：

1. 同一個標題還在等玩家回答 → 不記。
2. 這一輪已經有同一個標題的決定（玩家做的、正文寫的都算）→ 不記，「看起來和剛才那筆相同，沒有再記」，可以補記。
3. 玩家這一輪在卡上按了不要、這一輪判定過沒有發生 → 不記。
4. 前三輪有同一個標題的，或草稿寫 `standing: true` → 不記，「看起來是之前就記過的那一筆，沒有再記」，可以補記。
5. 其他 → 照一般指令執行；它在 `resolve` 裡 `dispatch` 的指令算同一個決定，不再問、不另外通知（後續指令的 `sources` 要有 `system`）。

所以模組要做的只有四件：

- **標題**：寫出對象與金額，而且同一個決定不管由哪個指令提出，標題一個字都不能差。先用狀態裡的名稱（卡上的、名單上的），不用 AI 這次寫的名稱。
- **`standing`**：狀態裡已經有這一件時寫 `true`。
- **通知**：想寫得比摘要清楚才寫 `notice`；只在 `told` 時通知的寫 `(e, ctx, told) => (told ? '……' : null)`。不要用 `e.decision` 判斷（玩家自己做的也有）。
- 自己比出來的重複：回傳 `{ ok: false, severity: 'reject', reason: '看起來是之前就記過的那一筆，沒有再記', data: { same: true } }`，玩家就能補記。**`cmd.again` 是 true 時跳過自己的比對**，不然補記永遠不會成功。

貢獻點 `standing` 每件一行，格子是給 AI 看的字，金額用 `money(ctx, n)` 排好（「¥5,000」）。

## 2. 合約與住處（`contract`、`housing`）

1. `contract/commands.ts`：`sign_contract`、`terminate_contract` 的描述拿掉「重大決定：只有玩家自己決定；」，留「玩家猶豫時標 ask」。
2. `contract/events.ts`：`contract_signed`、`contract_renewed` 的 `notice` 條件改成 `told || e.source === 'intent'`。開頭「照你說的，」只給玩家自己說的；`told` 時改成「主角」（「主角和林姐簽下……」）。職位與薪水那一段（`payOf`）照現在。`contract_ended` 加 `notice`：`told` 時寫「主角解除了和〈對方〉的〈標題〉。」。
3. `contract/rules.ts` 的 `findOffer`、`findContract`：id 與標題都對不上時，把字串交給查詢 `core.space.find`，用地點 id 找 `subject` 相同的；剛好一份才算。（同一輪先 `note_lease` 再 `sign_contract { offer: "2107" }`，AI 還不知道邀約的 id。）
4. `contract/index.ts` 加 `standing`：每份生效中的合約一行（`id`、`what` 標題、`who` 對方；租約加 `amount` 每月多少）。
5. 文字（`contract/present.ts` 的 `EXTRACTION_TEXT`）：第一句「簽約、解約是主角的重大決定：萃取不要記。」換成「正文寫主角簽了狀態區「邀約」的那一份：sign_contract（offer 寫 id），押金與首月由遊戲扣，不另外送 spend；主角解約：terminate_contract。」其他不動。`INTENT_TEXT` 不動（量過的字）。
6. `housing/index.ts`：`LEASE_TEXT` 的「簽不簽由玩家決定：不要寫進 majorDecisions 與 facts。」換成「主角當場就簽了：接著送 sign_contract（offer 寫同一個 place）。這些不寫進 facts。」。`INTENT_TEXT` 的「簽約與退租只有玩家自己說了才用；」與「，不要替玩家決定」刪掉。

## 3. 經濟（`economy`）

**帳戶**（AI-115，已經做好，全部照舊）：收錢與借錢用 `receiving`（萃取也算 AI 來源：填「沒說」、漏填、寫了沒有的帳戶都入預設帳戶並標 `unsaid`），付錢用 `payCheck`（寫了沒有的帳戶、那個帳戶不夠，都從別的帳戶付）。所以這一節只要管「記不記」，不用另外處理帳戶。比是不是同一筆時**不看帳戶**：借錢寫了支付寶、到帳那一句被寫成銀行，還是同一筆。摘要裡的「（入現金，正文沒說，可以改）」會跟著進通知，留著。`recentIncomeLine`（最近入帳）只給正文，不要加進萃取。

**借錢**（`borrow`）
1. `sources` 加 `extraction`，拿掉 `judged`。萃取送來的一律當作 `agreed`（對方肯不肯正文已經寫了）；`validate`、`confirm`、`resolve` 三處的 `agreedOf` 一起改，不然看不懂的還款日會被退掉。
2. `confirm` 加 `standing`：同一個債主、`principal` 相同的欠款還在。標題照舊「向〈誰〉借 ¥X」。
3. `standing` 貢獻：每筆欠款一行（`id`、`what: '欠款'`、`who` 債主、`amount` 還欠多少、`note`）。

**大額付款**（`spend`、`repay`）
4. 不再出付款卡：刪 `asksFirst`、`answered`、`asking` 與兩個指令裡用到它們的地方；`confirm` 一律回傳草稿。`story_pay`、`unpaid`、`paidSince`、`story_unpaid` 留著：舊存檔裡可能還有一張在等回答的卡。
5. `spendDraft` 的標題改成「花 ¥X：〈名目〉」（沒有名目就「花 ¥X」）。`repayDraft` 不變。
6. 萃取送來的 `spend`（`!cmd.again`）自己比是不是同一筆，寫在現有的 `alreadyCharged` 之後：金額相同、`evident(ctx, 這一筆, 那一筆)` 成立，而且那一筆是（a）這一輪玩家自己付的，或（b）大額的、這一輪或前三輪付的 → 不記，`data: { same: true }`。小額跨輪不比（每天買同樣的早飯；靠 `BOOKED_NOTE`）。不要用 `sameMoney`：它把分不出來的都當同一筆，「攝影課訂金」和「二手筆電」會被併掉。
7. 大額錢不夠（全部帳戶加起來都不夠）：`validate` 不擋；`resolve` 照 `story_pay` 現在的做法，用 `inventory.boughtFor` 找出東西、呼叫 `unpaid(…, 'short', out)`，錢不扣、東西收回。小額照舊拒絕。
8. 現有那幾種「這一筆已經記過了」的拒絕（`duplicate`、`alreadyRecorded`、收入的、欠款的）都在 `data` 加上 `same: true`，玩家也能補記；理由的字不變。

**`charge` 加 `seen`**
9. 參數 `seen: true`＝送的模組認出這是正文回頭提到、已經付過的。`validate`：`seen === true && !cmd.again` → 不扣，`data: { same: true }`，理由同上。§5、§6 用。

**每月一整筆的固定收入**（`income.ts`、`deal.ts`）
10. 刪 `deal.ts` 與它的 export、`incomeDecisionForm`、`decisionForms` 貢獻、`changedLump`、`CHANGE_WORDS`、`firstPerson`、`sponsorName`、`noteName`、`LUMP_REFUSED`。
11. `add_income`、`set_income` 整筆的直接記、直接改。`add_income` 的 `sources` 拿掉 `director`：新增與改金額只由萃取記，意圖解析、導演都不記。
12. `confirm`：新的整筆 → 「〈名稱〉固定給主角 ¥X」；改整筆的金額、整筆轉成一人一份 → 照現在的 `lumpChange`。同名、金額沒變的不是決定（照現在：當作有往來）。一人一份的（收費群）不是重大決定。
13. 面板「加一筆固定收入」（`note_income`）改成 `fields` 一張表：`name` 名稱（文字，placeholder「例：老顧的贊助」）、`amount` 金額（數字，1 以上，元）、`every` 多久一次（每月／每週，預設每月）、`dueDay` 每月幾號（1–31，「空著是今天幾號」）。`note_income` 只收這四個參數，名稱與金額必填；拿掉 `text`、`from`。`Income.from` 欄位與事件的 reduce 不動（舊存檔）。
14. 文字：
    - `EXTRACTION_GUIDE` 第二點整條換成：「- 一個人固定給主角一整筆（贊助、包養費、生活費），主角答應了：add_income 寫 name（誰給的，例「老顧的贊助」）、amount、every、dueDay（每月幾號，月底寫 30，沒說就省略），不寫 price、count。」
    - `LUMP_GUIDE` 換成：「整筆的（沒有人數的）說好改金額：set_income 寫 income 與新的 amount。」

**能用欄位比的不用字詞比**（ADR 0068 第 11 點）
15. `borrowedNow`：刪 `LOAN_WORDS`、`aboutLoan`。同一筆＝這一輪借到、金額相同，而且不是「兩邊都是認得的人物（`ctx.state.npcs` 或 `ctx.world.characters` 有這個 id）、又不是同一個」。貸款公司的名稱和經辦人對不起來，所以有一邊不是人物就算同一筆。
16. `repaidAlready`：萃取那一側不先看 `REPAY_WORDS`；同一筆＝這一輪還過（`debt_repaid`，或類別是還款的花費）、金額相同、對象相同（對象沒寫在 `to` 時，名目裡有那個人的名字也算）。意圖解析那一側不動。
17. `FEE_WORDS`、`LEASE_WORDS`、`PREPAY_WORDS`、`DAILY_CATEGORIES` 留著，註解補一句為什麼：花費付的是什麼是自由文字，沒有欄位可以比；清單上線後由白箱量，沒有用到就刪。

**文字**（`economy/index.ts` 的萃取說明與 `spend` 的描述）
18. 刪：`spend` 描述的「；判定摘要已經寫「花了……」的不要再送」；「金額再大的花費也照樣送 spend（大的遊戲會先問玩家要不要付）。」；最後一句「判定摘要裡已經寫了的花費與收入……照常記。」
19. 「借入（主角向別人借錢）是主角的重大決定……借到現金才算借入。」換成「借入（對方答應、主角也借了）用 borrow，錢由它入帳，不另外送 earn、owe。」
20. `BOOKED_NOTE` 一個字都不要動（量過）。

## 4. 工作與組織（`occupation`、`organization`）

1. `note_job` 加參數 `taken`（true：主角已經答應去做）。`confirm`：沒有 `taken` 回傳 null（照舊，對方答應、主角還沒回答的出卡，ADR 0063）；有 `taken` 時回傳和 `take_job` 一樣的草稿（共用同一個函式，標題「到〈店名〉當〈職稱〉」，**不要帶 `card`**）。要涵蓋四種：新邀約、改到一份還沒答應的邀約、內容沒變但邀約還在、店還不存在要先建地點的。
2. `resolve`：`taken` 時照舊走到 `take_job`；「內容沒變但邀約還在」那一支也要 `dispatch('take_job', …)`。
3. `quit_job` 的 `sources` 加 `extraction`，`unlisted` 照舊（指令寫在下面的說明裡）；`account` 的說明「玩家有說才寫」改成「有說才寫」；工作已經結束的照舊拒絕或略過。
4. `job_taken` 加 `notice`（薪水用現成的 `payTerms`）：`told` 時「主角答應到〈店名〉當〈職稱〉（〈薪水〉）。」。
5. `standing`：每份已經答應的故事工作一行（`id`、`what` 職稱、`who` 店名、`amount` 薪水）；組織的成員身分也一行（organization 自己貢獻：`what` 職位、`who` 組織名）。
6. `organization` 的 `leave_job`：`if (job && cmd.source !== 'extraction')` 拿掉來源那一半。
7. 文字：
   - `EXTRACTION_GUIDE`（`story.ts`）最後一段「主角答應了沒有不用管，遊戲會問玩家；用了 note_job，就不要再寫進 majorDecisions 與 facts，也不要用 add_income。」換成「主角答應去做了（說好、去報到、開始上班），多寫 "taken": true；還沒回答就不寫，遊戲會問玩家。辭職用 quit_job（job 寫 id 或店名）。用了 note_job，就不要再寫進 facts，也不要用 add_income。」
   - `organization` 的 `EXTRACTION_TEXT` 最後一句換成「主角換了職位用 change_position，離開組織用 leave_job。」；`intentText` 的「這幾個都是主角的重大決定，只有玩家自己說了才用；」刪掉，後半句留著。

## 5. 療程（`treatment`）：只列需求，由正在改這個模組的人接

1. `record_treatment` 拿掉 `said` 與 `playerSaid`。`confirm`：這張卡從「不是已接受」變成 `accepted`、而且沒有 `secret` 時，回傳標題 `做「〈卡上的名稱，沒有卡用寫的名稱〉」`（和 `accept_treatment` 一字不差）；其他回傳 null。
2. 這一輪還有同一項在等玩家回答（`ctx.state.pending` 有同一個標題）：`confirm` 回傳 null，照「等主角決定」記下細節，不算接受、不扣錢。
3. 玩家這一輪說了不做（`treatment_declined`，名稱相同）：`validate` 拒絕，「主角這一輪決定不做」。
4. 做完的卡再被寫成 `accepted`：當作回頭提到，不另開「（第二次）」；玩家自己說要再做（`accept_treatment`）才另開。
5. 隔輪不重複扣款：前三輪付過同樣的金額（`paidMark`），或「已付＋這次 > 總價」→ 卡上的已付不動，`charge` 帶 `seen: true`。同一輪剛接受的不算。
6. `treatment_recorded` 的 `notice`：`told` 時「主角決定做「〈名稱〉」（¥X）。」。
7. `standing`：清單上（`listed(ctx)`）已接受、沒有 `secret` 的，每張一行（`id`、`what: 療程「〈名稱〉」`、`amount` 總價）。
8. **主角不知道的長期變化**（ADR 0068 第 10 點）：
   - `Treatment.secret?: string`（一句真相）。`record_treatment` 加參數 `secret`；寫了就直接算已經開始（`accepted`），天數、部位、分格沿用現成的。
   - 面板：標題「原因不明的變化」、狀態字「原因不明」，只有效果、進度（可以改天數）與「停掉」。摘要「身體有了原因不明的變化」。狀態欄、面板、本輪變化都不能出現 `secret` 與 `name`（例：「保健食品」）。
   - `edit_treatment { id, stop: true }`：停在當時那一格（現有的 `stopped`）。
   - 正文與萃取另有一段，標題「主角不知道的事」：「- 〈secret〉（主角不知道）：〈效果與進度〉」。`treatment.list` 不列這幾張；意圖解析完全看不到。
   - 正文寫主角知道了：`record_treatment { id, known: true }` 清掉 `secret`，變成一般的一筆。
   - 說明只在提到時才送（查詢 `core.turn.mentions`，字詞例：下藥、加了東西、偷偷、不知情、保健食品；或已經有這種卡）：「有人瞞著主角、長期讓主角的身體改變：record_treatment 寫 name、secret（誰、怎麼做，一句話，只寫大概）、effect、parts、days；主角後來知道了，寫 id 與 "known": true。」
   - 內容保持抽象：不寫藥名、劑量、方法。
（基底裡 P3 的帳戶那一句已經換成「有 paid 就一定要填……」，不要動。）
9. 文字：P1 的「要不要做由玩家決定……都不是答應。」整段刪；P3 的 status 換成「- status：主角答應了、做了，寫 "accepted"；對方提了方案、主角還在想，寫 "proposed"；做到一半停掉的寫 "stopped"。」；P3 的錢那一條「；同一筆不要再送 spend，也不要標成重大決定。」換成「，不另外送 spend。」

## 6. 課程與刺青（`courses`、`tattoos`）

1. `record_course` 拿掉 `said` 與 `playerSaid`。`confirm`：從「不是在修」變成 `taking` 時回傳標題 `報名「〈名稱〉」`（和 `enroll_course` 一字不差）；還在等玩家回答同一門時回傳 null、照「等決定」記、不扣錢。
2. 學費隔輪不重複扣：前三輪付過同樣的金額（`paidMark`）→ `charge` 帶 `seen: true`，`paidMark` 不更新。
3. `course_recorded` 的 `notice`：`told` 時「主角報名了「〈名稱〉」（¥X）。」（沒付錢就不寫金額）。`standing`：在修的每門一行（`id`、`what: 課程「〈名稱〉」`、`who` 地點名）。
4. `note_school` 的 `left: true`：`confirm` 回傳「離開〈學校名〉」。
5. 文字：C3 的 status 換成「- status：主角報了名，寫 "taking"；對方介紹了、主角還在想，寫 "proposed"；上完了或退掉了，寫 "ended"。」；paid 的「；同一筆不要再送 spend」換成「，不另外送 spend」；C4 從「正文寫學校已經讓主角離校……」起換成「主角離校了（畢業、退學、休學辦好了），加上 "left": true。」C1 不動（去不去上課是日常行動，不是重大決定）。
6. `record_tattoo` 拿掉 `said` 與 `core.turn.said` 的檢查。`confirm`：身上原本沒有的刺青（不是紋身）回傳「〈位置〉刺青」；店裡刺的指令（`tattoos/commands.ts` 114 行的草稿）標題改成同一種寫法。這一輪同一個位置已經記過的照舊拒絕。
   （`dev/reviews/whitebox-2026-12-24-tattoo-toys.md` 第 1–6 項也要改同一段字與 `record_tattoo` 的說明：交給同一個人一起改，那幾項的字以報告試過的為準，只把 `said` 拿掉。）
7. 文字：店裡那一段「刺什麼、刺在哪裡由玩家決定；判定摘要寫刺好了才寫成刺好，沒有寫的停在主角還沒回答的地方。」刪；萃取那一段參數表拿掉 `said`，「身上原本沒有的刺青……不要再記。」整句刪，留「只是打聽、看圖案、還沒刺完的不記；別人身上的不記。」

## 7. 其他模組的提醒

「已經記好的不要再送」只寫在 E1；下面是和它重複的，刪。刪完跑 pending 的「總字數」那一條。

| 位置 | 刪掉 |
|---|---|
| `inventory/commands.ts` `create_item` 描述 | 「；判定摘要已經寫「新物品」的不要再送」 |
| `inventory/present.ts` 萃取說明 | 最後一句「判定摘要裡已經寫了的物品……照常記。」 |
| `livestream/prompts.ts` `NARRATION` | 「做不做由玩家決定：玩家沒有說的，不替主角答應、露臉、脫衣、說出住處或給聯絡方式；正文停在主角還沒回應的地方。」換成「主角可以照做，但不超過這一場選的尺度。」（「玩家說了不要的，就是不要」與「不替主角下播」留著） |
| `worlds/lustincity/data/base.json` `siren_training`（交 lic-data） | 「，要不要答應由玩家決定」 |

先留著、等白箱量過再刪：`shop/present.ts`「這一輪的購買遊戲已經記好……」、`body/index.ts` 睡覺那一句、`phone/present.ts` npc_message 那一句、`tattoos` 以外各處「同一筆」的句子。它們各自量過，而且要分的是 E1 沒寫到的細節（吃掉只送 use_item、睡覺不另外補精力）。

## 8. 介面（`ui/`；lic-ui）

1. `SignNotice.vue`：同一輪的通知合成一塊。全部都是玩家自己說的簽約 → 照現在的樣子。只要有一則是正文替主角決定的（一行的 `source` 是 `extraction`）→ 標題「這一輪發生了：」，下面每件一行，按鈕「不要這樣，回到這一輪之前」。按不動時按下去說理由，和現在一樣；手機上按鈕一整行。
2. `ChangesPanel.vue`：`l.again` 的那一行加「補記」按鈕。`stores/game.ts` 加 `recordAgain(eventId)`，照 `undo` 的寫法呼叫 `pipeline/changes.ts` 的 `recordAgain`。補記之後那一行消失，多一行可以撤銷的。這個按鈕之後「可能沒記到」也會用（ADR 0069），寫成可以重複用的。
3. `PanelSections.vue`：按鈕有 `fields` 時按下去展開 `FormBlock`（`components/device/blocks/FormBlock.vue`），確定時把值併進 `params` 用 `game.instant` 送；沒填的欄位不送。
4. 刪 `ChangesPanel.vue` 的 `l.form` 那一段（表、「記好了」）；`engine/src/kernel/types.ts` 的 `ChangeLine.form` 與 `DecisionForm` 兩個標了 `@deprecated` 的跟著刪（要等 §3 做完）。
5. e2e：`sign-notice`、`change-ai`、`confirm`、`income-lines`、`life-ai` 裡「未記錄」「付款卡」「記成固定收入」的步驟改成通知與面板的表；手機與電腦兩種寬度都要截圖。

## 9. 要跟著改的既有測試（照新的規則改期望值；不是刪掉）

在基底上把 §2–§7、§11 全部照做一次，主套件剛好 25 個檔案變紅（80 條，加上整個跑不起來的 `M9-income-fixes`），都在下表。**表以外的變紅就是改壞了**；`account-pick`、`money-facts`、`sign-notice`、`tg-picture` 要一直是綠的。

| 檔案 | 哪幾條 | 改成 |
|---|---|---|
| `M3-economy` | 大額萃取、萃取借錢、錢不夠（大額的部分）、prompt 的字 | 照記、通知；大額錢不夠是「沒有付成」，小額照舊拒絕 |
| `fix2-money`（12 條）、`fix3-money`、`fix5-money`（19 條）、`fix6-money`（大額 2 條）、`fix7-money`、`M8-support`（6、7）、`M8-fixes-core`（WB-06） | 所有「出付款卡」的 | 直接付、同一筆不再記。舊存檔裡還在等回答的卡留一組（付、不付、不回答、錢不夠、存讀檔）：用 `kernel.emit('confirmation_requested', …)` 或存一份舊檔放好那張卡 |
| `fix8-loan` | 萃取寫的借錢照舊不記 | 照記一次 |
| `M9-income`（§6.1 整組與前兩條）、`M9-income-fixes`（整個檔案 import 了 `deal.ts`）、`M9-stage-a`（13） | `deal.ts` 與「未記錄附表」 | 認字的整組刪；換成直接記、改金額照改、一則通知；導演、系統不能加。`M9-income-fixes`：「認字（問題 7）」整組刪、「整筆的金額只有玩家能改（問題 4）」改期望值，其他 28 條照舊 |
| `M10-intimacy`（INV-115 固定給） | 照固定收入的規矩問玩家 | 照記、通知 |
| `M10-director` | 「帳單、欠款、固定收入……都在」 | 準備資料那一行用 `system` 送整筆的 `add_income`，現在系統不能替主角決定：來源改成 `extraction` |
| `M8-treatment`（6 條）、`M8-stage`（2、3） | `said` 的幾條；「再付一次同樣的金額」 | 不看原話；標一行、可以補記（§5 的人改） |
| `M8-courses`（10）、`tattoos`（正文：新刺青） | `said` 的幾條 | 不看原話 |
| `M5-contract`、`M5-organization`、`rules-housing`、`rules-jobs`、`M10-boundary-ai` | 「萃取送的不執行」 | 照記、通知；系統與導演照舊不行；開始親密場景、開播、上班照舊只有玩家能決定 |
| `M6-shop`（2 條）、`M10-polish`（1） | 只看提示詞的字 | 換成新的字 |

設計書要改的段落（總指揮派 lic-chronicler；不在這張工單）：00 章支柱三、P4、Q20；01 章 §3.3 例外、§3.4 兩張表、§3.6 全節、§4.4 的例子與表、待確認裡 §3.6 那條；06 章 §3 大額確認卡與 §5.5、§6.4、§6.6；07 章 §2.6–2.8、§4.3；08 章 §2.2–2.3、§5.1、§5.3；09 章 §4；16 章 §2.1–2.4。10 章的尺度、17 章不變。分組與覆盤打開之後，再補 01 章 §4 萃取怎麼送、§4.4 的「可能沒記到」（ADR 0069）。

## 10. 白箱要量的

真 AI（照 `dev/test-harness.md` 的設定）。**這張工單改的字都沒有用真 AI 試過**；N4、E1、E4 也是。

七種決定（簽約、解約、借錢、大額付款、療程或課程、換工作、離職），每種每個情境至少 10 次：

| 情境 | 要看的 |
|---|---|
| 玩家只給情境，正文自己寫主角決定了 | 有沒有寫；記一次；通知的對象、金額對不對 |
| 玩家說了要做、正文又寫一遍 | 不能記兩次；萃取有沒有又送（看請求，不只看結果） |
| 下一輪正文回頭提到；隔五輪再提到 | 不能再記 |
| 對方提議、還在談、朋友在勸、「改天再說」 | 不能記成答應 |
| 玩家明說不要 | 正文不能寫成答應；不能記 |
| 同一輪兩件不同的（兩個人各借一筆、付訂金又買東西） | 兩件都記 |
| 錢不夠 | 照規則；下一段正文知道 |

另外：

- N4：正文有沒有整段替主角講話（數主角連續台詞超過兩句的輪數，改前改後各 30 輪）。
- 固定收入：講定、改金額、只是提到，各 10 次；確認意圖解析沒有另外送。
- §3 第 17 點的字詞：把比對成立時是靠哪一條記下來，看清單上線後還有沒有用到。
- 不知情的變化：正文有沒有不小心讓主角知道；玩家看得到的地方有沒有露出來（各 10 次）。
- 一局完整遊戲（60 輪以上，含租屋、打工、借錢、一次療程、一門課）：最後逐筆對帳——正文寫過的每一筆錢、合約、工作，和帳上的對得起來。

**分組**（§11 做完才量；`extractionSplit: 'groups'` 和合成一次比）：用上次報告的 92 篇正文與判法，加上簽約、報名、療程各 10 篇（錢與約定在同一組的好處就在這裡）。看漏記、多記、記錯、重複（分同組內與跨組：ADR 0069 那張表逐列）、用量、等待，另外記每輪 `ExtractionRequest.dropped` 幾項（超過 0.2 項＝說明沒拆乾淨，列出是哪一句）。

**覆盤**（`extractionAudit`；在兩種送法的結果上各跑一次）：真的漏掉的抓到幾成；每 100 輪誤報幾件（目標少於 10，否則不打開）；`AuditResult.dropped` 有多少是原句抄錯；建議的指令按下去成功幾成；多花多少。

**之後要不要只由萃取記**：照 ADR 0068 那張條件表，把玩家說了、正文也寫了的決定與付款各量 100 次漏記。

## 11. 萃取分三組：把每個模組的指令與說明放對組（ADR 0069）

核心已經做好，預設關。這一節只加宣告與拆說明；**合成一次的提示詞一個字都不能變**（改之前先存一份 `extractionPrompt` 的輸出，改完比對）。

驗收：`npx vitest run tests/extraction-groups-modules.test.ts` 全過。說明見 architecture §42。

1. 模組的 `extractionGroup`：
   - `'deals'`：economy、occupation、contract、housing、shop、treatment、courses、inventory
   - `'look'`：wardrobe、body、photos、toys、tattoos
   - 不寫（＝`story`）：organization、relations、access、phone、platform、feed、skills、livestream、intimacy、director
2. 個別指令的 `group`：inventory 的 `move_item`、`mark_item`、`clear_item_mark` → `'look'`；organization 的 `change_position`、`leave_job` → `'deals'`；body 的 `record_experience` → `'story'`。
3. 萃取用的狀態片段加 `group`（只有資料的 `*.state.ids`、`*.list`、`inventory.ids`、`wardrobe.ids`、`calendar.*`、`economy.unpaid`、`platform.accounts`、`skills.cards`、`phone.state.extraction` 不加）：
   - `'deals'`：economy.booked、economy.income、occupation.jobs、housing.lease、shop.bought、shop.stocking、treatment.extraction、courses.extraction、courses.school
   - `'look'`：photos.extraction、toys.extraction、tattoos.extraction
   - `'story'`：platform.extraction、platform.groups.extraction、feed.record、livestream.extraction、skills.extraction、intimacy.ended.extraction、intimacy.planned.extraction、organization.raid.extraction、phone.told.extraction
4. 分組時改用的說法（提示用 `grouped`，片段用 `render(ctx, group)` 的第二個參數；長的說明不要抄兩份，用一個函式或 `replace` 拿掉那半句）：

| 哪裡 | 分組時 |
|---|---|
| `inventory` 提示 | 「用掉、丟掉、送人、放到別處用 use_item、discard_item、give_item、move_item」拿掉放到別處與 `move_item`；拿掉「東西被弄濕、弄髒、弄破用 mark_item。」 |
| `inventory` 新增一條（`text: ''`、`group: 'look'`） | 「吃了、喝了、用了東西恢復的精力與放鬆由遊戲算，不要另外記。」 |
| `occupation` 提示 | 「不要再用 earn、modify_stamina、wait 記一次」→「不要再用 earn 記一次」 |
| `occupation` 新增一條（`text: ''`、`group: 'look'`） | 「狀態區「工作」裡已有的工作，上班花的精力由遊戲算，不要另外記。」 |
| `occupation.jobs` | 「就不要再寫進 facts，也不要用 add_income」→「就不要再用 add_income」 |
| `economy.income` | 拿掉「用這些指令記了的，不要再寫進 facts。」 |
| `housing.lease` | 拿掉「這些不寫進 facts。」 |
| `courses.extraction` | 拿掉「（只寫進 facts 或人物筆記不算）」與最後一條「上課時間由遊戲排進行事曆……」；那一條另開一個片段給 `'story'`（合成一次時不出現，不然會寫兩遍） |
| `organization` 提示 | 拿掉最後一句「主角換了職位用 change_position，離開組織用 leave_job。」；另開一條 `text: ''`、`grouped` 是那一句、`group: 'deals'` |
| `body` 提示 | 拿掉「主角第一次做某類事時用 record_experience（同一類事用同一個 key）。」；另開一條 `text: ''`、`grouped` 是那一句、`group: 'story'` |
| `wardrobe` 提示 | 「衣物丟掉、扔進垃圾桶用 discard_item（引擎會自動脫下，不必再記 take_off）。」→「衣物丟掉、送人的由遊戲脫下，不必記。」 |
| `toys` 提示（`group: 'deals'`） | 只留「情趣用品……用 create_item，kind 寫「情趣用品」、use 寫用法。」；另開一條 `text: ''`、`group: 'look'`：「情趣用品戴在身上的用 wear；身上還沒戴的，主角答應了才記戴上。」 |
| `tattoos.extraction` | 最後一句→「刺青與紋身不要再用 note_body_change、add_status_tag 記。」 |
| `photos.extraction` | 拿掉「用指令記了的，不要再寫進 facts。」 |

5. 之後的新模組照 architecture §42 寫。

## 12. 覆盤的畫面（lic-ui；ADR 0069）

引擎已經做好（`engine/src/pipeline/audit.ts`、`tests/extraction-audit.test.ts`），`AiConfig.extractionAudit` 預設關。等 §8 的「補記」做完再做。

1. `stores/game.ts`：一輪（含重生成、再記一次）結束、存檔之後呼叫 `auditTurn(session)`，**不要等它**、不要顯示忙碌；回來有 `items` 時重新整理本輪變化並存檔。`errors` 進除錯紀錄，不通知玩家。
2. `ChangesPanel.vue`：`l.kind === 'missed'` 的一行，圖示用 `question`，下面一行小字放 `l.quote`（加引號）；有 `l.again` 的放和 §8 同一個「補記」按鈕，沒有的不放。收合時的標題加「可能沒記到 N 件」。
3. AI 設定頁加兩個開關（預設關，寫明會多用多少）：「萃取分三組送」（`extractionSplit: 'groups'`，約多六成用量、等待較短）、「記完再對一次，提醒可能漏掉的」（`extractionAudit`）。**等量測結論出來再放給玩家**，先只做引擎的設定與除錯頁。
4. e2e：假的 AI 服務回一件漏掉的 → 出現一行 → 按補記 → 換成真的記錄、可以撤銷；下一輪馬上送出也不會卡住。

## 13. 單獨撤銷與可能重複的畫面（lic-ui；ADR 0070）

引擎已經做好（`engine/tests/undo-all.test.ts`），撤銷照舊呼叫 `undoChange`。欄位都在 `ChangeLine`（`engine/src/kernel/types.ts`）。

1. `ChangesPanel.vue`：`l.maybeSame` 有值的行和 `kind === 'missed'` 的放在同一區。寫「可能重複：{l.text}」，下面一行小字 `l.maybeSame`（「和第 3 輪的「晚餐 ¥45」可能是同一筆」），附「撤銷」。收合時的標題加「可能重複 N 件」，和「可能沒記到 N 件」並列。不要在清單裡重複列一次。
2. 同一個檔案：`l.undoes` 有值時，那一行下面加小字「撤銷會一起退：{用頓號接起來}」。超過三項只寫前三項加「等 N 項」，點開看全部。不加確認視窗。
3. 同一個檔案：`undo-why` 的開頭「不能撤銷：」改成「不能單獨撤銷：」（理由常常是「跟著「簽下…」一起撤銷」）。`l.rewindOnly` 時，旁邊放那個按鈕（和 `SignNotice.vue` 的 `back` 同一個動作，搬到共用的地方）。`income-lines.spec.ts` 用 `getByTestId('undo-why')` 找唯一的一個，現在別行也可能有理由（擁有者沒寫理由時是「現在退不乾淨，要退就「回到這一輪之前」」），改成先找那一行再看。
4. `SignNotice.vue`：每一件（`l.undoable` 時）後面加小按鈕「只撤銷這一件」；下面的「回到這一輪之前」照舊。撤銷後那一件從通知消失，都撤完整塊收起來。
5. e2e 要改的：`actions.spec.ts`「上班」那一輪的「精力 -15」現在有撤銷鈕；`confirm.spec.ts` 兩處「簽下測試合約」現在有撤銷鈕（一個）。新的 e2e（劇本模式，手機與電腦兩種寬度各截一張）：可能重複的一筆出現、撤銷後消失、標題的數字跟著變；簽約後看得到會一起退什麼，撤銷後各行標「已撤銷」、通知收起來；後面用到它而不能單獨撤的那一行有理由與按鈕。
