# 不變式

測試引用時寫編號（例：`it('INV-3：…')`）。新增時編號接續，不重用。

| 編號 | 不變式 | 設計書 | 目前的測試 |
|---|---|---|---|
| INV-1 | 所有角色（主角、世界書角色、敘事生成的 NPC）年滿 18 歲；不合格的新角色不建立 | 16 §1、CLAUDE.md | tests/turn.test.ts、tests/world.test.ts |
| INV-2 | 狀態只經由事件改變：寫入點是 `Kernel.apply`，每個事件型別只有一個擁有者 | 01 §5 | tests/kernel.test.ts |
| INV-3 | 事件日誌可以重播：從開局狀態重播目前分支的全部事件，得到相同的輪次、時間、地點、事實、人物、正文、紀要、待確認請求與模組狀態（LLM 的輸出以事件 payload 保存，重播不呼叫 LLM）；每個分支都能從根重播 | 01 §5、§5.3 | tests/kernel.test.ts、tests/confirm.test.ts、tests/swipe.test.ts、tests/smoke |
| INV-4 | 時間只由引擎推進，而且只會前進（`time_advanced` 的分鐘數 > 0） | 01 §4.2 | tests/kernel.test.ts |
| INV-5 | AI 不能改變判定結果：判定摘要的事實由引擎產生，正文規則 N1 鎖定 | 01 §4 | tests/prompts.test.ts |
| INV-6 | 指令只能由允許的來源發出：L2 / L3 不開放給介面，L1 不開放給萃取；回答確認（answer）與撤銷（undo）只開放給介面 | 01 §3.3 | tests/kernel.test.ts、tests/changes.test.ts |
| INV-7 | 需要玩家確認的指令，沒有確認前不執行：任何來源（含意圖解析、萃取、系統、導演）提出都只存成 `state.pending` 的請求；只有介面送出的 answer 指令能讓它執行，執行前重新驗證；請求存讀檔後仍在 | 01 §3.6 | tests/kernel.test.ts、tests/confirm.test.ts |
| INV-8 | 一輪失敗時（含重生成正文、重新判定），狀態與分支都還原到這一輪開始前（萃取失敗例外：保留正文，紀要只放引擎事實）；確認請求的回答隨那一輪一起還原 | 01 §4 | tests/turn.test.ts、tests/swipe.test.ts |
| INV-9 | prompt 不出現反面年齡字眼 | 16 §1.2、D19 | tests/prompts.test.ts |
| INV-10 | 框架不依賴任何世界觀：core / infra / kernel / pipeline / modules 不 import `worlds/`，程式碼不出現世界觀名詞 | dev/architecture.md | tests/layers.test.ts |
| INV-11 | 模組之間不直接 import | dev/architecture.md | tests/layers.test.ts |
| INV-12 | 事件 payload 建立後不可變：kernel 凍結 payload；reducer 不改 payload，也不把 payload 的物件直接放進狀態（要複製） | 01 §5 | tests/kernel.test.ts |
| INV-13 | 撤銷只對「最新一輪、由 AI（意圖解析、萃取）提出、模組有提供反向事件、還沒撤銷過」的變化有效；撤銷寫成反向事件（`causedBy: undo:<事件 id>`）與 `undone`，重播一致；引擎判定、tick、介面與玩家確認的結果不能撤銷 | 01 §4.4、02 §2.2.1 | tests/changes.test.ts |
| INV-14 | 重生成正文不改變判定：新版本沿用原本 `turn_resolved` 以前的同一批事件與判定摘要，不重跑意圖解析、不重擲骰 | 01 §3.5、§5.2 | tests/swipe.test.ts、tests/smoke |
| INV-15 | 分支不遺失：Swipe 與切換版本只增加分支，不刪事件；事件的 seq 與 id 在所有分支間唯一；存讀檔保留所有分支 | 01 §5.2 | tests/swipe.test.ts |
