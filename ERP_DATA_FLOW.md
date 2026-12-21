# LEMATEC ERP Data Flow

Authenticated Vic and manager catalog requests read at most eight material IDs from the existing guide history, Drive index and current BOM. The supervisor summary includes photo counts, selected photos, tool photos, embedded step image counts, latest role/time, author/reviewer, draft gaps and the applicable published version. A complete draft is ready for review. Publication still requires explicit approval. The current draft and the floor release may be different versions. Per-batch adoption rules remain in force.

New uploads append the initiating role to wi_file_origin in the same Durable Object transaction as wi_files. Deduplication keeps the first attribution. Automatically archived PDFs tagged at upload are excluded from progress. Legacy files without attribution have an unknown actor. No stored file bytes are returned by the catalog. No migration or write to stock, orders, BOM or existing manuals is involved.

Work instructions are versioned by organization and product in Worker Durable Object storage (wi_history). Tool photos reference the current version's doc.files by hash in doc.toolPhotos with optional captions. The Worker resolves attachment metadata against the original product and accepts only JPG, PNG or WebP images. The existing Drive upload uses section 3 for new tool photos. Reusing an existing file preserves its classification. Uploading alone does not publish a guide. Order access rechecks the material, BOM, approved version and batch on every file request. Step images remain embedded in the guide.

After approval the editor renders the exact published snapshot as image-based A4 PDF. This is a derived copy, not the authority for batch instructions. The Worker verifies editor access, active version and BOM on upload, enforces section 7 and keys the existing Drive transfer by material ID and version within the organization. It checks the Drive receipt, not semantic equivalence of the PDF. The editor rereads wi_transfer and wi_files before displaying the archive. A closed browser, mismatched photo, missing folder or lost reply may leave approval successful with PDF pending. Retry from the active edition without creating a new version. Partially transmitted editions must resume using identical rendered bytes. No bulk generation or stock effects.

Domestic, overseas and assembly orders start in 待領料. For domestic and overseas S- sales the Worker advances directly to 待出貨 after checking the original order ID, parent, quantity, completed picking snapshot and exact unreversed warehouse receipts. This skips scheduling, production and QC. Picking uses the existing C-end direct components or the standalone item. Other orders advance to 待排程 after confirming the original order's completed picking and matching quantities. ERP orders, progress center, production workstation and the formal section of the manager and purchase workspaces use the same Worker material-readiness calculation. It joins Notion orders and Supabase materials, balances, BOM and picking evidence, compares each order's quantities without allocating stock, and reports unresolved evidence for review. Manager pilot work orders and handovers retain their existing trial data scope.

Warehouse BOM update and decimal picking (2026-11-24): Workbook sheet 1 replaces F-GAB-03D-B, Z-FLT-D-01D and Z-FLT-D; sheet 2 adds the previously absent F-GAB-03D-C1 BOM while retaining its existing stock/ID. The user also replaces F-FLT-D-06 with Y-FLT-D-04*2, Y-FLT-D-07*0.0085, Y-FLT-D-07-1*1 and Y-FLT-D-07-2*1. Y-SRG-13-B is explicitly renamed to Y-SRG-13B, retaining its material identity; no replacement material is created. Five parents / 34 relations were verified in Supabase and Notion with zero inventory-quantity writes. Production picking multiplies integer units at four decimal places before stock checks, fingerprinting and submission, avoiding 0.0085*100 producing 0.8500000000000001. Values beyond storage precision/safe arithmetic block. C-end's integer S-component rule remains unchanged.

C-end workbook rename (2026-11-24): The user requested matching existing materials and changing codes only, with IDs, quantities and relationships preserved. S-LEI-18-1 becomes S-LEI-18-01; its one-to-one warehouse source remains LEI-18-1 through an explicit frontend/Worker mapping. Do not create a warehouse LEI-18-01, rebuild BOM edges, merge colliding SKUs or remove S- prefixes as part of this rename. Contradictory names in the same workbook remain an exception, not an instruction to mutate a shared material twice.

S- customer sales override (2026-11-24, explicitly requested): Domestic/overseas orders selecting an S- SKU use the same `resolveCorderShipPlan` direct S-component BOM as C-end; no BOM means standalone self-stock. Never recurse into child recipes, use non-S stock, create parent stock, or classify customer sales as production. Non-S customer orders remain direct-stock, assembly remains direct-BOM production and Shopee replenishment remains one-to-one transfer. Worker verifies the original Notion order and formal direct BOM before a new S-sales deduction, then validates the saved original picking manifest/receipts. New S-sales batches have an order-ID-only idempotency key; changed or ambiguous prior receipts block reconciliation rather than being charged again. Existing completed picks and reversal quantities retain their original receipts; no historical stock recalculation. Demand/shortage summaries follow the same S-sales rule.

Order identity safety addendum (2026-10-30): B2B/production order deletion, cancellation and stock reversal use the original Notion order page ID, its exact Supabase pick links and immutable inventory receipts. Display-number substring matching is prohibited. Return quantities come from the original receipt with one service-only opposite transaction per receipt UUID; staff logs and current BOM are not quantity authorities. Metadata close guards block new stock transactions before archiving/cancelling and retain safe retry after unknown outcomes. Installation creates only guards/functions; never closes or returns a real order. Sales request a return, operational warehouse roles confirm physical receipt. Existing Notion source authority and Supabase stock authority remain unchanged.

C-end shipment identity addendum (2026-10-29): Supabase erp_corder_ship_identities is a durable deduplication index, not a new order authority. Organization + original platform order + parent SKU identifies one shipment line, independently of mutable internal number/page/Excel row. Server-read Notion snapshots reach an atomic claim + existing inventory batch RPC; retries reuse the original page receipt. Generic legacy C-end shipment writes are disabled. Empty-table/function installation does not mutate orders, transactions or inventory. Historical unresolved ledger evidence remains for manual review.

C-end retry-audit addendum (2026-10-29): Quantity audit uses formal transaction source IDs/keys plus original saved component snapshots and return credits, not current BOM or repeated visible reference numbers alone. Manual creation blocks another line of the same SKU under the checked internal number; sharing the number remains valid for distinct products with the existing platform/buyer identity. No quantity-repair action is part of a read-only audit.

C-end create identity addendum (2026-10-29): Post-create verification directly reads the exact new Notion page ID and checks its parent/title/identity; the duplicate-number query may lag behind page indexing. Optional blank platform/buyer fields cannot prove a shared order, but must not reject that exact newly created page. Other records still require existing full Shopee/buyer identity rules. No stock keys, RPCs or role permissions changed.

## Current Effective Summary 2026-09-07

C-end reversal addendum (2026-10-21): C-end order pages remain Notion-primary. Supabase erp_corder_reversals holds durable pending/completed cancellation/return/archive intent per exact original page. Worker-only versioned claim freezes original saved S-component quantities and stock/scrap choice before quantity effects; existing apply_inventory_batch uses one stable operation UUID. Retry reuses that operation, repairs missing human logs, queues current-balance mirror work, and confirms Notion status/note before completing metadata. No client-side quantity replay or stale status-sync task is used to finish these reversals. Old ambiguous positive return evidence without a durable intent blocks for review, and the old generic corder_return_batch entry is disabled. New metadata schema deployment does not modify historical orders or stock.

Inventory period report addendum (2026-10-15): Inventory report reads organization-scoped formal inventory_transactions through authenticated GET /api/inventory/period-report. It groups only period-active warehouse/material pairs, uses inclusive Taiwan dates and a creation-time cutoff, and never writes balances or mirrors. Opening/closing are transaction-derived account values with continuity checks, not physical counts or a locked close. Historical chains that cannot reconcile show unknown opening/closing. XLSX and print retain the generated period and source.

Shopee sand-media source addendum (2026-10-14, explicitly confirmed): Existing `S-LEI-16`, `S-LEI-17`, `S-LEI-17-1`, `S-LEI-17-2` transfer one-to-one from warehouse `LEI-16(碳化矽#100)`, `LEI-17(棕剛玉#60)`, `LEI-17-1(棕剛玉#120)`, `LEI-17-2(棕剛玉#220)` respectively. This narrow mapping overrides prefix stripping for only these four targets. Never infer further aliases or fall back to the bare warehouse codes. Existing S- IDs, balances, C-end direct recipes and atomic transfer/idempotency rules remain intact.

Domestic order addendum (2026-10-07): New domestic and overseas customer orders write only to the formal Notion `ERP 客戶訂單` database (`DB.orders`). The former additional domestic-order write to `115年貿易商` has stopped. That legacy database remains a read source for existing domestic customer choices; stopping the order mirror does not delete historical rows or remove that customer lookup.

Domestic order verification addendum (2026-10-07): The formal `國內客戶` master loads independently of the legacy trade database and takes precedence for matching names. Order creation is successful only when Notion returns a page ID; a subsequent list refresh failure is reported separately. Newly created order SKUs begin at stock 0, and quantities must be positive integers. Stock increases remain in the inbound/QC workflow.

Production schedule concurrent-edit contract: Notion remains the schedule authority. The ERP scoped schedule PATCH sends the original page timestamp and the original values of its changed properties. The Worker verifies role, exact schedule parent, and a fresh page before patching. One Durable Object per schedule allows one scoped edit at a time. Before forwarding a PATCH it records only a fingerprint of the original Notion version, which blocks a second write against that snapshot if acknowledgement is lost or the instance restarts. A definitive Notion rejection restores the prior fence. The page response must match the requested fields before ERP reports success. A pending confirmation is read-only to staff until the underlying source version changes. If the source is still on the original version after an uncertain response, a manager checks the Notion record before any further write. Edits made directly in Notion or via integrations outside this ERP path are outside the serialization boundary. Older ERP pages must reload to send the version fields.

Marketing schedule addendum (2026-10-02): `影音專區 > 行銷行程` reads and writes the existing Notion `行銷時程表` data source directly. Notion is the sole authoritative store for these rows; the ERP production schedule is separate. ERP checks an existing row's last edit and parent before writing, then reads the saved row back. Notion-side changes appear after reloading the ERP subtab. The `狀態1` column is not written by ERP.

This section overrides older dated timeline sections below when they conflict.

- Supabase-primary: inventory master and balances, BOM, stock logs, picking, inbound/QC, and Notes structured data.
- Notion-primary: B2B orders, customers, leave, schedule, C-end/Shopee order pages, and Notes attachment/detail blocks.
- Supabase-primary writes must succeed before the ERP reports success. Notion mirror failures become retry work and must never replay a stock transaction.
- Manual Notion inventory edits are detected during ERP Health's explicit full check. Pending mirror jobs are excluded; unresolved differences require choosing Supabase or Notion as the accepted value. SKU/link mismatches remain manual-only.
- Missing staff-readable stock details can be reconstructed across devices from formal `inventory_transactions`. Reconciliation inserts only absent `erp_stock_logs` rows and never changes inventory balances.
- Worker mutation routes require an authorized ERP bearer token and an allowed operational role header. This is an operational control until individual account authentication replaces the shared Notion integration token.
- For quantity changes, `inventory_transactions` is written atomically with the balance and is the formal transaction evidence. `erp_stock_logs` is the staff-readable operation timeline; a delayed timeline row is shown as `操作明細待補`, not as a missing quantity transaction.
- `notion_backfill` stock-log rows are historical evidence. Their incomplete legacy before/after balances are not actionable current errors and must not trigger automatic inventory repair.
- Direct Notion edits are not a verified two-way write path unless a current module-specific sync contract says otherwise.

## C-order Primary Write 2026-07-31

- New C-end/Shopee orders write only to the Notion `C端訂單` database.
- `115年蝦皮訂單` is a historical archive and is not a mirror target.
- Shipping-label customer names and tracking numbers update only matching
  `C端訂單` rows.
- A successful inventory transaction must not be repeated while repairing an
  order row. Recovered rows use `需確認` until staff confirms the prior stock
  result.

## Notes Attachments 2026-07-30

- Notes attachments remain Notion-primary, so files are stored on the same
  Notion page rather than split into a second formal attachment store.
- The browser sends one file at a time to the Worker action
  `notionFileUpload`; the Worker creates and sends a Notion file upload.
- The frontend appends successful uploads to the Note as image, video, audio,
  PDF, or generic file blocks.
- Direct upload is limited to 20MB per file and 5 files per save. Oversized
  files are intentionally completed from the Note's original Notion page.
- Partial upload failure never rolls back or deletes an already saved Note.
- Supabase is the Notes list/read-model source, but does not become the formal
  attachment source in this release.

## Notes Supabase-Primary Read 2026-07-30 (Historical Stage)

- Notes list, calendar, reminders, filters, and board counts read Supabase
  `erp_notes_shadow` first.
- Supabase read failure automatically falls back to Notion and the UI displays
  the active source.
- Notes content mutations remain Notion-first, followed immediately by a
  serialized Supabase write-through.
- Note detail blocks and attachments still load from the original Notion page.
- Vic's first successful load performs a complete idempotent backfill of existing Notes.
- Shadow comparison covers total count, calendar date, pending roles, replies, and customer/order/material links.
- Note deletion archives Notion first, then deletes the Supabase read copy.
- A Supabase write-through error never reverses a successful Notion operation;
  a subsequent Notion refresh repairs the Supabase copy.

## Conditional Core Sync 2026-07-28

- Inventory and BOM remain Supabase-first through the Cloudflare Worker.
- Each automatic sync first calls `GET /api/inventory/versions`.
- The frontend downloads the full inventory or BOM payload only when its version changed, local data is empty, or the user starts a manual forced sync.
- A temporary version-check failure keeps the last known inventory and BOM in memory. It must not clear data or report a false successful refresh.
- Full payload requests include a revision query. The Worker caches immutable revision URLs for seven days and returns `X-ERP-Cache` and `X-ERP-Data-Version` headers.
- The version endpoint is cached briefly to reduce repeated Supabase metadata reads.
- Order data remains on its existing Notion path and is refreshed independently of unchanged inventory and BOM data.
- Manual sync remains available and intentionally performs a full inventory and BOM refresh.

## Current Effective Inventory Rule 2026-07-28

This section overrides older Supabase inventory notes below if they conflict.

- Inventory is intended to be Supabase-first through the Cloudflare Worker.
- Normal staff devices do not need a Supabase anon public key to browse inventory.
- Frontend inventory read calls Worker route `GET /api/inventory/list`.
- Worker reads Supabase `materials` and `inventory_balances` with the service role key.
- Inventory quantity writes call Worker routes such as `POST /api/inventory/adjust` or `POST /api/inventory/sync`.
- Inventory master creation and metadata edits write Supabase first, then mirror to Notion.
- Inventory master deletion, duplicate cleanup, and merge use the atomic Supabase RPC `archive_inventory_materials`.
- The archive RPC locks the affected rows and rejects non-zero inventory or active BOM references unless the caller explicitly supplies an approved merge plan.
- A rejected or failed Supabase operation must not archive the Notion page or report success.
- Supabase must accept the inventory write before the ERP shows success.
- After Supabase accepts a write, Notion is updated as a staff-readable mirror/backup.
- If the Notion mirror temporarily fails, the ERP stores a retry task and continues retrying without undoing the accepted Supabase truth.
- Mirror retry tasks are stored both in the current browser and in Supabase
  `erp_mirror_jobs`. A signed-in device can recover unfinished mirror work after
  a restart; `organization_id + dedupe_key` prevents duplicate repair jobs.
- If Worker/Supabase inventory read fails, the frontend may fall back to Notion so staff are not blocked.
- BOM reads call Worker route `GET /api/inventory/bom/list` and use Supabase first.
- BOM imports and automatic Shopee BOM creation call Worker route `POST /api/inventory/bom/upsert`.
- Every BOM write validates parent SKU, component SKU, positive quantity, duplicate pairs, and self references before writing.
- Supabase must accept the complete submitted BOM plan and return the exact row count before any Notion BOM mirror is changed.
- A failed Supabase BOM write stops the operation and leaves Notion untouched.
- After Supabase accepts a BOM write, Notion is updated as a staff-readable mirror. A temporary Notion failure is queued for retry and does not roll back Supabase.
- The retired `lematec_pending_bom_snapshot_v1` queue is deleted on load and is never replayed, preventing an older Notion snapshot from overwriting current Supabase BOM data.
- Supabase BOM is accepted only when it is non-empty and every parent, component, quantity, and pair can be mapped safely.
- If Supabase BOM is empty, malformed, duplicated, self-referencing, or cannot map to the loaded material master, the frontend rejects it and loads the Notion BOM mirror as an explicit fallback.
- If both Supabase and Notion BOM reads fail, BOM-dependent picking and deduction remain blocked.
- The local `lematec_supabase_anon_key` is only for optional health-check diagnostics such as deeper BOM view comparison. It is not required for normal inventory browsing or editing.
- Do not claim Notion manual edits are fully two-way until a verified Notion-to-Supabase sync job exists.

## Notes primary flow (2026-07-30)

- Primary store: Supabase `erp_notes_shadow`, `erp_note_replies`, and
  `erp_note_assignments`.
- Read path: ERP -> Worker -> Supabase. Notion is only an explicit fallback when
  the primary read is unavailable.
- Write path: ERP -> `POST /api/notes/write` -> Supabase structured tables.
- Mirror path: accepted Supabase mutation -> background Notion mirror. Mirror
  retries are recorded in browser storage and Supabase `erp_mirror_jobs`.
- Notion delays do not block Note creation, reply, read, completion, or archive.
- Attachments remain a Notion-backed mirror operation and can finish after the
  structured Note data has already committed.
- Notion manual edits are not the primary write path and must not overwrite a
  newer Supabase Note automatically.

## Supabase capacity health

- `GET /api/health/supabase-usage` reads the security-definer
  `erp_resource_usage()` RPC using the Worker service role.
- Exact in-app measures: PostgreSQL database bytes, Storage object metadata
  bytes, and Storage object count.
- Warning thresholds: 70 percent warning and 90 percent error.
- Egress/bandwidth is not shown in ERP Health because it is not available from
  the current in-app Supabase measurement path.

## Batch Inventory Adjustment 2026-07-29

- Entry: Inventory page > `批量調整`; safety stock can also be updated by checking rows in the material table and choosing `勾選套用安全庫存`.
- Allowed roles: Vic, manager, warehouse, and sales. View-only users cannot submit it.
- Scope: existing Supabase materials only. Creating new materials stays in the separate material workflow.
- Input: paste `SKU +10` / `SKU -5`, set final quantities, set safety stock, or import the first Excel/CSV sheet.
- Excel template: choose the adjustment mode first, then click `下載 Excel 範本`. The first sheet contains only the fixed import headers; examples and rules are kept on the second sheet so sample SKUs cannot be imported accidentally.
- Template columns: delta mode uses `料號` + `異動量`; set mode uses `料號` + `修改後數量`; safety-stock mode uses `料號` + `安全庫存`. The shared reason remains a required ERP field and is not read from Excel.
- Required: a reason and 1-100 unique materials.
- Preflight blocks unknown SKUs, missing Notion mirrors, duplicates, non-integer values, no-op changes, and negative final stock.
- Commit: inventory quantity modes call `apply_inventory_batch`; PostgreSQL locks all balances and commits the complete quantity batch in one transaction. Safety-stock mode updates Supabase material master rows through the Worker material-update path and does not create stock transactions.
- Audit: inventory quantity mode creates inventory transactions under the same batch idempotency prefix. Safety-stock mode writes material edit logs.
- Mirror: Notion is updated after Supabase commits. Temporary mirror failures remain in the retry queue.

以下是 2026-07-28 的歷史基線；若與本文件頂端的 Current Effective Summary 衝突，以頂端摘要與 `ERP_CURRENT_STATE.md` 為準。

本文件定義 ERP 前端、Notion、Supabase 之間的資料責任。實際程式仍以 `index.html` 為準；若程式改變，需同步更新本文件。

## 原則

- 前端 ERP 是主要操作入口。
- Notion 仍保留為人員查閱、稽核、備援的可視化後台。
- Supabase 用於速度敏感、資料量會變大的模組。
- 任一模組切換成 Supabase 主資料前，必須先有雙軌驗證與回復方案。
- Supabase 寫入後，若該資料仍有人員查閱需求，必須回寫或補同步到 Notion。

## Supabase Public Key

前端只使用 Supabase anon public key，不使用 PostgreSQL DB URL。

目前 key 儲存在瀏覽器 localStorage：

- key 名稱：`lematec_supabase_anon_key`
- 設定入口：健康檢查或庫存資料來源區

歷史行為（已由 Worker / Supabase 正式路徑取代）：

- 沒有 anon public key：不讀 Supabase REST，庫存頁使用 Notion 正式資料。
- 有 anon public key：可啟用 Supabase 優先的只讀快照。
- 若 Supabase REST 失敗：對應模組需 fallback 到 Notion 或備援清單。

## 模組狀態

| 模組 | 目前主資料 | 前端讀取 | 前端寫入 | Notion 角色 | Supabase 角色 |
|---|---|---|---|---|---|
| 庫存主檔 | Supabase | Worker 讀 Supabase；失敗才回退 Notion | Worker 先寫 Supabase；成功後鏡像 Notion | 查閱、鏡像與備援 | 正式主資料 |
| BOM / 子母件 | Supabase | Worker 優先讀 Supabase；驗證失敗才回退 Notion | Worker 先寫 Supabase；成功後鏡像 Notion | 查閱、鏡像與緊急備援 | 正式領料、扣料、關聯與封存安全檢查 |
| 異動紀錄 | Supabase | Worker 讀 Supabase，預設近 30 天並支援分頁 | Worker 先寫 Supabase；成功後鏡像 Notion | 人員查閱鏡像，不作正式 fallback | 正式唯一主資料 |
| 影片庫 | Supabase | Supabase 優先；失敗回備援清單 | 目前非前端日常寫入 | 可作資料備援 | 主資料與快速搜尋 |
| 記事 | Supabase | Worker 讀 Supabase；失敗才回退 Notion | Worker 先寫 Supabase 結構資料；成功後鏡像 Notion | 附件、詳情與人員查閱鏡像 | 正式結構資料 |
| 訂單 | Notion | Notion | Notion | 正式紀錄 | 未切換 |
| C端訂單 | Notion | Notion | Notion | 正式紀錄 | 未切換 |
| 領料 | Supabase | Worker 讀 Supabase；失敗時 Notion 僅作唯讀備援 | Worker 先寫 Supabase；成功後建立或更新 Notion 鏡像 | 人員查閱鏡像與緊急唯讀備援 | 正式主單、明細、狀態與防重依據 |
| 入料 / 品管 | Supabase | Worker 讀 Supabase；失敗時 Notion 僅作唯讀備援 | Worker 先寫 Supabase；成功後鏡像 Notion | 人員查閱鏡像與緊急唯讀備援 | 正式主單、明細、品檢狀態與入庫防重依據 |
| 請假 | Notion | Notion | Notion | 正式紀錄 | 未切換 |
| 客戶 | Notion | Notion | Notion | 正式紀錄 | 未切換 |

### 領料正式流程（2026-07-29）

- 已將 126 張有效領料主單與 279 筆領料明細匯入 Supabase，主單與明細的 Notion page ID 均無缺漏。
- 原始 Notion 共 127 張主單；其中 1 張完全空白且沒有任何明細，已列入排除清單，未偽造成有效領料單。
- 7 筆舊明細沒有可安全確認的正式料號關聯，僅保留為歷史資料，不猜測對應料號。
- 重複的歷史領料單號會依不同 Notion page ID 分別保留，不會合併或覆蓋。
- 前端領料查詢改由 Worker `GET /api/picking/list` 讀取 Supabase；若服務暫時失敗，可顯示 Notion 唯讀備援，但不得從備援資料執行扣庫存。
- 訂單領料以訂單 Notion page ID 作為唯一來源鍵；重複點擊會續接同一張 Supabase 領料單，不會建立第二張或重新扣庫存。
- 臨時補料以唯一領料單號建立 Supabase 主單與明細，完成時使用該 Supabase 主單 ID 作為庫存交易防重來源。
- 建立順序為：Supabase 建立/續接領料單 → Notion 建立查閱鏡像 → Supabase 原子批次扣庫存 → Supabase 更新已領料 → Notion 鏡像補狀態。
- 缺料、BOM 缺件、Supabase 寫入失敗或 Notion 首次鏡像失敗時，不開始扣庫存；已扣庫後發生斷線則以固定 idempotency key 續跑，不得重扣。
- Notion 鏡像會把主單與明細 page ID 回標至 Supabase。新流程建立但鏡像未完成的單據，領料頁載入後會限量自動補同步。
- 訂單已完成領料後若要修改品項/數量或刪除訂單，必須先走兩段式回料：業務端只能送出 `回料申請`，ERP 先把領料主單與明細標為 `待回料確認`，這一步不修改庫存；倉管或管理者確認實體物料已回倉後，ERP 才透過 Supabase 批次庫存交易加回數量，寫入 `領料沖銷` 異動紀錄，再把領料主單與明細標為 `已沖銷`。`已沖銷`/`已退料` 領料單不再阻擋訂單修改或刪除；若 Notion 鏡像失敗，只排入補同步，不重跑庫存交易。
- 若蝦皮補庫訂單已完成並增加 S- 成品庫存，刪除訂單前還必須走「成品入庫沖銷」：ERP 會從異動紀錄找出 `蝦皮完成入庫` 的 S- 料號與數量，透過 Supabase 批次庫存交易扣回，寫入 `入庫沖銷` 異動紀錄，然後才允許刪除。領料沖銷與成品入庫沖銷是兩段不同庫存影響，不能只完成其中一段就刪除訂單。

### 入料正式流程（2026-07-29）

- 已將 1,048 張入料主單與 1,048 筆入料明細匯入 Supabase，主單缺少 Notion page ID 為 0。
- 44 組歷史重複入料單號依各自 Notion page ID 分別保留，不合併、不覆蓋。
- 24 筆無法安全對應正式料號的歷史明細以 null material relation 保存，只供查閱，不得拿來執行新入庫。
- 歷史搬遷不重播庫存交易，避免把已經入過庫的數量再增加一次。
- 前端入料頁由 Worker `GET /api/inbound/list` 讀取 Supabase；Worker 暫時失敗時只顯示 Notion 唯讀備援，不開放品檢、退回或重新提交。
- 建立入料時先寫 Supabase 主單與明細，再建立 Notion 查閱鏡像並把 page ID 回標至 Supabase。
- 退回與重新提交先更新 Supabase，再鏡像 Notion；已經有庫存交易的入料單不得退回或重新提交。
- 品檢通過使用 Supabase 原子庫存交易，固定防重鍵為 `inbound_qc_pass:<Supabase 入料主單 ID>`。
- Supabase 成功後才顯示入庫成功；Notion 鏡像暫時失敗時保留 Supabase 正式結果並排入補同步，不得再次增加庫存。
- 詳細操作、驗證與回復規則見 `supabase/INBOUND_RUNBOOK.md`。

## 庫存讀取流程

### C端退貨流程（2026-08-25）

- 已完成 C端訂單不再用取消表示退貨；退貨使用獨立入口，狀態改為 `部分退貨` 或 `已退貨`。
- 退貨原因使用固定分類：`買錯/不需要該產品`、`故障`、`寄錯產品`、`其他`；選 `其他` 時必須填寫原因，供日後退貨率與原因分析。
- 選擇回補庫存時，先透過既有 Supabase 庫存批次路徑回補 S- 成品，再寫入 `C端退料` 異動紀錄；不回補時只更新 C端訂單狀態與備註。
- C端取消或刪除前會先稽核 `C端出貨` 與 `C端退料` 異動紀錄，計算尚未回補的 S- 成品數量；出貨中訂單可選回庫後取消/刪除或報銷不回庫，已完成訂單優先引導到退貨流程保留成交與退貨原因，只有建錯或測試資料才建議刪除。
- 每次退貨使用獨立退貨批號，避免同一訂單多次部分退貨被庫存防重鍵誤判為重複。
- 部分退貨會依 C端訂單備註中的既有退貨紀錄計算已退數量，限制剩餘可退數量，避免累計退貨超過原訂單數量。
- 若庫存回補已成功但 C端訂單 Notion 狀態暫時更新失敗，狀態與備註更新會進入既有流程補同步佇列，不可再次用庫存交易重跑來修復。

目前庫存頁邏輯：

1. 前端呼叫 Worker `GET /api/inventory/list`。
2. Worker 以 service role 讀取 Supabase 料號、庫存餘額與必要的 BOM 資料。
3. 正常瀏覽與修改不需要在每台裝置輸入 anon public key。
4. Worker/Supabase 暫時無法讀取時，前端才可使用 Notion 快取作為唯讀備援，並清楚顯示目前為備援資料。
5. 備援狀態不得執行庫存修改、刪除或合併，以免產生雙主資料。

## 庫存主檔寫入與鏡像流程

目前庫存主檔操作以 Supabase 為先：

1. 新增料號：先呼叫 Worker 寫入 Supabase，再建立 Notion 鏡像；若全新 Supabase 料號的 Notion 建立失敗，前端會安全回滾該新料號。
2. 修改料號名稱、類型或中英文名稱：先寫 Supabase，成功後更新 Notion；Notion 暫時失敗時加入重試佇列。
3. 修改庫存數量：透過 Worker 的庫存調整/同步路由寫入 Supabase，再鏡像 Notion 並建立異動紀錄。
4. 刪除、重複清理、合併：呼叫 Worker `POST /api/inventory/material/archive`，由 Supabase RPC 在單一交易中鎖定並檢查料號、庫存與 BOM。
5. 只要庫存非零、BOM 關聯未被核准、資料衝突或資料庫錯誤，整筆操作失敗，不封存 Notion、不顯示成功。
6. Supabase 成功後才封存 Notion 鏡像；Notion 暫時失敗時加入 `lematec_workflow_notion_queue_v1` 重試。
7. 前端不可持有 PostgreSQL DB URL、postgres 密碼或 service role key。

重點：日常料號與庫存操作請使用 ERP 前端。直接在 Notion 修改目前仍不保證即時回寫 Supabase。

## BOM 正式讀取流程

1. ERP 核心載入時，同時請求 Supabase 庫存、Supabase BOM 與 Notion 訂單，避免把網路等待時間串接。
2. BOM 由 Worker `GET /api/inventory/bom/list` 讀取 Supabase `bom_headers` 與 `bom_items`。
3. 前端以 Notion page ID 優先對應料號，必要時才用標準化料號補對應。
4. 只要有任一筆缺母件、缺子件、用量小於等於 0、自我關聯或重複關聯，整批 Supabase BOM 不採用。
5. Supabase BOM 無法安全採用時，前端自動改讀 Notion BOM 鏡像，健康檢查會標示 `Notion 備援資料`。
6. Supabase 與 Notion 都無法提供非空 BOM 時，`_bomDataReady` 保持失敗，領料預覽與扣料會停止。
7. 訂單與領料仍可保留在 Notion；其成品 relation 使用的 Notion page ID 會與 Supabase material 的 `notion_page_id` 對齊，因此可直接套用 Supabase BOM。

## BOM 維護與補同步

1. ERP 的 BOM Excel、蝦皮 BOM 與自動建立 BOM 流程會先更新 Notion 人工查閱鏡像。
2. 更新後，前端以目前完整料號與 BOM 建立快照，拒絕空資料、缺少 page ID、自我關聯、重複關聯及非正數用量。
3. 快照由 Worker `POST /api/inventory/bom/migrate` 寫入 Supabase，回傳筆數必須與送出筆數完全相同才算成功。
4. 寫入失敗會自動重試 3 次，並把完整快照保留在目前裝置的 `localStorage`。
5. 只要仍有待補同步快照，下一次核心載入會先補送；補送失敗時，BOM 相關領料與扣料保持阻擋。
6. 直接在 Notion 手動修改 BOM 目前不會自動推送 Supabase；正式維護請使用 ERP 的 BOM 匯入與管理流程。

## 異動紀錄流程

目前異動紀錄正式邏輯：

1. 前端透過 Worker `GET /api/stock-log/list` 讀取 Supabase，不需要 anon public key。
2. 第一次只載入近 30 天；選擇全部或搜尋舊資料時再用 `offset` 分頁載入。
3. 每次庫存異動先透過 Worker `POST /api/stock-log/sync` 寫入 Supabase，並以 `client_trace_id` 防止重送造成重複。
4. Supabase 寫入失敗時不先寫 Notion，也不回報假成功。
5. Supabase 成功後建立 Notion 查閱鏡像，再以 `POST /api/stock-log/mark-notion` 把 page id 回標至 Supabase。
6. Notion 暫時失敗時，前端重試佇列與每六小時 GitHub Actions 補同步；排程會先查既有頁面，避免重複建立。
7. 舊 Notion 異動紀錄已用 `notion_page_id` 去重回填 Supabase，後續增量可用 Worker 模式安全補回填。

## 庫存搬遷啟動條件

正式把庫存切成 Supabase 主資料前，需完成：

- Notion 與 Supabase 料號、類型、數量、BOM 差異為 0 或有明確例外清單。
- 前端所有庫存寫入路徑已改成 Supabase：新增料號、修改數量、刪除/封存、BOM、訂單扣料、領料、入料、品管入庫、C端流程。
- Supabase to Notion mirror 可補同步。
- 有回復方案：可在短時間內切回 Notion 正式。
- 有批量操作節流，避免 Notion/Supabase rate limit。

## 常見風險

- 只改庫存頁讀取，未改訂單扣料，會造成畫面看 Supabase、實際扣 Notion 的雙資料源錯覺。
- 人員若直接在 Notion 修改庫存，Supabase 不會自動知道，除非建立 Notion to Supabase 同步流程。
- Supabase anon key 是公開讀取/受 RLS 控制的 key，不等於 DB 密碼。
- 若 RLS/view 權限改錯，前端會顯示 permission denied，應修 Supabase policy/view 權限，不要把 DB 密碼放進前端。
- Notion 暫時失敗不代表庫存交易失敗。健康檢查的「資料可靠性中心」
  會列出待補同步、重試失敗與缺少 Notion page id 的資料；不可用再次
  執行扣料或入庫來修復鏡像。

## 可靠性中心與補同步

1. 庫存、BOM、領料或入料主流程必須先由 Supabase 接受。
2. Notion 鏡像失敗時，前端保留本機工作並上傳至 Supabase
   `erp_mirror_jobs`。
3. 新登入或重新開啟 ERP 時會取回未完成工作，再執行 Notion 鏡像。
4. 同一工作使用固定 `dedupe_key`，不得建立多筆補同步。
5. 失敗採指數退避；五次失敗會列為健康檢查錯誤，等待人工重新補同步。
6. 補同步只處理 Notion 鏡像，不得重播 Supabase 庫存交易。
7. 詳細處理方式見 `supabase/RELIABILITY_RUNBOOK.md`。

## 記事同步可靠性

1. 記事清單、行事曆與待辦優先讀取 Supabase；讀取失敗才切換 Notion。
2. 記事內容、回覆與確認先寫 Supabase。背景佇列更新 Notion 鏡像，附件仍由 Notion 保存。
3. Notion 備援回填只補尚未出現的記事。Worker 同時核對 ERP 記事 ID 和已綁定的 Notion 頁面 ID，
   包含已封存資料。相同 ID 的並行回填由唯一鍵去重。既有正文、回覆、指派與確認不會被回填覆寫。
4. 回填依實際新增和略過筆數回報。健康對帳優先以鏡像頁 ID 連回原記事，已存在的額外列仍會列為差異。
5. 單純部署回填防重不會處置歷史重複列。歷史清理應核對原記事與鏡像後獨立處理。
6. 健康檢查顯示目前讀取來源、Supabase 筆數、最後同步、Notion 備援次數、
   待補同步數與重試失敗數；達五次失敗列為錯誤。

## 建議協作方式

目前：

- ERP 前端：庫存、BOM、異動紀錄、領料與入料的正式操作入口。
- Supabase：上述模組的主資料與交易來源。
- Notion：由同步機制維持人工查閱鏡像；直接修改不保證回寫 Supabase。
- 其他尚未遷移的模組仍依本文件上方資料主從表執行。
# Picking purpose update 2026-09-17

Customer orders deduct the ordered SKU itself, including semi-finished goods and parts. Only semi-finished assembly and Shopee replenishment production orders consume direct BOM components. Stock shortages require replenishment or assembly; they do not switch the deduction to components. Existing production completion stock-in remains in place. This rule supersedes older general-order BOM descriptions below.
# C-end sales kit update 2026-09-21

C-end S- stock is allocated inventory. Replenishment moves stock from non-S to S; C-end kit sales deduct their component S stocks. Standalone S goods stop at the S layer even when a non-S replenishment BOM exists. All-S kit relations may expand recursively; mixed warehouse/S relations require explicit mapping and block shipping until resolved. Refunds return the original saved deduction lines, not today's BOM. No historic stock migration is included.

Shopee BOM/source update (2026-10-28): User confirmed S-Y-IS502-1 <- Y-IS502-01, S-Y-IS502-2 <- Y-IS502-02, S-Y-IS502-2A <- Y-IS502-02A. Browser and Worker both enforce these exact one-to-one sources, with no fallback to bare nonzero-less warehouse codes. Preserve S material IDs and balances. Latest (3) workbooks reconcile to 180 transfer targets and unchanged 216 C-end parents / 361 direct relations; Supabase and Notion readback matched. No business data or inventory transaction was written for this update.
