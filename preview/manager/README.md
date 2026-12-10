# 廠長工作站試行

以 Node.js 24 以上執行 `node preview/manager/pilot.mjs`，同一台電腦開啟 `http://127.0.0.1:8831/manager/`。上方「Vic 查閱」可讀回同一份交辦與收班紀錄。

第一輪可用 `QA-ORDER-001` 核對計畫 100 件與已回報 60 件，再用 `QA-ORDER-002` 交辦缺料、記錄下一次檢視、收班確認及結案。明日頁顯示次日首批。

試行程式用實際 ERP 工單程式讀取合成報工。領料、品檢及明日計畫是合成樣本。交辦及試行收班確認保存在本機暫存區的 SQLite，只有試行伺服器讀寫。(可用 `ERP_MANAGER_PILOT_DB` 指定另一個測試檔，`ERP_MANAGER_PILOT_PORT` 可指定連接埠。)

ERP Pages 的 `/manager/` 與本機共用介面。正式站沿用廠長或 Vic 的 ERP 登入及既有角色密碼流程，呼叫 Worker 的 `/api/manager-pilot/`。Worker 使用獨立的 `erp-manager-pilot:v1` SQLite Durable Object，只讀取及寫入這個物件內的合成試行資料。Vic 在此試行版可以讀取，廠長可以交辦及收班確認。

正式廠長簽認和真實資料接線需驗證 ERP 個人身分、欄位可見性、權限及實際來源回執。領料、報工、品檢及庫存交易沿用 ERP 原權威入口。
