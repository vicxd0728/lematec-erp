# LEMATEC ERP Codex Handoff

## 工作指導書建置進度（基準 0e920c6）

進度中心 → 工作指導書。Vic 與廠長使用原主管驗證，依有 BOM 的非 S- 成品搜尋、篩選、覆核或補資料。清單顯示最新編輯狀態與適用的發布版本。待覆核代表已儲存的草稿必填齊全，仍需人工核對圖文、填覆核人及確認適用範圍。材料異動列為 BOM 待核對。每批最多 8 個原料件 ID，讀取異常時不推定未建置。

建置角色與整理人、覆核人分列，時間為台灣時間。新素材保留發起上傳的角色，沒有來源紀錄的舊檔不回填。維護時執行 tests/instructions.cjs、tests/instruction_cloud.cjs、tests/instruction_progress_browser.cjs 和 tests/instructions_browser.cjs（QA_CLOUD=0 及 1）。前端及 Worker 同版回退即可，保留歷程與來源表。

## 指導書核准版 PDF（基準 41d7594）

Vic 或廠長按發布後，由同一瀏覽器讀取核准回執所指的版本，以 erp-instruction-pdf.js 及 icons/wi-lematec.png 排版 A4 PDF。歸檔到該成品 Drive 第 7 區。當 PDF 待歸檔，從 ERP 指導書查看現行核准版，補存或重新讀取即可。不可再發布來重試。未回填歷史版本。現場仍由工單依適用版讀取，沒有新增 Drive 分享權限。測試使用 tests/instruction_cloud.cjs 與 QA_CLOUD=1/0 的 tests/instructions_browser.cjs。

回退先停止核准與補存，前端和 Worker 一起回到 41d7594，保留所有已產生的檔案與回執。上線時確認 Worker 先就緒，Pages 同步發布指導書腳本、PDF 模組和品牌圖。

## 工作指導書的工具與治具照片（基準 a066fee）

ERP 進度中心 → 工作指導書 → 成品 → 編輯草稿。Vic、廠長經原主管驗證後可拍照、選多張或重用該成品素材，逐張填說明。新檔走原上傳流程，預設 03 前置作業。相同內容沿用原分類。照片立即進素材庫，須儲存草稿並覆核發布才會顯示於符合版本與 BOM 的工單。移除只取消本版選取，原檔及舊版不刪除。

沿用既有附件權限和批次換版規則。先更新 Worker 再切前端，避免舊 Worker 儲存時忽略 toolPhotos。舊前端僅能把新治具照片當作一般附件，編輯時須重整至新版。回退時暫停相關草稿編輯，不移除照片或改寫歷史。隔離驗收使用 tests/instructions.cjs、tests/instruction_cloud.cjs 與 tests/instructions_browser.cjs（QA_CLOUD=1 走模擬 Drive，0 走暫存）。

## 現場工作站 V.25 今日組裝與整段作廢（基準 25d67dc）

簡易版、正常版及 ERP 批次明細並列本批今日組裝與本批跨日累計。今日按台北午夜切分有效組裝區間，排除暫停與作廢，人數變化不重置時間。計時超過 12 小時待核對。異常時間或無法核對時段時不以零替代。

廠長及 Vic 可從最近工作紀錄把當前誤開工停表並整段作廢，或於最近停表後作廢該段。作廢依工單、批次、開始事件、版本、移除件數及請求編號核對，排除該段人時、工時、進度、件數及 LIVE 跨線判斷，不刪回執、不動庫存或 ERP 原單狀態。已確認時段、已品檢、返工、超時及跨段更正仍需另核。

停表後補登的百分比歸屬到下一次續工前的同段。既有 void_time 保留件數，排除該段估計，停止後的現場進階入口標明保留件數。若最近一段先前只排除時間，主管可另行核對後執行一次 void_session。舊資料不批次改寫。

合成驗收見 tests/floor_clock_browser.cjs、tests/shift_execution.cjs、tests/shift_execution_browser.cjs、tests/floor_app_browser.cjs、tests/production_lines_browser.cjs、tests/workstation_sync_browser.cjs。版本以正式站、獨立入口與 Worker SHA 讀回為準。

## 現場工作站 V.24 報工更正與作廢（基準 82bfb3a）

合成工單重現五處問題。現場停表後更正人數仍保留待填件數／進度。整段作廢後須再次開工才能補登件數或估計，時段摘要排除被作廢的產線、備註與報工 ID。原始事件及回執保留。僅作廢工時不會抵銷件數。

ERP 與 LIVE 以原報工日期、時段套用最後一次有效件數更正，跨日修改不算當日新增產量。已確認時段涵蓋的報工，在 ERP 也不得另行更改。未確認的新報工仍可更正，同一操作重試沿用回執。既有已簽時段快照不回寫，獨立訂單手填累計數的增減沿用原規則。

驗收用 tests/shift_execution.cjs、tests/shift_execution_browser.cjs 及現場工作站回歸測試。同一批次同版本的人數變更僅接受一筆，重送同一筆回報沿用回執。發布時核對 Worker SHA 與 ERP、獨立工作站的版本及程式檔。

## 現場工作站 V.23 雙模式報工

基準 3d1940e。現場與生管預設簡易版，其他角色預設正常版。切換沿用同一份表單與批次，裝置依角色記住模式。開工中加減人數使用既有 crew_change，最後一人離開確認後以 pause 暫停。每段人數乘有效時間加總為人時，已停表且人數完整才顯示本批時間加權平均人數。百分比不換算成件數。

廠長和 Vic 可於最近工作紀錄更正最近已停表時段的人數或件數。void_session 由 Worker 按原批次、起始事件、預期版本及件數逐一比對，單一回執抵銷本段工時、人時、進度與件數，保留原事件和 ERP 生產狀態。跨日計算排除原報工和抵銷，不列為今天負產量。已有時段確認、品檢或特殊流程須另核。原 void_time 仍僅作廢工時與該段計時中估計，保留實報件數。未改庫存、BOM 或發料流程。

合成驗收見 tests/shift_execution.cjs、tests/floor_app_browser.cjs、tests/shift_execution_browser.cjs、tests/production_lines_browser.cjs、tests/workstation_sync_browser.cjs 及 tests/mes_workspace_browser.cjs。正式站只做靜態讀回，實際發版以 Actions 和 /api/version 為準。若需回退，先回退前端，已產生新事件時須保留支援新事件投影的 Worker，避免舊版誤讀。

## LIVE 登入記憶（本機候選，尚未部署）

沿用原 ERP 瀏覽器登入資料。LIVE 直接入口及獨立安裝入口都只傳合法的看板參數，外層不保存金鑰。已記住的金鑰不回填輸入欄。權限拒絕或登入失效時，重新登入頁禁止自動跳回。主動登出仍清除登入資料，管理角色保留密碼檢查。測試 tests/live_saved_login.cjs 以獨立 Chrome 測試設定檔及合成金鑰驗收關閉重開、原頁返回及登出。

## LIVE V.6 主題同步修正（本機候選）

基準 7e0878b 已上線，Worker #412、Pages #585。後續樣式修正尚未部署。11 種模式共用工具列及深淺色設定。沿用每台瀏覽器、角色與螢幕的 overviewTheme 儲存鍵，沒有偏好時採深色。保留原有時段、輪播、權限及資料來源。以 tests/live_browser.cjs 與 tests/live_overview_browser.cjs 驗收。

## LIVE V.6 生產總覽（原交接紀錄）

2026-12-20 · codex/live-overview-v2 · base e37c5fe（ERP V.584、LIVE V.5）。
請先讀 [功能、資料、角色、測試與回退](LIVE_OVERVIEW_V2.md)。目標路徑 /live/?screen=6&view=overview。
既有 GET /api/workstation/live?overview=1 只投影未結範圍，今日計畫與實報成對統計，關聯組立僅算一次。
V.6 測試預覽由 tests/live_overview_browser.cjs 在發布目錄外產生，不得發布合成資料。
Library 原始 ZIP 已核對，V.5 補丁不可重套。整合後預設三線合計，可切換生產趨勢。Vic 驗收前不要推送、部署、寫正式資料或變更權限。

## Vic notification counts

The Wrangler entry module re-exports the existing default handler and ProductionScheduleGuard.
Only a private service binding to VicNotificationCounts can read the fixed Vic note and
mirror job counts. No public HTTP route, data writes, credentials or original records
are provided to the notification client. Keep the note history policy and pending roles
aligned with ERP. Check with node --test tests/notification_counts.cjs and a Wrangler dry run.
Roll back the notification binding before removing the named ERP entrypoint.

## Original-order operation gate

- Workstation start/mark-issued/mark-production, order stock actions and Notion proxy edits of order status, material, quantity, type or archival are serialized by original Notion order UUID in a separate `erp-order-operation:v1:<canonical-id>` Durable Object. This uses the existing `PRODUCTION_SCHEDULE_GUARD` binding and leaves the stock transaction authority and receipt RPCs unchanged.
- Competing operations get a Chinese busy message. Unknown outcomes keep a durable pending fence; do not silently clear it or replay a possibly in-flight Notion status PATCH. Exact original stock reversals may resume through their existing transaction-idempotent receipt path. Cancel/archive may resume the same operation with a fresh original audit; once confirmed after an uncertain response, a durable terminal fence remains and old delayed close calls cannot permit a new ERP start. Matching order status alone is not proof that a timed-out external request settled.
- Proxy order writes retain an operation ID in browser storage keyed by a hash of role, endpoint and payload until a confirmed response; payloads and tokens are not stored there. Previously cached ERP pages lacking the operation ID must refresh. Users should preserve the original receipt and contact an administrator if a result stays pending; do not arbitrarily reset the Durable Object or alter inventory.
- The lock serializes ERP routes, not human edits made directly in Notion or other integrations. Notion's page API has no documented compare-and-swap; do not claim those direct edits are race-free. Rollback of Worker/Pages code does not erase Durable Object state and would bypass the fence; coordinate any rollback with a review of pending and terminal orders.
- A replayed confirmed receipt clears its matching stale pending marker if a crash occurred between receipt storage and pending cleanup. Workstation issue/readiness and transactional validation conflicts explicitly marked before-write release the gate; unknown outcomes still remain fenced. Manager cards distinguish missing order/report/handoff values from zero and sort unscheduled work after dated work.
- Acceptance: isolated gate and original-order receipt tests, lost response/retry and synthetic desktop/mobile workstation checks; no production stock writes in QA. A successful deployment does not itself establish authenticated operator acceptance or prove no out-of-band Notion editing.

## Staff outings

- The optional expected return is an absolute instant entered in Taiwan time, stored atomically in `staff_outing_eta` by original outing ID in the same Durable Object. A retry checks the saved ETA before testing whether it is in the future. Old rows have no ETA. The board and leave panel compare against server-adjusted time and only flag overdue open records. They never sign a person back in, send a notification, or touch leave/stock. On rollback retain the optional table.
- Writers opening the form can see up to three custom destinations per roster name used at least twice in the last 90 days of completed trips. Suggestions populate the editable field only. Existing month aggregates rank completed trips by whole minutes (default) or count, using Taiwan return date, with equal values sharing rank. This is a workload summary, not verified attendance. Browser QA includes expired ETA validation, lost response, board warning, switching names, suggestions, and rank toggling.

- Dashboard and 看板 shortcuts open the same 請假 → 人員外出 panel. Presets fill the editable destination only. An open name is disabled, the Worker still enforces one open record, and an uncertain response is checked against the exact outing ID in active rows or the selected return day. If no match is available, check the relevant return day before retrying. QA: run `node tests/staff_outings_browser.cjs` with PLAYWRIGHT_CORE_PATH pointing to playwright-core and Chrome installed. All nine roles use synthetic sessions and in-memory Worker storage.

- Staff register departures and returns under 請假 → 人員外出. The 生管 role opens that panel directly from 請假. 看板 shows current outings and links to the leave tab. The Worker reads only the names from the existing Notion employee leave statistics roster and groups identical names across years. The Notion roster has no separate person key or active employment field in this workflow.
- The Worker uses the existing ERP bearer and operational role boundary. Viewer reads only. AI has no access to this route. An isolated SQLite object under the existing Durable Object binding stores outing and return receipts. The selected employee is the subject, while the staff role is recorded as the operator context. The shared ERP credential does not prove individual identity.
- The Worker supplies timestamps and allows one open record per employee name. A retry with the original operation ID returns the same record. Returning closes that exact record, including outings that cross midnight. Daily history groups records by return date in Asia/Taipei. The roster and leave records are never written by this feature.
- The leave tab shows an outing calendar and monthly totals below the form. Both count completed outings by Taiwan return date. The calendar opens the corresponding daily history, and monthly totals show count and elapsed time by employee. The protected month read aggregates existing rows without including destinations or changing records.
- If a release needs to be reverted, revert the Pages and Worker code without deleting the object. Outing data remains available to a compatible Worker. Exercise start, shared readback, and return in an isolated environment before enabling the production UI.

## Formal production reporting

- ERP embedded production now opens on 今日工作. A Taiwan-date target is keyed to the original order ID; actual quantities and work/pause time come from the existing batch ledger and morning/afternoon checkpoints. Explicit domestic/overseas production requires an ERP daily plan and material readiness confirmation. It records labour and progress without creating a picking receipt or inventory transaction. Existing assembly orders keep formal picking validation. A customer order can instead link once to an open assembly order of the same material ID and exact quantity. That assembly remains the only execution and the customer sees its read-only totals. The new `planning=1` contract is for the embedded ERP so the standalone workstation's existing workflow remains compatible.

- `/workstation/` uses the regular ERP login, with 「生管」 preselected if a login is needed. The same-origin session is reused and the order ID stays in the return link. The 生管 role has read-only ERP order access and can start, pause, resume, report and finish in 現場生產. The Worker enforces the reporting action scope independently of the UI. Legacy grant endpoints remain compatible with existing credentials.

- Progress Center → 訂單進度 shares the ERP order list's type and search rules. 「到訂單核對」 carries the same type, search and supported status. The 生管 role uses the non-Shopee scope in Orders, Progress Center, and the workstation.
- Open, non-Shopee orders use the original Notion UUID and follow the formal ERP states 「待排程」「生產中」「待檢驗」「待出貨」. Explicit domestic or foreign orders remain in scope even when their product code starts with S-. Standalone remains readable for customer orders and refreshes every minute and on return. An operator’s first start on an eligible assembly order validates its original picking evidence and atomically records the full-quantity batch and start receipt.
- Dispatch and operator actions re-read the exact order and Supabase picking proof. A production-specific SQLite object ID under the existing Worker binding keeps event records, batch quantities, receipts and samples independent of the schedule guard and stock transactions. Pilot sessions and samples are never migrated. A retained event receipt is replayed with the same request ID.
- Production reporting creates one immutable receipt per batch, Taiwan date and half-day. The default reporting deadlines are 11:30 and 16:30 Taiwan time and managers can change them in Quality → 製程抽檢. Existing report quantities are included in the receipt, and any newly entered quantity becomes one existing ledger report in the same SQLite transaction. Pauses are separate from actual work. Closed assembly orders can reopen the read-only record using the 生產紀錄 link.
- Quality → 製程抽檢 can approve SKU-specific sample size, per-period cap, criteria and physical sample numbering, with a separate overall cap. The Worker cron checks every 10 minutes between 08:00 and 17:59 Taiwan time. Automatic assignment starts when an eligible rule is enabled. Random assignment, settings, frozen sample positions, failures and rechecks use the same workstation object scoped to the original work batch. In-process QC is independent of formal release and inventory.
- Valid handed-off batches build a 180-day, same-item and same-station timing baseline. A calendar ETA requires five valid samples plus a confirmed batch work window entered at dispatch. Pauses, uncertain timing and exhausted windows leave the date unset. Handoff links to the existing ERP order status action for warehouse/production and to the existing QC flow afterwards.
- Workstation starts and resumes record a positive crew size. A crew change splits person-time within the same session without resetting the 12-hour cutoff. A stopped session may leave quantity blank and receive a later count before finishing. Complete handed-off batches with known staffing feed a separate recent person-minutes-per-piece baseline. Vic, managers and production can quote the original order with specified working windows and shipping lead time. Only Vic and managers can save a material baseline with reason and version. Quoting does not write schedules, order statuses, or inventory. The existing active-time estimate stays available; legacy sessions with missing crew are excluded from the new staffing samples.
- Roll back the Worker and Pages version together if needed. Existing event records remain available for a subsequent compatible deployment. Release acceptance uses isolated SQLite business actions and an authenticated read-only production order/picking readback.

## English customer video copy 2026-11-03

- User clarified this is an ERP fix: 影音專區「複製給客戶」 must copy English intro/follow-up rather than Traditional Chinese. Change the shared copyVideoLibraryItem share branch used by both preview and list cards. Keep original video title/URL verbatim, link-only mode unchanged, and internal UI language unchanged. No message is sent to any customer. SW83.

## Inventory report download and sticky columns 2026-11-03

- User reports downloaded workbook exists but opening does nothing. Two prior Downloads workbooks passed ZIP/XML, read-only openpyxl and native Excel opens. Windows .xlsx association reads Excel.Sheet.12. Do NOT claim a corrupt-file root cause or that the user's double-click symptom is resolved; ask to try Excel File/Open to separate launcher/association from file failure. No Excel security, association or registry settings were changed.
- Period export explicitly writes compressed xlsx, keeps all summary/detail records, numeric decimals, safe text, readable column widths and header filters. A local exportBusy gate prevents overlapping downloads, failures release the gate and display the actual error; success wording distinguishes download from opening Excel.
- Stock master and period report use scoped desktop scroll regions (68vh) with sticky opaque header cells. Mobile keeps existing per-card labels instead of frozen desktop rows. No inventory/query/permission mutations.
- Chrome browser is now available (old Work-disabled status is historical). Synthetic actual-renderer fixture: warehouse role, 40 stock/report rows, production API blocked. Desktop stock scrolled 780.8px, report 459.2px; header/container tops matched. At 390px, report labels and stock 目前庫存 remain, no horizontal page overflow. Browser download waiter timed out after the download succeeded; checked disk before any retry. Actual browser xlsx opened read-only in native Excel (2 sheets, summary45/detail6 rows, numeric0.03). Screenshot evidence in workspace 營運管理/outputs/inventory-report-qa.
- Focused Node15/Python7 tests and static syntax checks passed. SW82. Native Excel acceptance applies to the isolated downloaded test file, not every user device or latest unavailable failing file.

## Canva warm-grey finish 2026-11-03

- User approved direct deployment of the visual theme while retaining UI architecture and operation positions. Rename the existing industrial option to 精密暖灰; preserve its ID and saved preference.
- Reference draft: https://canva.link/z002crwcz5h40se ; detail proposal: https://canva.link/u337b19xfpea7su . This release applies only subtle surface borders/shadows, charcoal selected labels with orange inset underline and keyboard focus in the industrial theme. All new CSS is paint-only, scoped to industrial; no layout or business-flow changes.
- Customer matching, shortage explanation and safe-retry mockups remain proposals, not new functionality in this release. Existing transaction protections remain untouched. CSS URL v5, SW81; browser visual acceptance remains pending, source tests and production asset readback are separate evidence.

## Palette-only industrial option 2026-11-03

- User rejected the large layout concept as unfamiliar and authorized only palette/theme-picker changes, then deployment. Do not apply the concept's table, header or mobile-card redesign.
- Add optional `industrial` (14th theme): warm grey/white, charcoal text, restrained industrial orange and static schematic art using the existing scene slots. Keep default premium and all existing saved preferences. No new page, layout CSS, tab/operation rearrangement or business rule changes.
- Picker adds readable Aa/123 previews and an explicit current-selection/scope hint. Existing device-only preference, scene toggle and font controls remain. CSS URL v4 / SW80.
- Generator, main-surface audit and static tests pass; Node picker tests exercise all 14 selections, stale IDs, saved preferences, selected states and local-only storage writes. Browser visual acceptance remains separate from these checks; no production inventory/order changes.

## Theme contrast repair and illustrated ink release 2026-11-03

- User screenshot V.401 exposed module-brief dark gradient + light-theme dark text. Prior synthetic shared-component acceptance omitted actual module briefs; its5.22 contrast result did not cover this real page. Candidate fixes module-brief/module-pill/order-action, dashboard/analytics/picking/note/video surfaces as named paired surfaces. Never infer full-page acceptance from the old fixture.
- Candidate adds ink (13th theme): paper/ink-green/red-seal, layered mountain/waterfall/pine illustration; tech/premium includes chip/circuit illustration. Decorative art occupies a reserved pseudo-element grid cell in module-brief/analytics-hero, not an absolute overlay. Existing erp_scene=off disables art; CSS URLv2, SWv78. No business writes or permissions changed.
- Static check +6 Python checks +32 Node checks passed. New tests/qa_theme_journeys_server.cjs runs actual order/inventory renderers with synthetic data and a separately labeled cross-module sample audit; output/theme_journeys_vm_check.cjs executes both renderers without a browser. Neither is visual acceptance.
- Local CUA browser selection returned Local browser use is disabled in Work settings. User explicitly instructed direct deployment despite the pending visual checks. Deploy with static/regression gates and exact asset/version readback; report desktop/mobile visual, contrast, overflow and art-overlap acceptance as NOT_RUN, never reuse V.401 screenshots as proof of this release. Do not bypass the disabled browser. Do not mix in unrelated dirty regulator/data-audit files.
- QA loopback server8776 initially holds V.401 source/CSS as the baseline; capture warm/390 before restarting against candidate. Then rerun13 themes×orders/inventory×1280/390 +cross-module samples; verify actual errors remain visible, scene-off preserves layout, reload and picker remain correct. After authorized deployment, read back HTML/CSS/Worker SHA and repeat with sealed released assets.

## Shared palette and static scene refresh 2026-10-31

- All 12 existing theme IDs remain compatible with device preferences. Generated erp-themes.css (scripts/generate_erp_themes.py) unifies opaque form/table/card surfaces, readable secondary text/action labels, and fixed green/red/amber semantics. Edge-weighted inline SVG scenes have no DOM overlay, animation or remote resource; optional erp_scene=off persists per device. Existing business data, permissions and quantity flows are unchanged.
- Picker has palette swatches, selected-state labels, focus restoration and 44px close/font controls. Outside-click uses the original composed event path so rebuilding choices does not close the panel during selection. Theme validation falls back safely on stale IDs. Pages must copy erp-themes.css; SWv77 caches its exact v=1 URL. Static deploy preflight requires this file, and CI verifies generator reproducibility, SVG safety and color contrast.
- Browser acceptance is isolated synthetic data using actual shared CSS and picker: 12 themes at 1280x900 and390x844, input/placeholder/actions/table headers/status/secondary text minimum observed5.22:1, no document horizontal overflow. Scene off survives reload. This is component/appearance acceptance, not authenticated production business-write acceptance. Evidence output/themes-20261031. After deployment repeat against exact released HTML/CSS bytes.

## Manual C-end multi-product order 2026-10-30

- Blank platform number no longer blocks a distinct incoming SKU under the same exact internal number and nonempty exact buyer. Both platform numbers must be blank, existing/incoming product codes must be known and distinct; same-SKU retry, missing buyer/SKU, mixed platform identity, incomplete query and other buyer still stop. Post-create exact-page proof and database per-order/product stock idempotency remain unchanged. No production stock/order repair is executed by deployment. CI includes the actual manual identity guard regression.

## Original-order stock identity safety 2026-10-30

- 100501 audit previously matched AU/IT/CN100501 via text includes and offered +8 from unrelated picks. GET /api/orders/stock-audit now reads exact Notion order ID, exact linked Supabase pick IDs, and formal transaction source IDs/unique pick references. No human-readable stock log is a quantity authority. Non-array/incomplete results, duplicate pick references, foreign source IDs and ambiguous legacy reversals stop rather than guess.
- POST /api/orders/stock-action revalidates reviewed identity; service-only reverse_order_stock_receipt uses original transaction UUID, organization, warehouse, material and opposite delta with order-undo:<original transaction UUID> key. Different/new later receipts cannot re-credit an old receipt. Lost-response/log failures retry the same receipt and repair missing details. Sales request returns; warehouse/purchase/Vic/manager confirm physical returns. C-end role/workflows unchanged.
- Database close guard serializes closing with future ledger inserts and rejects close with pending picks/unreturned receipts. Protected close happens before exact Notion archive/cancel; unknown Notion outcome leaves the guard closed for original-page retry, never reopens stock automatically. Retain guards on rollback. Reopening cancelled/archived orders is not an automatic quantity path; requires explicit reviewed follow-up.
- Generic cached-client order reversal sources are rejected, and generic Notion order archive/cancel PATCH goes through the same server guard. Frontend skip flags cannot bypass deletion checks; remove a row only after server archive readback. Original order/pick/receipt data is not repaired by migration or QA. Synthetic desktop/mobile + disposable real PG concurrency tests are separate from GET-only production readback.

## C-end reversal transaction-type contract fix 2026-10-29

- Reversal quantity RPC must use canonical inventory_transactions.transaction_type 取消回料. C端退料 is only the staff-readable log/display label; sending it to the RPC violated inventory_transaction_type_check and left the original intent pending. Never broaden/drop the CHECK to hide this mismatch.
- Existing pending operations resume with the same corder-reversal:<operation UUID> key, frozen quantity/mode/materials and original receipt. No production order, pending intent or inventory is repaired by deployment. Sales may use 續接原回料 after rollout; warehouse login is not required. Accepted receipts, lost responses and log/status failures retain the same retry path.
- Regression adapters now enforce the production CHECK, and tests/run_corder_reversal_postgres.py loads that exact CHECK plus the actual inventory RPC in disposable CI PostgreSQL: reject old label with full rollback, retry canonical Worker payload eight times concurrently and prove one stock return. UI fixture adds returnConstraint on desktop/mobile without production credentials. Previous permissive adapters/metadata-only SQL test did not validate the quantity-write contract; those earlier passes were insufficient for real return acceptance.

## Atomic Shopee shipment identity guard 2026-10-29

- C-end resume now calls service-only apply_corder_ship_once. An empty metadata table has unique organization/business-key and organization/page constraints. The canonical business key is platform order + parent SKU (manual blank-platform fallback: internal number + SKU), excluding quantity, buyer, internal number for platform orders, page ID and Excel row. Advisory locking, claim insertion and the existing atomic inventory RPC execute in one transaction. A different page claiming the same identity returns its original order number without stock; same-page retries retain the existing erp-corder-page receipt key. Quantity/items/buyer identity changes stop; shortage rolls back both claim and stock.
- Worker reads authoritative Notion identity, checks prior active pages across internal numbers, and detects legacy direct Excel receipt keys even if their old page is missing. Existing page receipts may finish bookkeeping despite an additional uncommitted page. Historical hashed bundle keys without source identity remain a manual-evidence limitation; historical orders/stock are never silently repaired or backfilled by installation.
- Manual C-end creation uses the same resume route with ERP_CORDER_V3 (custom internal numbers supported, user note retained). Generic inventory endpoints reject corder_ship/corder_ship_bundle/corder_ship_recoverable, including old cached clients, before quantity work. Existing role boundaries and reversal flows remain intact.
- CI must run tests/run_corder_ship_identity_postgres.py against its disposable database before installing the empty schema/RPC and publishing Worker. It exercises eight concurrent new-page/changed-number imports, same-page renamed replay, quantity change, distinct SKU/order, shortage rollback, pre-guard receipt adoption and denied anon execution. Production QA stays read-only; never call this quantity RPC on production for acceptance.

## C-end retry audit and line guard 2026-10-29

- Read-only audit paged all 674 active Notion C-end pages and 1,596 formal 2026 transactions. Active repeated platform/buyer/SKU groups and pending-confirmation rows were absent. Repeated material deductions must be compared with every saved direct-component snapshot under the order, cancellation credits, and historical order-number changes; repeated components alone are not duplicate stock. Archived pages and pre-ledger history are separate coverage gaps. Private evidence is local under output/corder-retry-audit-20261029; never commit customer snapshots.
- Manual pre-create and both post-create checks now include the incoming SKU. A second page of the same SKU under the same internal order is blocked even when the full platform/buyer identity otherwise permits sharing a number; different products still follow existing grouping rules. This is a fresh authoritative read guard, not a cross-device database uniqueness guarantee. Existing inventory keys, atomic RPCs and roles remain unchanged.
- The authenticated read-only period report now retains source_id and idempotency_key in raw transaction details so audit can follow immutable source evidence after a visible order number changes. Aggregations/print/export and access rights are unchanged. No historical orders, transactions or inventory quantities are mutated by this release.

## C-end manual create identity fix 2026-10-29

- Optional blank platform/buyer fields formerly made the post-create duplicate query reject its own new page. Both create paths now pass the exact staged page ID, verify that page by direct GET (including database, title, identity and archive state), and exempt only that page from collision comparison. This also handles query-index lag without treating an unindexed page as failed creation. Other-page collisions and incomplete reads still stop before deduction.
- Manual form stays open through confirmation; submit button is disabled while busy. Failure keeps entered values and a persistent inline reason. Conflicts list existing buyer/SKU/quantity/status rather than asserting the buyer must differ. Stock transaction keys, Worker roles and existing recovery/reversal rules are unchanged. Isolated sales fixtures cover desktop/mobile creation and retry; no production business writes are used for QA.
- Incident evidence is private/local under output/corder-identity-20261029. Formal October inventory_transactions and exact Notion page readback are distinct from UI/log evidence; do not infer a past failed request solely from the record later created successfully.

## Picking/inbound/QC LOOP/GRILL 2026-10-21

- Scope: multi-term/full-width-normalized search over existing loaded fields in picking, inbound and pending QC; existing data windows, tab boundaries and roles unchanged. Search still retains focused nodes/IME behavior.
- QC batch now previews exact selected receipt/SKU/quantity/supplier before explicit confirmation, freezes row IDs/qty/material/Supabase identity, revalidates before sending, and holds a global in-browser batch lock. Backend approval still uses existing per-receipt atomic idempotent RPC. No new inventory write route or permission.
- Results distinguish accepted, duplicate, post-commit warning and unconfirmed outcome. A final refresh failure retains per-receipt results, disables further approval until a read-only results refresh succeeds, and offers "僅重新讀取結果，不重送入庫". That action never calls approveQC. Batch progress survives tab redraw; background refresh is disabled for this finishing read. In-browser result panel is not durable after full page reload; formal receipt/transaction remains authoritative.
- Mobile pending QC has select-current-search and clear controls outside the hidden table header,44px label targets. Preview lists receipt/SKU/qty/supplier as responsive cards. No production stock tests: loopback-only125 receipt/picking fixtures and memory approval adapter. Tests/qc_batch_recovery.cjs covers concurrency, stale preview, unknown outcome, read-only refresh, warning and access guards.397 Node checks pass.
- User requested same acceptance/deploy version: output/operations-ui-20261021/verify_release.py compares released UI sections and head CSS, saves exact published-index.html bytes/hash; rerun the fixture using ERP_QA_SOURCE pointed to that published file, then record published-* browser stages on both viewports. Release report must distinguish the exact published frontend acceptance from mocked approval adapter and production GET-only proof. Final evidence/report lives in output/operations-ui-20261021.

## Lookup workbench LOOP/GRILL 2026-10-21

- UI-only batch: inventory lookup/range/mobile selection and domestic/overseas order lookup. No Worker, role, stock, order-write or BOM rules changed. Preserve unrelated dirty regulator/data-audit work.
- Fixed partial `_invState` created by old entry points: renderer now fills missing defaults instead of filtering all rows by undefined status. Range inversion/nonfinite values get explicit inline error and range-only reset. Query trim does not replace the focused input. Selection summary distinguishes current-filter and other-filter selected rows; operations still use the existing selected IDs and confirmation.
- Inventory mobile table becomes cards preserving SKU/name/stock/unknown/safety/type/actions. Mobile has an explicit select-page control because table header is hidden; labels/actions are at least44px. Tool buttons wrap instead of clipping. Desktop retains table and sorting.
- Orders retain original product/code if master relation is unresolved and label it pending verification. Empty filtered/loaded-empty/not-loaded states differ; applied conditions and full reset are visible. Delayed order filter callbacks/focus cannot replace another tab after navigation.
-389 Node CI checks plus static checks passed. Actual read-only fixture browser acceptance uses125 materials/two orders with no credentials, external adapters or business writes,1280x900 and390x844. Final fixture only copies head styles, excluding print-document template styles. Chrome disconnected after workstation crash; remaining desktop/mobile acceptance completed in IAB. Final evidence/report:output/lookup-ui-20261021 (mobile-inventory-final.png,desktop-orders-empty-final.png,browser-evidence.json,acceptance.md,release.json). Earlier preliminary screenshots are not final evidence. Production proof is asset/API GET readback; do not claim authenticated production business-write acceptance.

## C-end cancel/return recovery 2026-10-21

- Scope: sales-configured isolated desktop/mobile cancel, partial/full return and scrap; no production order/stock writes. Found quantity-dependent retry keys and switch-to-scrap after an unknown result could diverge. New GET/POST /api/corder/reversal retains existing inventory-adjust operational roles (sales/Vic/manager/warehouse/purchase), without changing tab navigation; validates authoritative page, shared-number identity, saved S-only components, remaining quantity and expected prior state.
- Additive metadata-only erp_corder_reversals table records one pending intent per organization/page. Version-filtered atomic claim serializes competing actions; stable operation UUID anchors the existing atomic inventory batch. A pending action freezes quantity/mode/refs; retries from another device resume it, never invent a new return. Completed IDs replay without quantities. Stock logs dedupe inventory-tx UUID; inventory mirror retry hydrates both wrapped and older flat server payloads, rereads current balance and never replays quantity.
- Order status/note readback precedes completion of the intent. Failed quantity response/log/status stays pending; UI hides conflicting edit/cancel/return and offers 續接原回料, persists client ID across reload, and supports 回料待續接 filtering. Pending exact page IDs load even outside the recent history window; archived pending pages can finish bookkeeping. Do not auto-complete a pending shipping order. Page-based confirmation replaces native confirm while preserving final operator confirmation and original stock detail review.
- Ordinary bare saved legacy S-material IDs remain supported. If old positive return transactions exist without a matching durable intent, stop for manual reconciliation; never seed a new return from ambiguous shared order numbers. Old corder_return_batch generic writes are rejected with an update message. Do not fall back to them if the new API is unavailable.
- Local tests:381 Node CI checks/26 Python/static; actual browser covers cancel return/scrap, partial then remaining return, over-quantity/reason validation, lost response, status/log failure, double-click and reload on1280x900/390x844. Evidence output/corder-reversal-20261020/browser-evidence.json and final screenshots mobile-cancel-final.png,desktop-return-final.png. QA uses memory adapters and no credentials; real SQL claim concurrency and final release belong to CI/readback, not browser mocks.
- Migration20261020_025_corder_reversal.sql only creates empty metadata with RLS/service-role access; no historical business backfill. Final version/SHA/CI/readback and limits are in output/corder-reversal-20261020/acceptance.md. Preserve new guard or disable reversal if rolling back; never restore an unsafe fallback.

## Isolated browser recovery acceptance 2026-10-20

- Added local-only tests/qa_corder_recovery_server.cjs: binds127.0.0.1:8769, no credentials or external fetch adapters; serves current renderer/request/resume and actual Worker recovery functions against independent in-memory transactions and Notion adapters. CSP connect-src self. Do not deploy this server or treat its synthetic transactions as production writes.
- Actual Chrome sales-configured desktop1280x900/mobile390x844 each completed lost response after commit, Notion status failure, log failure, same-page retry. Six cases all preserve one negative transaction12→11, one final human log, same page, final出貨中. Busy button disabled, double-click cases one API submission; mobile button44px. Evidence output/corder-resume-browser-20261020/browser-evidence.json. This closes the previous browser-fixture limitation through a supported local HTTP development environment, not file URL access.
- Actual default-theme desktop error text was compressed into108px action column. Moved failure alert to full-width row directly below original order (about1127px in1280px test); mobile retains alert within same card. Instructions use text2 color. Final screenshots desktop-error-visible.png/mobile-error-visible.png visually inspected; earlier End-key screenshots were out of view and are not final proof. Static styles retain original media attributes in the harness.
- Only UI feedback layout and cache changed; same recovery API/idempotency/roles. Production release/readback belongs in output/corder-resume-browser-20261020/acceptance.md.

## C-end recovery feedback 2026-10-20

- Sales recovery UI now disables the pending row button with aria-busy while checking, preserves a per-row escaped alert after failure, and translates connection errors without claiming inventory was untouched. Retry clears the prior alert; same-page double submission stays blocked. Async completion does not replace another tab's content after navigation.
- Desktop/mobile renderer checks cover busy and failure states, and the frontend lifecycle test covers double click, lost response, retry and navigation. Live sales login can verify the real list, but no pending production rows exist; do not invent a live failure or click a production recovery just for QA. Local fixture browser opening was denied by browser policy; no workaround attempted. Final live viewport/release evidence is recorded in output/corder-resume-ui-20261020/acceptance.md.

## C-end import recovery 2026-10-20

- SHPTW16633/S-LEI-08-6 formal transaction afb71685-36d6-49e3-93b5-d121f7b99e29 already deducted1,12→11; original Notion order remained需確認 and human log missing. Bounded repair restored出貨中, added stock log9678 and Notion log mirror. Before/after balance11, same single formal transaction; inventory mutation requests0. Evidence output/corder-import-review-20261020/repair-result.json. Do not rerun a deduction or attach V2 marker to this legacy order.
- New Excel imports create durable pending pages with [ERP_CORDER_V2] and saved料件ID snapshot, then POST /api/corder/resume. Worker loads authoritative page, validates organization/S-only snapshot and uses existing atomic apply_inventory_batch with fixed erp-corder-page:<pageUUID> key. Retrying the same original page reads original receipts before stock checks; changed snapshots/missing or malformed receipt/legacy pages block rather than guess. Recheck page identity before status promotion. Receipt replay does not use current BOM or Excel row position.
- Recovery writes human logs by unique inventory-tx:<transactionUUID>, queues current-balance Notion mirror work, then patches and reads back order status. Later failure leaves original page recoverable. Pending rows have核對並續接; UI no edit/delete until resolved. Sales/admin retain write access; AI/viewer/warehouse/purchase/qc cannot call new recovery route.
- Reimport loads full existing C-end pages without auto-completion, resumes pending matches rather than skipping/creating new pages, and reserves numbers only for new order identities. Sequence reservations are not rolled back; failure messages disclose original-page recovery and reserved numbers. Single-browser import double submit blocked. This does not claim deduplication of two unrelated simultaneous new imports from separate devices; same-page retries are serialized by the existing DB batch RPC.
- Tests:448 Node/14 Python/static. CI adds recovery failure tests and actual same-page concurrent negative-batch replay in disposable PostgreSQL. One old date-filter fixture now pins its test clock; production date rules unchanged. SW v64. Final SHA/release/UI evidence belongs in output/corder-import-review-20261020/acceptance.md.
- Final readback caught repaired log9678 classified codex_sync, which ERP intentionally hides as test data. A narrow inventory_reconcile classification request now verifies the exact formal C-end receipt, SKU/Notion ID/ref/quantity/before/after and existing record before changing only its source. Never globally unhide codex_sync or insert another detail to work around the filter. Final verification must prove one visible log, same original inventory transaction, unchanged stock11 and preserved Notion mirror.

## Picking record visibility and inbound findability 2026-10-18

- Scope: one common warehouse journey using ERP quality loop/UI evolution/workbench + LOOP/GRILL. Baseline V.379 authenticated AI desktop1280x900 and mobile390x844: nine shortage records had no child-detail entry, including one with an unloaded source order. No inventory or role rule changes.
- Every picking record now has a read-only detail entry, including manual, readonly roles and Notion fallback. Detail shows stored requirements, recorded picked quantities, item status/notes; stored shortage flags first. It never recomputes historical deductions from current BOM/stock or labels required-minus-picked as today's shortage. Missing detail, refresh failure and fallback are explicit.
- Inbound search now includes material-master SKU/name used by the row renderer. Pending filter excludes cancelled records even if another legacy status still says pending. Regression fixtures cover these cases; no production data was repaired or cancelled.
- Tests:434 Node /14 Python /static checks passed. New tests/picking_record_details.cjs included in Pages CI; SW v61. Final release SHA, authenticated desktop/mobile/role acceptance and screenshots belong in output/picking-detail-20261018/acceptance.md; do not infer live completion from these local results.
- Previous C-end loop closed at V.379 /6f951949bcf74e0a9155f4443c81527af5f29a44: final mobile footer and real Excel50-row readback passed. See output/corder-workbench-20261018/acceptance.md, which supersedes the preliminary V.378 limitation below.

## C-end selection and pagination quality loop

- Scope: one UI/function batch using ERP UI evolution + workbench quality + ERP quality loop, with loop-engineering and AI workflow GRILL. Preserve separate tabs, login/roles, C-end stock/return rules. No business mutations during acceptance.
- Confirmed from source: C-end checkboxes had no handlers, footer page numbers were static, mobile had no selection. New page projection supports20/50/100, resets page on filter/sort changes, retains selection by actual page ID across pages/filters. Shared order numbers never merge rows.
- Selection supports current page / all filtered loaded rows, clear, and Excel export. Export snapshots selected rows before async library loading, blocks missing/unloaded data and reports source scope in a second sheet. Selection/pagination redraw only local data; they do not trigger inbound/order status refresh or inventory writes.
- Empty filtered results have filter reset. Unloaded/failed C-end data is not presented as known empty. Existing recent-vs-full-history hint and history loading are retained. No bulk cancellation/shipping/return added here.
- Tests: tests/corder_workbench_selection.cjs added to Pages CI. Authenticated desktop/mobile and actual download acceptance must be recorded with the final deployed revision in output/corder-workbench-20261018; local tests alone are not live proof.
- V.378 live desktop verified158 loaded rows,50/page and100 cross-page selections; filtering down to5 rows still exported100 selected records. Actual downloaded workbook readback:100 detail rows, matching metadata, zero formula cells. Mobile acceptance found footer was still inside desktop-only template; moved footer outside that branch and added failing-then-passing mobile navigation regression. Final follow-up release required before claiming mobile completion.

## Inventory period report 2026-10-15

- Inventory now has stock/report subtabs. Report dates use inclusive Asia/Taipei days, max366 days, only groups with period activity, grouped by warehouse/material.
- Authenticated GET /api/inventory/period-report reads organization-scoped inventory_transactions with a creation-time cutoff, stable paging500, cap50000 fails closed. No inventory writes. Read roles match inventory tab (qc excluded).
- Native transaction categories separate receipt/production/returns/issue/shopee_transfer/adjustment/other. Before/after continuity and decimal arithmetic are checked; broken chains have null opening/closing, not fabricated zero. Account balances are transaction-derived, not physical counts or a locked month-close.
- Search and pagination apply only to screen. XLSX full-period summary/detail and A4-landscape print all summary rows with repeating headers. All periods/times/source/unknown balances are retained; no totals mixing different units.
- 415 Node / 14 Python / static passed. Worker CI adds production read-only report/auth acceptance. Live UI evidence goes in output/inventory-period-20261015.
- Initial CI report verification used urllib's default User-Agent and received403. Same local request reproduced403; adding the project's explicit acceptance User-Agent succeeded for warehouse/ai (52 groups/78 transactions) with anonymous401 and qc403. Keep authentication/role checks unchanged. Explicit switchTab inventory navigation resets to stock subtab so existing SKU links cannot land on the report.
- V.372 live desktop/mobile generated105 groups/238 transactions. Filter2 still downloaded105 summary/238 detail rows; openpyxl verified Chinese sheet names and zero formulas. Print includes105 rows; visual follow-up sets explicit white html/body background to prevent dark host showing through transparent tbody. Final post-follow-up UI evidence required.

## Order calendar workbench 2026-10-15

- V.369 baseline confirmed calendar order labels had pointer cursor but no click handler; only the last six order-number characters were shown, with full identity in hover title.
- Dates now open a read-only dialog with every active order for that day, full identity/customer/product/quantity/status and existing timeline/locate actions. Calendar previews show first two, disclose more, with actual daily count. Mobile uses counts and the same full detail dialog.
- One calendar projection validates dates, counts undated active records and excludes cancelled/completed orders. Unknown-load and stale states are explicit; upcoming table documents its ten-date scope.
- 406 Node / 14 Python / static checks passed. Business writes=0.
- Browser acceptance BLOCKED: CUA viewport operation then a single recovery getState both timed out after 300s. Do not retry repeatedly or reuse V.369 screenshots as proof. Formal post-deploy desktop/mobile visual acceptance is pending. Temporary viewport override/tab cleanup could not be confirmed.

## Order deadline workbench 2026-10-15

- Includes overdue unfinished orders alongside upcoming deadlines; one validated date queue drives counts, scopes and cards. Actual V.368 baseline: 43 overdue were absent from deadline tab, which showed only 38 upcoming.
- Replaces session-only window._deadlineStatus pseudo-updates with formal order status and existing timeline/list navigation. Reminder days validate 1–90 integers and explicitly remain browser-local.
- Responsive 44px actions, wrapping identities, desktop horizontal cards and mobile stacked cards. No business write paths changed.
- 402 Node and 14 Python checks pass; review ERP_ORDER_OPERATIONS_REVIEW_2026-10-15.md and output/ui-orders-20261015/acceptance.md for final release/live acceptance.
- Correction to preliminary QC note below: the initially empty view was unloaded, not a verified empty queue; final V.368 acceptance found four pending inbound inspections.

## Common QC workbench 2026-10-15

- User deprioritized the little-used customer page; its exploratory code was withdrawn and never deployed. This round targets frequent inbound/order QC work. V.366 live initial QC showed green no-pending text before inbound load. Header badges and pending screens now separate unknown from loaded zero; failed/loading snapshots are labeled, and inbound approval controls are unavailable on Notion fallback or incomplete refresh. Server transaction handlers, roles, source models and stock rules remain unchanged.
- Inbound and order pending queues gain separate draft/applied searches (Enter/button, composition guards, scoped counts, reset). Inbound matches number/SKU/name/supplier and resolves material IDs; order matches number/customer/product. No keystroke API reads. Applying inbound search while existing batch progress is displayed is blocked; applying a query otherwise clears DOM checkbox selection, disclosed in the toolbar.
- Desktop keeps tables, exact inbound SKU/name/supplier and sticky query controls. Mobile uses labeled cards retaining quantities/dates/status/actions with 44px controls. Order customer labels prefer customer then legacy cust; text is escaped, and the open-inspection order number is passed through escaped data attributes. The original confirmation and write functions remain the authority.
- Nine new behavior cases cover unknown/zero/failure, query independence, resolved fields, safe text, role/fallback/update guards, composition and batch-progress preservation. Complete 397 Node / 14 Python plus static checks; synthetic actual-renderer mobile at CSS434 has no internal overflow and all approval/search buttons44px. Actual formal queue is empty; never claim a production approval or populated live card was tested. Evidence/design in ERP_QC_WORKBENCH_REVIEW_2026-10-15.md and output/ui-common-qc-20261015/.
- Visual follow-up found legacy table cell widths still constraining mobile card text. Scoped full-width cells restore all six fields to ~329px at CSS434, wrapper clientWidth=scrollWidth=373. Include this correction in the final release and re-read the final version; intermediate V.367 is not final delivery evidence.

## Dual viewport operational UI 2026-10-15 wave 7

- Picking/inbound now distinguish unknown/loading/failed reads from a known empty snapshot. Shared read tracking deduplicates concurrent reads, preserves existing rows on both-source rejection, clears error on retry, and redraws only relevant current modules. Existing Supabase-first / Notion-readonly fallback and mirror repair paths remain intact. During refresh/failure, the two lists retain rows but hide their mutation controls; server transaction handlers and permissions are unchanged.
- Picking replaces default expanded workflow cards/chart with a compact scoped summary plus a persistent disclosure. Pending-return count and its direct filter stay visible, while row return actions remain in the original results. Desktop toolbar is sticky within the content scroller; mobile toolbar is not sticky and its controls/status chips plus row buttons have >=44px targets.
- Actual V.364 desktop baseline had search at y~664/results y~726 (CSS viewport 1707). Local actual-renderer synthetic preview verifies mobile geometry only; formal desktop/mobile screenshots, metrics and exact deployed version belong in output/ui-wave7-20261015/. No business-write acceptance should be inferred from UI checks.
- Eight new behavior regressions cover loading/empty/error, recovery, concurrent reads, fallback, cross-tab completion, read-only stale snapshots and disclosure/urgent access. Existing renderer fixtures explicitly install real read helpers and declare loaded snapshots. Initial full tests exposed absent helper dependencies and an obsolete create-button assertion; updated fixtures/guard assertion, then rerun full gates. Design contract: ERP_UI_WAVE7_REVIEW_2026-10-15.md.
- V.365 live desktop verified search y433/results y506 at the same 1707x710 baseline, sticky toolbar and persisted overview disclosure. Mobile CSS width434 exposed the legacy <=600px btn-xs `!important` overriding the new 44px rule (32px clear button); scoped mobile minimum now wins with `!important`. Revalidate final release rather than presenting V.365 as final mobile acceptance.

## Cross-page search / deferred refresh 2026-10-15 wave 6

- V.363 live AI review reproduced lost unsubmitted text after changing order-progress filters and supply sorting. Both now retain separate drafts, block composing Enter, state the applied query/scope, and offer visible resets. Supply reset retains linked-order context and sorting; explicit order navigation clears draft and applied query together.
- Completed data reads now use renderLoadedTab: active picking/inbound search keeps its input and patches source notices/action availability/counts/results; generic edits, composition, modal and busy operation defer. Blur/compositionend/modal-close retry the pending render; stale-tab completions cannot repaint the current page. No extra data requests or business writes. Source notice/action regions must be included when updating from a changed snapshot, not only result rows.
- Dashboard guidance now reflects direct-SKU customer picking, direct-child assembly and one-to-one Shopee transfer. A role with no configured todo specifications is labeled rather than shown a green no-work claim. Roles and transaction logic remain unchanged.
- Evidence/design: ERP_UI_WAVE6_REVIEW_2026-10-15.md. Nine new behavior regressions plus full suite/static/release gates; deployed revision and authenticated read-only UI acceptance belong in output/ui-wave6-20261015/.

## Picking / inbound search stability 2026-10-15 wave 5

- Browser recovery succeeded after resetting the stale CUA runtime and verifying a fresh AI session. Prior V.361 QC history search was exercised: LE-AN324K returned two records, fail filter zero, clearing retained 30-day scope. Mobile picking baseline showed no product/date or sort control.
- Picking and inbound text search now use a shared inert-template region updater: picking overview/status counts/results and inbound status counts/results update, while original input remains mounted. Composition blocks partial text filtering until completion. Region validation is all-or-fallback; no partial patch on missing nodes. Reset/date/subtab/status behavior retains existing full-render paths.
- Picking mobile rows add escaped purpose/product/date beside identity, and expose an allowlisted sort menu including numeric quantity and original order. Source-order navigation, filters/order focus, paging, fallback and operation guards remain. Loaded/result counts are explicit. No stock or role paths change.
- V.362 live screenshot exposed internal table horizontal scrolling hiding quantity/status. Follow-up keeps desktop table but uses stacked picking cards at <=640px, retains all data via identity context and quantity/status/action fields, and bridges the 600–640px mobile-context breakpoint. Revalidate the final release rather than using V.362 screenshot as final proof.
- Six new regression cases; the prior caret test now explicitly tests missing-region fallback with the real updater loaded. Initial full run exposed the test harness missing that helper; corrected harness then full 371 Node tests passed. Static and release Python gates apply. Live acceptance/production version evidence in `output/ui-wave5-20261015/`; never infer real picking/inbound writes from read-only UI acceptance.

## QC history filters / mobile stock context 2026-10-14 wave 4

- Confirmed by renderer analysis and regression fixtures: legacy inbound supplements ignored pass/fail filters; the deduplication set used only filtered formal inspections, so a filtered-out formal inspection could reappear as a legacy supplement. Supplements now apply result/date/type/query consistently; all loaded formal inbound references suppress duplicate legacy rows.
- Inspection-history view adds an explicit Enter/button search for inspection/order/SKU/person, a separate draft, scoped result counts and a reset that preserves date range. Typing alone does not render or fetch. Pending QC actions, historical report metrics, source loaders and stock/QC mutation paths are unchanged.
- Mobile inventory rows retain type, safety threshold and classification alongside the existing stock display. No stock values or role permissions change.
- Eight new regression cases, complete 365 Node suite and static validation. Browser transport became unresponsive during the baseline check; after bounded recovery failed, further CUA retries stopped. Do not claim live visual acceptance or reuse prior screenshots as this release's proof. Exact production asset/Worker checks and remaining authenticated UI gaps belong in `output/ui-wave4-20261014/`.

## Inventory search / UI density 2026-10-14 wave 3

- Inventory query and numeric-bound typing preserve the original controls. `_invRender(true)` builds the current snapshot in an inert template and replaces only `invResultSummary` / `invResults`; focus, selection and composition remain on the original input. No keystroke API call. Missing regions fall back to the existing full render. Reset and non-text filter paths retain their prior full-render behavior.
- Inventory totals now live in header pills; duplicate large cards were removed. Distribution chart and original Notion links are in a named disclosure, while source status/error, reload/source controls and stock-log entry stay visible. All original actions and stock rules are retained. QC similarly removes duplicate large cards, retaining header totals, history range/load state and all subtabs.
- Four input-stability regressions plus prior wave tests; visual changes are verified through actual deployed desktop/mobile read-only UI, separately from simulations and stock write acceptance. No claim of measured latency improvement without timing evidence.

## Operator UI review 2026-10-14 wave 2

- Authenticated AI read-only inspection reproduced inventory empty search displaying `1–0`, mobile inbound hiding supplier/date/stock state, and unloaded QC history badge displaying zero. Code review additionally found unknown inventory rendered/count-filtered as zero and inbound notes permanently truncated to their final 80 escaped characters.
- Inventory now preserves unknown as `待確認` / `數值不明`, excludes unknown rows from numeric bounds and shortage totals, escapes material text, avoids the inverted empty range and offers an empty-state reset. Stock writes and source choice are unchanged.
- Mobile inbound uses labeled cards retaining supplier/date/QC/stock state and an allowlisted sort selector (numeric quantity sorting; original source order available). Long notes have escaped full-text disclosure. Existing pagination, filters, fallback and resubmit guards stay intact. QC history badge distinguishes loading, failed, uninitialized and loaded count.
- Seven new regression cases plus full Node/Python/static checks; local synthetic rendering and production read-only acceptance must be recorded separately. No business transactions are used for acceptance. Broad inventory search rendering refactor, global navigation redesign and metric additions are deferred to distinct journeys.

## Order / picking UI hierarchy 2026-10-14

- Applied Enterprise UI knowledge to the existing order list and picking modal. Pending order rows show a read-only expandable work summary from the existing resolver: shortage quantities, unknown data, or stale snapshot. Other active statuses show their next task. This is loaded-snapshot guidance, never a reservation or permission to execute; no loader, mutation, role or deduction path changed.
- Order identity/quantity/date/status remain accessible in 640px-and-under stacked cards, with a dedicated sort selector preserving all existing sortable columns/directions. Desktop keeps the table. Frequent picking/transfer/shipment/status actions remain visible under original guards; editing/deletion are in a labeled keyboard-accessible disclosure. Removed duplicate large KPI cards while retaining counts and moved original source links into a named disclosure. Existing search input/composition and filter behavior remain unchanged.
- Picking keeps the blocking banner and all missing-SKU/quantity detail visible; passing rows and technical rules can be expanded. All-ready stock impacts remain visible before confirmation; the original disabled-on-errors confirmation and transaction handlers are untouched. Other preflight users keep their default expanded rendering.
- Tests: 346 Node and 14 deployment Python checks, offline static validation. Synthetic desktop / 390px rendering inspected without whole-page horizontal overflow. Deployment and authenticated UI proof recorded separately in `output/ui-first-wave-20261014/`. No real stock transactions were used. Full side-panel conversion and new assembly/inbound functions are outside this first release.

## Shopee / C-end workbook data refresh 2026-10-14

- Source `(2).xlsx` workbooks, sheet `蝦皮用`; data-only update, no frontend/Worker release. User confirmed `LEI-18-01` is existing `LEI-18-1`, including its single S- counterpart. Preserve sales combo SKU `S-LEI-18-01+2` as named in the workbook, with direct children `S-LEI-18-1` x1 and `S-LEI-18-02` x1. Created that combo at stock zero and added the `S-LEI-18-02` self-consumption sales recipe. Two changed parents / three relations accepted by Supabase and verified in Notion. All 216 supplied sales parents / 361 relations match primary readback; no observed existing stock changes.
- RESOLVED USER HOLD: user subsequently said `撤掉提醒 確認沿用`. Keep the four existing bare S- sand-media SKUs and their IDs/balances, explicitly map transfer sources to `LEI-16(碳化矽#100)`, `LEI-17(棕剛玉#60)`, `LEI-17-1(棕剛玉#120)`, `LEI-17-2(棕剛玉#220)` respectively. Frontend preview and Worker resolve the same four approved exact mappings; all other SKUs still strip one S-. Never fall back to bare warehouse SKUs if an approved source is missing. Server resolves from its own formal order target and rechecks requested stock legs, old ledger and fixed idempotency key. No balances or C-end recipes change. The reminder automation `erp` was deleted, confirmed by the tool. This code follow-up requires the normal Pages/Worker release gates; record deployed acceptance separately.
- Evidence, source hashes, snapshots, journal, full scoped readback, held mappings and rollback notes: `output/shopee-20261014/更新驗收與待確認.md`, `complete-report.json`. Runner: `output/shopee_20261014_update.py`. Original Excel files unchanged.

## Half-B5 batch leave printing 2026-10-14

- Supersedes the prior A4 form: B5 JIS 182 x 257mm, 7mm page margins, 168 x 119mm cards, two vertically per sheet with a 4mm gap. Odd batches leave the final lower slot blank. Removed both signature fields and the paper-signature disclaimer; keep explicit online review status/person/date and a 35 x 15mm stamp box at the bottom.
- Leave records have individual checkboxes, select-current-display, clear-all and a selected-count batch action. Selection persists across time filters (disclosed), deduplicates by record ID and refuses stale/missing selected records. Existing single-print path remains. All paths are read-only and use the existing leave tab access guard.
- Long reasons/rejection notes are retained in numbered continuation cards. Preview waits for fonts, checks rendered bounds and disables printing on overflow rather than clipping. Print settings: B5 JIS, portrait, 100%, headers/footers off. No approval or business-data mutations; physical printer feed/driver output still needs staff validation.
- Ten focused print tests, complete Node regression and offline static gates; rendered batch evidence and live release acceptance under `output/leave-b5-20261014/`. Preserve unrelated dirty files.

## Half-A4 leave printing 2026-10-13

- Pending cards and historical leave rows offer `列印請假單` to existing leave readers, including view-only roles; mutation permissions are unchanged. A sandboxed, script-free srcdoc iframe previews the currently loaded record. Printing waits for document load/fonts and uses the browser print dialog; no Notion/stock/approval writes occur.
- The fixed form occupies the upper half of A4 portrait (190mm x 128.5mm within 10mm page margins), with employee/title/type/proxy/date range/duration/reason, explicit online review status/person/time, blank applicant/supervisor signatures, full record ID and Taiwan timestamp including year. Long content is retained and may extend beyond half a sheet. Source has dates and total hours, not daily start/end times; do not invent times or signatures. The preview reminds staff to refresh after Notion edits.
- Six focused print tests plus the complete 332 Node checks and static checks passed. Synthetic browser preview measured the normal form at 718.1 x 485.7 CSS px (190 x 128.5mm). Pages/Worker publication, production preview and actual print-dialog acceptance are separate gates; record them under `output/leave-print-20261013/`.

## Operator findability and combined demand 2026-10-12

- Picking now searches loaded records by picking/order number, customer, ordered material, picked-child SKU/name, picker and notes. Search resets pagination and preserves the caret; order-to-picking navigation clears stale search. Each linked picking row shows the source order/customer and offers a read-only jump to the formal order list with conflicting filters cleared. Missing source orders are labeled rather than guessed.
- Inbound adds clickable status counts scoped to the current search/date and a reset action that clears search/status/date/page, including in filtered-empty results. Existing Supabase/fallback and role write guards remain intact.
- Operations analytics adds a material-ID-based combined demand table for currently pending domestic/overseas customer orders. One current balance is compared against summed demand; unknown balances/invalid relations remain excluded and disclosed, same-looking SKUs with different material IDs never merge, and unsafe summed quantities are labeled uncomputable. Assembly, Shopee replenishment and C-end orders are excluded. This is a planning snapshot, not a reservation, purchase quantity or inventory transaction.
- Tests: 326 Node CJS checks and 14 focused Python checks passed; static syntax/asset checks passed. The old dashboard inbound-button assertion already failed against prior HEAD because it omitted the existing fallback guard; it now requires that guard. Pages CI includes the new operator/demand regression tests. Service-worker cache bumped to v37. Synthetic desktop/390px previews inspected; live authenticated acceptance and deployment must be recorded separately.
- Evidence and limits: `ERP_OPERATOR_PAINPOINT_REVIEW_2026-10-12.md`. No business records were created or modified during testing; preserve unrelated working-tree changes.

## Picking/inbound navigation and fallback review 2026-10-12

- Release attempt 97ed0b6 Pages run 38248747635 failed when GitHub's Worker-status API returned HTTP 502; Worker run 38248747657 itself succeeded. `wait_worker_acceptance.py` now retries bounded transient HTTP/connection failures, never treats an unavailable status as acceptance, and still blocks permanent authentication errors, failed Workers and timeouts. Seven recovery/acceptance tests are included in Pages CI.

- `goToOrderPickingRows` clears prior date/status/page filters before locating the order; picking status charts, chips and subtab switches share `setPickingView` and reset to page 1. A focused order remains focused when changing status; manual mode or explicit clear removes focus.
- A filtered empty picking list now says no matching rows and recommends changing filters instead of recreating an order. The return workflow explains view-only roles accurately.
- Picking loader records primary/fallback source even for empty lists. Picking and inbound show explicit Notion read-only fallback banners and suppress mutation controls while fallback data is displayed; underlying Worker write/role/idempotency rules are unchanged.
- Inbound rows show the exact SKU plus a different display name, so a matched part can be verified by staff. `tests/picking_navigation.cjs` covers these findings; CI also runs the existing list/findability/visual tests. Failed before repair: 5 of 6 new tests. Production mutations were not used for testing. Authenticated UI proof is separate from local test/deployment results.

## Three-round analytics acceptance and repair 2026-10-12

- Round 1: Analytics order drilldowns clear retained order type; inventory drilldowns clear type/min/max; default C-end drilldowns clear search drafts. These stale filters could hide the source row. Production/assembly BOM risks now exclude direct-stock customer orders; C-end ranking explicitly counts created order quantities including cancelled/unfinished orders, not actual shipments.
- Round 2: Analytics refresh forces core inventory/BOM/orders, C-end and movement reads for the selected period. C-end reads use `skipAutoComplete:true,strict:true`. Rejected sources settle independently; core/C-end failure replaces metrics with a retry screen, and movement failure cannot imply a verified clean audit. Retry clears a successful source's error state. Core force refresh bypasses inventory/BOM version-cache reuse.
- Round 3: Live AI-role V.349 had 69 shortages but only 12 reachable rows. Added incremental 12-row expansion and flexible mobile stage columns/panel widths. This remains a read-only analytics correction; no deduction, inbound, order status, login or role permissions changed.
- Evidence: `ERP_THREE_ROUND_REVIEW_2026-10-12.md`; 92 Node checks and 7 Python checks passed locally, with static script syntax/asset checks. Deployment and authenticated UI proof must be recorded separately from local regression tests. Preserve unrelated existing working-tree changes.

## Actionable operations analytics 2026-10-08

- `營運分析` now shows domestic/overseas customer orders waiting for picking whose ordered SKU quantity exceeds the currently loaded Supabase stock. It separates assessable orders from missing/invalid material, quantity, or balance data, and highlights overdue shortages with order-number drilldown. Counts compare each order independently; stock is not reserved across orders, and a stale core snapshot is explicitly flagged.
- The stage table shows the age of orders currently in each stage from original order creation, including median/oldest values and date coverage. It is **not** actual time spent in that stage because historical status-transition timestamps are not available from the loaded order source. Do not rename this metric as stage duration until a verified transition log is available.
- This is a read-only frontend calculation. It does not change order, BOM, picking, inventory, or supplier records. Supplier on-time rate remains deferred until reliable supplier-stage history exists. Source-list and authenticated operator acceptance are separate from static tests and deployment.

## Operation guidance and daily read-only quality 2026-10-07

- `erp-action-receipts.js` is the first extracted browser helper. Normal customer-order creation, rejected-inbound resubmission, and C-end order edits record a role-scoped local action reference before a formal write and mark it accepted only after the formal source responds. The dashboard shows recent references across reloads and opens the relevant formal list for manual verification. These records are not server receipts or proof of success, are limited to the current browser, and never contain credentials or full business payloads.
- Progress Center order cards now include a role-appropriate next-step button. Pending/abnormal QC opens the order-inspection subtab when available; otherwise authorized staff reach a filtered formal order list. The button never changes order, QC, picking, or stock data. Existing shortage-to-prefilled-assembly/inbound guidance remains the authority for shortages.
- `.github/workflows/erp-daily-quality.yml` schedules a read-only 06:15 Taiwan snapshot. `scripts/daily_erp_quality.py` checks Supabase material coverage/negative stock, 60-day transaction-to-staff-detail reconciliation, raw Notion material mirror differences, mirror-job counts, C-end order identity conflicts, and recent QC/order inconsistencies. Raw mirror differences include queued jobs; negative stock is a current count, not a new-incident delta. No repair endpoints are called. This first run must be inspected before treating the schedule as accepted.
- `README.md` now describes the current Cloudflare/Supabase/Notion arrangement instead of the retired Netlify setup. `scripts/verify_erp_static.py`, Pages packaging, and the service worker include the extracted helper. Staff login is unchanged. Static/regression checks, daily scheduled readback, deployment SHA/version, and authenticated UI acceptance remain distinct gates.

## Edit and resubmit feedback review 2026-10-07

- A rejected inbound receipt's resubmit form now preserves positive fractional quantities and validates them before sending. It stays open until the Worker confirms a receipt ID. An uncertain response keeps the draft and blocks repeat submission in the same page session; operators are directed to refresh and inspect QC before trying again.
- Once inbound resubmission is accepted, a subsequent list-refresh failure is reported as a refresh issue, not a failed receipt. The C-end order edit form similarly distinguishes an accepted Notion update from a failed list refresh and retains fields when the update outcome is uncertain.
- C-end edit rejects blank, zero, fractional or unsafe quantity values before writing. Stock-sensitive item, quantity and status fields are visibly locked in the edit form, matching the existing save-side protection. Stored customer/order fields are HTML-escaped in form attributes.
- `tests/edit_feedback_resubmit.cjs` covers valid fractional inbound, invalid values, uncertain and accepted-with-refresh-failure outcomes, C-end quantity validation, and escaping. No production business records were written during this review. Deployment and authenticated operator acceptance remain separate gates.

## Quantity-entry guard follow-up 2026-10-07

- Manual picking now rejects blank, zero, fractional and unsafe quantities instead of silently substituting one; the manually entered quantity follows an exact existing SKU. A matching display name alone no longer redirects a new SKU to a different material.
- The manual picking search and selected-item rows escape staff-entered material text. C-end manual order entry and stock preview reject invalid quantity before number reservation, Notion order creation or stock deduction.
- `tests/manual_quantity_guard.cjs` covers these boundaries with no production writes. Deployment and authenticated operator acceptance remain separate checks.

## Multi-Flow Creation Feedback Review 2026-10-07

- Confirmed from current code: batch inbound could report failure after Supabase accepted a receipt when supply-job linking or list refresh failed; Shopee order quantity silently fell back to 1, and a partial batch cleared all drafts; manual picking could report creation failure after an accepted Supabase write when the list refresh failed.
- Batch inbound now retains only unconfirmed items with their original inbound numbers for the Worker's idempotent retry. An accepted receipt is counted separately from pending Notion mirror, supply-job association, and UI refresh. The form stays open on partial failure and blocks double submission.
- Shopee order creation rejects invalid quantity, retains uncreated batch items, stops after an uncertain Notion write, and keeps a draft when switching tabs. Manual picking preserves the form and blocks repeated submission after an uncertain create. Stock deduction and QC rules are unchanged.
- Normal domestic/foreign order creation now keeps the form until acceptance. A multi-item PI stops after an uncertain Notion write; if any line was accepted and another failed, the form blocks replay until the operator verifies the formal order list. No automatic order or stock write is made during reconciliation.
- New inbound materials require an explicit type, and inbound/Shopee list and preview text are HTML-escaped. `tests/batch_creation_feedback.cjs` covers accepted/uncertain/partial outcomes and rendering. Static, CI, production readback, and authenticated operator acceptance remain separate gates.

## Domestic Order GRILL/LOOP 2026-10-07

- Reviewed three operator journeys after retiring the `115年貿易商` write: domestic customer selection, order acceptance/refresh feedback, and SKU/quantity entry. This is a code and simulated-failure review, not a real staff interview or live test order.
- Domestic customer selection now loads the formal `國內客戶` master independently and first; failure of the legacy trade database no longer hides that master. Historical trade names still supplement the choices.
- Normal order creation checks the returned Notion page ID/error before reporting success. A failed list refresh after an accepted page reports the accepted order separately, avoiding an unsafe duplicate retry. Invalid manual or PI quantities are rejected rather than silently changed to 1.
- New SKU creation from an order, including the `建檔` button, starts with stock 0. Order quantity never becomes stock; real receipts still use inbound/QC. No existing balance or historical order was changed. Focused tests cover error responses, refresh failure, legacy read failure, invalid quantity, and zero-stock SKU creation.
- Authenticated sales-role readback exposed spacing-only duplicate customer options (for example `大壬 (E0413)` and `大壬(E0413)`). The domestic order selector now collapses only equal labels after spacing before parentheses is normalized, prefers the formal master, and retains distinct customer codes; the source customer records remain unchanged.
- Remaining boundary: no new production business order was created for acceptance; an ambiguous network failure during Notion create still requires checking the formal order database by order number before retrying.

## Domestic Order Mirror Retirement 2026-10-07

- New domestic orders continue writing to the formal `ERP 客戶訂單` Notion database (`DB.orders`) with their material relation, quantity, status and deadline. The extra `syncToDomesticTrade115` write to `115年貿易商` has been removed at the user's request; the create form and success toast no longer claim a mirror write.
- Keep `DB.domesticTrade` read access for existing domestic customer choices and the historical Notion link. No historical `115年貿易商` rows are deleted or changed. Customer-order downstream picking and progress still use the formal ERP order page ID.
- Prior failure mode: formal order creation could succeed, then legacy mirror failure was counted as order failure, inviting a duplicate retry. The new focused test requires exactly one formal order create and no legacy mirror call for domestic and overseas orders. Deployment and production acceptance must be verified separately.

## Progress Center LOOP/GRILL Five Rounds 2026-10-03

- `ERP_PROGRESS_CENTER_LOOP_GRILL_FIVE_ROUNDS_2026-10-03.md` records five distinct journeys with ten simulated senior-role perspectives; no actual employees were interviewed.
- Supply jobs remain readable if the optional supplier/work-type catalog fails, while a failed jobs read still hides old figures. The pending handoff metric/filter includes `待品檢`; the seven-day metric includes either whole-process or current-stage due dates, counting each job once.
- Empty filtered order/supply lists offer a one-click reset. Existing formal order association, inbound/QC, inventory, supply write permissions, and read-only role guards are unchanged.
- Focused/full regression, exact deployment SHA, production asset readback, and authenticated UI acceptance must be reported as separate gates.

## Progress Center Five-Round Review 2026-10-03

- `ERP_PROGRESS_CENTER_FIVE_ROUNDS_2026-10-03.md` records five distinct operator journeys reviewed through ten simulated senior-role perspectives, not real staff interviews. Rounds cover supply list reachability, historical-step search, order-linked hidden/archived work, misleading all-type order-list title, and failed-refresh recovery.
- Supply work now reveals all loaded matches in 100-row batches, resets the visible batch when context/search/filter/sort changes, and searches all processing steps with a matched-step explanation. The existing Worker upper-bound warning remains authoritative when coverage is incomplete.
- An order-linked supply view distinguishes a genuinely absent association from one hidden by search/status or archived state; the corrective button does not create or modify work. Previously accepted order-to-supply navigation and role guards remain unchanged.
- A failed supply refresh no longer leaves the next entry in a permanent error state; it retries. During loading/refetch, old counts are suppressed. The all-type order table is titled `訂單列表` because it also includes SFG/Shopee work.
- Focused tests, full suite, static validation, exact deployment/production asset readback, and authenticated UI acceptance are separate gates. Do not claim post-deploy UI behavior until it is observed.

## Progress Center Senior Review Round 4 2026-10-03

- `ERP_PROGRESS_CENTER_SENIOR_REVIEW_ROUND4_2026-10-03.md` records a 10-seat senior-role simulation, not real employee interviews. Authenticated production read-only acceptance confirmed the prior 40-row load-more reaches all 42 overdue matches in that snapshot; the screen warned that source data might be stale.
- Dashboard production count includes all order types but only `待排程` and `生產中`. Progress Center total includes all nonclosed domestic/overseas customer orders, including QC and shipping stages, but excludes SFG/Shopee. Distinct KPI labels now state these scopes; do not compare the two numbers as identical populations.
- Dashboard overdue navigation now clears stale order-type filters. Production KPI and quick-entry card navigate to a new `production-active` two-status list filter after clearing stale date/type/search/deadline filters. This changes navigation and display only; no order, inventory, or supply-chain write.
- Focused Node tests and static check should be run before deployment. Production Pages/Worker exact-commit readback and post-deploy authenticated UI acceptance remain separate gates until recorded.

## Progress Center Senior Review Round 3 2026-10-03

- `ERP_PROGRESS_CENTER_SENIOR_REVIEW_ROUND3_2026-10-03.md` records an 11-seat senior-role simulation, not real employee interviews. The production read-only snapshot showed 137 active customer orders and 42 overdue at that moment; those figures must not be treated as trends.
- The order list no longer strands matches after the first 40. `progressOrderVisibleLimit` increments by 40 on demand and resets when search/filter changes; the denominator and due-date ordering stay based on all matching orders. No order, inventory, or supply job write is introduced.
- The reusable review method is installed at `C:\Users\vicxd\.codex\skills\cross-functional-review-loop\SKILL.md` and remains separate from ERP-specific data/release rules.

## Progress Center Eight-Role Review Follow-up 2026-10-03

- The second simulated review is recorded in `ERP_PROGRESS_CENTER_8_ROLE_REVIEW_2026-10-03.md`; these are role scenarios, not interviews with eight real employees.
- Supply jobs now page through unarchived and archived records with stable ordering, to 5,000 and 1,000 rows respectively. A real overflow remains flagged by Worker and shown as incomplete in the UI; a local search then covers loaded records only.
- Formal order IDs can open a read-only order timeline from a supply job. A customer order can open the supply view filtered by its exact ID, with its readable order number and an explicit clear button. The ID stays out of the search textbox; an empty result says no linked work was found and does not suggest creating a job. Legacy free-text references remain unverified and are not auto-matched.
- Supply sorting offers whole-process due date, current-stage due date, and latest update. Order cards distinguish status-derived guidance from verified picking/QC records; the single-order timeline provides a source read summary.
- Customer-order status, external processing, picking, QC, and stock mutations remain separate. Do not infer order completion, stock receipt, shortage resolution, or reliable historical stage duration from a supply link or status chart.

## Supply Order Selection 2026-10-03

- Supply work creation and editing now offer matching active orders after an exact, unique SKU is chosen. Domestic/overseas customer orders match the ordered material itself; semi-finished assembly orders match the direct BOM child. Shopee/C-end work and completed/cancelled orders are excluded. A missing BOM load makes assembly-child suggestions incomplete and is disclosed.
- Selecting a match saves the formal Notion order page ID in the existing `related_order` text field; the UI resolves it back to the order number in work cards and details. Existing free-text associations remain selectable and unchanged until an operator replaces them. A changed SKU clears an incompatible new selection; duplicate material codes suppress automatic matching.
- The association is metadata only. It does not prove a shortage, reserve stock, create an inbound receipt, or bypass inbound QC. The later order-shortage-to-supply shortcut remains a separate future workflow requiring a stable order ID and shortage SKU.

## Progress Center Foundation 2026-10-02

- Confirmed business rule: sending or transferring work to an external supplier is **tracking only** and does not deduct main-warehouse inventory. At the end, the operator chooses either (a) inbound, selecting an existing SKU or creating a missing SKU through the current inbound form, followed by normal QC and stock increase only on QC pass, or (b) close as a process record with no inbound and no inventory mutation. This choice is not yet an active workflow button because formal external-work records do not exist.
- The former `schedule` navigation label is `進度中心`. It now opens three views: existing-order progress, a supply-chain foundation, and the unchanged legacy production schedule. Sales can browse this page; legacy schedule edit permissions are unchanged.
- Order progress derives active/overdue/seven-day/no-deadline counts from the already loaded formal customer-order rows. It provides search, status filters, due-date ordering, and the existing order timeline. A missing or stale core load is disclosed rather than shown as a reliable zero/current result.
- The supply-chain view lists the nine user-requested work categories: 電鍍、噴砂、攻牙、清洗、塑膠射出、金屬射出、沖壓、電子廠、外包組裝. The future supplier list is not yet provided. No supplier, custody event, outside quantity, inventory transfer, inbound, or QC transaction is created by this page; the empty state explicitly says formal flow records are not active.
- This is a UI/data-boundary foundation, not a completed external-processing workflow. The next stage needs a separate persisted work-order/batch/handoff model and the supplier name-to-work-item list. The legacy Notion schedule database must not be reused as the custody ledger.
- Verification: focused and full Node CJS suites, ERP static verifier, and synthetic desktop/mobile Chromium previews. Deployment and authenticated production UI acceptance are separate gates.

## Customer Orders Can Select Parts 2026-10-02

- General domestic and foreign order material search now includes existing parts such as `Y-FLT-D-07`, alongside finished and semi-finished materials. A unique exact SKU auto-selects its existing material ID; partial matches remain clickable suggestions. The field label describes all three item types.
- Production inventory read-only check found `Y-FLT-D-07` as an existing distinct material with balance 986.86; similarly prefixed `Y-FLT-D-07-1` and `Y-FLT-D-07-2` remain separate SKUs. No material, order, or stock was written during this check.
- Both domestic and foreign order creation tests verify the order's existing material relation and quantity without new-material creation. Customer picking already deducts the ordered SKU itself, including parts; assembly/Shopee rules remain unchanged. Focused Node tests and static verifier passed. Production Pages deployment/readback must be checked for this change's exact commit.

## Media Hub / Marketing Schedule 2026-10-02

- The former `videos` main tab is labeled `影音專區` and contains `影片庫` plus `行銷行程` subtabs. The existing video library read and share behavior is unchanged.
- Marketing schedule uses the existing Notion `行銷時程表` data source `812a963f-e986-482c-9041-cb7bd3f1a20b` directly. Notion is primary: ERP refreshes from that source and ERP writes update/create the same Notion rows. The separate ERP production `schedule` tab/database is unchanged.
- ERP editing is shown for Vic, manager and sales; other roles browse and can open the original Notion page. Before updating an existing row, ERP re-reads its Notion `last_edited_time` and parent, then blocks a stale form. Accepted writes require a same-row Notion readback before a confirmed-success message. Unknown write outcomes require refresh before retry.
- Only `名稱`, `日期` and `狀態` are written from ERP; assignees, attachments, page content and `狀態1` are preserved. The two status columns disagree for 290 of 372 rows as of the preflight on 2026-10-02; `狀態` drives ERP status counts, while the divergence is disclosed without auto-rewriting historical rows. A completion icon/title that conflicts with `狀態` is shown as a separate review cue.
- Local read-only preflight using the ERP Notion token returned HTTP 200 from both the Notion data-source query and existing Worker proxy. Each release still needs exact-commit deployment and authenticated UI readback. Do not create or edit a live marketing event solely for testing.

## AI Notes Role 2026-09-30

- Added an `AI` role to the existing company Notion-token login. It can browse every module, but operational writes remain blocked except the full Notes workflow (create/edit/reply/acknowledge/complete/archive, customer Notes mirror, and attachments). The permissions tab shows only a read-only explanation; Vic/manager PINs are not exposed.
- Notes remain Supabase-primary with Notion attachment/detail mirrors. The Worker allows AI on Notes routes and Notes mirror jobs only; its Notion proxy checks Notes resource ancestry before permitting AI-scoped page/block writes. Other Worker mutation routes remain denied.
- This remains a shared-token operational role, not a distinct authenticated account. Anyone with the shared company token can select another unpinned role; true per-person isolation needs separate server-verified credentials. Do not describe the AI role as a security boundary.
- Validation and deployment status must be read from this change's commit and GitHub Actions; local tests alone do not prove production acceptance.

## Dashboard Efficiency and Narrow Navigation 2026-09-26

- On narrow screens, programmatic tab changes now scroll the active role navigation tab into view so a dashboard shortcut cannot leave the user on an off-screen module.
- The dashboard now opens the existing new-order and new-inbound modals directly for the same roles already allowed to create them. Order and inbound module buttons share those role predicates; view-only and unrelated roles gain no write access.
- No order, BOM, inventory, or stock-deduction behavior changed. Validation: Node CJS 132 passed; Python 254 passed + 47 subtests; ERP static verifier and `git diff --check` passed. Commit `1e79309` deployed; Worker run `36222595460` and Pages run `36222595449` passed. Worker SHA and Pages HTML readback matched; authenticated sales-role UI showed the new shortcut, and at 390px the active inventory tab scrolled into view. The existing tab may need its displayed “已有新版程式” action to refresh its service-worker cache.

## Deployment Lock Retry and Failure Diagnostics 2026-09-26

- The first deployment for `1611368` failed in `Install atomic pending-pick handoff guards` with PostgreSQL `LockNotAvailable` after the migration's 10-second lock timeout. This proves a conflicting database lock, but the lock holder was not captured in the run logs. Pages correctly blocked because the exact-commit Worker was not accepted; rerunning the workflows succeeded.
- The idempotent, function/trigger-only handoff migration now retries SQLSTATE `55P03` up to four times with bounded 5/10/20/30-second backoff and a fresh connection/transaction each time. Non-lock errors still fail immediately; final failure logs include SQLSTATE. No order, picking or inventory data is changed by this step.
- Pages' Worker-acceptance failure now includes the exact failed Worker run number, attempt and URL. `wait_worker_acceptance` tests cover this diagnostic.
- Validation: Python suite 254 passed + 47 subtests; 72 focused Worker CJS tests passed; static verifier and diff checks passed. Fix commit `849099d` deployed; Worker and Pages runs passed, Worker SHA matched, and Pages readback returned the deployed analytics content on 2026-09-26.

## Operations Analytics Clarity and Trend 2026-09-26

- Operations analysis now uses order creation dates for order cohorts and inventory movement dates for stock activity. Undated records no longer leak into bounded date ranges.
- The 90-day control fetches 90 days of C-end orders and Supabase stock logs; 30/90/all selections use matching query coverage. Current overdue/open workload remains a current snapshot regardless of the selected trend period.
- Analytics C-end reads skip the separate seven-day automatic-completion routine, so changing an analysis range cannot update order status.
- Completion rate excludes cancelled/deleted orders. C-end return-rate denominator includes only completed shipments. Assembly/Shopee internal records are separated from actual customer ranking.
- Added a side-by-side stacked order-creation trend: daily for 30 days, weekly for 90 days, monthly for all loaded history, preserving empty months. Source banner shows loaded counts, coverage, and the stock-log 20,000-row cap.
- No stock, BOM, order, permission, or Worker write path changed. Regression: Python suite 250 passed + 47 subtests; Node CJS suite 128 passed; static verifier passed. Production deployment and readback are required before calling the release complete.

## Analytics Inventory Coverage and Full Counts 2026-09-26

- BOM-risk count now uses the full matched set while showing only a bounded sample; previously the displayed count was capped at eight. Added unknown stock and unset safety-stock counts, source counts for materials/BOM, and an inventory coverage table with period usage, average daily use, current balance, and estimated days-on-hand.
- Unknown balances stay `未知`, never zero. All-history coverage omits daily averages because the source may be capped. SKU drilldown keeps normal stocked items visible; unknown/unset filters route to the matching inventory view.
- Read-only analytics/UI changes only. Regression: Python suite 250 passed + 47 subtests; Node CJS suite 128 passed; static verifier passed. Commit `1611368` deployed; Worker SHA and Pages content readback matched on 2026-09-26.

## Taiwan Business-Date Consistency 2026-09-26

- Date-only defaults, reporting cutoffs, movement fallbacks, QC/picking identifiers, and month-based order identifiers now use the explicit Asia/Taipei calendar date. Previously `toISOString().slice(0,10)` could label local midnight-to-08:00 actions with yesterday's UTC date; month-based IDs could also use the previous month at Taiwan month boundaries.
- Full-history timestamps remain UTC ISO timestamps. Tests cover the UTC/Taipei date rollover and month rollover without changing inventory or order records.
- Regression: Python suite 250 passed + 47 subtests; Node CJS suite 125 passed; static verifier passed. Pending deployment and production readback.

## Analytics, Picking Status, and Deadline Clarity 2026-09-26

- Corrected the C-end decision card to use C-end shipped-item totals, matching the C-end ranking and its SKU drill-down. The card no longer uses global inventory consumption.
- The picking status chart now explains that legacy `已確認扣料` records are grouped under `已領料`; this is display guidance only and does not rewrite Supabase/Notion records.
- Dashboard deadline KPI now shows overdue unfinished orders as the main count, also shows the configured upcoming reminder count, and opens the overdue-filtered order list when overdue work exists. If none are overdue, it opens the existing upcoming deadline view.
- Regression coverage: dashboard overdue routing, C-end decision-card source, and picking legacy-stage grouping. Full Python suite: 250 passed + 47 subtests; Node CJS suite: 111 passed. Static verifier passed. No production business data or Worker logic changed.
- Release verification must confirm both Worker and Pages Actions for the same SHA, `/api/version`, and production frontend readback.

## Dashboard Data Accuracy / Role-Aware Navigation 2026-09-26

- The dashboard now displays `—` while a module is not loaded and hides metrics or quick links outside the active role's visible tabs. Dashboard routes also guard against opening unavailable modules; the recent-order table and inventory detail warning render only for roles that can open those modules.
- Added a freshness/source strip: core order/inventory/BOM source, C-end's 30-day plus active-order scope, and the 5,000 / 10,000 row caps for picking and inbound. It shows last-loaded time per module. This prevents capped/recent views from looking like complete history.
- Inventory dashboard alerts now separate low stock from unknown balances, so missing quantities are not reported as healthy. Removed arbitrary decorative progress bars; retained bars only for actual ratios such as completion and active-order share.
- No order, inventory, permission, or API write behavior changed. Verification: `node --test tests/dashboard_truthfulness.cjs tests/erp_visuals.cjs tests/full_bom_audit.cjs tests/order_pick_purpose.cjs`, `python scripts/verify_erp_static.py --root .`, `python -m unittest tests.test_verify_erp_static`, and focused workbench/analytics tests. UI preview checked at desktop and 390px with no horizontal overflow; authenticated production-role visual acceptance still requires the Vic login password to be entered by the user.

## Read-only Operational Visuals 2026-09-24

- Inventory now shows a five-category stock-status bar view over the same loaded material snapshot: zero/out, at-or-below safety stock, above safety stock, safety stock unset, and unknown balance. Each bar opens the matching existing inventory list filter; source label and total are shown. The chart never treats an unset safety threshold as healthy.
- Order picking now shows a mutually exclusive status bar view for the current date/order scope: return confirmation, shortage, picked, reversed, and other. Bars filter the original picking table. Both views are read-only and add no API, permission, order, BOM, or inventory write path.
- Existing analytics charts remain in the Analytics tab. Focused checks: `node --test tests/erp_visuals.cjs tests/full_bom_audit.cjs tests/order_pick_purpose.cjs` and `python scripts/verify_erp_static.py`.

## Full Material / BOM Read-only Audit 2026-09-24

- Replaced the ambiguous inventory-page `審查BOM建檔` button with `全料號 BOM 查驗` for Vic/manager/warehouse/purchase. The 2026-09-24 role follow-up adds warehouse and purchase to both visibility and the handler guard; no edit permission changes. It fetches fresh, complete active materials and BOM rows from the Supabase-primary Worker, checks version stability and row counts, and fails closed on incomplete or fallback data. It does not write inventory or BOM.
- Every active SKU is searchable and paged with type, stock, BOM children/quantities, usage as a child and update time; filters include all with/without BOM, recent updates, structural issues, suffix-similar candidates, and a `待確認補 BOM` queue for non-S finished/semi-finished SKUs without a parent BOM. Missing BOM is a candidate for human review, not an automatic error or import action. CSV exports the full read-only list.
- Known C-end `S-` self-edges with `C端直接扣料` notes are classified as expected direct-stock rules, not malformed BOM. No source workbook is compared by this audit; semantic correctness of recipe quantities still requires the supplied source Excel.
- Live read-only scan at implementation: 1,953 active materials, 1,184 BOM rows, 404 parent SKUs, 1,549 without BOM, 544 warehouse finished/semi-finished candidates, 155 expected C-end direct-stock links, zero structural/dangling relation findings, 30 suffix-similar candidate SKUs. Counts are point-in-time and may change.
- Regression: `node --test tests/full_bom_audit.cjs tests/sfg_order_form.cjs tests/order_pick_purpose.cjs tests/assembly_complete.cjs`; static: `python scripts/verify_erp_static.py`.

## Assembly Order Form / Picking Shortage Clarity 2026-09-24

- Follow-up UI clarification: blocked picking now opens with a prominent `無法領料：部分 BOM 子件庫存不足` alert above the preflight metrics. It lists every blocking SKU with required, available and missing quantities, distinguishes missing BOM child records, and says the preview has not changed stock. Non-assembly customer orders and Shopee transfer shortages receive context-specific headings. The confirm button remains disabled.
- Read-only live BOM/inventory check for SFG-2609-3581 (`Z-SKC-A-03AS-1ABFH` x1): its direct child `F-SKC-A-01AS-2` requires 1, stock 0, shortage 1. This is a real stock block; `Y-SBG-06Q` is sufficient and appeared first only because of BOM row order. No inventory or order data was changed for this diagnosis.
- The assembly-order form now auto-selects a unique exact typed SKU, shows clickable partial-match suggestions, and has its own visible positive-integer quantity input. Creation writes that quantity to the Notion order's `訂購數量` instead of reading a hidden generic order field and defaulting to 1.
- The picking preview sorts blocking rows first and places the exact shortage (`needed`, `available`, `missing`) near the top. Shortage still blocks deduction; no bypass or stock adjustment was added.
- Focused regression: `node --test tests/sfg_order_form.cjs tests/order_pick_purpose.cjs tests/assembly_complete.cjs`; static: `python scripts/verify_erp_static.py`. A real 100-unit order or stock deduction was not created as a test.

## Shopee / C-end Workbook Refresh 2026-09-24

- Source files: `LEMATEC_BOM_訂單用(1).xlsx` and `LEMATEC_BOM_C端用(1).xlsx`, both sheet `蝦皮用`. Local preflight, snapshots, journal, and readback are under `output/shopee-0924/`; script is `output/shopee_0924_update.py`.
- Preflight found 179 one-to-one transfer targets and 214 C-end direct-recipe parents. Eight changed C-end parents (16 direct relations) were replaced in Supabase and mirrored to Notion. Two source `S-S-` children were reduced to one `S-` per the user's prior explicit decision; 11 non-S source children were mapped to their S counterpart per the C-end-only rule. Exact duplicate rows had identical content.
- The only new transfer target is stored as canonical `S-F-DTC-16-43CM` at stock 0. The existing warehouse source is `F-DTC-16-43cm` with its original spelling and stock. Worker normalization uppercases newly created S SKUs, so frontend preview and Worker transfer source resolution now compare case-insensitively, reject ambiguous matches, and use the actual warehouse material ID/SKU. No balance transfer occurred during data update.
- Final scoped Supabase and Notion BOM readback passed; no observed existing stock changes. Transfer runtime still requires a real staff order and is not claimed as a production stock transaction test.

## Notion UUIDv8 Stock Source Identity Fix 2026-09-23

- Production handoff failed with Missing order identity because the shared Worker UUID validator accepted only v1-v5 and silently replaced Notion UUIDv8 source IDs with null in the inventory RPC payload. Accept v1-v8 while retaining UUID structure/variant checks.
- Added a regression invoking BOTH actual transfer and batch handlers with ORD-2609-S01-608's UUIDv8. Only external Notion/Supabase calls are stubbed; the test asserts the actual RPC source ID, fixed key and server-read order number. Earlier tests replaced the batch handler and missed this boundary.
- Database trigger rejected the failed transaction; stock and pending cancellation roll back together. Verify Worker release and retained pending-pick state without committing a customer transfer.

## Pending Shopee Pick Continuation 2026-09-23

- User authorized repair/deployment so sales can finish the existing order without recreating it. Original order ID and transfer key remain unchanged. Transfer confirmation explains that unused legacy picking is cancelled only after transaction verification.
- Migration 018 installs inventory transaction guards. Under an order lock, all linked picks/items and prior formal transactions are checked; only pending picks with explicit zero picked quantities, no picked timestamp and no transaction reference are cancelled. Cancellation, durable Notion mirror jobs and both inventory legs share the existing batch transaction. Shortages or any failure roll everything back.
- Archived/cancelled pick references remain included in ledger checks. Prior consumption, incomplete details, returns/reversals or uncertain quantities block; no automatic refund or historical stock adjustment. Concurrent old order-pick batches cannot double-consume after transfer, and handed-off picks cannot reopen.
- CI runs disposable PostgreSQL handoff, duplicate retry, shortage rollback, unknown quantity, prior ledger and old/new concurrency tests before applying triggers. No production stock test or automatic legacy-pick cleanup occurs during deployment.
- Keep migration guards if rolling back Worker/UI; removing them would reopen the stale-client duplicate-consumption path.

## Sales Shopee Transfer Access 2026-09-23

- User explicitly authorized sales to execute one-to-one Shopee stock transfers. The pending Shopee order button and execute guard now use a dedicated transfer-role helper; Worker `/api/shopee/transfer` allows sales. Existing ordinary picking and legacy production-completion permissions remain unchanged.
- Existing pending legacy picks still block transfers until transaction reconciliation; no pick/order/stock data is repaired by this permission release. In particular ORD-2609-S01-608 has pending pick PK-260921-761 and is not cleared by this change.
- Validate role boundaries, both stock legs, shortages, retries and old-pick blocking. Deployment acceptance uses invalid-payload role probes only, without stock mutations. Rollback is limited to this role/helper/button change.

## Shopee Replenishment / C-end Direct Recipes 2026-09-22

- Orders of type 蝦皮 now transfer one exact non-S SKU to its S- counterpart in one atomic batch. No BOM expansion. New materials start at zero. `/api/shopee/transfer` re-reads the order, fixes the idempotency key to its page ID, rejects legacy picking and changed demand, and allows warehouse/purchase/admin roles. New transfers finish immediately after accepted inventory changes; old production orders remain separately guarded.
- C-end recipes use direct S- children only, including an S parent itself plus accessories. Never recurse into a child's recipe or deduct non-S stock. Production BOM self-reference remains prohibited. Migration 20260922_017 changes only the validator function; no stock DML.
- Latest source workbooks: LEMATEC_BOM_訂單用.xlsx and LEMATEC_BOM_C端用.xlsx, sheet 蝦皮用. Preflight: 179 transfer SKUs; 214 sales parents / 366 relations; 11 non-S component entries normalized to S- with user confirmation. Data apply/readback artifacts: output/shopee-0922. Double-S children S-S-Y-L-27 / S-S-Z-FLT require explicit clarification before their parent recipes are changed. Warehouse Z-SP-1 is missing; do not invent its stock.
- Code tests: full existing pytest suite plus tests/shopee_transfer.cjs, C-end direct/self-reference behavior, and disposable PostgreSQL validator checks in CI. No production stock test is authorized/needed. Preserve historical cancelled assembly orders and existing balances.
- Rollback must coordinate frontend and sales recipes: do not deploy the old recursive C-end resolver over self-containing recipes. Use saved BOM snapshots for any approved data rollback.

## Assembly Completion Flow 2026-09-22

- User scope: fix future assembly workflow, do not reconcile or adjust existing cancelled orders.
- Assembly state menu can no longer mark completion or bypass picking. Sending to QC requires completed Supabase picking; cancelling consumed/stocked assemblies is blocked until the relevant reversal workflow is resolved. A fresh picking read is required before assembly state changes.
- Both QC entry points use `/api/assembly/complete`. Worker re-reads Notion order/inspection, verifies database ownership, exact order link, full quantity with zero defects, active completed picking and picked quantities. Only QC/admin roles can complete assembly stock-in. Parent inventory is committed before frontend marks the order completed; missing material fails closed.
- One order-scoped idempotency key covers retries/concurrent entrances, independent of inspection ID. Both legacy completion keys are recognized; conflicting prior stock-ins require reconciliation. Old generic sfg stock-in requests are rejected so stale clients must refresh.
- Unknown stock-in outcomes preserve the inspection for same-record retry instead of archiving it. Notion inventory mirror failures queue repair. Existing cancelled-order data remains untouched.
- Behavioral tests: `node --test tests/assembly_complete.cjs tests/worker_auth_boundary.cjs tests/order_pick_purpose.cjs`. No production stock-write testing.

## Purchase Operational Access 2026-09-22

- User authorized broader purchase access to orders, warehouse and picking. Enabled order creation, shipment completion, stock single/batch adjustments, safety-stock batch editing, material editing and return confirmation in UI; Worker now permits purchase order creation and inventory single/batch adjustments. Existing BOM/picking/inbound permissions retained. QC release, material archive and administration remain unchanged.
- Read-only audit of SFG-2609-7035 and SFG-2609-9533 confirms both are type 半成品 and their picked items match current direct BOMs (2 and 13 items respectively). Both orders are cancelled but picking masters remain 已領料. Logs under their order/pick references show deductions and no stock-in or reversal; do not automatically restore inventory without reconciling actual material disposition.
- Assembly flow remains direct BOM deduction at picking, parent stock-in on inspection pass. Changing order status alone does not perform parent stock-in or reverse components. No business data was modified during this audit.

## Sales Picking Return Request 2026-09-21

- Fixed the sales UI calling warehouse-only `/api/picking/status` when requesting order material returns. It now calls `/api/picking/return-request`, allowed for sales, warehouse, purchase and administrators.
- Request-only endpoint accepts pick_id and notes; only completed picks may become 待回料確認. Repeated requests preserve existing notes; conditional status updates reject stale requests. No item quantities, stock balances, or picker attribution are changed.
- Frontend updates local state and the Notion mirror only after Supabase accepts the request. Generic picking status and warehouse confirmation permissions stay unchanged. No login changes.
- Regression coverage in `tests/worker_auth_boundary.cjs` includes sales authorization, forbidden status/quantity changes, retries, concurrent status changes, and frontend failure state preservation. No production order deletion or inventory adjustment is part of deployment verification.
- Rollback: revert this frontend/Worker change together; no schema or business-data migration is required.

## C-end Sales Kit Component Deduction 2026-09-21

- User clarified S- items hold stock allocated to C-end: replenishment deducts non-S warehouse stock and adds S stock. C-end sales kits now deduct their component S stocks, while standalone S items consume themselves. General customer-order picking and replenishment remain unchanged.
- resolveCorderShipPlan follows all-S sales edges recursively, aggregates shared leaves, and stops at S items whose edges are replenishment-only non-S. Cycles, missing children, invalid quantities and mixed S/non-S sales edges block. The supplied BOM includes mixed-edge kits; their C-end main-unit SKU awaits user clarification. Do not infer a replacement SKU or deduct non-S warehouse stock.
- Manual and import previews share the resolver, import sums component demand across rows and excludes existing rows. Fresh core data and changed-preview checks precede import. Bundle deduction uses the atomic batch path. Staged orders save planned refs before dispatch; uncertain transactions retain the staged record for reconciliation.
- Returns use saved per-order refs, proportional to returned sales quantity, never current BOM. Legacy direct refs return the original kit. Cancellation prefers the order's saved refs rather than logs shared by several lines under one number. Existing S-kit balances are not migrated or zeroed.
- Local behavior tests cover kit/standalone/nested sales, shared stock, malformed/mixed BOM, shortage, idempotent batch retry, legacy and proportional returns. Production acceptance must be read-only.

## Customer Stock Versus Production Picking 2026-09-17

- User authorized customer orders to deduct exactly the ordered SKU, including semi-finished goods and parts. Production assembly orders still consume direct BOM components and retain their completion stock-in workflow. This supersedes earlier blanket general-order BOM deduction rules.
- Both picking preview entry points and execution now use resolveOrderPickPlan. Explicit customer types override S-/SFG- prefixes for production classification and completion stock-in eligibility. Legacy untyped production markers remain supported.
- Insufficient stock stops deduction; no component fallback. Missing/invalid production BOM stops before creating a picking record. Existing atomic inventory keys and Worker picking fingerprint guards remain unchanged; pre-existing conflicting picking details need reconciliation, not an automatic rewrite.
- Validation: 15 behavioral cases exercise preview and actual simulated deduction, customer vs production, stock shortages, invalid BOM, completed retries and server conflicts. Production stock is not mutated by acceptance tests.

## C-order Edit Number Preservation 2026-09-17

- User authorized fixing and deploying only the C-order edit issue. Semi-finished sales picking remains outside this release.
- Editing now displays and saves the complete existing internal number (including CYB and legacy SHPTW numbers). It no longer strips prefixes or applies the new-order minimum sequence. Explicit number changes still run duplicate checks; unchanged numbers skip them to preserve existing multi-line orders.
- New-order SHPTW allocation and stock/status edit protections are unchanged. Eight Node behavioral cases cover preservation, intentional renumbering, duplicate/empty rejection, stock-sensitive fields, and unchanged new-order formatting; pytest invokes them in CI.
- Production verification must read the deployed edit code and Worker SHA; do not modify real customer orders to test this fix.

## Sales Shopee Existing BOM Fix 2026-09-10

- User reported sales blocked on S-Z-DTCG-15K despite existing material and Supabase BOM (Z-DTCG-15K x 1). Order creation unconditionally upserted BOM, which sales correctly cannot edit.
- ensureShopeeBomRows now fetches fresh Supabase rows, validates and installs the selected parent's existing BOM in local state, and returns without any BOM writes. Missing BOM for sales stops with an actionable message. Invalid/unavailable reads stop rather than use stale defaults. Existing BOM is preserved for all roles; authorized creation remains for missing BOM only.
- Error wording now identifies failed orders rather than claiming materials were not created. No Worker role permissions changed and no production orders/stock were created for testing.

## Inspection Quantity And Freshness Guards 2026-09-07

- User approved quantity validation and stale-QC synchronization fixes only. Missing-material completion and the order/picking discrepancy remain outside this release.
- Inspection quantities require safe nonnegative integers, defective <= inspected, and positive net quantity for manual stock-in. Validation occurs before creating records.
- QC sync forces a fresh list, rereads each page and compares result, reference and last-edited time before writing, then verifies the saved result/reference. Changed records are skipped; readback failures stop without retry. Notion read-then-write is not atomic CAS; concurrent edits between read and write remain a limitation.
- Tests cover negative/fractional/invalid quantities, zero net stock-in, fresh failures, changed versions and conflicting readback without production mutations.

## QC Association And Full Deployment Gate 2026-09-07

- User approved findings 1 and 3 only; finding 2 (completed order with shortage picking) remains under user review.
- Explicit QC order IDs never fall back to equal order numbers. Legacy references require a fresh unique order query; lookup failure permits only exact ID matching. Tests simulate writes for unique, duplicate and failed queries without touching production records.
- Pages waits on the latest main-branch Worker workflow for its exact commit, rejects failed/cancelled runs and timeouts, then verifies the live Worker version and health before publishing.

## Read-Only Order Timeline 2026-09-07

- User screenshot exposed a real-order gap: inventory isUuid rejected Notion v8 page IDs. Fixed the picking filter, administrative zero-stock log presentation, and Taiwan timestamps. Added real BUSA16-2-1156 read-only deployment smoke coverage. Before reporting acceptance, inspect this order in the authenticated production browser; fixture tests alone missed the original defect.

- User accepted the order-timeline feature in the ongoing build/test/deploy workflow. Entry: Orders list -> `進度` under order number; viewer can read without gaining write controls.
- `openOrderTimeline` refreshes the order and reads only related picking, QC and stock logs. Late responses cannot overwrite another modal. Partial failures remain visible; no automatic repair or mutation is called.
- Data matching: picking by order page ID; QC `page-id|order-number` requires exact page ID; legacy number-only QC/logs require a uniquely identified order number. Dates describe source records, not inferred production transitions. Stock events use exact order references, not unverified product-code matches.
- Tests: 245 passed + 47 subtests; `node --test tests/order_timeline.cjs` covers 8 behaviors. Mock-data browser previews inspected at 390px and 1280px; screenshots are local under `output/timeline-qa/` and are not deployment inputs.

## Atomic Conflict Adjustment And Deployment Gate 2026-09-07

- User approved the next repair-and-deploy round: cross-device quantity protection, SKU-only difference detection, and fewer version-propagation false deployment failures.
- Additive migration `20260907_016_inventory_conflict_cas.sql` defines a service-role-only wrapper around the existing quantity RPC. It locks the balance and checks expected quantity plus timestamp; original idempotent retries return their accepted transaction before checking the changed version.
- `notion_conflict_resolution` requests without a valid expected version are rejected. HTTP 409 is a definitive no-stock-change rejection; the browser clears only that rejected attempt and rescans. Unknown failures preserve their original operation ID.
- Worker CI uses isolated PostgreSQL for real concurrent requests, applies the function-only migration with rollback dry-run before deployment, and keeps production verification read-only. Pages alignment now precedes publication. Local suite: 244 passed + 47 subtests.
- Scope: quantity correction is atomic. Notion mirror and material metadata updates remain separate and are verified by readback, not falsely described as a cross-store transaction.

## Conflict Resolution Safety Release 2026-09-07

- User requested fixes for stale Supabase mirror snapshots and collisions between separate same-day corrections.
- `readInventoryConflictNow` bypasses read caches and checks exact SKU/page relationships. The resolver rejects stale scans and changes during confirmation. Success requires both direct readback and the complete scan to pass.
- Operation UUIDs persist per SKU under `lematec_inventory_conflict_operation_v1:` before any write. Retry keeps the ID and original delta; completed quantity writes are verification-only. Do not erase an unresolved record to force a new stock transaction.
- Tests: `node --test tests/inventory_conflict_resolution.cjs` covers stale reads, confirmation changes, false success, unique operations, retry/reload identity, lost responses, storage failures, and duplicate clicks. Python suite: 243 passed + 47 subtests.
- Scope is frontend optimistic checking, not a database CAS migration. Web Locks coordinate same-origin tabs only; another device may change data after the final check. No production stock mutations are used as deployment tests.
- User explicitly requested deployment to test the corrections. Continue this repair-and-deploy workflow without asking again for the same authorized release. Check Worker/Pages Actions and published frontend readback before reporting success.

## Company Authorization Boundary Release 2026-09-07

- User requirement: keep existing employee token + selected role login and the extra Vic/manager password step unchanged.
- `erpClientAuthorized` now performs the same fixed materials-database read used by frontend login. Valid tokens from unrelated Notion workspaces cannot authorize Supabase-backed ERP operations merely by passing `users/me`.
- Caller-supplied `system` is accepted only for the configured Worker integration token. Existing no-role automation using that token is preserved.
- No frontend, password, session, or database changes were made. Shared-token holders can still use the legacy automation path; this patch does not claim to provide server-verified administrator PIN sessions.
- Offline behavioral tests: `node --test tests/worker_auth_boundary.cjs` (11 passed), including all allowed role/route combinations, unrelated tokens, malformed responses, automation compatibility, and viewer denial. The Python suite invokes these tests through `tests/test_worker_auth_boundary.py`.
- User explicitly authorized deployment. Worker workflow runs offline authorization tests and `scripts/verify_worker_auth_readonly.py --stage preflight` before release, then `--stage deployed` after release using the existing GitHub token secret. All live authorization probes are GET-only; no inventory or Notion rows are written.
- Local suite: 242 tests and 47 subtests passed. Verify successful Worker/Pages Actions for the release SHA plus `/api/version` before reporting deployment completion.

## Reliability Controls Upgrade 2026-09-07

- Worker mutating ERP routes enforce the current operational role matrix through bearer-token validation and `X-ERP-Role`; generic Notion writes and file uploads block the viewer role. This is role-mistake prevention under the current shared integration token, not individual-user authentication.
- Health v2 can rebuild missing cross-device stock operation details from formal Supabase inventory transactions through `/api/stock-log/reconcile`. Rebuild never adjusts inventory.
- Manual full Health check compares current Supabase inventory data with Notion mirrors, excludes local and server-side pending mirror jobs, and requires an explicit direction before reconciling. SKU or missing-link conflicts are not auto-fixed.

## Stock Log Audit Upgrade 2026-09-07

- Stock-log audit now separates current operational records from `notion_backfill` historical evidence.
- Incomplete legacy before/after balances remain searchable under `歷史資料參考`; they no longer appear as current errors and never trigger automatic inventory changes.
- Read-only production evidence at implementation time: 7,253 total rows, 1,475 current rows, 5,778 historical rows, 0 current quantity-math issues, and 270 historical unverifiable references.
- Focused audit tests and the full 226-test suite passed before deployment work.
- GitHub workflows owned by this repository now use Node 24 compatible `actions/checkout@v5`; the picking migration artifact step uses `actions/upload-artifact@v6`.

## Context Guard 2026-08-03

- Recommendation: start a new Codex chat before the next ERP code/data change.
- Reason: this thread has accumulated production-critical changes across Supabase, Notion mirrors, inventory, BOM, picking, inbound, C-end orders, Notes, Worker routes, Pages deployment, and local skills. Continuing major changes here increases the risk of acting from stale chat assumptions.
- Next chat first action: read `ERP_CURRENT_STATE.md`, then this file, `ERP_SYSTEM_CONTRACT.md`, `WORKER_API_CONTRACT.md`, `ERP_DATA_FLOW.md`, then the module runbook for the touched workflow before editing.
- Current source folder: `C:\Users\vicxd\Documents\Codex\2026-05-21\new-chat\lematec-erp`.
- Production URL: `https://lematec-erp.pages.dev/`.
- Worker source file: `cloudflare-worker-green-wave-c22f-FULL-UPDATED.js`.
- Current risk posture: do not deploy or mutate production data until `git status --short` is reviewed and the exact changed workflow is verified against tests and no-side-effect production checks.
- Important live rule: inventory, BOM, picking, inbound, stock logs, and Notes structured data are intended to be Supabase-primary through the Worker, with Notion as staff-readable mirror/fallback according to `ERP_DATA_FLOW.md`. Direct Notion edits are not automatically trusted as two-way truth unless a verified Notion-to-Supabase sync path exists for that module.
- C-order numbering reminder: SHPTW sequence migration and Worker route are verified live as of 2026-08-04. Use `GET /api/corder/number-state` for no-side-effect checks; do not casually call allocation routes because they advance sequence state. Manual next-number correction must use the shared Worker/Supabase path and move forward only, not per-device localStorage.
- Handoff hygiene: there are many local temp/report files and backups in the worktree. Do not delete or revert anything without first separating generated artifacts from active source changes.

## Current Contract Docs 2026-08-03

- `ERP_CURRENT_STATE.md` is the single current-state entry point. Prefer it over older timeline notes when a status conflicts.
- `ERP_SYSTEM_CONTRACT.md` is the current operating contract: source of truth, module ownership, fallback rules, transaction rules, known blockers, validation gates, and optimization queue.
- `WORKER_API_CONTRACT.md` classifies Worker routes by side effect and production safety. Check it before calling production endpoints.
- These contract files do not replace `CODEX_HANDOFF.md`; they keep the current state compact while this file remains the timeline.

## Worker Deployment Integrity 2026-08-19

- Incident: production Worker briefly returned `Unexpected end of JSON input` on public ERP Health, inventory versions, and C-order number-state checks while Pages still loaded.
- Evidence: the live Worker response headers matched an older Worker CORS shape, so the production Worker deployment had drifted from the expected current source.
- Immediate repair: reran `Deploy ERP Worker`; production public checks returned HTTP 200 again.
- Prevention added: `GET /api/version` returns the Worker source marker and deployed Git SHA. `Deploy ERP Worker` now runs on every `main` push and stamps `ERP_DEPLOY_SHA` into Worker vars. `Deploy ERP to Cloudflare Pages` waits until Worker `/api/version` matches the same GitHub SHA and the core no-side-effect Worker routes return valid JSON before reporting success.

## Reliability Center v1 2026-08-03

- Health Check now shows `補同步中心 v1`.
- The panel combines local mirror queues, Notes Supabase shadow retries, stock-log pending retries, and server-side `erp_mirror_jobs` when the summary includes job rows.
- Actions are split into `全部補同步`, `鏡像補同步`, `記事補同步`, and `異動記錄補同步`.
- The all-retry action only calls existing retry/flush helpers. It does not call high-risk transaction routes such as C-order number reservation, inventory adjustment, or inbound action routes.
- Regression coverage was refreshed in `tests/test_reliability_center.py`.
- Validation passed:
  `python -m pytest tests/test_reliability_center.py`,
  `python -m unittest tests.test_verify_erp_static tests.test_notes_shadow_contract tests.test_notes_attachment_contract`,
  `python .\scripts\verify_erp_static.py`,
  `node --check cloudflare-worker-green-wave-c22f-FULL-UPDATED.js`, and
  `git diff --check -- index.html tests/test_reliability_center.py`.
- No deployment was performed.

## C-order Sequence Deploy Gate 2026-08-03

- `index.html` now blocks new C-end order creation and Shopee Excel import when the shared SHPTW sequence state is unavailable.
- The C-order screen shows `C端共用單號尚未連線` with a `重新檢查` action until `/api/corder/number-state` succeeds.
- `submitCorder()` checks `ensureCorderSequenceReady()` before closing the modal or reserving a number for a new order.
- `importShopeeExcel()` checks `ensureCorderSequenceReady()` before batch reservation.
- `reserveCorderNumbers()` also guards itself before calling the sequence-mutating `/api/corder/number-reserve` route.
- Deployment checklist: `CORDER_SEQUENCE_DEPLOY_CHECKLIST.md`.
- Manual GitHub Actions migration entry: `.github/workflows/supabase-corder-sequence.yml` with default dry-run and explicit `apply=true` for the real Supabase write.
- Regression coverage was refreshed in `tests/test_corder_number_sequence.py`.
- Supabase migration was applied from this machine on 2026-08-04 using the existing Supabase pooler connection. Verification returned `SHPTW` with `next_number=16352`.
- GitHub repo secret `SUPABASE_DB_URL` was added on 2026-08-04 so the migration workflow can be reused later.
- Live gate completed: commit `4d9e9c9` deployed through Worker/Pages Actions; production `/api/corder/number-state` returns HTTP 200 with `SHPTW` and `next_number=16352`.
- Follow-up 2026-08-04: the C-order UI now preserves a special-case "set shared next number" action for Vic/manager/sales. It calls `/api/corder/number-set`, only moves the shared next number forward, and localStorage remains a cache of Worker state rather than the source of truth.

## ERP Health v2 / Optimization Queue 2026-08-04

- Current-state entry point: `ERP_CURRENT_STATE.md`.
- ERP Health v2 separates public read-only checks, authorized ERP checks, and manual follow-up items.
- Public health endpoint deployed through Worker route `GET /api/health/public`; production returned HTTP 200, `erp-health-v2`, and C-order `SHPTW next_number=16352` on 2026-08-04.
- Preflight/C-order/BOM/mobile v1 is the active local batch after Health v2. It adds shared `PRE_FLIGHT_CENTER_V1`, C-order Excel preview before sequence reservation, BOM import preview before Supabase write, a simplified BOM template, picking deduction preview, inbound approval preview, and a Health mobile audit panel for orders, Notes, C-order, and inventory adjustment.
- C-order import UX v2 follow-up: the import preview now marks all duplicate Excel rows, separates existing-order rows from rows that will be skipped, blocks missing buyer accounts and non-positive quantities, summarizes per-SKU stock impact, and provides first-error row targeting. Confirmation remains the first `/api/corder/number-reserve` call.
- Optimization batch 2-5 follow-up: BOM maintenance v2 adds BOM diff summary, missing-parent/child counts, and explicit Supabase-first/Notion-mirror actions; Preflight Center now supports action strips for confirmation boundaries; Mobile high-frequency v2 turns the four-page audit into quick-entry cards; ERP Health repair center separates safe auto-repair queues, one-click repair candidates, and manual follow-up items. This batch does not add Worker dry-run endpoints or mutate production data during verification.
- Optimization order:
  1. Health v2 and current-state cleanup.
  2. Preflight Center for high-risk imports, deductions, approvals, and BOM writes.
  3. C-order import preview and row-level diagnostics.
  4. BOM simplified Excel maintenance and direct-component guard.
  5. Mobile audit for orders, Notes, C-order, and inventory adjustment.

## Live Verification Snapshot 2026-08-03

Status note 2026-08-04: the bullets in this section are historical and superseded by `ERP_CURRENT_STATE.md`. The C-order sequence migration, Worker route, Pages frontend, and Health v2 endpoint are now deployed and verified.

- Local C-order sequence work is present but not verified as deployed.
- Current dirty C-order files to preserve together: `index.html`, `sw.js`, `cloudflare-worker-green-wave-c22f-FULL-UPDATED.js`, `supabase/migrations/20260731_015_corder_number_sequence.sql`, and `tests/test_corder_number_sequence.py`.
- Local validation passed on 2026-08-03:
  `python -m unittest tests.test_corder_number_sequence tests.test_corder_primary_contract tests.test_corder_excel_import_contract`,
  `python .\scripts\verify_erp_static.py`, and
  `node --check cloudflare-worker-green-wave-c22f-FULL-UPDATED.js`.
- Production Pages check on 2026-08-03 showed `https://lematec-erp.pages.dev/?codex_check=20260803` returned HTTP 200 but did not contain `/api/corder/number-state`; the new frontend is not live there yet.
- Production Worker check on 2026-08-03 showed `https://green-wave-c22f.vic-e93.workers.dev/api/corder/number-state?codex_check=20260803` returned HTTP 500 with `{"error":"Unexpected end of JSON input"}`; this looks like the deployed Worker does not yet contain the new C-order route and is falling through to an older JSON body path.
- This Codex environment has no visible `SUPABASE_DB_URL`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF`, `CLOUDFLARE_API_TOKEN`, or local `supabase`/`wrangler` command. Do not claim the migration or deployment is complete from this environment alone.
- Safe next action: apply `supabase/migrations/20260731_015_corder_number_sequence.sql` in Supabase first, deploy the Worker route, verify `/api/corder/number-state` returns the expected state, then deploy Pages/service worker `lematec-erp-v34`. Do not run `/api/corder/number-reserve` against production casually because it advances the shared sequence.

## C-order Primary Database 2026-07-31

- The Notion `C端訂單` database is the only operational destination for new
  C-end/Shopee order imports and manual C-order creation.
- `115年蝦皮訂單` is a legacy archive. The ERP no longer creates rows there,
  updates shipping-label data there, or shows its shortcut in the C-order UI.
- Eight rows that were written only to the legacy database on 2026-07-31 were
  restored to `C端訂單` with status `需確認`. Inventory was not deducted again.
- Cross-device SHPTW number reservation is implemented through the Worker and
  Supabase migration `20260731_015_corder_number_sequence.sql`. The UI no longer
  stores a manually managed starting number. It displays the centrally reserved
  next number; manual and Excel creation reserve numbers atomically, and the
  database allocator calibrates forward against existing Supabase `c_orders`.
  Apply and verify the migration before deploying the new Pages frontend.
- Service worker cache version for this release: `lematec-erp-v34`.

## Notes Reliability And C-order Status 2026-07-30

- C-end recent-order queries now use the actual Notion status values
  `出貨中`, `已完成`, and `已取消`; the invalid legacy query value `取消`
  was removed without changing the regular B2B order status contract.
- Notes write-through failures are persisted in a deduplicated browser retry
  queue. Upserts and deletes retry when connectivity returns, when the app
  returns to the foreground, and after a bounded exponential delay.
- A later successful Notes sync clears matching stale retry work so an older
  payload cannot overwrite a newer Note.
- Health Check now includes Notes read source, Supabase row count, last read
  and sync times, Notion fallback count, pending retries, and retries that
  have failed five or more times.
- Notes itself displays either `同步正常` or the current pending retry count.
- Service worker cache version for this release: `lematec-erp-v31`.
- Validation:
  `python -m unittest tests.test_corder_status_contract
  tests.test_notes_shadow_contract tests.test_verify_erp_static`,
  `python scripts/verify_erp_static.py`, and
  `node --check cloudflare-worker-green-wave-c22f-FULL-UPDATED.js`.

## Notes Attachments 2026-07-30

- Formal Notes attachments remain Notion-first even though Notes list and
  calendar reads are now Supabase-primary.
- The Notes form accepts up to 5 arbitrary files per save. Images, video,
  audio, PDF, Office/Excel, archives, and other formats share the same picker.
- Files up to 20MB are uploaded through the Worker to Notion and appended to
  the Note page. Image/video/audio render inline; other files remain download
  links.
- A failed file no longer aborts the other selected files or the Note itself.
  The UI reports uploaded and failed files separately.
- Files over 20MB do not block Note creation. After the Note is saved, the ERP
  offers the original Notion page for manual upload.
- Worker retries Notion 429 and temporary 5xx responses with bounded backoff.
- Service worker cache version for this release: `lematec-erp-v30`.
- Validation:
  `python -m unittest tests.test_notes_attachment_contract
  tests.test_notes_shadow_contract tests.test_verify_erp_static`.

## Notes Completion Status 2026-07-30

- Supabase Notes shadow contains 15 Notes and 46 reply lines.
- Verified date range: 2026-07-01 through 2026-07-29.
- Verified links: customer 4, order 1, material 0.
- Notes list, calendar, reminders, filters, and dashboard counts read Supabase
  first, with an automatic and visible Notion fallback.
- Notes mutations, detail blocks, and attachments remain Notion-first; every
  successful mutation immediately writes through to Supabase.
- Worker accepts both frontend camelCase and database snake_case payload fields.
- Mobile Notes modal no longer scans the inventory list when opened.
- Mobile modal uses native vertical scrolling and keeps the backdrop fixed.
- Service worker cache version for this release: `lematec-erp-v30`.
- Validation:
  `python -m unittest tests.test_notes_shadow_contract tests.test_verify_erp_static`
  and `python scripts/verify_erp_static.py`.
- Runbook: `supabase/NOTES_SHADOW_RUNBOOK.md`.

## Notes Supabase-primary cutover 2026-07-30

- Migration applied: `supabase/migrations/20260730_013_notes_primary_usage.sql`.
- Structured Note mutations now commit through Worker
  `POST /api/notes/write` before any Notion work.
- Notion is a background mirror with local and Supabase reliability queues.
- Normalized tables: `erp_note_replies` and `erp_note_assignments`.
- Mirror state fields on `erp_notes_shadow`: `actual_notion_page_id`,
  `notion_sync_status`, `notion_sync_error`, and `notion_synced_at`.
- Health Check includes Supabase database and Storage usage. Egress remains
  Dashboard-only unless a measured value is supplied to the Worker.
- PWA cache version for this release: `lematec-erp-v32`.
- Required regression command:
  `python -m unittest tests.test_notes_shadow_contract tests.test_notes_attachment_contract tests.test_reliability_center`.

## Notes Migration Status 2026-07-30

- Stage 6 is implemented: Notes list reads are Supabase-primary.
- Notion is the automatic fallback and remains the formal mutation/detail/file
  source in this stage.
- Supabase table: `erp_notes_shadow`.
- Worker routes: `/api/notes/shadow/sync`, `/api/notes/shadow/list`,
  `/api/notes/shadow/summary`, `/api/notes/shadow/delete`.
- Existing Notes backfill is automatic and idempotent when Vic opens Notes.
- Background and user-triggered syncs are serialized so mutations are not
  skipped during a concurrent backup.
- Contract test: `python -m unittest tests.test_notes_shadow_contract`.
- Runbook: `supabase/NOTES_SHADOW_RUNBOOK.md`.

最後更新：2026-07-29

這份文件是每次接手 LEMATEC ERP 任務時的第一份交接。先讀它，再讀實際程式與資料流文件，避免靠舊聊天記憶猜流程。

## 專案位置

- 本機專案：`C:\Users\vicxd\Documents\Codex\2026-05-21\new-chat\lematec-erp`
- 主前端：`C:\Users\vicxd\Documents\Codex\2026-05-21\new-chat\lematec-erp\index.html`
- 線上網址：https://lematec-erp.pages.dev/
- GitHub：https://github.com/vicxd0728/lematec-erp
- Cloudflare Pages 專案：`lematec-erp`
- Notion API proxy Worker：`https://green-wave-c22f.vic-e93.workers.dev`
- Worker 完整檔案：`cloudflare-worker-green-wave-c22f-FULL-UPDATED.js`

## 接手順序

1. `git status --short`，確認工作區是否有未提交變更。
2. 讀 `CODEX_HANDOFF.md`。
3. 讀 `ERP_DATA_FLOW.md`。
4. 若任務與 Supabase、庫存、BOM 有關，讀 `SUPABASE_INVENTORY_MIGRATION_PLAN.md`。
5. 若任務與異動紀錄有關，讀 `supabase\STOCK_LOG_RUNBOOK.md`。
6. 若任務與領料、補料、訂單扣料或領料搬遷有關，讀 `supabase\PICKING_RUNBOOK.md`。
7. 若任務與入料、品檢通過、退回、重新提交或入料搬遷有關，讀 `supabase\INBOUND_RUNBOOK.md`。
8. 再讀 `index.html` 的相關函式，依實際程式為準。

不要回復或修改無關的 dirty files。不要印出 token、DB URL、Cloudflare token、Notion token。

## 目前資料主從

詳細規則在 `ERP_DATA_FLOW.md`。簡版如下：

- Notion 仍是多數非庫存模組的正式資料源與人員查閱後台。
- 庫存主檔、庫存餘額與相關交易以 Supabase 為主，前端透過 Worker 讀寫，不要求每台裝置設定 anon key。
- 料號建立、修改、刪除、重複清理與合併皆為 Supabase 優先；Supabase 成功後才鏡像 Notion。
- 刪除與合併使用 Supabase 原子 RPC；非零庫存或未核准的 BOM 關聯一律拒絕，不允許部分成功。
- Notion 鏡像失敗會排入前端重試佇列；Supabase 失敗則整個主操作失敗。
- 直接在 Notion 修改庫存目前仍不保證自動回寫 Supabase，日常操作以 ERP 前端為準。
- 異動紀錄正在轉向 Supabase 主讀寫，Notion 需同步保留鏡像，供人員查閱。
- 影片庫優先讀 Supabase，失敗時退回備援清單。
- BOM 正式讀取已改為 Worker / Supabase 優先；前端會逐筆驗證母件、子件、用量與重複關聯，失敗時才使用 Notion BOM 鏡像。
- Supabase 與 Notion BOM 都無法安全載入時，領料與扣料必須保持阻擋，不得用空 BOM 繼續。
- ERP 內的 BOM 匯入與自動建立必須先透過 Worker `POST /api/inventory/bom/upsert` 寫入 Supabase 並核對筆數；Supabase 失敗時不得先改 Notion。
- Supabase 接受 BOM 後才更新 Notion 查閱鏡像；Notion 鏡像失敗會排入 `lematec_pending_bom_notion_mirror_v1` 重試佇列。
- 舊的 `lematec_pending_bom_snapshot_v1` 不得再回放到 Supabase，登入時只清除，避免舊 Notion 快照覆蓋正式 BOM。
- 不得宣稱直接在 Notion 手動改 BOM 會自動回寫 Supabase；目前正式 BOM 維護入口是 ERP 前端。
- 領料歷史資料已在 2026-07-29 搬入 Supabase 並逐筆驗證：126 張有效主單、279 筆明細。
- 領料正式流程已切成 Supabase 主讀寫：訂單領料與臨時補料先建立或續接同一張 Supabase 主單，再建立 Notion 查閱鏡像。
- 訂單本身仍在 Notion；領料主單用訂單 Notion page ID 存入 `source_order_notion_page_id`，作為跨資料庫穩定關聯與防重鍵。
- 扣庫存沿用 Supabase 原子批次與 idempotency key。重複點擊、斷線重試或鏡像補同步不得重複扣料；Supabase 領料服務失敗時，Notion 備援只允許查閱，不允許完成扣料。
- Notion 領料鏡像若暫時失敗，Supabase 主單保留，後續載入領料頁會自動補同步；鏡像完成前不開始新的扣庫存交易。
- 領料搬遷保留 7 筆無法安全對應正式料號的舊明細作為歷史紀錄；不得拿它們作為新領料扣庫存依據。另有 1 張完全空白且無明細的 Notion 歷史頁已明確排除。
- 領料搬遷工具為 `scripts/supabase_picking_migrate_via_worker.py`，可重跑且以 Notion page ID 去重；最近通過報表位於 `supabase/picking_migration_exports/20260729-092231/picking_migration_report.json`。
- 入料歷史資料已在 2026-07-29 搬入 Supabase 並逐筆驗證：1,048 張主單與 1,048 筆明細，缺少 Notion 主單 ID 為 0。
- 入料正式流程已切成 Supabase 主讀寫；建立、退回、重新提交與品檢通過均先寫 Supabase，再更新 Notion 查閱鏡像。
- 品檢通過以 `inbound_qc_pass:<Supabase 入料主單 ID>` 防重，庫存增加使用 Supabase 原子交易；重複點擊、斷線重試或鏡像補同步不得重複入庫。
- 入料的 Notion 備援只允許查閱，不允許退回、重新提交或品檢入庫。
- 44 組歷史重複入料單號依 Notion page ID 分別保留；24 筆無法安全對應料號的舊明細保留為歷史資料，不猜測、不拿來執行新入庫。
- 入料搬遷工具為 `scripts/supabase_inbound_migrate_via_worker.py`；最近通過報表位於 `supabase/inbound_migration_exports/20260729-103648/inbound_migration_report.json`。

## Supabase Key 行為

前端使用的是 Supabase anon public key，存在瀏覽器 `localStorage` 的 `lematec_supabase_anon_key`。

- 沒有 key：一般庫存瀏覽與修改仍透過 Worker 使用 Supabase，不受影響。
- 有 key：只增加健康檢查中的 Supabase REST 深度比對能力。
- 異動紀錄有 key 時會先讀 Supabase，失敗再退回 Notion。
- 前端不可使用 PostgreSQL DB URL 或 postgres 密碼。
- 前端庫存讀寫不靠 anon key；它會呼叫 Worker 庫存 API，由 Worker 內部的 `SUPABASE_SERVICE_ROLE_KEY` 存取 Supabase。

## 核心流程規則

### BOM / 庫存

- 成品訂單扣成品直接掛的半成品與零件。
- 成品直接掛半成品時，只扣該半成品本身，不再展開半成品底下零件。
- 半成品組立單扣零件，完成後增加半成品庫存。
- 外購成品若沒有 BOM，就只扣該成品本身。
- 零件料號原則上統一 `Y-` 開頭；若改名，必須同步 BOM、入料、訂單、領料等引用。

### C 端 / 蝦皮

- C 端使用 `S-` 料號作為獨立庫存層。
- C 端匯入 Excel 時，SHPTW 內部單號依設定起始值自動遞增。
- 物流/運送單上傳後，依蝦皮訂單號回填客戶名稱與寄件編號；客戶名稱可含 `*`。
- 物流來源優先看檔名；檔名不足時再解析內容。

### 權限

- Vic 與廠長可介入所有流程。
- 倉管與採購兼生管，需能處理生產中到待檢驗，以及蝦皮 S- 訂單完成入庫。
- 業務可查庫存並可修改庫存數量。
- 每個角色都需可看請假與異常紀錄。
- 檢視角色只看不改。

### 記事

- 記事需支援指定角色、回覆、已讀/待處理、完成、重要程度、提醒/到期。
- 被指定角色打開記事後可判定已讀；新回覆應重新提醒相關角色。
- 客戶關聯可用客戶編號連回客戶總檔；若同步到客戶頁，單一記事應在同一頁往下追加紀錄，不要每次新增分散頁。

## 驗證

常用檢查：

```powershell
git status --short
python .\scripts\verify_erp_static.py
```

前端改動後，至少檢查：

- 桌面版和手機版主要分頁不破版。
- 角色切換後可見頁面與操作權限正確。
- Notion / Supabase fallback 不因缺 key 失效。
- GitHub Actions build/deploy 結果。

## 部署

一般流程：

```powershell
git add -- <changed-files>
git commit -m "<message>"
git push origin main
```

GitHub Actions 成功後 Cloudflare Pages 會更新 `https://lematec-erp.pages.dev/`。

若 build 成功但 deploy 失敗，優先查：

- GitHub Secret `CLOUDFLARE_API_TOKEN`
- Cloudflare Pages project 名稱是否仍為 `lematec-erp`
- `.github/workflows/cloudflare-pages.yml`
- token 是否具備 Pages Read / Pages Write

## 相關文件

- `ERP_DATA_FLOW.md`
- `SUPABASE_INVENTORY_MIGRATION_PLAN.md`
- `supabase\STOCK_LOG_RUNBOOK.md`
- `supabase\PICKING_RUNBOOK.md`
- `supabase\INBOUND_RUNBOOK.md`
- `ERP_OPEN_SOURCE_REFERENCES.md`
- `ERP_REGRESSION_CHECKLIST.md`

## 2026-09-07 Reliability GRILL Follow-up

- Health v2 now separates stock retry work into `庫存操作明細` and `庫存異動 Notion 鏡像`.
- A pending operation detail does not mean stock was not changed: the accepted quantity transaction remains evidenced in Supabase `inventory_transactions`.
- The `可自動修復` summary action now calls the complete non-transactional retry path, so Notes and stock-log queues are included instead of retrying mirror queues only.
- Retry actions must remain non-transactional. Do not add `/api/inventory/adjust`, `/api/inbound/action`, C-order number reservation, or any stock mutation to the reliability retry functions.

## 2026-10-03 Progress center GRILL

- 訂單進度的 KPI、階段圖、交期圖與待辦清單使用同一批搜尋後的國內／國外進行中訂單；仍排除組立、蝦皮補庫與 C 端訂單。
- 階段圖明列未知狀態；交期分桶互斥，分別為逾期、今天、未來 7 天、8 天後、未填與格式異常。圖表可點選篩選清單，不修改訂單或庫存。
- 搜尋及篩選放在圖表之前，方便手機使用；唯讀角色的供應鏈工作按鈕只顯示查看詳情。
- 驗收入口：`node --test tests/progress_center.cjs tests/supply_chain_v1.cjs`、`node scripts/render_progress_center_preview.cjs`、`node scripts/capture_progress_center_preview.cjs`。預覽為合成資料，不可當作正式訂單數據。

Shopee BOM/source update (2026-10-28): User confirmed S-Y-IS502-1 <- Y-IS502-01, S-Y-IS502-2 <- Y-IS502-02, S-Y-IS502-2A <- Y-IS502-02A. Browser and Worker both enforce these exact one-to-one sources, with no fallback to bare nonzero-less warehouse codes. Preserve S material IDs and balances. Latest (3) workbooks reconcile to 180 transfer targets and unchanged 216 C-end parents / 361 direct relations; Supabase and Notion readback matched. No business data or inventory transaction was written for this update.


## 2026-11-03 Theme root-cause repair after V.402

- User screenshot proves prior component-list overrides missed the actual ops board. Root cause: fixed dark neutral surfaces and fixed neutral text remained in application CSS while light themes changed inherited foreground tokens. Generic component samples did not establish whole-page acceptance.
- Read formal Notion Enterprise UI guidance before repair: Typography/Color/Iconography `3e3ff6f424bb81adb5ddf2130e6fa92a`, Design Tokens `3e3ff6f424bb812e89fde61d9cccf687`, UI QA Contract `3e3ff6f424bb8143b093df9fe532f3bc`.
- Normalize 77 literal dark reading surfaces (76 CSS, 1 inline modal) and 21 fixed neutral text colors at source to semantic theme tokens; explicit video masks/modal scrims remain inverse. Ops hero/cards/chips have solid matching surfaces; remove active-card glow behind text. Existing 13 themes, static illustrations and background toggle retained.
- `scripts/audit_theme_surfaces.py` plus `tests/test_theme_surface_audit.py` check main application CSS and inline backgrounds, including unknown future class names, intentional media exceptions, ops source bindings and 13-palette source-token contrast. Added regression to Pages CI. This is source lint, not a full computed-style/accessibility audit.
- Read-only synthetic fixture now includes actual ops/order/inventory renderers. Node VM executes all three; not browser or responsive visual evidence. No production business writes.
- Browser unavailable: Work settings returned Local browser use is disabled. Do not bypass this restriction. Desktop/mobile visual acceptance remains NOT_RUN; user explicitly requests direct deployment. CSS URL v3 + SW79 invalidate stale assets; release requires exact published style/theme CSS/JS readback and matching Worker SHA.
