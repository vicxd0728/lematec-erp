# ERP V.597 發布與 CRM 沿用指南

主站、獨立子站、Worker 各有自己的基準與回復點。每次先從正式部署 ID 找到真正上線的 Git 提交，確認主線和在途發布。先存唯一 release 分支，正式驗收後只准快轉 main 至同一提交，禁止強推。GitHub 保存程式、限權 Drive 保存 git archive、Cloudflare Pages 發布經驗收的輸出。CRM 要保留既有發布鎖、保護分支、CI 與人員核准條件。本文件不授權變更 CRM。

## 發布前
1. 只在乾淨副本組建。ERP_VERSION 為可見整數版號，執行 `python -B scripts/release_version.py --live`，正式前重查。已上線就讀回，切勿重新發布。未來重新啟用 main 自動發布前，先納入所有正式 release 歷史，確認舊 workflow 不會覆蓋新版。
2. 用完整 SHA 封存。Windows 用 `git -c core.autocrlf=false archive --format=zip --output=候選.zip SHA`。保留 ZIP 雜湊、檔案清單、版號、前後部署 ID。以此封存跑兩個環境。Linux 須在區分大小寫的原生磁碟解開，不能直接在 /mnt/c 驗收。只跑可信任提交。
3. Linux 執行 `bash scripts/linux_release.sh`。需 Bash、Node 24、完整 ICU、Python 3.11 以上及 python 指令。使用假 anon 值，無正式帳密。實際執行 workflow 的 Prepare deploy assets 段落、靜態語法、安裝、排程、領料和權限相關測試，並核對五個子站。額外執行 Windows 完整回歸與隔離瀏覽器。CRM 改用自己的打包命令、鎖檔和離線測試，若有 package-lock 使用 npm ci，檢查郵件、付款及同步不對正式服務送出。
4. 此機在獨立工具目錄以 `python -B <解壓目錄>/scripts/qemu_release.py <候選.zip>` 執行，無網卡無共享磁碟，會在工具目錄產生 boot.img 和 vm.log。工具目錄需含解開的 QEMU Windows 20261218（qemu 子目錄，保留 DLL 及 share，先核官方 SHA512）、Alpine 3.22 netboot vmlinuz-virt、Alpine 3.23 main x86_64 套件。套件檔名與 SHA-256 見 scripts/linux-alpine-3.23.sha256，核心與 QEMU 執行檔雜湊見腳本。勿任意跳過檢查。不同版工具先隔離驗收。原生 Linux 可直接用上一步。
5. 限定 Linux 通過、ZIP 提交相符、Windows 輸出僅替換測試用 anon 值後與 Linux PACKAGE_SHA256 一致才直傳。用 `python -B scripts/release_paths.py _publish --source . --manifest ../assets.json`。路徑檢查包括完整輸出清單、大小寫、HTML、CSS、PWA、靜態模組及快取。執行期拼接、外站、登入後路由仍靠瀏覽器測。
6. GitHub 分支、Drive 同 SHA 備份及權限讀回後，再跑 ERP 維護技能的 check_release.py，核對 Production、main、已測 SHA 與 Drive SHA-256。若不符，停止、重新整合與測試。僅直傳已核對的目錄。預覽、固定部署網址與正式站逐一用 `python -B scripts/release_paths.py _publish --live https://站名` 檢查部署內容、MIME 及轉址，另核對 Worker 版本、健康、庫存與 BOM。失敗先讀回再決定回復，不重送業務操作。

## 排程監控
scripts/schedule_watch.py 每次只查 GitHub schedule 事件與 Cloudflare Cron 執行歷史。使用目前登入的 gh 和 Wrangler，執行時傳入 --gh、--wrangler 絕對路徑及 --out 本機私人目錄。每 15 分鐘由 Windows 工作排程器執行，勿隨 Pages 發布監控報表。index.html 顯示台灣時間，latest.json 供自動核對，history-YYYY-MM.jsonl 留存。執行出錯、逾時或未知返回 2。主機關機／使用者未登入時不能持續監控，報表過 35 分鐘提示過期。沒有外部通知或自動重送。停用可在工作排程器停用 LEMATEC ERP Schedule Watch，不會影響原始六條排程。
GitHub 平台可能延後觸發，四條工作依腳本設定寬限 270 或 300 分鐘，Cloudflare 20 或 35 分鐘。寬限內顯示等待。最近成功表示平台回執，仍需核對實際產出、是否略過及漏批。CRM 採用時替換 repo、worker、排程與時間窗，按自己的執行鍵另查有效產出，不能以 ERP 的成功收據代替。

## V.597 主線與歷史檢查
- ERP 的 cloudflare-pages.yml、cloudflare-worker.yml 保持停用。移除推送觸發、發布、正式密鑰及資料庫套用步驟。兩檔保留手動驗證定義，四個業務排程獨立。不可用舊版 Actions 重跑部署。
- 先用 check_release.py --snapshot 保存 baseline.json。封存並推送 release/erp-v版號後，於上傳前執行 python -B scripts/check_main_alignment.py --phase before --baseline 路徑。須確認兩個舊流程均停用且無在途工作，候選包含原 main 與 Pages 提交。再用 check_release.py 核對當前正式部署、主線及備份。
- 直傳驗收後重跑 before，讀回 Pages SHA 等於測試 SHA 才以 git push origin 完整SHA:refs/heads/main 快轉。用 --phase aligned 及正式部署快照核對三處 SHA 一致。若有新提交、其他發布或回復，停止並重新整合，不可自動覆蓋。Worker 有獨立版本，沒有後端變更就不重發。
- 監控回傳碼 3 表示本期正常或仍在寬限內，但歷史有缺口、延遲、失敗或多筆。GitHub 近七日按建立時間分時段，只看 main 排程，重試同 ID 計一筆。Cloudflare 近十八小時按預定時間。以當下 cron 回推，改過 cron 或跨期延遲時須核原紀錄。關機期間不會主動通知，久於回查範圍須另查。歷史警示不會觸發補跑。
## V.598 雲端排程

Cloudflare green-wave-c22f 的 scheduled 依 UTC 分派影片 12 */6 * * *、異動明細及鏡像 17 */6 * * *，每小時 52 分巡檢。原有抽檢及指導書維持。兩條對應 GitHub 工作流移除定時觸發並停用。不使用員工裝置執行。ERP_CRON_START 是首次接手界線，升級時保留原值，不回放舊批次。

每項工作使用獨立 Durable Object。預定時間對應唯一回執，原子登記與設定鬧鐘。單次異動最多補 100 筆操作明細，鏡像一筆一筆核對，建立前先記送出意圖。遺失回執時按 trace 查回，未確認不盲送。影片僅公司頻道，沿用人工分類，不刪片。Supabase 函式只准 service_role 呼叫，無庫存交易。權限或來源異常即列待核。登入 ERP 後 Vic／廠長可在健康檢查查看近 28 期結果。歷史異常在最近四期持續提示，管理畫面每五分鐘讀取一次，資料不含交易內容。監控腳本觀察平台的觸發紀錄，執行結果以 ERP 回執為準。無外部推播。

切換前檢查兩條 GitHub 工作均無執行中與待排隊，核對最後回執、時區和交接期，不得同時啟用。回復時先關閉新增的三條 Cron，保留抽檢及指導書，確認 Durable Object 任務已結束，逐筆核對已送出未回執的案例。在交接期與新排程不重疊的前提下，才可恢復 GitHub 原排程。不得直接重跑舊版部署或補送業務。
