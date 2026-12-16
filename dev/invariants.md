# 不變式

測試引用時寫編號（例：`it('INV-3：…')`）。新增時編號接續，不重用。

| 編號 | 不變式 | 設計書 | 目前的測試 |
|---|---|---|---|
| INV-1 | 所有角色（主角、世界書角色、敘事生成的 NPC）年滿 18 歲；不合格的新角色不建立 | 16 §1、CLAUDE.md | tests/turn.test.ts、tests/world.test.ts |
| INV-2 | 狀態只經由事件改變：寫入點是 `Kernel.apply`，每個事件型別只有一個擁有者 | 01 §5 | tests/kernel.test.ts |
| INV-3 | 事件日誌可以重播：從開局狀態重播全部事件，得到相同的時間、地點、事實與模組狀態 | 01 §5 | tests/kernel.test.ts、tests/smoke |
| INV-4 | 時間只由引擎推進，而且只會前進（`time_advanced` 的分鐘數 > 0） | 01 §4.2 | tests/kernel.test.ts |
| INV-5 | AI 不能改變判定結果：判定摘要的事實由引擎產生，正文規則 N1 鎖定 | 01 §4 | tests/prompts.test.ts |
| INV-6 | 指令只能由允許的來源發出：L2 / L3 不開放給介面，L1 不開放給萃取 | 01 §3.3 | tests/kernel.test.ts |
| INV-7 | 需要玩家確認的指令，沒有確認前不執行 | 01 §3.6 | tests/kernel.test.ts |
| INV-8 | 一輪失敗時，狀態還原到這一輪開始前（萃取失敗例外：保留正文，紀要只放引擎事實） | 01 §4 | tests/turn.test.ts |
| INV-9 | prompt 不出現反面年齡字眼 | 16 §1.2、D19 | tests/prompts.test.ts |
| INV-10 | 框架不依賴任何世界觀：core / infra / kernel / pipeline / modules 不 import `worlds/`，程式碼不出現世界觀名詞 | dev/architecture.md | tests/layers.test.ts |
| INV-11 | 模組之間不直接 import | dev/architecture.md | tests/layers.test.ts |
