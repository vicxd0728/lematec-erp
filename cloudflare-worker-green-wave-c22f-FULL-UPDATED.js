import {workstationStorage,workstationRoles,orderProgressRoles,workstationId,floorActions,orderWorkActions,runWorkstationClocks} from './erp-workstation-core.mjs';
import {outingWriters, outingReaders, outingEmployeeNames, outingDayBounds, outingMonthBounds, staffOutingsStorage} from './erp-staff-outings.mjs';
import {createManagerPilot,managerPilotStaffRoles} from './erp-manager-pilot.mjs';
import {stagedCapacity, buildOrderReadiness, fillMissingOrderSkus} from './erp-order-readiness.mjs';
import {OrderGate} from './erp-order-gate.mjs';
import {instructionRequest,instructionDriveStorage,instructionStorage,instructionFeedbackStorage,repairInstructionDrive,verifyAdminTicket} from './erp-instructions.mjs';
import {usageRoute} from './erp-usage.mjs';
import {employeeUsageAuthorized,employeeRoute,employeeStorage} from './erp-employee-service.mjs';

// Module-local dependencies for the private notification entrypoint only.
export {getSupabaseInventoryContext, supabaseAll, erpNoteHistoryPolicy, historyNoteGroup};

export default {
  async scheduled(_controller,env,ctx){
    if(_controller?.cron==='52 * * * *'&&ctx?.waitUntil&&new Date(_controller.scheduledTime).getUTCHours()===16){
      ctx.waitUntil(supabaseFetch(env,'/rest/v1/rpc/erp_usage_expire',{method:'POST',body:'{}'})
        .catch(()=>console.warn('ERP usage retention cleanup unavailable')));
    }
    if(_controller?.cron==='*/5 * * * *'&&ctx?.waitUntil)ctx.waitUntil(supplySweep(env,_controller.scheduledTime));
    if(_controller?.cron==='7,37 * * * *'){
      if(!env.ERP_WI_GOOGLE)return;
      const {organization}=await getSupabaseInventoryContext(env);
      return repairInstructionDrive(env,organization.id,path=>supabaseAll(env,path));
    }
    if(['*/5 * * * *','12 */6 * * *','17 */6 * * *','52 * * * *'].includes(_controller?.cron)){
      const maintenance=await import('./erp-maintenance-cron.mjs');
      return maintenance.scheduled(_controller,env);
    }
    if(_controller?.cron&&_controller.cron!=='*/10 0-9 * * *')throw Error('Unknown cron');
    await runWorkstationQcSchedule(env);
  },
  async fetch(request, env) {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-ERP-Role, X-WI-Session',
    };
    const url = new URL(request.url);
    if(url.pathname==='/api/ess'||url.pathname==='/api/ess/admin'){
      return employeeRoute(request,env,BOARD_DB.leaveStats,async role=>{
        if(!(await erpClientAuthorized(request)))return false;
        const {organization}=await getSupabaseInventoryContext(env);
        return verifyAdminTicket(request,env,organization.id,role);
      });
    }
    if(url.pathname.startsWith('/api/manager/'))return erpManagerWorkspace(request,env,cors,url);
    if(url.pathname.startsWith('/api/manager-pilot/'))return erpManagerPilot(request,env,cors,url);
    if(url.pathname==='/api/orders/readiness'&&request.method==='GET')return erpOrderReadiness(request,env,cors);
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });

    const roleDenied = await enforceErpRouteRole(request, env, cors, url.pathname, request.method);
    if (roleDenied) return roleDenied;
    if(['/api/usage/batch','/api/usage/report','/api/usage/employee'].includes(url.pathname)){
      return usageRoute(request,cors,{
        authorized:employee=>employee?employeeUsageAuthorized(request,env,BOARD_DB.leaveStats):erpClientAuthorized(request),
        organization:async()=>(await getSupabaseInventoryContext(env)).organization.id,
        vic:org=>verifyAdminTicket(request,env,org,'vic'),
        all:path=>supabaseAll(env,path),
        record:params=>supabaseFetch(env,'/rest/v1/rpc/erp_usage_record',{method:'POST',body:JSON.stringify(params)})
      });
    }
    if(url.pathname==='/api/instructions'||url.pathname==='/api/instruction-tasks'){
      if(!(await erpClientAuthorized(request)))return unauthorizedErpClient(cors);
      const role=cleanText(request.headers.get('X-ERP-Role')).toLowerCase();
      try{
        const {organization}=await getSupabaseInventoryContext(env);
        return instructionRequest({request,env,cors,org:organization.id,role,all:path=>supabaseAll(env,path)});
      }catch{return Response.json({error:'指導書主檔暫時無法讀取。'},{status:503,headers:cors});}
    }
    if (url.pathname === '/api/staff-outings' || url.pathname === '/api/staff-outings/roster') {
      return erpStaffOutings(request, env, cors, url);
    }
    if(url.pathname.startsWith('/api/workstation/'))return erpWorkstation(request,env,cors,url);
    if(url.pathname.startsWith('/api/purchase-ledger/'))return erpPurchaseLedger(request,env,cors,url);
    if(url.pathname==='/api/orders/stock-audit'&&request.method==='GET')return erpOrderStockAction(request,env,cors);
    if(url.pathname==='/api/orders/stock-action'&&request.method==='POST')return erpOrderStockAction(request,env,cors);
    if(url.pathname==='/api/orders/ship-batch'&&request.method==='POST')return erpShipBatch(request,env,cors);
    if (request.method === 'GET' && (url.pathname === '/api/board.json' || url.pathname === '/erp-board-summary')) {
      return erpBoardSummary(request, env, cors);
    }
    if(url.pathname==='/api/health/maintenance'){
      const role=request.headers.get('X-ERP-Role');
      if(request.method!=='GET'||!['vic','manager'].includes(role)||!(await erpClientAuthorized(request)))return unauthorizedErpClient(cors);
      const headers={...cors,'Cache-Control':'private, no-store'};
      try{
        const maintenance=await import('./erp-maintenance-cron.mjs');
        if(url.searchParams.get('verify')==='1'){
          if(role!=='vic'||!env.NOTION_TOKEN||erpBearerToken(request)!==env.NOTION_TOKEN||Date.now()>=Date.parse(env.ERP_CRON_START))return unauthorizedErpClient(cors);
          return Response.json(await maintenance.preflight(maintenance.dependencies(env,supabaseFetch,buildStockLogReconcilePlan,isStockLogTestRow)),{headers});
        }
        return Response.json(await maintenance.summary(env),{headers});
      }catch{return Response.json({ok:false,error:'排程回執暫時無法查驗'},{status:503,headers});}
    }
    if (request.method === 'GET' && url.pathname === '/api/version') {
      return erpWorkerVersion(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/inventory/versions') {
      return cachedInventoryVersions(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/inventory/period-report') {
      return erpInventoryPeriodReport(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/inventory/list') {
      return versionedInventoryResponse(request, cors, () => erpInventoryList(request, env, cors));
    }
    if (request.method === 'POST' && url.pathname === '/api/inventory/sync') {
      return erpInventorySync(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/inventory/adjust') {
      return erpInventoryAdjust(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/inventory/adjust-batch') {
      return erpInventoryBatchAdjust(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/inventory/material/archive') {
      return erpInventoryMaterialArchive(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/inventory/bom/list') {
      return versionedInventoryResponse(request, cors, () => erpInventoryBomList(request, env, cors));
    }
    if (request.method === 'POST' && url.pathname === '/api/inventory/bom/migrate') {
      return erpInventoryBomMigrate(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/inventory/bom/upsert') {
      return erpInventoryBomUpsert(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/picking/migrate') {
      return erpPickingMigrate(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/picking/summary') {
      return erpPickingSummary(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/picking/list') {
      return erpPickingList(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/picking/create') {
      return erpPickingCreate(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/picking/return-request') {
      return erpPickingReturnRequest(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/picking/status') {
      return erpPickingStatus(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/picking/link-notion') {
      return erpPickingLinkNotion(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/inbound/migrate') {
      return erpInboundMigrate(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/inbound/summary') {
      return erpInboundSummary(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/inbound/list') {
      return erpInboundList(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/inbound/create') {
      return erpInboundCreate(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/inbound/cancel') {
      return erpInboundCancel(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/inbound/action') {
      return erpInboundAction(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/inbound/link-notion') {
      return erpInboundLinkNotion(request, env, cors);
    }
    if(request.method==='GET'&&url.pathname==='/api/supply/attention')return erpSupplyNotice(request,env,cors);
    if (request.method === 'GET' && url.pathname === '/api/supply/order-options') return erpSupplyOptions(request,env,cors);
    if (request.method === 'GET' && url.pathname === '/api/supply/jobs') {
      return erpSupplyJobs(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/supply/receipt-status') {
      return erpSupplyReceiptStatus(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/supply/catalog') {
      return erpSupplyCatalog(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/supply/write') {
      return erpSupplyWrite(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/stock-log/sync') {
      return erpStockLogSync(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/stock-log/list') {
      return erpStockLogList(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/stock-log/mark-notion') {
      return erpStockLogMarkNotion(request, env, cors);
    }
    if ((request.method === 'GET' || request.method === 'POST') && url.pathname === '/api/stock-log/reconcile') {
      return erpStockLogReconcile(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/notes/shadow/sync') {
      return erpNotesShadowSync(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/notes/shadow/list') {
      return erpNotesShadowList(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/notes/history') {
      return erpNoteHistoryRead(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/notes/quality-target') {
      return erpQualityNoteTarget(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/notes/operation-receipt') {
      return erpNoteOperationReceipt(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/notes/shadow/summary') {
      return erpNotesShadowSummary(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/notes/shadow/delete') {
      return erpNotesShadowDelete(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/notes/write') {
      return erpNotesPrimaryWrite(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/shopee/transfer') {
      return erpShopeeTransfer(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/assembly/complete') {
      return erpAssemblyComplete(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/orders/update') return crmShipment(request,env,cors);
    if (request.method === 'POST' && url.pathname === '/api/orders/create') {
      return erpB2bOrderCreate(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/orders/list') {
      return erpB2bOrderList(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/video-library/list') {
      return erpVideoLibraryList(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/health/public') {
      return erpPublicHealth(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/health/supabase-usage') {
      return erpSupabaseUsage(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/reliability/mirror/enqueue') {
      return erpMirrorJobEnqueue(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/reliability/mirror/list') {
      return erpMirrorJobList(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/reliability/mirror/complete') {
      return erpMirrorJobComplete(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/reliability/mirror/fail') {
      return erpMirrorJobFail(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/reliability/summary') {
      return erpReliabilitySummary(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/corder/number-state') {
      return erpCorderNumberState(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/corder/number-reserve') {
      return erpCorderNumberReserve(request, env, cors);
    }
    if (request.method === 'GET' && url.pathname === '/api/corder/identity-check') {
      return erpCorderIdentityCheck(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/corder/resume') {
      return erpCorderResume(request, env, cors);
    }
    if (['GET','POST'].includes(request.method) && url.pathname === '/api/corder/reversal') {
      return erpCorderReversal(request, env, cors);
    }
    if (request.method === 'POST' && url.pathname === '/api/corder/number-set') {
      return erpCorderNumberSet(request, env, cors);
    }

    const ct = request.headers.get('Content-Type') || '';

    // ── Excel 解密 / Notion 圖片上傳路由 ──
    if (ct.includes('multipart/form-data')) {
      try {
        const fd = await request.formData();
        const action = fd.get('action') || '';
        const uploadRole = cleanText(request.headers.get('X-ERP-Role') || fd.get('role') || '').toLowerCase();

        // ── 品檢照片上傳到 Notion ──
        if (action === 'notionFileUpload') {
          const token = fd.get('token');
          const file = fd.get('file');

          if (!token) return resp400(cors, 'Missing token');
          if (['viewer','production'].includes(uploadRole) || (uploadRole === 'ai' && fd.get('scope') !== 'notes')) {
            return new Response(JSON.stringify({error: '檢視角色僅供查看，Worker 已阻擋檔案寫入'}), {status: 403, headers: jh(cors)});
          }
          if (!file) return resp400(cors, 'No file provided');
          if (typeof file.size !== 'number' || file.size <= 0) {
            return resp400(cors, 'Empty file is not allowed');
          }
          if (file.size > NOTION_DIRECT_UPLOAD_MAX_BYTES) {
            return new Response(JSON.stringify({
              error: 'File exceeds the 20MB direct-upload limit',
              code: 'FILE_TOO_LARGE',
              max_bytes: NOTION_DIRECT_UPLOAD_MAX_BYTES,
            }), { status: 413, headers: jh(cors) });
          }

          const notionHeaders = {
            'Authorization': `Bearer ${token}`,
            'Notion-Version': '2026-03-11',
          };

          const createRes = await fetchWithRetry(() =>
            fetch('https://api.notion.com/v1/file_uploads', {
              method: 'POST',
              headers: {
                ...notionHeaders,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({}),
            })
          );

          const upload = await responseJson(createRes);
          if (!createRes.ok || upload.object === 'error') {
            return new Response(JSON.stringify({
              error: upload.message || 'Create file upload failed',
              detail: upload,
            }), {
              status: createRes.status,
              headers: jh(cors),
            });
          }

          const sendUrl = upload.upload_url || `https://api.notion.com/v1/file_uploads/${upload.id}/send`;
          const sendRes = await fetchWithRetry(() => {
            const sendData = new FormData();
            sendData.append('file', file, file.name || 'attachment');
            return fetch(sendUrl, {
              method: 'POST',
              headers: notionHeaders,
              body: sendData,
            });
          }
          );

          const sent = await responseJson(sendRes);
          if (!sendRes.ok || sent.object === 'error') {
            return new Response(JSON.stringify({
              error: sent.message || 'Send file upload failed',
              detail: sent,
            }), {
              status: sendRes.status,
              headers: jh(cors),
            });
          }

          return respOK(cors, {
            id: sent.id || upload.id,
            status: sent.status,
            filename: sent.filename || file.name || 'qc-photo.jpg',
            content_type: sent.content_type || file.type || 'image/jpeg',
            file: {
              type: 'file_upload',
              name: sent.filename || file.name || 'qc-photo.jpg',
              file_upload: { id: sent.id || upload.id },
            },
          });
        }

        // ── Excel 解密路由：原本功能保留 ──
        const file = fd.get('file');
        const pw = fd.get('password') || '576313';
        if (!file) return resp400(cors, 'No file provided');

        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);

        if (bytes[0] !== 0xD0 || bytes[1] !== 0xCF || bytes[2] !== 0x11 || bytes[3] !== 0xE0) {
          return respOK(cors, { base64: u8b64(bytes), encrypted: false });
        }

        const dec = await decryptECMA376Standard(bytes, pw);
        if (!dec) return resp400(cors, '解密失敗，密碼可能有誤');

        return respOK(cors, { base64: u8b64(new Uint8Array(dec)), encrypted: true });
      } catch (e) {
        return resp500(cors, e.message);
      }
    }

    // ── Notion API 代理 ──
    try {
      const { token, role, method, endpoint, body, scope, noteKey, downloadUrl, notionVersion, cacheEpoch, erp_operation_id } = await request.json();
      const notionVersionHeader = notionVersion || '2022-06-28';

      if (downloadUrl) {
        const r = await fetch(downloadUrl, {
          headers: {
            'Authorization': `Bearer ${token}`,
            'Notion-Version': notionVersionHeader,
          },
        });

        return new Response(await r.arrayBuffer(), {
          headers: {
            ...cors,
            'Content-Type': r.headers.get('Content-Type') || 'application/octet-stream',
          },
        });
      }

      const normalizedMethod = String(method || 'GET').toUpperCase();
      const endpointPath=String(endpoint||'').split('?')[0];
      if (scope === 'production_schedule' && normalizedMethod === 'PATCH') {
        return await guardedProductionScheduleUpdate(env, cors, {token, role, endpoint, body});
      }

      if (['PATCH', 'DELETE'].includes(normalizedMethod) || (normalizedMethod === 'POST' && !/\/query(?:\?|$)/.test(endpoint || '') && endpoint !== 'search')) {
        if (['viewer','production'].includes(cleanText(role).toLowerCase()) ||
            (cleanText(role).toLowerCase() === 'ai' && !(await aiNoteProxyMutationAllowed(normalizedMethod, endpoint, body, scope, token)))) {
          return new Response(JSON.stringify({error: '檢視角色僅供查看，Worker 已阻擋寫入'}), {status: 403, headers: jh(cors)});
        }
        if (!(await erpNoteHistoryProxyAllowed(env, normalizedMethod, endpoint, body, noteKey, token))) {
          return erpNoteHistoryConflict(cors);
        }
      }
      if(normalizedMethod==='DELETE'&&/^blocks\/(?:[0-9a-f]{32}|[0-9a-f-]{36})$/i.test(endpointPath)){
        const target=endpointPath.split('/')[1];let page;
        try{page=await corderRecoveryNotion(token,target);}catch(error){if(![400,404].includes(error.notionStatus))throw error;}
        if(canonicalNotionId(page?.parent?.database_id)===canonicalNotionId(BOARD_DB.orders)){
          return new Response(JSON.stringify({object:'error',message:'請從 ERP 原訂單使用刪除或取消，先核對領料與回料。'}),{status:409,headers:jh(cors)});
        }
      }
      if(normalizedMethod==='POST'&&/^\/?pages\/?$/.test(endpointPath)&&
        [canonicalNotionId(BOARD_DB.orders),'bf774ae7f7a84748978f2b3da11bd8b1'].includes(canonicalNotionId(body?.parent?.database_id||body?.parent?.data_source_id))){
        const props=body.properties||{},kind=props['訂單類型']?.select?.name;
        if(!['半成品','蝦皮','組立單'].includes(kind)){
          const problem=await verifySaleEvidence(props,token,scope==='domestic_customer_pending')||await verifyPricedLine(env,props);
          if(problem)return Response.json({object:'error',code:'order_rejected_before_write',message:problem},{status:400,headers:cors});
          const no=orderTitle(props);
          const guard=env.PRODUCTION_SCHEDULE_GUARD;
          if(!guard||!no)return Response.json({object:'error',code:'order_rejected_before_write',message:'請確認訂單號和連線，再送出。'},{status:400,headers:cors});
          const stub=guard.get(guard.idFromName('crm-number:v1:'+await sha256Short(no)));
          const reply=await stub.fetch('https://erp-internal/erp-sale',{method:'POST',body:JSON.stringify({body,token,notionVersionHeader})});
          return new Response(reply.body,{status:reply.status,headers:{...jh(cors),'Cache-Control':'no-store'}});
        }
      }
      const orderFields=['下單日期','客戶編號','客戶主檔ID','狀態','訂購數量','成品','訂單類型','出貨批次','實際出貨日','訂單號','客戶名稱','產品單價','交易幣別','建單料號','零價原因'];
      if(normalizedMethod==='PATCH'&&/^(?:pages|blocks)\/(?:[0-9a-f]{32}|[0-9a-f-]{36})$/i.test(endpointPath)&&
        (body?.archived===true||body?.in_trash===true||orderFields.some(field=>Object.hasOwn(body?.properties||{},field)))){
        const rawId=endpointPath.split('/')[1],hex=canonicalNotionId(rawId);
        const originalId=hex.replace(/^(........)(....)(....)(....)(............)$/,'$1-$2-$3-$4-$5');let originalPage;
        try{originalPage=await corderRecoveryNotion(token,originalId);}catch(error){if(![400,404].includes(error.notionStatus))throw error;}
        if(canonicalNotionId(originalPage?.parent?.database_id)===canonicalNotionId(BOARD_DB.orders)){
          if(!workstationId.test(erp_operation_id||''))return new Response(JSON.stringify({object:'error',message:'訂單保護已更新，請重新整理後再操作。'}),{status:409,headers:jh(cors)});
          return guardedOrderOperation(request,env,cors,originalId,'proxy',{token,role,method:normalizedMethod,endpoint:'pages/'+originalId,body,notionVersionHeader,erp_operation_id});
        }
      }
      const cacheable = normalizedMethod === 'GET' || (normalizedMethod === 'POST' && /\/query(?:\?|$)/.test(endpoint || ''));
      const cacheKey = cacheable
        ? await notionReadCacheKey(request.url, token, normalizedMethod, endpoint, body, notionVersionHeader, cacheEpoch)
        : null;
      if (cacheKey) {
        const cached = await caches.default.match(cacheKey);
        if (cached) return withProxyHeaders(cached, cors, 'HIT');
      }

      const opts = {
        method: normalizedMethod,
        headers: {
          'Authorization': `Bearer ${token}`,
          'Notion-Version': notionVersionHeader,
          'Content-Type': 'application/json',
        },
      };

      if (body && method !== 'GET') opts.body = JSON.stringify(body);

      const res = await fetch(`https://api.notion.com/v1/${endpoint}`, opts);
      const responseText = await res.text();
      const response = new Response(responseText, {
        status: res.status,
        headers: {
          ...cors,
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          'X-ERP-Cache': cacheKey ? 'MISS' : 'BYPASS',
        },
      });
      if (cacheKey && res.ok) {
        const cacheResponse = new Response(responseText, {
          status: res.status,
          headers: {'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=30'},
        });
        await caches.default.put(cacheKey, cacheResponse);
      }
      return response;
    } catch (e) {
      return resp500(cors, e.message);
    }
  }
};const jh = (c) => ({ ...c, 'Content-Type': 'application/json' });
const respOK  = (c,d) => new Response(JSON.stringify(d), { headers: jh(c) });
const resp400 = (c,e) => new Response(JSON.stringify({error:e}), { status:400, headers:jh(c) });
const resp500 = (c,e) => new Response(JSON.stringify({error:e}), { status:500, headers:jh(c) });
const NOTION_DIRECT_UPLOAD_MAX_BYTES = 20 * 1024 * 1024;
const RETRYABLE_UPSTREAM_STATUSES = new Set([429, 500, 502, 503, 504]);
const ERP_WORKER_SOURCE_VERSION = '2026-08-19-worker-integrity-v1';

const erpDelay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function responseJson(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { message: text.slice(0, 500) };
  }
}

async function erpWorkerVersion(request, env, cors) {
  return respOK(cors, {
    ok: true,
    worker: 'green-wave-c22f',
    source_version: ERP_WORKER_SOURCE_VERSION,
    deploy_sha: cleanText(env.ERP_DEPLOY_SHA || ''),
    deploy_ref: cleanText(env.ERP_DEPLOY_REF || ''),
    checked_at: taipeiISOString(),
  });
}

async function fetchWithRetry(makeRequest, maxAttempts = 4) {
  let lastError = null;
  let lastResponse = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const response = await makeRequest(attempt);
      lastResponse = response;
      if (!RETRYABLE_UPSTREAM_STATUSES.has(response.status) || attempt === maxAttempts - 1) {
        return response;
      }
      const retryAfter = Number(response.headers.get('Retry-After') || 0);
      const waitMs = retryAfter > 0
        ? Math.min(retryAfter * 1000, 8000)
        : Math.min(400 * (2 ** attempt), 4000);
      await erpDelay(waitMs);
    } catch (error) {
      lastError = error;
      if (attempt === maxAttempts - 1) throw error;
      await erpDelay(Math.min(400 * (2 ** attempt), 4000));
    }
  }
  if (lastResponse) return lastResponse;
  throw lastError || new Error('Upstream request failed');
}

async function notionReadCacheKey(workerUrl, token, method, endpoint, body, notionVersion, cacheEpoch) {
  const tokenBytes = new TextEncoder().encode(String(token || ''));
  const tokenHash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', tokenBytes))]
    .slice(0, 12)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const payload = JSON.stringify({ tokenHash, method, endpoint, body: body || null, notionVersion, cacheEpoch: Number(cacheEpoch) || 0 });
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload)))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const url = new URL(workerUrl);
  url.pathname = '/__notion_read_cache__/' + digest;
  url.search = '';
  return new Request(url.toString(), { method: 'GET' });
}

function withProxyHeaders(response, cors, cacheState) {
  const headers = new Headers(response.headers);
  Object.entries(cors).forEach(([key, value]) => headers.set(key, value));
  headers.set('Cache-Control', 'no-store');
  headers.set('X-ERP-Cache', cacheState);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

const PRODUCTION_SCHEDULE_FIELDS = ['排程名稱','類型','優先級','負責人','關聯訂單號','備註','狀態','開始日期','結束日期'];
const scheduleWriteError = (status, code, message) =>
  Response.json({object:'error', status, code, message}, {status, headers:{'Cache-Control':'no-store'}});

async function guardedProductionScheduleUpdate(env, cors, {token, role, endpoint, body}) {
  const rawId = /^pages\/([0-9a-f-]+)$/i.exec(endpoint || '')?.[1];
  const id = canonicalNotionId(rawId);
  const properties = body?.properties;
  const expected = body?.expected_properties;
  const fields = Object.keys(properties || {});
  const deny = (status, code, message) => withProxyHeaders(scheduleWriteError(status, code, message), cors, 'BYPASS');
  if (typeof token !== 'string' || !token.trim()) {
    return deny(401, 'schedule_unauthorized', '請重新登入後再修改排程。');
  }
  if (!['vic','manager','warehouse'].includes(cleanText(role).toLowerCase())) {
    return deny(403, 'schedule_role_denied', '此角色無法修改生產排程。');
  }
  if (!/^(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(rawId || '') ||
      !fields.length || fields.some(field => !PRODUCTION_SCHEDULE_FIELDS.includes(field))) {
    return deny(400, 'schedule_invalid_update', '排程或修改欄位不正確。請重新開啟該排程。');
  }
  if (typeof body.expected_last_edited_time !== 'string' ||
      !Number.isFinite(Date.parse(body.expected_last_edited_time)) ||
      !expected || Object.keys(expected).length !== fields.length || fields.some(field => !Object.hasOwn(expected, field))) {
    return deny(428, 'schedule_version_required', '缺少排程版本。請重新整理 ERP 再編輯。');
  }
  if (!env.PRODUCTION_SCHEDULE_GUARD) {
    return deny(503, 'schedule_source_unavailable', '排程寫入服務暫時無法使用。');
  }
  const namespace = env.PRODUCTION_SCHEDULE_GUARD;
  const target = namespace.get(namespace.idFromName(id));
  const response = await target.fetch('https://schedule.internal/update', {
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({id, token, properties, expected, editedAt:body.expected_last_edited_time}),
  });
  return withProxyHeaders(response, cors, 'BYPASS');
}

function stableScheduleValue(value) {
  if (Array.isArray(value)) return value.map(stableScheduleValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableScheduleValue(value[key])]));
  }
  return value;
}

function productionSchedulePage(page, id) {
  return page?.object === 'page' && canonicalNotionId(page.id) === id && !page.archived && !page.in_trash &&
    !page.is_archived && canonicalNotionId(page.parent?.database_id || page.parent?.data_source_id) === canonicalNotionId(BOARD_DB.schedule);
}

async function productionScheduleFingerprint(page) {
  const state = PRODUCTION_SCHEDULE_FIELDS.map(field => stableScheduleValue(page.properties?.[field] ?? null));
  const bytes = new TextEncoder().encode(JSON.stringify([page.last_edited_time, state]));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
}

function schedulePropertyMatches(actual, proposed) {
  if (!proposed || typeof proposed !== 'object') return false;
  if (Object.hasOwn(proposed, 'select')) return (actual?.select?.name ?? null) === (proposed.select?.name ?? null);
  if (Object.hasOwn(proposed, 'date')) return (actual?.date?.start ?? null) === (proposed.date?.start ?? null);
  const kind = Array.isArray(proposed.title) ? 'title' : 'rich_text';
  if (!Array.isArray(proposed[kind]) || !Array.isArray(actual?.[kind])) return false;
  const text = entries => entries.map(entry => entry.plain_text ?? entry.text?.content ?? '').join('');
  return text(actual[kind]) === text(proposed[kind]);
}

async function scheduleNotionPage(id, token, properties) {
  return fetch("https://api.notion.com/v1/pages/"+id, {
    method:properties ? 'PATCH' : 'GET',
    headers:{'Authorization':'Bearer '+token,'Notion-Version':'2022-06-28','Content-Type':'application/json'},
    ...(properties ? {body:JSON.stringify({properties})} : {}),
    signal:AbortSignal.timeout(5000),
  });
}

// One object per Notion page. Claims in memory cover concurrent fetches, and the
// durable fingerprint blocks replay of the prior snapshot after an uncertain PATCH or instance restart.
export class ProductionScheduleGuard {
  constructor(state,env) {
    this.storage = state.storage;
    this.env = env;
    this.writing = false;
  }

  async alarm(){
    if(await this.storage.get('erpMaintenanceClock')){
      const maintenance=await import('./erp-maintenance-cron.mjs');
      return maintenance.step(this.storage,maintenance.dependencies(this.env,supabaseFetch,buildStockLogReconcilePlan,isStockLogTestRow));
    }
    await runWorkstationClocks(this.storage);
  }

  async fetch(request) {
    const url=new URL(request.url);
    if(url.hostname==='internal'&&url.pathname==='/supply-watch')return supplyWatch(this.storage,this.env,request);
    if(url.hostname==='internal'&&url.pathname.startsWith('/maintenance/')){
      if(url.pathname==='/maintenance/sweep' && request.method==='POST' && url.searchParams.get('job')==='mirror'){
        const sync=await import('./erp-cloud-sync.mjs');
        return Response.json(await sync.sweep(this.storage,Number(url.searchParams.get('t')),{
          context:()=>getSupabaseInventoryContext(this.env),
          db:(path,opts)=>supabaseFetch(this.env,path,opts),
          protectedNote:j=>historicalNotesMirrorJob(this.env,j.dedupe_key,j),
          isTest:isStockLogTestRow,token:this.env.NOTION_TOKEN
        }));
      }
      const maintenance=await import('./erp-maintenance-cron.mjs');
      return Response.json(await maintenance.receive(this.storage,url,this.env));
    }
    if(url.pathname==='/crm-claim'){
      const signature=await request.text();
      if(this.claiming)return new Response(null,{status:409});
      this.claiming=true;
      try{
        const old=await this.storage.get('signature');
        if(old&&old!==signature)return new Response(null,{status:409});
        if(!old)await this.storage.put('signature',signature);
        return new Response(null);
      }finally{this.claiming=false;}
    }
    if(url.pathname==='/crm-create')return guardedCrmCreate(this,await request.json());
    if(url.pathname==='/erp-sale')return guardedErpSale(this,await request.json());
    if(url.pathname==='/order-operation')return this.orderOperation(request);
    if(url.pathname==='/workstation')return workstationStorage(request,this.storage);
    if(url.pathname==='/wi-drive')return instructionDriveStorage(request,this.storage);
    if(url.pathname==='/instructions')return instructionStorage(request,this.storage);
    if(url.pathname==='/instruction-feedback')return instructionFeedbackStorage(request,this.storage);
    if(url.pathname==='/staff-outings')return staffOutingsStorage(request,this.storage);
    if(url.pathname==='/ess')return employeeStorage(request,this.storage,BOARD_DB,
      this.env.NOTION_TOKEN||this.env.ERP_NOTION_TOKEN||this.env.WORKSTATION_NOTION_TOKEN,notionQueryAll);
    if(url.pathname==='/manager'){
      this.managerWorkspace??=createManagerPilot({sql:this.storage.sql,
        transactionSync:callback=>this.storage.transactionSync(callback)},{formal:true});
      return this.managerWorkspace.handleFormal(await request.json());
    }
    if(url.pathname.startsWith('/manager-pilot/')){
      this.managerPilot??=createManagerPilot({sql:this.storage.sql,transactionSync:callback=>this.storage.transactionSync(callback)});
      const route=new URL(url.pathname.slice('/manager-pilot'.length)+url.search,'https://manager-pilot.internal');
      return this.managerPilot.handle(new Request(route,request),request.headers.get('X-ERP-Role'));
    }
    if (this.writing) {
      return scheduleWriteError(409, 'schedule_busy', '另一筆排程修改正在儲存。請等候後重新核對。');
    }
    this.writing = true;
    try {
      const {id, token, properties, expected, editedAt} = await request.json();
      const read = await scheduleNotionPage(id, token).catch(() => null);
      if (read?.status === 401 || read?.status === 403) {
        return scheduleWriteError(read.status, 'schedule_unauthorized', '目前帳號無法存取排程。');
      }
      if (!read?.ok && read?.status !== 404) {
        return scheduleWriteError(503, 'schedule_source_unavailable', '暫時無法核對最新排程，這次沒有送出修改。');
      }
      const page = await read.json().catch(() => null);
      if (!productionSchedulePage(page, id) || typeof page.last_edited_time !== 'string') {
        return scheduleWriteError(404, 'schedule_source_unavailable', '找不到原排程或排程已封存。');
      }
      const stale = page.last_edited_time !== editedAt || Object.keys(properties).some(field =>
        JSON.stringify(stableScheduleValue(page.properties?.[field] ?? null)) !== JSON.stringify(stableScheduleValue(expected[field])));
      if (stale) {
        return scheduleWriteError(409, 'schedule_version_conflict', '排程已由其他人更新。請核對最新資料再儲存。');
      }

      const before = await productionScheduleFingerprint(page);
      const previous = await this.storage.get('last-write-base');
      if (previous === before) {
        return scheduleWriteError(409, 'schedule_pending_confirmation', '排程正在等待前一次寫入的資料確認。請重新讀取原排程。');
      }
      await this.storage.put('last-write-base', before);
      const patch = await scheduleNotionPage(id, token, properties).catch(() => null);
      if (patch && [400,401,403,404,422,429].includes(patch.status)) {
        if (previous) await this.storage.put('last-write-base', previous);
        else await this.storage.delete('last-write-base');
        return scheduleWriteError(patch.status, 'schedule_write_rejected', 'Notion 未接受這次排程修改。');
      }
      const saved = patch?.ok ? await patch.json().catch(() => null) : null;
      if (!productionSchedulePage(saved, id) ||
          !Object.entries(properties).every(([field, proposed]) => schedulePropertyMatches(saved.properties?.[field], proposed)) ||
          await productionScheduleFingerprint(saved) === before) {
        return scheduleWriteError(503, 'schedule_write_unknown', '排程儲存結果尚未確認。請核對原排程，避免重送。');
      }
      return Response.json(saved, {headers:{'Cache-Control':'no-store'}});
    } finally {
      this.writing = false;
    }
  }

  async orderOperation(request){
    const input=await request.json();
    const cors={'Access-Control-Allow-Origin':'*','Cache-Control':'no-store'};
    this.orderGate??=new OrderGate(this.storage);
    let direct;
    const canResumeReversal=input.kind==='stock'&&['issue_components','reverse_picking','reverse_stockin'].includes(input.body?.action);
    const proxyClose=input.kind==='proxy'&&(input.body?.body?.archived===true||input.body?.body?.in_trash===true||input.body?.body?.properties?.['狀態']?.select?.name==='取消');
    const canResumeClose=(input.kind==='stock'&&['cancel','archive'].includes(input.body?.action))||proxyClose;
    const stockRequest=()=>new Request(input.url,{method:'POST',headers:input.headers,body:JSON.stringify(input.body)});
    const recordResult=input.kind==='proxy'||input.kind==='crmShipment';
    const result=await this.orderGate.run({key:input.key,signature:input.signature,cacheResult:recordResult,
      // Reversal uses the original transaction's atomic idempotency key. Its
      // exact-receipt readback is safe to resume; a Notion status PATCH is not.
      reconcile:input.kind==='returnRequest'?async()=>{
        direct=await erpPickingReturnRequest(stockRequest(),this.env,cors,input.body.orderId,true);
        return direct.ok?{state:'confirmed',proof:'operation-settled'}:{state:'unknown'};
      }:input.kind==='shipmentBatch'?async()=>{
        direct=await writeShipmentBatch(input.body,input.headers,this.env,cors,true);
        return direct.ok?{state:'confirmed',proof:'operation-settled'}:{state:'unknown'};
      }:input.kind==='workstation'&&input.body?.type==='mark-issued'?async()=>{
        // Only re-read the original order and proof. Never repeat a pending status PATCH.
        direct=await erpWorkstation(stockRequest(),this.env,cors,new URL(input.url),true,true);
        return direct.ok?{state:'confirmed',proof:'operation-settled'}:{state:'unknown'};
      }:canResumeReversal||canResumeClose?async()=>{
        direct=proxyClose?await guardedOrderProxy(input.body,this.env,cors):await erpOrderStockAction(stockRequest(),this.env,cors,true);
        return direct.ok?{state:'confirmed',proof:canResumeClose?'safe-terminal-fence':'operation-settled',
          value:canResumeClose?{status:direct.status,body:await direct.clone().text()}:undefined}:{state:'unknown'};
      }:undefined,
      execute:async()=>{
        if(input.kind==='returnRequest')direct=await erpPickingReturnRequest(stockRequest(),this.env,cors,input.body.orderId);
        else if(input.kind==='shipmentBatch')direct=await writeShipmentBatch(input.body,input.headers,this.env,cors);
        else if(input.kind==='crmShipment')direct=await writeCrmShipment(input.body,input.headers.Authorization.slice(7),cors);
        else if(input.kind==='proxy')direct=await guardedOrderProxy(input.body,this.env,cors);
        else{
          const req=new Request(input.url,{method:'POST',headers:input.headers,body:JSON.stringify(input.body)});
          direct=input.kind==='workstation'?
            await erpWorkstation(req,this.env,cors,new URL(input.url),true):
            await erpOrderStockAction(req,this.env,cors,true);
        }
        if(direct.ok)return {state:'confirmed',value:recordResult?{status:direct.status,body:await direct.clone().text()}:undefined};
        const failure=await direct.clone().json().catch(()=>null);
        if(input.kind==='workstation'&&input.body?.type==='handoff'&&failure?.code==='handoff_source_changed')return {state:'confirmed'};
        if(failure?.code==='order_rejected_before_write'||failure?.startConflict?.receipt)return {state:'rejected-before-write'};
        // Only an authentication/format failure is certainly before mutation.
        if([400,401,403,404,405,413,415,429].includes(direct.status))return {state:'rejected-before-write'};
        return {state:'unknown'};
      }});
    if(direct&&result.state!=='pending')return direct;
    if(direct&&result.state==='pending')return Response.json({ok:false,code:'order_operation_pending',
      error:'原單操作結果尚未確認，系統已暫停這張單的後續修改。請保留原回執，聯繫管理人員核對。'},
      {status:409,headers:cors});
    if(result.replayed){
      if(input.kind==='crmShipment')return writeCrmShipment(input.body,input.headers.Authorization.slice(7),cors,true);
      if(input.kind==='proxy'&&!(await guardedProxyReplayMatches(input.body)))return Response.json({object:'error',code:'order_replay_changed',
        message:'先前操作已記錄，但原訂單後來已有變更。請重新讀取並核對，勿直接重送。'},{status:409,headers:cors});
      return new Response(result.value.body,{status:result.value.status,headers:{...cors,'Content-Type':'application/json'}});
    }
    return Response.json({error:result.state==='busy'?'這張訂單正在處理，請稍後重新讀取。':result.state==='closed'?'這張訂單已取消或封存；如需恢復，請聯繫管理人員核對。':'原單操作結果待核對，請保留原回執並聯繫管理人員。',code:'order_operation_'+result.state},
      {status:409,headers:cors});
  }
}

const BOARD_DB = {
  materials: '43d801b4-a787-4101-bd12-d8b8199385c7',
  orders: '50b7ce68-437e-431f-9a4f-a0d0d65a7b25',
  inbound: 'cff100a4-ddcd-4bda-b8d7-57d44c4b3ce4',
  corders: '64d6326e-c82a-4f5f-bccc-b34833f823c3',
  leave: '897e8784-4c2d-452c-a045-c568e175e6d5',
  leaveStats: '55e54d96-4c08-48a5-b3b7-7ede813abe15',
  schedule: 'c66f324d-59c6-4276-bdc5-b0ec915c9c20',
};

function workstationArrivals(outlook,id){
  return outlook?supplyForOrder(outlook,id).map(x=>({
    sku:x.sku,label:x.fulfillment.label,late:x.fulfillment.risks.length>0,eta:x.stock_at,stocked:x.fulfillment.state==='stocked'
  })):null;
}
const workstationFloorStatus=status=>['待排程','待生產','生產中'].includes(status);
const workstationOpenStatuses=['待領料','待排程','生產中','待檢驗','待出貨'];

async function guardedOrderOperation(request,env,cors,orderId,kind,body){
  const canonical=canonicalNotionId(orderId);
  if(!/^[0-9a-f]{32}$/.test(canonical))return Response.json({error:'缺少有效的原訂單 ID。'},{status:400,headers:cors});
  if(!env.PRODUCTION_SCHEDULE_GUARD)return Response.json({error:'原單保護服務暫時無法使用，未送出操作。'},{status:503,headers:cors});
  const signatureBody=kind==='stock'&&['reverse_picking','reverse_stockin','cancel','archive'].includes(body.action)?
    {order_id:body.order_id,action:body.action}:kind==='proxy'?
      {role:body.role,method:body.method,endpoint:body.endpoint,body:body.body,notionVersionHeader:body.notionVersionHeader}:body;
  const signature=await sha256Short(JSON.stringify({kind,url:request.url,role:request.headers.get('X-ERP-Role')||'',body:signatureBody}));
  const operation=typeof body.requestId==='string'&&workstationId.test(body.requestId)?body.requestId:
    typeof body.erp_operation_id==='string'&&workstationId.test(body.erp_operation_id)?body.erp_operation_id:signature;
  const stub=env.PRODUCTION_SCHEDULE_GUARD.get(env.PRODUCTION_SCHEDULE_GUARD.idFromName('erp-order-operation:v1:'+canonical));
  const headers={'Content-Type':'application/json','Authorization':request.headers.get('Authorization')||'',
    'X-ERP-Role':request.headers.get('X-ERP-Role')||''};
  return stub.fetch('https://erp-internal/order-operation',{method:'POST',body:JSON.stringify({kind,key:operation,signature,
    url:request.url,headers,body})});
}

async function guardedOrderProxy(input,env,cors){
  const {token,role,endpoint,body,notionVersionHeader}=input;
  const hex=canonicalNotionId(endpoint.split('/')[1]);
  const orderId=hex.replace(/^(........)(....)(....)(....)(............)$/,'$1-$2-$3-$4-$5');
  let page;
  try{page=await corderRecoveryNotion(token,orderId);}catch{return Response.json({object:'error',code:'order_rejected_before_write',message:'暫時無法讀取原訂單，尚未送出修改，請稍後重試。'},{status:503,headers:cors});}
  if(canonicalNotionId(page.parent?.database_id)!==canonicalNotionId(BOARD_DB.orders))return Response.json({object:'error',code:'order_rejected_before_write',message:'原訂單來源已變更，請重新讀取。'},{status:409,headers:cors});
  const next=body?.properties?.['狀態']?.select?.name;
  const fields=body?.properties||{};
  const original=page.properties;
  if(['交易幣別','建單料號','零價原因'].some(k=>Object.hasOwn(fields,k)))
    return Response.json({object:'error',code:'order_rejected_before_write',message:'原單計價資料須沿用建單紀錄。'},{status:409,headers:cors});
  if(saleText(original,'交易幣別')&&(fields['產品單價']||fields['成品'])){
    const fail=message=>Response.json({object:'error',code:'order_rejected_before_write',message},{status:409,headers:cors});
    const price=(fields['產品單價']||original['產品單價'])?.number;
    const why=pricingProblem(price,saleText(original,'交易幣別'),saleText(original,'零價原因'));
    if(why)return fail(why);
    if(fields['成品']&&fields['成品'].relation?.length!==1)return fail('請選擇一個正式料號。');
    if(fields['成品']&&canonicalNotionId(fields['成品'].relation?.[0]?.id)!==canonicalNotionId(original['成品']?.relation?.[0]?.id)){
      const ref=fields['成品'].relation;
      const pageId=ref?.[0]?.id;
      if(ref?.length!==1||!isUuid(pageId))return fail('請重新選擇一個正式料號。');
      try{
        const {organization}=await getSupabaseInventoryContext(env);
        const rows=await supabaseFetch(env,'/rest/v1/materials?organization_id=eq.'+encodeURIComponent(organization.id)+'&archived_at=is.null&notion_page_id=eq.'+encodeURIComponent(pageId)+'&select=sku&limit=2');
        if(rows.length!==1||!rows[0].sku||!await pricedMaterial(env,rows[0].sku,pageId))return fail('找不到唯一料號，請重新選擇。');
        fields['建單料號']=priceText(rows[0].sku);
      }catch{return fail('料號查驗失敗，請重新讀取。');}
    }
  }
  if(['下單日期','客戶編號','客戶主檔ID'].some(k=>Object.hasOwn(fields,k))||
     ((saleText(original,'客戶主檔ID')||original['下單日期']?.date?.start)&&['客戶名稱','訂單類型'].some(k=>Object.hasOwn(fields,k)&&fields[k]?.select?.name!==original[k]?.select?.name))){
    return Response.json({object:'error',code:'order_rejected_before_write',message:'請保留原單的下單日期和客戶關聯。如需更正，請交管理員核對原始憑證。'},{status:409,headers:cors});
  }
  if(Object.hasOwn(fields,'出貨批次')||(page.properties?.['出貨批次']?.rich_text?.length&&(
    body.archived||body.in_trash||['狀態','實際出貨日','訂單類型'].some(k=>Object.hasOwn(fields,k))||
    fields['訂購數量']&&fields['訂購數量'].number!==page.properties['訂購數量']?.number||
    fields['成品']&&(fields['成品'].relation?.length!==1||fields['成品'].relation[0]?.id!==page.properties['成品']?.relation?.[0]?.id)||
    fields['訂單號']&&fields['訂單號'].title?.map(t=>t.text?.content).join('')!==workstationCandidate(page)?.number||
    fields['客戶名稱']&&fields['客戶名稱'].select?.name!==page.properties['客戶名稱']?.select?.name
  )))return Response.json({object:'error',code:'order_rejected_before_write',message:'請從原單「出貨」登記批次。已有出貨紀錄時不可直接改單、取消或結案。'},{status:409,headers:cors});
  if((page.archived||page.in_trash||page.properties?.['狀態']?.select?.name==='取消')&&next!=='取消'&&body?.archived!==true&&body?.in_trash!==true){
    return Response.json({object:'error',code:'order_rejected_before_write',message:'原訂單已取消或封存，請先核對原單。'},{status:409,headers:cors});
  }
  if(body?.archived===true||body?.in_trash===true||next==='取消'){
    if(Object.keys(body?.properties||{}).some(field=>field!=='狀態'))return Response.json({object:'error',code:'order_rejected_before_write',message:'取消或封存時請先分開儲存其他修改，再核對原單。'},{status:409,headers:cors});
    let proof;
    try{proof=await orderStockScope(env,token,orderId);}catch{return Response.json({object:'error',code:'order_rejected_before_write',message:'暫時無法核對原單交易，尚未取消或封存，請稍後重試。'},{status:503,headers:cors});}
    const req=new Request('https://erp-internal/api/orders/stock-action',{method:'POST',headers:{Authorization:`Bearer ${token}`,'X-ERP-Role':cleanText(role),'Content-Type':'application/json'},
      body:JSON.stringify({order_id:orderId,action:body?.archived===true||body?.in_trash===true?'archive':'cancel',expected_signature:proof.signature})});
    return erpOrderStockAction(req,env,cors,true);
  }
  const candidate=workstationCandidate(page);
  if(candidate?.kind==='assembly'&&['待領料','待排程','待生產','生產中'].includes(candidate.erpStatus)&&
     (next&&next!==candidate.erpStatus||body.properties?.['成品']||body.properties?.['訂購數量']||body.properties?.['訂單類型'])){
    const deny=message=>Response.json({object:'error',code:'order_rejected_before_write',message},{status:409,headers:cors});
    try{
      const ctx=await getSupabaseInventoryContext(env);
      const staged=await supabaseAll(env,'/rest/v1/pick_lists?organization_id=eq.'+ctx.organization.id+'&source_order_notion_page_id=eq.'+orderId+
        '&archived_at=is.null&source_payload->>mode=eq.staged608&select=id,status,source_payload');
      if(staged.some(p=>workstationActivePick(p)&&p.source_payload?.mode==='staged608')){
        const changed=body.properties?.['訂購數量']&&body.properties['訂購數量'].number!==candidate.planned||
          body.properties?.['成品']&&(body.properties['成品'].relation?.length!==1||body.properties['成品'].relation[0].id!==candidate.productId)||
          body.properties?.['訂單類型']&&body.properties['訂單類型'].select?.name!==propSelect(page.properties,'訂單類型');
        if(changed||next&&next!==candidate.erpStatus)return deny('此單已有分批實領，請由現場工單開工或送檢。若需改料或數量請先核對回料。');
      }
    }catch{return deny('分批領料暫時無法核對，請稍後重試。');}
  }
  const res=await fetch(`https://api.notion.com/v1/${endpoint}`,{method:'PATCH',headers:{Authorization:`Bearer ${token}`,'Notion-Version':notionVersionHeader,'Content-Type':'application/json'},body:JSON.stringify(body)});
  return new Response(await res.text(),{status:res.status,headers:{...cors,'Content-Type':'application/json','Cache-Control':'no-store'}});
}

async function guardedProxyReplayMatches(input){
  const id=input.endpoint.split('/')[1];let page;
  try{page=await corderRecoveryNotion(input.token,id);}catch{return false;}
  const body=input.body||{},requested=body.properties||{};
  if(body.archived===true||body.in_trash===true)return !!(page.archived||page.in_trash);
  const same=(actual,expected)=>{
    if(Object.hasOwn(expected,'select'))return (actual?.select?.name??null)===(expected.select?.name??null);
    if(Object.hasOwn(expected,'number'))return (actual?.number??null)===(expected.number??null);
    if(Array.isArray(expected.relation))return JSON.stringify((actual?.relation||[]).map(x=>canonicalNotionId(x.id)).sort())===JSON.stringify(expected.relation.map(x=>canonicalNotionId(x.id)).sort());
    if(Object.hasOwn(expected,'date'))return (actual?.date?.start??null)===(expected.date?.start??null)&&(actual?.date?.end??null)===(expected.date?.end??null);
    for(const type of ['title','rich_text'])if(Array.isArray(expected[type])){
      const text=items=>(items||[]).map(x=>x.plain_text??x.text?.content??'').join('');
      return text(actual?.[type])===text(expected[type]);
    }
    return false;
  };
  return Object.entries(requested).every(([key,value])=>same(page.properties?.[key],value));
}

function workstationCandidate(page) {
  const p=page?.properties||{};
  const title=entries=>(entries||[]).map(item=>item.plain_text||item.text?.content||'').join('').trim();
  const number=title(p['訂單號']?.title);
  const type=propSelect(p,'訂單類型').trim().toLowerCase();
  const sku=title(p['料件編號']?.rich_text)||title(p['料件編號']?.title);
  const refs=p['成品']?.relation||[];
  const isAssembly=['sfg','半成品'].includes(type)||(!type&&number.startsWith('SFG-'));
  const isShopee=['shopee','蝦皮'].includes(type)||(!type&&!isAssembly&&sku.startsWith('S-'));
  if(page?.object!=='page'||page.archived||page.in_trash||!workstationId.test(page.id||'')||
    canonicalNotionId(page.parent?.database_id)!==canonicalNotionId(BOARD_DB.orders)||isShopee)return null;
  const kind=isAssembly?'assembly':['domestic','國內'].includes(type)?'domestic':
    !type||['overseas','國外'].includes(type)?'overseas':'other';
  return {id:page.id.toLowerCase(),number,kind,erpStatus:propSelect(p,'狀態'),due:propDate(p,'交期'),created:page.created_time||'',
    planned:p['訂購數量']?.number,productId:refs.length===1&&!p['成品']?.has_more&&workstationId.test(refs[0]?.id||'')?refs[0].id:null,
    sku};
}

async function workstationOrderPages(token,statuses=workstationOpenStatuses) {
  const rows=new Map(),seen=new Set();
  let cursor;
  // Match actual Notion select options. 品檢異常 is an ERP-derived display state.
  do {
    const response=await fetch('https://api.notion.com/v1/databases/'+BOARD_DB.orders+'/query',{
      method:'POST',headers:{Authorization:'Bearer '+token,'Notion-Version':'2022-06-28','Content-Type':'application/json'},
      body:JSON.stringify({page_size:100,...(cursor?{start_cursor:cursor}:{}),
        filter:{or:statuses.map(equals=>({property:'狀態',select:{equals}}))}}),
      signal:AbortSignal.timeout(8000),
    });
    const data=await response.json();
    if(!response.ok||!Array.isArray(data.results))throw Error('無法讀取原訂單');
    for(const page of data.results){
      const order=workstationCandidate(page);
      if(order&&statuses.includes(order.erpStatus))rows.set(order.id,order);
    }
    if(!data.has_more)break;
    cursor=data.next_cursor;
    if(!cursor||seen.has(cursor))throw Error('原訂單讀取未完成');
    seen.add(cursor);
  }while(true);
  return [...rows.values()].sort((a,b)=>(a.due||'9999').localeCompare(b.due||'9999')||a.number.localeCompare(b.number));
}

async function runWorkstationQcSchedule(env){
  const token=cleanText(env.WORKSTATION_NOTION_TOKEN);
  if(!token)return;
  const {organization}=await getSupabaseInventoryContext(env);
  const binding=env.PRODUCTION_SCHEDULE_GUARD;
  const stub=binding.get(binding.idFromName('erp-workstation:v1:'+organization.id));
  const store=async payload=>{
    const res=await stub.fetch('https://erp-internal/workstation',{method:'POST',body:JSON.stringify({...payload,actorRole:'qc-cron'})});
    if(!res.ok)throw Error('Scheduled production QC did not complete');
    return res.json();
  };
  if(!(await store({kind:'qc-armed'})).armed)return;
  const orders=(await workstationOrderPages(token,['待排程','生產中'])).filter(row=>row.kind==='assembly');
  await store({kind:'qc-draw',orders});
}

const workstationActivePick=pick=>!['取消','已取消','已沖銷','已退料','作廢','封存','已封存'].includes(cleanText(pick.status));
const workstationIssuedPick=(pick,planned)=>workstationId.test(pick.id||'')&&
  ['已領料','已確認扣料'].includes(cleanText(pick.status))&&Number(pick.production_quantity)===planned;
const workstationIssuedItems=items=>items.length>0&&items.every(row=>Number(row.required_quantity)>0&&
  Number(row.required_quantity)===Number(row.picked_quantity));
const workstationMaterialReady=(materials,productId)=> {
  const matches=materials.filter(row=>row.notion_page_id===productId);
  return matches.length===1&&!!cleanText(matches[0].sku);
};

async function workstationSource(env,organizationId,order,{verifyIssue=false,context}={}) {
  const source={...order,organizationId,pickingId:null,pickingNumber:'',writable:false};
  if(order.erpStatus!=='待領料'&&!workstationFloorStatus(order.erpStatus)&&!(verifyIssue&&order.erpStatus==='待出貨'))return {...source,block:'原訂單已離開生產階段，僅供查閱。'};
  if(!order.productId||!Number.isSafeInteger(order.planned)||order.planned<=0) {
    return {...source,block:'原訂單數量或單一料件關聯待核對。'};
  }
  const org=encodeURIComponent(organizationId);
  const [materials,picks]=await Promise.all([
    supabaseFetch(env,`/rest/v1/materials?organization_id=eq.${org}&notion_page_id=eq.${encodeURIComponent(order.productId)}&archived_at=is.null&select=id,sku,notion_page_id&limit=2`),
    supabaseFetch(env,`/rest/v1/pick_lists?organization_id=eq.${org}&source_order_notion_page_id=eq.${order.id}&archived_at=is.null&select=id,status,pick_number,production_quantity,source_payload&limit=100`),
  ]);
  if(!Array.isArray(materials)||!Array.isArray(picks))throw Error('正式來源格式異常');
  if(!workstationMaterialReady(materials,order.productId))return {...source,block:'找不到唯一的正式物料，請核對料件主檔。'};
  source.sku=materials[0].sku;
  const active=picks.filter(workstationActivePick);
  if(picks.length>=100||active.length>1)return {...source,block:'有效領料單不唯一，請由倉管核對原領料。'};
  const pick=active[0];
  if(!pick)return {...source,block:'尚未找到此訂單的正式領料單。'};
  if(!workstationId.test(pick.id||''))return {...source,block:'原領料單識別異常，請由倉管核對。'};
  source.pickingId=pick.id;
  source.pickingNumber=pick.pick_number;
  const items=await supabaseAll(env,`/rest/v1/pick_items?organization_id=eq.${org}&pick_list_id=eq.${pick.id}&select=item_display,required_quantity,picked_quantity,material_id`);
  source.pickingItems=items.map(row=>({name:row.item_display||'',required:Number(row.required_quantity),picked:Number(row.picked_quantity)}));
  if(pick.source_payload?.mode==='staged608'){
    const meta=pick.source_payload;
    const fail={...source,block:'分批實領憑證、庫別或回料紀錄待核對，請回 ERP 原單確認。'};
    if(order.kind!=='assembly'||meta.parent!==materials[0].id||meta.warehouse!==context?.warehouse?.id)return fail;
    const receipts=await supabaseAll(env,'/rest/v1/inventory_transactions?organization_id=eq.'+org+'&source_id=eq.'+order.id+
      '&select=id,material_id,warehouse_id,quantity_delta,source_type,source_number&order=id');
    const ids=new Set(Object.values(meta.operations||{}).flatMap(op=>op.result.transactions));
    const totals=new Map();
    if(!receipts.length||receipts.length!==ids.size)return fail;
    for(const tx of receipts){
      if(!ids.delete(tx.id)||tx.source_type!=='order_pick_batch'||tx.warehouse_id!==meta.warehouse||
        tx.source_number!==pick.pick_number||!(Number(tx.quantity_delta)<0))return fail;
      totals.set(tx.material_id,(totals.get(tx.material_id)||0)-Math.round(Number(tx.quantity_delta)*10000));
    }
    for(const item of items){
      if((totals.get(item.material_id)||0)!==Math.round(Number(item.picked_quantity)*10000))return fail;
      totals.delete(item.material_id);
    }
    if(totals.size)return fail;
    const capacity=stagedCapacity(order,pick,items,materials[0].id);
    if(capacity!==null)return {...source,partial:true,capacity,issueConfirmed:true,writable:workstationFloorStatus(order.erpStatus),
      block:order.erpStatus==='待領料'?'部分已領，請先同步狀態。':''};
  }
  if(!workstationIssuedPick(pick,order.planned)) {
    const quantity=Number(pick.production_quantity);
    if(['已領料','已確認扣料'].includes(cleanText(pick.status))&&quantity!==order.planned){
      const recorded=Number.isSafeInteger(quantity)&&quantity>0?quantity+' 件':'待核對';
      return {...source,block:'領料單生產件數 '+recorded+'，原單 '+order.planned+' 件，請由倉管核對。'};
    }
    return {...source,block:'領料尚未完成或生產數量不一致，請由倉管核對。'};
  }
  if(!workstationIssuedItems(items)) {
    return {...source,block:'領料明細尚未全數確認，請由倉管核對。'};
  }
  if(verifyIssue&&['domestic','overseas'].includes(order.kind)&&cleanSku(source.sku).startsWith('S-')){
    // The confirmed picking snapshot is authoritative even if the BOM was later edited.
    const meta=pick.source_payload||{};
    if(meta.deduction_rule!=='s_sales_bom_v1'||meta.parent_material_id!==materials[0].id||
       Number(meta.order_quantity)!==order.planned||!['待領料','待排程','待出貨'].includes(order.erpStatus)){
      return {...source,block:'領料單與原單的 S- 料號或數量不符，請核對原領料單，不要重新扣料。'};
    }
    const moves=items.map(i=>({material_id:i.material_id,delta:-Number(i.picked_quantity)}));
    if(moves.some(i=>!i.material_id||!Number.isSafeInteger(-i.delta))||new Set(moves.map(i=>i.material_id)).size!==moves.length)
      return {...source,block:'S- 領料明細不完整，請核對原領料單。'};
    let receipts;
    try{receipts=await validateOrderPickBatch(env,context,order.id,pick.pick_number,moves,null);}
    catch{return {...source,block:'無法核實原單扣庫憑證，請倉管核對領料明細、庫別與回料紀錄，勿再次扣料。'};}
    if(!receipts?.length)return {...source,block:'缺少完整扣庫憑證，請核對原領料單。'};
    return {...source,issueConfirmed:true,directVerified:true,block:''};
  }
  if(order.erpStatus==='待出貨')return {...source,block:'原單已在待出貨。'};
  if(order.erpStatus==='待領料')return {...source,issueConfirmed:true,block:'領料已齊，請回原單同步領料後狀態。'};
  return {...source,writable:true,issueConfirmed:true,block:''};
}

async function workstationPlanMaterials(env,context,source){
  const {organization,warehouse}=context;
  const org=encodeURIComponent(organization.id);
  if(!source.productId||!Number.isSafeInteger(source.planned)||source.planned<=0){
    return {reason:'原訂單缺單一料件關聯或有效數量。'};
  }
  const parents=await supabaseAll(env,'/rest/v1/materials?organization_id=eq.'+org+
    '&notion_page_id=eq.'+source.productId+'&archived_at=is.null&select=id,sku');
  if(parents.length!==1||!cleanSku(parents[0].sku))return {reason:'正式料件關聯待核對。'};
  const parent=parents[0];
  let quantities;
  if(source.kind==='assembly'){
    const headers=await supabaseAll(env,'/rest/v1/bom_headers?organization_id=eq.'+org+
      '&parent_material_id=eq.'+parent.id+'&archived_at=is.null&select=id');
    if(headers.length!==1)return {reason:'請核對此組立單的有效 BOM。'};
    const items=await supabaseAll(env,'/rest/v1/bom_items?organization_id=eq.'+org+
      '&bom_header_id=eq.'+headers[0].id+'&select=component_material_id,quantity');
    if(!items.length||items.some(row=>row.component_material_id===parent.id))return {reason:'組立單缺有效 BOM 子件。'};
    quantities=items.map(row=>({material_id:row.component_material_id,quantity:Number(row.quantity)*source.planned}));
  }else if(cleanSku(parent.sku).startsWith('S-')){
    try{quantities=await sSalesExpectedItems(env,organization.id,{parent,quantity:source.planned});}
    catch{return {reason:'S- 訂單的正式 BOM 子件待核對。'};}
  }else quantities=[{material_id:parent.id,quantity:source.planned}];
  const needs=new Map();
  for(const row of quantities){
    const amount=Math.round(row.quantity*10000);
    const total=(needs.get(row.material_id)||0)+amount;
    if(!workstationId.test(row.material_id||'')||!Number.isSafeInteger(total)||amount<=0||
       Math.abs(row.quantity-amount/10000)>1e-8)return {reason:'BOM 用量或單位待核對。'};
    needs.set(row.material_id,total);
  }
  const ids=[...needs.keys()];
  const result=[];
  for(let offset=0;offset<ids.length;offset+=50){
    const group=ids.slice(offset,offset+50);
    const filter='&organization_id=eq.'+org;
    const [materials,balances]=await Promise.all([
      supabaseAll(env,'/rest/v1/materials?id=in.('+group.join(',')+')'+filter+'&archived_at=is.null&select=id,sku'),
      supabaseAll(env,'/rest/v1/inventory_balances?material_id=in.('+group.join(',')+')'+filter+
        '&warehouse_id=eq.'+encodeURIComponent(warehouse.id)+'&select=material_id,quantity'),
    ]);
    for(const id of group){
      const material=materials.find(row=>row.id===id);
      const rows=balances.filter(row=>row.material_id===id);
      if(!material||rows.length>1)return {reason:'BOM 料件或正式庫存資料待核對。'};
      const stock=Math.round(Number(rows[0]?.quantity??0)*10000);
      if(!Number.isSafeInteger(stock))return {reason:'正式庫存數量待核對。'};
      result.push({id,sku:material.sku,need:needs.get(id),stock});
    }
  }
  return {items:result};
}

async function workstationIssuedOrders(env,organizationId,orders){
  const ready=new Set();
  const org=encodeURIComponent(organizationId);
  for(let offset=0;offset<orders.length;offset+=50){
    const group=orders.slice(offset,offset+50);
    const picks=await supabaseAll(env,'/rest/v1/pick_lists?organization_id=eq.'+org+
      '&source_order_notion_page_id=in.('+group.map(order=>order.id).join(',')+
      ')&archived_at=is.null&select=id,source_order_notion_page_id,status,production_quantity');
    const qualified=[];
    for(const order of group){
      if(!order.productId||!Number.isSafeInteger(order.planned)||order.planned<=0)continue;
      const active=picks.filter(p=>p.source_order_notion_page_id===order.id&&workstationActivePick(p));
      if(active.length===1&&workstationIssuedPick(active[0],order.planned))qualified.push(active[0]);
    }
    if(!qualified.length)continue;
    const productByOrder=new Map(group.map(order=>[order.id,order.productId]));
    const products=[...new Set(qualified.map(pick=>productByOrder.get(pick.source_order_notion_page_id)))];
    const [items,materials]=await Promise.all([
      supabaseAll(env,'/rest/v1/pick_items?organization_id=eq.'+org+
        '&pick_list_id=in.('+qualified.map(p=>p.id).join(',')+')&select=pick_list_id,required_quantity,picked_quantity'),
      supabaseAll(env,'/rest/v1/materials?organization_id=eq.'+org+
        '&notion_page_id=in.('+products.join(',')+')&archived_at=is.null&select=notion_page_id,sku'),
    ]);
    for(const pick of qualified){
      const orderId=pick.source_order_notion_page_id;
      if(workstationMaterialReady(materials,productByOrder.get(orderId))&&
        workstationIssuedItems(items.filter(item=>item.pick_list_id===pick.id)))ready.add(orderId);
    }
  }
  return ready;
}

function readMaterialInputs(env,context) {
  const scope='&organization_id=eq.'+encodeURIComponent(context.organization.id);
  return Promise.all([
    supabaseAll(env,'/rest/v1/materials?archived_at=is.null&select=id,sku,notion_page_id&order=id'+scope),
    supabaseAll(env,'/rest/v1/inventory_balances?warehouse_id=eq.'+encodeURIComponent(context.warehouse.id)+'&select=material_id,quantity,reserved_quantity&order=material_id'+scope),
    supabaseAll(env,'/rest/v1/bom_headers?archived_at=is.null&select=id,parent_material_id&order=id'+scope),
    supabaseAll(env,'/rest/v1/bom_items?select=id,bom_header_id,component_material_id,quantity&order=id'+scope),
  ]);
}

async function readOrderReadiness(env, context, orders, inputs=null, preview=false, supply=false) {
  const scope='&organization_id=eq.'+encodeURIComponent(context.organization.id);
  const eligible=orders.filter(order=>['待領料','待排程'].includes(order.erpStatus)||(supply&&order.erpStatus==='生產中')||order.kind==='assembly'&&workstationFloorStatus(order.erpStatus));
  if(!eligible.length)return [];
  const [[materials,balances,headers,components],picks]=await Promise.all([
    inputs||readMaterialInputs(env,context),
    Promise.all(chunkRows(eligible,50).map(batch=>supabaseAll(env,'/rest/v1/pick_lists?archived_at=is.null&source_order_notion_page_id=in.('+
      batch.map(order=>order.id).join(',')+')&select=id,source_order_notion_page_id,status,production_quantity,source_payload&order=id'+scope))).then(parts=>parts.flat()),
  ]);
  const activePicks=picks.filter(workstationActivePick);
  const pickItems=(await Promise.all(chunkRows(activePicks,50).map(batch=>supabaseAll(env,
    '/rest/v1/pick_items?pick_list_id=in.('+batch.map(pick=>pick.id).join(',')+
    ')&select=id,pick_list_id,material_id,required_quantity,picked_quantity&order=id'+scope)))).flat();
  return buildOrderReadiness(eligible,{materials,balances,headers,components,picks,pickItems,preview});
}

async function managerResolveOrderSkus(env, organizationId, orders) {
  const products = [...new Set(orders.filter(order => !cleanText(order.sku) && order.productId).map(order => order.productId))];
  if (!products.length) return orders;
  const materials = (await Promise.all(chunkRows(products,50).map(group => supabaseAll(env,
    '/rest/v1/materials?organization_id=eq.'+encodeURIComponent(organizationId)+
    '&notion_page_id=in.('+group.map(encodeURIComponent).join(',')+')&archived_at=is.null&select=notion_page_id,sku')))).flat();
  return fillMissingOrderSkus(orders, materials);
}

async function erpOrderReadiness(request,env,cors) {
  const reply=(data,status=200)=>Response.json(data,{status,headers:{...cors,'Cache-Control':'no-store'}});
  if(!(await erpClientAuthorized(request)))return unauthorizedErpClient(cors);
  const role=cleanText(request.headers.get('X-ERP-Role')).toLowerCase();
  if(!['vic','manager','purchase','warehouse','production','sales','qc','viewer','ai'].includes(role)) {
    return reply({error:'目前角色無法查看正式領料進度。'},403);
  }
  try{
    const [orders,context]=await Promise.all([
      workstationOrderPages(erpBearerToken(request),new URL(request.url).searchParams.get('production')==='1'?workstationOpenStatuses:['待領料','待排程']),getSupabaseInventoryContext(env),
    ]);
    const [rows,outside]=await Promise.all([
      readOrderReadiness(env,context,orders,null,false,new URL(request.url).searchParams.get('production')==='1'),
      new URL(request.url).searchParams.has('tracking')&&['vic','manager','purchase','warehouse','production','sales'].includes(role)
        ?supplyOutlookIndex(env,context.organization.id).catch(()=>null):undefined
    ]);
    if(outside!==undefined)for(const row of rows)row.outside=supplyForOrder(outside,row.id);
    return reply({ok:true,source:'notion+supabase',readAt:new Date().toISOString(),rows,
      ...(new URL(request.url).searchParams.get('production')==='1'?{stages:orders.map(({id,productId,planned,erpStatus})=>({id,productId,planned,erpStatus}))}:{})});
  }catch{
    return reply({error:'正式訂單或領料資料暫時無法核對。'},503);
  }
}

async function workstationLinkedOrders(token,id){
  const ids=[id,id.replaceAll('-','')];
  const output=new Map();
  let cursor;
  const seen=new Set();
  do{
    const response=await fetch('https://api.notion.com/v1/databases/'+BOARD_DB.orders+'/query',{
      method:'POST',headers:{Authorization:'Bearer '+token,'Notion-Version':'2022-06-28','Content-Type':'application/json'},
      body:JSON.stringify({page_size:100,...(cursor?{start_cursor:cursor}:{}),
        filter:{or:ids.map(value=>({property:'業務備註',rich_text:{contains:'['+value+']'}}))}}),
      signal:AbortSignal.timeout(8000),
    });
    const data=await response.json();
    if(!response.ok||!Array.isArray(data.results))throw Error('關聯組立單待核對');
    for(const page of data.results){
      const order=workstationCandidate(page);
      const note=(page.properties?.['業務備註']?.rich_text||[]).map(part=>part.plain_text||part.text?.content||'').join('');
      const linked=note.match(/缺料來源訂單：[^\[]*\[([0-9a-fA-F-]{32,36})\]/)?.[1];
      if(order?.kind==='assembly'&&order.erpStatus!=='取消'&&linked&&canonicalNotionId(linked)===canonicalNotionId(id)){
        output.set(order.id,order);
      }
    }
    if(!data.has_more)break;
    cursor=data.next_cursor;
    if(!cursor||seen.has(cursor))throw Error('關聯組立單讀取未完成');
    seen.add(cursor);
  }while(true);
  return [...output.values()];
}

async function workstationAdvanceOrder(token,order,from,to,{trackStart=false}={}){
  let page;
  try{page=await corderRecoveryNotion(token,order.id);}
  catch(error){if(trackStart&&error.notionStatus===404)return null;throw error;}
  const latest=workstationCandidate(page);
  if(!latest||latest.id!==order.id||latest.kind!==order.kind||latest.productId!==order.productId||latest.planned!==order.planned){
    if(trackStart)return null;
    throw Error('原訂單有異動，請核對操作回執');
  }
  if(latest.erpStatus!==from)return latest.erpStatus;
  const saved=await corderRecoveryNotion(token,order.id,{'狀態':{select:{name:to}}});
  if(workstationCandidate(saved)?.erpStatus!==to)throw Error('原訂單狀態寫入待確認');
  return to;
}

const managerWorkDay=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei'});
const managerOrderOwners={assembly:'組立',domestic:'生管',overseas:'生管',other:'廠長'};
const managerOrderLabels={assembly:'組立單',domestic:'國內訂單',overseas:'國外訂單',other:'ERP 訂單'};

function managerOrder(order,{daily,progress,readiness,shiftReports,slotCounts=shiftReports,pickingNumber,orderWork,batches}={}){
  const reported=Object.values(slotCounts||{}).some(shift=>shift?.confirmed>0);
  const safety=readiness?.state==='partial'?{key:readiness.lines.some(l=>l.missing>0)?'missing':'review',label:readiness.reason,
    request:readiness.lines.map(l=>l.code+' 待補領 '+l.needed+(l.missing?' · 缺 '+l.missing:' · 可補領')).join('、'),source:'組立實領',materials:readiness.lines}:
    readiness?.state==='shortage'?{key:'missing',label:'缺料待補',request:readiness.lines.map(line=>line.code+' 缺 '+line.missing).join('、'),
    source:'正式庫存與 BOM',materials:readiness.lines}:readiness&&['review','issued_pending_sync'].includes(readiness.state)?
    {key:'review',label:'領料待核對',request:readiness.reason,source:'正式領料'}:
    ['待檢驗','待品檢'].includes(order.erpStatus)?{key:'qc',label:order.erpStatus,request:'請核對原單的檢驗進度',source:'正式工單'}:null;
  return {id:order.id,number:order.number,sku:order.sku,kind:order.kind,erpStatus:order.erpStatus,due:order.due,planned:order.planned,
    startAt:orderWork?.plan?.startAt||null,assignment:daily?.plan?.assignment||null,planVersion:daily?.plan?.version||0,owner:managerOrderOwners[order.kind],label:managerOrderLabels[order.kind],daily:daily?.target??null,
    done:daily&&(daily.quantity!==0||daily.activeMs>0||reported)?daily.quantity:null,cumulative:progress?.quantity??orderWork?.progress?.quantity??null,
    activeMs:progress?.activeMs??null,shiftReports,pickingNumber,safety,...(readiness?.stockConflict?{stockConflict:readiness.stockConflict}:{}),...(batches?{batches}:{})};
}

async function erpManagerWorkspace(request,env,cors,url){
  const site='https://lematec-erp.pages.dev';
  const origin=request.headers.get('Origin');
  const headers={...cors,'Access-Control-Allow-Origin':site,'Cache-Control':'no-store'};
  const reply=(body,status=200)=>Response.json(body,{status,headers});
  if(origin&&origin!==site)return reply({error:'請從正式 ERP 開啟工作站。'},403);
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
  const path=url.pathname.slice('/api/manager'.length);
  const expected={'/session':'GET','/today':'GET','/cases':'GET','/order':'GET','/record':'POST','/tasks':'GET','/task-order':'GET','/task-reply':'POST'}[path];
  if(!expected)return reply({error:'找不到工作站功能。'},404);
  if(request.method!==expected)return reply({error:'此操作不支援該方法。'},405);
  if(!(await erpClientAuthorized(request)))return reply({error:'請先登入 ERP。'},401);
  const role=cleanText(request.headers.get('X-ERP-Role')).toLowerCase();
  const staff=['/tasks','/task-order','/task-reply'].includes(path);
  if(!(staff?managerPilotStaffRoles:['manager','vic']).includes(role))return reply({error:'目前角色無法使用這個功能。'},403);
  if(path==='/session')return reply({role,synthetic:false,source:'erp'});
  let command;
  if(expected==='POST'){
    if(!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type')||''))return reply({error:'請送出 JSON 操作。'},415);
    if(Number(request.headers.get('Content-Length'))>8192)return reply({error:'輸入內容過長。'},413);
    const raw=await request.text();
    if(new TextEncoder().encode(raw).length>8192)return reply({error:'輸入內容過長。'},413);
    try{command=JSON.parse(raw);}catch{return reply({error:'無法讀取輸入內容。'},400);}
    if(!command||typeof command!=='object'||Array.isArray(command))return reply({error:'操作格式不符。'},422);
  }
  try{
    const context=await getSupabaseInventoryContext(env);
    const {organization}=context;
    const binding=env.PRODUCTION_SCHEDULE_GUARD;
    const formal=binding.get(binding.idFromName('erp-manager:v1:'+organization.id));
    const production=binding.get(binding.idFromName('erp-workstation:v1:'+organization.id));
    const token=erpBearerToken(request);
    const store=async payload=>{
      const response=await production.fetch('https://erp-internal/workstation',{method:'POST',body:JSON.stringify({...payload,actorRole:role})});
      if(!response.ok)throw Error('正式報工暫時無法讀取');
      return response.json();
    };
    const call=({source,caseId}={})=>formal.fetch('https://erp-internal/manager',{method:'POST',
      body:JSON.stringify({path,role,command,source,caseId,date:url.searchParams.get('date')})});
    const original=async id=>{
      if(!workstationId.test(id||''))return null;
      try{
        const order=workstationCandidate(await corderRecoveryNotion(token,id));
        return order?.id===id?order:null;
      }catch(error){
        if(error.notionStatus===404)return null;
        throw error;
      }
    };
    if(path==='/order'||path==='/task-order'){
      let id=url.searchParams.get('id');
      if(staff){
        const response=await call({caseId:id});
        if(!response.ok)return withProxyHeaders(response,headers,'BYPASS');
        id=(await response.json()).orderId;
      }
      const order=await original(id);
      if(!order)return reply({error:'找不到 ERP 原工單。'},404);
      const [summary,source,checks,manual]=await Promise.all([
        store({kind:'order-summary',source:{id,erpStatus:order.erpStatus},managerDetail:!staff}),
        workstationSource(env,organization.id,order,{context}).catch(()=>null),
        ['待領料','待排程','生產中'].includes(order.erpStatus)?readOrderReadiness(env,context,[order]).catch(()=>[]):[],
        store({kind:'list',ids:[id],includeOrderWork:true}),
      ]);
      const [displayOrder] = await managerResolveOrderSkus(env, organization.id, [order]).catch(()=>[order]);
      return reply(managerOrder(displayOrder,{daily:summary.daily,progress:summary.hasActivity?summary.total:null,
        shiftReports:summary.shiftReports,pickingNumber:source?.pickingNumber,readiness:checks[0],orderWork:manual.orderWork?.[id],batches:staff?undefined:summary.batches}));
    }
    let source;
    if(path==='/today'||command?.action==='handover-save'){
      const sourceOrders=await workstationOrderPages(token);
      const orders=await managerResolveOrderSkus(env, organization.id, sourceOrders).catch(()=>sourceOrders);
      const [floor,checks]=await Promise.all([
        store({kind:'list',ids:orders.map(order=>order.id),erpPlanning:true,includeOrderWork:true,managerBatches:true}),
        path==='/today'?readOrderReadiness(env,context,orders).catch(()=>null):[],
      ]);
      const day=floor.period.day;
      const tomorrow=new Date(Date.parse(day+'T00:00:00Z')+86400000).toISOString().slice(0,10);
      const readiness=new Map((checks||[]).map(row=>[row.id,row]));
      const rows=orders.map(order=>({workId:floor.links?.[order.id]?.id||order.id,...managerOrder(order,{daily:floor.daily[order.id],progress:floor.totals[order.id],slotCounts:floor.reporting?.[order.id]?.slots,
        orderWork:floor.orderWork[order.id],readiness:readiness.get(order.id),batches:floor.managerBatches?.[order.id]})}));
      const tomorrowOrders=rows.flatMap(row=>{
        if(row.workId!==row.id)return [];
        const startAt=floor.orderWork[row.id]?.plan?.startAt;
        return workstationFloorStatus(row.erpStatus)&&startAt&&managerWorkDay.format(new Date(startAt))===tomorrow?
          [{...row,startAt,daily:null,done:null,assignment:null}]:[];
      }).sort((a,b)=>a.startAt.localeCompare(b.startAt)||a.id.localeCompare(b.id));
      const first=tomorrowOrders[0];
      source={day,updatedAt:new Date().toISOString(),orders:rows,tomorrowOrders,
        nextOrder:first?{id:first.id,number:first.number,startAt:first.startAt}:null};
    }else if(path==='/record'&&command?.action==='case-create'){
      source={order:await original(command.orderId)};
    }
    return withProxyHeaders(await call({source}),headers,'BYPASS');
  }catch{
    return reply({error:'正式工單或工作站紀錄暫時無法確認，請重新讀取或續接原送出。'},503);
  }
}

async function erpManagerPilot(request,env,cors,url) {
  const site='https://lematec-erp.pages.dev';
  const origin=request.headers.get('Origin');
  const headers={...cors,'Access-Control-Allow-Origin':site,'Cache-Control':'no-store'};
  const reply=(body,status)=>Response.json(body,{status,headers});
  if(origin&&origin!==site)return reply({error:'請從正式 ERP 站台開啟試行工作站。'},403);
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
  const path=url.pathname.slice('/api/manager-pilot'.length);
  const expectedMethod={'/session':'GET','/today':'GET','/order':'GET','/record':'POST',
    '/tasks':'GET','/task-order':'GET','/task-reply':'POST'}[path];
  if(!expectedMethod)return reply({error:'找不到試行功能。'},404);
  if(request.method!==expectedMethod)return reply({error:'此操作不支援該方法。'},405);
  if(!(await erpClientAuthorized(request)))return reply({error:'請登入 ERP 後再開啟廠長工作站。'},401);
  const role=cleanText(request.headers.get('X-ERP-Role')).toLowerCase();
  const staff=['/tasks','/task-order','/task-reply'].includes(path);
  if(staff?!managerPilotStaffRoles.includes(role):!['manager','vic'].includes(role)){
    return reply({error:'目前角色無法執行這項試行操作。'},403);
  }
  if(path==='/session')return reply({role,synthetic:true},200);
  const options={method:request.method,headers:{'X-ERP-Role':role}};
  if(expectedMethod==='POST'){
    const mime=request.headers.get('Content-Type')||'';
    if(!/^application\/json(?:;|$)/i.test(mime))return reply({error:'請送出 JSON 操作。'},415);
    if(Number(request.headers.get('Content-Length'))>8192)return reply({error:'輸入內容過長。'},413);
    options.body=await request.text();
    if(new TextEncoder().encode(options.body).length>8192)return reply({error:'輸入內容過長。'},413);
    options.headers['Content-Type']=mime;
  }
  try{
    const binding=env.PRODUCTION_SCHEDULE_GUARD;
    const isolated=binding.get(binding.idFromName('erp-manager-pilot:v1'));
    const result=await isolated.fetch('https://erp-internal/manager-pilot'+path+url.search,options);
    return withProxyHeaders(result,headers,'BYPASS');
  }catch{
    return reply({error:'目前無法確認試行資料，請重新讀取或續接原送出。'},503);
  }
}

// Same snapshot for the ERP progress center and the existing CRM order feed.
// Never serialize floor notes, staffing, stock counts or purchase details to CRM.
async function mesOrderRows(env,orders,actorRole,commercial=false,preload=null){
  const scope=orders.filter(o=>o&&workstationOpenStatuses.includes(o.erpStatus)&&o.kind!=='other');
  if(!scope.length)return [];
  const context=preload?.context?await preload.context:await getSupabaseInventoryContext(env),org=context.organization.id;
  const binding=env.PRODUCTION_SCHEDULE_GUARD;
  const stub=binding.get(binding.idFromName('erp-workstation:v1:'+org));
  // Only verified completed assemblies may supply history. Keep them out of dispatch and live counts.
  const historical=orders.filter(o=>o?.kind==='assembly'&&o.erpStatus==='已完成');
  if(!commercial&&preload?.token){
    const response=await stub.fetch('https://erp-internal/workstation',{method:'POST',
      body:JSON.stringify({kind:'mes-links',actorRole,ids:scope.map(o=>o.id)})});
    if(!response.ok)throw Error('links');
    const {linked}=await response.json();
    const resolve=async()=>{
      while(linked.length){
        const id=linked.shift();
        if(!workstationId.test(id))continue;
        const page=await corderRecoveryNotion(preload.token,id).catch(()=>null),o=workstationCandidate(page);
        if(o?.id===id&&o.kind==='assembly'&&o.erpStatus==='已完成')historical.push(o);
      }
    };
    await Promise.all(Array.from({length:Math.min(3,linked.length)},resolve));
  }
  const detail=!commercial&&workstationRoles.includes(actorRole);
  const at=new Date().toISOString();
  const [snapshot,materials,resolved]=await Promise.all([
    stub.fetch('https://erp-internal/workstation',{method:'POST',body:JSON.stringify({
      kind:'mes',actorRole,orders:scope.concat(historical).map(({id,kind,planned,productId})=>({id,kind,planned,productId}))
    })}).then(async r=>{if(!r.ok)throw Error('snapshot');return (await r.json()).rows;}),
    readOrderReadiness(env,context,scope,preload?.inputs).catch(()=>null),
    commercial?scope:managerResolveOrderSkus(env,org,scope).catch(()=>scope)
  ]);
  const byId=new Map(resolved.concat(historical).map(o=>[o.id,o])),progress=new Map(snapshot.map(r=>[r.id,r]));
  const ready=new Map((materials||[]).map(r=>[r.id,r]));
  return scope.filter(o=>!commercial||o.kind!=='assembly').map(o=>{
    const p=progress.get(o.id),work=byId.get(p?.workId)||o;
    const check=ready.get(work.id);
    const material=check?.state||(!materials||['待領料','待排程'].includes(work.erpStatus)?'unknown':null);
    const review=!p||p.review;
    const row={id:o.id,at,planned:o.planned,status:o.erpStatus,material,review,
      done:review?null:p.done,sent:review?null:p.sent,rework:review?null:p.rework};
    if(commercial)return row;
    // Stock contention follows the original demand, independent of linked production progress.
    const original=ready.get(o.id);
    return {...row,...(detail&&original?.stockConflict?{stockConflict:original.stockConflict}:{}),number:o.number,kind:o.kind,sku:byId.get(o.id)?.sku||'',due:o.due,
      workId:p?.workId||null,workNo:work.number,workStatus:work.erpStatus,...(p?.supply?{supply:p.supply}:{}),...(check?.state==='partial'?{capacity:check.capacity,short:check.lines.some(l=>l.missing>0)}:{}),
      batches:detail?p?.batches||[]:[],lines:detail?check?.lines||[]:[],reason:detail?check?.reason||'':''};
  });
}

async function erpWorkstation(request,env,cors,url,orderGuarded=false,reconcileOnly=false) {
  const reply=(body,status=200)=>Response.json(body,{status,headers:{...cors,'Cache-Control':'no-store'}});
  const auth=request.headers.get('Authorization')||'';
  const operatorCode=auth.match(/^Workstation ([0-9a-f]{40})$/i)?.[1]?.toLowerCase();
  const activate=request.method==='POST'&&url.pathname==='/api/workstation/activate';
  const invite=activate?auth.match(/^Workstation-Invite ([0-9a-f]{40})$/i)?.[1]?.toLowerCase():null;
  if(activate&&!invite)return reply({error:'請開啟生管提供的完整啟用連結。'},401);
  if(!activate&&!operatorCode&&!(await erpClientAuthorized(request)))return unauthorizedErpClient(cors);
  const actorRole=activate?'floor-invite':operatorCode?'floor':cleanText(request.headers.get('X-ERP-Role')).toLowerCase();
  const qcPath=url.pathname.slice('/api/workstation/'.length);
  if(qcPath==='mes'){
    if(request.method!=='GET')return reply({error:'製造總覽僅供查詢。'},405);
    if(operatorCode||!orderProgressRoles.includes(actorRole))return reply({error:'此角色不可查看製造總覽。'},403);
    try{
      const orders=await workstationOrderPages(erpBearerToken(request));
      const [rows,tracking]=await Promise.all([
        mesOrderRows(env,orders,actorRole,false,{token:erpBearerToken(request)}),
        workstationRoles.includes(actorRole)||actorRole==='sales'
          ?getSupabaseInventoryContext(env).then(c=>supplyOutlookIndex(env,c.organization.id)).catch(()=>null):undefined
      ]);
      if(tracking!==undefined)for(const row of rows){
        const own=supplyForOrder(tracking,row.id),work=supplyForOrder(tracking,row.workId||row.id);
        row.outside=tracking?[...new Map([...work,...own].map(a=>[a.job_id+'/'+canonicalNotionId(a.order_id),a])).values()]:null;
      }
      return reply({orders:rows,readAt:new Date().toISOString()});
    }catch{return reply({error:'無法核對製造資料，請重新讀取。'},503);}
  }
  if(qcPath==='office'){
    if(request.method!=='GET')return reply({error:'辦公室看板僅供查看。'},405);
    if(operatorCode||!outingReaders.includes(actorRole)||actorRole==='production')return reply({error:'目前角色無辦公室看板權限。'},403);
    return reply(await officeSnapshot(request,env,actorRole));
  }
  if(qcPath==='live'){
    if(request.method!=='GET')return reply({error:'看板僅供查看。'},405);
    if(operatorCode||!orderProgressRoles.includes(actorRole))return reply({error:'目前角色不可查看生產看板。'},403);
    try{
      const {organization}=await getSupabaseInventoryContext(env);
      const orders=await workstationOrderPages(erpBearerToken(request));
      const binding=env.PRODUCTION_SCHEDULE_GUARD;
      const store=binding.get(binding.idFromName('erp-workstation:v1:'+organization.id));
      const [resolved,result]=await Promise.all([
        managerResolveOrderSkus(env,organization.id,orders),
        store.fetch('https://erp-internal/workstation',{method:'POST',body:JSON.stringify({kind:'live',actorRole,
          overview:url.searchParams.get('overview')==='1',
          orders:orders.map(({id,productId,planned,erpStatus})=>({id,productId,planned,erpStatus}))})}),
      ]);
      const data=await result.json();
      if(!result.ok||data.rows?.length!==orders.length)throw Error('missing snapshot');
      return reply({day:data.day,readAt:data.readAt,...(data.trend?{trend:data.trend}:{}),orders:resolved.map(({number,sku,erpStatus,planned,due},i)=>
        ({number,sku,erpStatus,planned,due,...data.rows[i]}))});
    }catch{return reply({error:'暫時無法核對看板資料。'},503);}
  }
  const summary=request.method==='GET'&&qcPath==='order-summary';
  const overdue=request.method==='GET'&&qcPath==='order-overdue';
  if((summary||overdue)&&!orderProgressRoles.includes(actorRole))return reply({error:'目前角色不可查看訂單報工。'},403);
  const qcKind=request.method==='GET'&&qcPath==='qc-board'?'qc-board':
    request.method==='POST'&&['qc-config','qc-rule','qc-draw','qc-complete'].includes(qcPath)?qcPath:'';
  if(qcKind&&!['qc','manager','vic'].includes(actorRole))return reply({error:'只有品管與主管可處理製程抽檢。'},403);
  if(url.pathname==='/api/workstation/allocations'){
    if(operatorCode||!['manager','vic','production','sales','warehouse','purchase'].includes(actorRole))return reply({error:'無權限查閱組立分配。'},403);
    try{
      const {organization}=await getSupabaseInventoryContext(env);
      const binding=env.PRODUCTION_SCHEDULE_GUARD,stub=binding.get(binding.idFromName('erp-workstation:v1:'+organization.id));
      let command,source,customers;
      if(request.method==='POST'){
        command=await request.json();
        if(!workstationId.test(command.requestId)||!workstationId.test(command.orderId)||!Array.isArray(command.lines)||
          command.lines.length>50||command.lines.some(l=>!workstationId.test(l.id)))return reply({error:'請核對分配單號及數量，每張工單最多 50 張來源單。'},400);
        const pages=await workstationOrderPages(erpBearerToken(request));
        source=pages.find(o=>o.id===command.orderId);
        if(!source)return reply({error:'找不到有效組立單，請重新同步後查看。'},409);
        customers=pages.filter(o=>command.lines.some(l=>l.id===o.id));
      }else if(request.method!=='GET')return reply({error:'請核對操作方式。'},405);
      const result=await stub.fetch('https://erp-internal/workstation',{method:'POST',
        body:JSON.stringify({kind:'allocation',erpPlanning:true,actorRole,source,customers,command})});
      return reply(await result.json(),result.status);
    }catch{return reply({error:'組立分配待核對，請重新讀取原單，勿重複建單。'},503);}
  }
  if(!summary&&!overdue&&!qcKind&&!activate&&!operatorCode&&!workstationRoles.includes(actorRole))return reply({error:'目前 ERP 角色不可使用現場生產回報。'},403);
  const floorView=!!operatorCode||actorRole==='production'||url.searchParams.get('view')==='floor';
  const erpPlanning=!operatorCode&&url.searchParams.get('view')!=='floor'&&url.searchParams.get('planning')==='1';
  const list=request.method==='GET'&&url.pathname==='/api/workstation/orders';
  if(url.pathname==='/api/workstation/instructions'&&request.method==='POST'&&url.searchParams.has('file'))
    return reply({error:'現場工單只能查看正式核准的附件。'},403);
  const instructions=url.pathname==='/api/workstation/instructions'&&(request.method==='GET'||
    (request.method==='POST'&&(url.searchParams.has('feedback')||url.searchParams.has('adopt'))));
  const read=(request.method==='GET'&&url.pathname==='/api/workstation/order')||instructions;
  const write=request.method==='POST'&&url.pathname==='/api/workstation/events';
  const access=request.method==='GET'&&url.pathname==='/api/workstation/access';
  const accessList=request.method==='GET'&&url.pathname==='/api/workstation/access-codes';
  const accessWrite=request.method==='POST'&&url.pathname==='/api/workstation/access-codes';
  if(!summary&&!overdue&&!qcKind&&!list&&!read&&!write&&!access&&!accessList&&!accessWrite&&!activate)return reply({error:'找不到生產回報操作。'},404);
  if((accessList||accessWrite)&&!['vic','manager'].includes(actorRole))return reply({error:'此角色不可管理現場裝置。'},403);
  if(access&&!operatorCode)return floorView?reply({signedIn:true}):reply({error:'請從工作站登入。'},401);
  const serviceToken=cleanText(env.WORKSTATION_NOTION_TOKEN);
  if((operatorCode||activate)&&!serviceToken)return reply({error:'現場登入服務尚未接通。'},503);
  let command;
  if(write||accessWrite||activate||(qcKind&&request.method==='POST')){
    if(!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type')||''))return reply({error:'操作格式不符。'},415);
    if(Number(request.headers.get('Content-Length'))>8192)return reply({error:'操作內容過長。'},413);
    const raw=await request.text();
    if(raw.length>8192)return reply({error:'操作內容過長。'},413);
    try{command=JSON.parse(raw);}catch{return reply({error:'操作格式不符。'},400);}
  }
  if(activate&&(!/^[0-9a-f]{40}$/.test(command?.deviceToken||'')||command.deviceToken===invite)){
    return reply({error:'無法識別此裝置，請重新開啟啟用連結。'},400);
  }
  const planningCommand=erpPlanning&&['daily-plan','link-assembly'].includes(command?.type);
  const independent=url.searchParams.get('view')==='floor'&&!operatorCode;
  const orderWork=write&&orderWorkActions.includes(command?.type);
  const staffing=write&&['staffing-forecast','staffing-baseline'].includes(command?.type);
  const markStarted=write&&command?.type==='mark-production';
  const markIssued=write&&command?.type==='mark-issued';
  if(markStarted&&!['production','warehouse','purchase','manager','vic'].includes(actorRole)){
    return reply({error:'目前角色不可調整生產狀態。'},403);
  }
  if(markIssued&&!['warehouse','purchase','manager','vic'].includes(actorRole)){
    return reply({error:'目前角色不可確認發料。'},403);
  }
  if(orderWork&&(!independent||!['production','manager','vic'].includes(actorRole))){
    return reply({error:'此操作只開放獨立工作站的生管與主管。'},403);
  }
  if(staffing&&(!['production','manager','vic'].includes(actorRole)||
    (command.type==='staffing-baseline'&&actorRole==='production'))){
    return reply({error:'目前角色不可執行這項工時操作。'},403);
  }
  const transfer=write&&command?.type==='handoff';
  if(transfer&&!['manager','vic'].includes(actorRole)&&(floorView||!['purchase','warehouse'].includes(actorRole)))return reply({error:'請由廠長或 Vic 確認送檢。'},403);
  const supervisorEdit=['void_time','void_session','correct_crew'].includes(command?.type)||(floorView&&command?.type==='correct');
  if(write&&supervisorEdit&&!['vic','manager'].includes(actorRole))return reply({error:'僅限廠長或 Vic 更正或作廢報工。'},403);
  if(write&&floorView&&!supervisorEdit&&!orderWork&&!staffing&&!planningCommand&&!markStarted&&!markIssued&&!transfer&&!floorActions.includes(command?.type))return reply({error:'此操作須由主管在 ERP 處理。'},403);
  const lookup=instructions&&request.method==='GET'&&url.searchParams.get('feedback')==='all'?cleanText(url.searchParams.get('lookup')):'';
  let id=cleanText(write?command?.orderId:url.searchParams.get('id')).toLowerCase();
  if((summary||read||write)&&!lookup&&!workstationId.test(id))return reply({error:'缺少有效的原訂單 ID。'},400);
  if(!orderGuarded&&write&&['start','mark-production','mark-issued','handoff'].includes(command?.type)){
    return guardedOrderOperation(request,env,cors,id,'workstation',command);
  }
  const reportDay=summary?url.searchParams.get('report_day'):null;
  if(reportDay!==null&&!/^\d{4}-\d{2}-\d{2}$/.test(reportDay))return reply({error:'報工日期格式不符。'},400);
  let orderMayHaveWritten=false;
  try{
    const context=await getSupabaseInventoryContext(env);
    const {organization}=context;
    const stub=env.PRODUCTION_SCHEDULE_GUARD.get(env.PRODUCTION_SCHEDULE_GUARD.idFromName('erp-workstation:v1:'+organization.id));
    const hash=async code=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(code))),
      byte=>byte.toString(16).padStart(2,'0')).join('');
    const digest=operatorCode?await hash(operatorCode):undefined;
    const notionToken=operatorCode?serviceToken:erpBearerToken(request);
    const store=async payload=>{
      const response=await stub.fetch('https://erp-internal/workstation',{method:'POST',body:JSON.stringify({...payload,actorRole,digest:digest??payload.digest})});
      return {data:await response.json(),status:response.status};
    };
    if(qcKind){
      const orders=qcKind==='qc-draw'?(await workstationOrderPages(notionToken,['待排程','生產中'])).filter(row=>row.kind==='assembly'):undefined;
      const {data,status}=await store({kind:qcKind,command,orders});
      return reply(data,status);
    }
    if(activate){
      const {data,status}=await store({kind:'access-activate',inviteDigest:await hash(invite),deviceDigest:await hash(command.deviceToken)});
      return reply(data,status);
    }
    if(operatorCode){
      const result=await store({kind:'access-check'});
      if(result.status!==200||access)return reply(result.data,result.status);
    }
    if(accessList){
      const {data,status}=await store({kind:'access-list'});
      return reply({...data,enabled:!!serviceToken},status);
    }
    if(accessWrite){
      const grantId=cleanText(command?.id);
      if(!workstationId.test(grantId)||!['create','revoke'].includes(command?.type))return reply({error:'現場裝置管理格式不符。'},400);
      if(command.type==='revoke'){
        const {data,status}=await store({kind:'access-revoke',id:grantId});
        return reply(data,status);
      }
      if(!serviceToken)return reply({error:'尚未接通現場登入服務。'},503);
      const code=Array.from(crypto.getRandomValues(new Uint8Array(20)),byte=>byte.toString(16).padStart(2,'0')).join('');
      const {data,status}=await store({kind:'access-create',id:grantId,label:cleanText(command?.label),digest:await hash(code)});
      return reply(status===200?{...data,invite:code}:data,status);
    }
    if(overdue){
      const orders=await workstationOrderPages(notionToken,[...workstationOpenStatuses,'待品檢']);
      const {data,status}=await store({kind:'order-overdue',ids:orders.map(order=>order.id),history:url.searchParams.get('history')==='1'});
      return reply(data,status);
    }
    if(list){
      const originalRows=await workstationOrderPages(notionToken);
      const orders=await managerResolveOrderSkus(env,organization.id,originalRows).catch(()=>originalRows);
      const showReadiness=!operatorCode&&(erpPlanning||independent);
      const [{data,status},readiness,outlook]=await Promise.all([
        store({kind:'list',erpPlanning,includeOrderWork:independent||erpPlanning,includeToday:independent||erpPlanning,
          ids:orders.filter(order=>independent||erpPlanning||order.kind==='assembly').map(order=>order.id)}),
        showReadiness?readOrderReadiness(env,context,orders,null,false,true).catch(()=>null):null,
        showReadiness?supplyOutlookIndex(env,organization.id).catch(()=>null):null,
      ]);
      if(status!==200)return reply(data,status);
      const planned=orders.filter(order=>(independent||erpPlanning)&&workstationFloorStatus(order.erpStatus));
      let issued;
      try{issued=await workstationIssuedOrders(env,organization.id,planned);}
      catch{issued=null;}
      const readinessById=new Map((readiness||[]).map(order=>[order.id,order]));
      const todayIds=Array.isArray(data.todayIds)?new Set(data.todayIds):null;
      return reply({source:'notion',readAt:new Date().toISOString(),reportPeriod:data.period,orders:orders.map(order=>({...order,
        ...(data.supply?.[order.id]?{supply:data.supply[order.id]}:{}),
        ...(todayIds?{todayWork:todayIds.has(order.id),...(data.assignments?.[order.id]?{assignment:data.assignments[order.id]}:{}),linkedWork:!!data.links?.[order.id]}:{}),
        progress:erpPlanning||independent||order.kind==='assembly'?data.totals[order.id]||
          (!data.links?.[order.id]&&data.orderWork?.[order.id]?.progress?{quantity:data.orderWork[order.id].progress.quantity}:null):null,reporting:data.reporting?.[order.id]||null,
        ...(showReadiness?{materialCheck:readinessById.get(order.id)||null,arrivals:workstationArrivals(outlook,order.id)}:{}),
        ...(erpPlanning?{daily:data.daily?.[order.id],linkedAssembly:data.links?.[order.id],
          floorPlan:data.orderWork?.[order.id]?.plan??null,
          hasStandaloneProgress:!!data.orderWork?.[order.id]?.progress&&!data.totals[order.id]}:{}),
        ...(independent?{orderWork:data.orderWork?.[order.id]||null,
        }:{}),
        ...((independent||erpPlanning)?{issueState:planned.includes(order)?issued?(readinessById.get(order.id)?.state==='partial'?'partial':issued.has(order.id)?'issued':'pending'):'unknown':null}:{}),
      }))});
    }
    if(lookup){
      const binding=env.PRODUCTION_SCHEDULE_GUARD;
      const channel=binding.get(binding.idFromName('erp-wi-feedback:v1:'+organization.id));
      const match=await channel.fetch('https://erp-internal/instruction-feedback',{method:'POST',body:JSON.stringify({scope:'lookup',lookup})});
      id=(await match.json()).orderId;
      if(!workstationId.test(id||''))return reply({error:'無法唯一核對留言，請確認完整單號或從原工單查看。'},409);
    }
    let page;
    try{page=await corderRecoveryNotion(notionToken,id);}
    catch(error){
      if(error.notionStatus===404)return reply({error:'找不到相符的 ERP 訂單。'},404);
      throw error;
    }
    const order=workstationCandidate(page);
    if(!order||order.id!==id)return reply({error:'找不到相符的 ERP 訂單。'},404);
    if(instructions){
      if(lookup&&order.number!==lookup)return reply({error:'原單號已變更，請由原工單查看。'},409);
      const thread=request.method==='GET'&&url.searchParams.has('feedback');
      if((!workstationOpenStatuses.includes(order.erpStatus)&&!(thread&&order.erpStatus==='已完成'))||order.kind==='other'||!order.productId)
        return reply({error:'原單狀態或產品關聯待核對，請回 ERP 確認。'},409);
      if(thread)return instructionRequest({request,env,cors,org:organization.id,role:actorRole,order,all:path=>supabaseAll(env,path)});
      const {data,status}=await store({kind:'instruction-origin',source:order,batchId:url.searchParams.get('batch'),includeOrderWork:true});
      if(status!==200)return reply(data,status);
      return instructionRequest({request,env,cors,org:organization.id,role:actorRole,order,batch:data.batch,asOf:data.asOf,all:path=>supabaseAll(env,path)});
    }
    if(staffing){
      if(order.kind==='other')return reply({error:'此訂單類型尚無生產工期試算。'},409);
      const {data,status}=await store({kind:'staffing',source:order,command});
      return reply(data,status);
    }
    if(summary){
      const {data,status}=await store({kind:'order-summary',source:{id:order.id,erpStatus:order.erpStatus},reportDay});
      return reply(status===200?{...data,erpStatus:order.erpStatus,planned:order.planned,productId:order.productId}:data,status);
    }
    const customerProduction=(erpPlanning||independent||markStarted||markIssued)&&['domestic','overseas'].includes(order.kind);
    if(read&&!workstationOpenStatuses.includes(order.erpStatus)&&!((customerProduction||order.kind==='assembly')&&url.searchParams.get('history')==='1')){
      return reply({error:'這張訂單已離開現場生產清單，請返回工單列表。'},404);
    }
    if(order.kind!=='assembly'&&!customerProduction&&(!independent||(write&&!orderWork))){
      if(write)return reply({error:'這張訂單可追蹤 ERP 進度。開工與報工請使用組立單。'},403);
      return reply({source:{...order,writable:false},batches:[],pauseReasons:{}});
    }
    let linkedOrder;
    if(planningCommand&&command.type==='link-assembly'){
      if(!customerProduction||!workstationId.test(command.assemblyId||''))return reply({error:'請選擇有效的原組立單。'},400);
      try{linkedOrder=workstationCandidate(await corderRecoveryNotion(notionToken,command.assemblyId));}
      catch(error){if(error.notionStatus!==404)throw error;}
      if(linkedOrder?.id!==command.assemblyId)return reply({error:'找不到相符的原組立單。'},404);
    }
    if(!workstationFloorStatus(order.erpStatus)&&order.erpStatus!=='待領料'&&order.productId&&!order.sku){
      const [resolved]=await managerResolveOrderSkus(env,organization.id,[order]).catch(()=>[order]);
      order.sku=resolved.sku;
    }
    const issue=await workstationSource(env,organization.id,order,{verifyIssue:markIssued,context});
    const directSale=['domestic','overseas'].includes(order.kind)&&cleanSku(issue.sku||'').startsWith('S-');
    if(markIssued){
      if(!issue.issueConfirmed)return reply({error:issue.block||'領料憑證待核對。',code:'order_rejected_before_write'},409);
      if(directSale&&!issue.directVerified)return reply({error:'S- 原單、領料或扣庫憑證待核對，請勿重複領料。',code:'order_rejected_before_write'},409);
      const target=directSale?'待出貨':'待排程';
      if(reconcileOnly){
        return order.erpStatus===target?reply({ok:true,erpStatus:target}):reply({error:'待核對原單狀態'},409);
      }
      if(directSale&&!['待領料','待排程','待出貨'].includes(order.erpStatus))
        return reply({error:'原單已進入其他流程，請由主管核對。',code:'order_rejected_before_write'},409);
      orderMayHaveWritten=true;
      const from=directSale&&order.erpStatus==='待排程'?'待排程':'待領料';
      const erpStatus=await workstationAdvanceOrder(notionToken,order,from,target);
      if(directSale?erpStatus!==target:!['待排程','生產中'].includes(erpStatus))return reply({error:'原單狀態已改變，請核對領料回執。',code:'order_rejected_before_write'},409);
      return reply({ok:true,erpStatus});
    }
    if(directSale&&['待領料','待排程','待生產'].includes(order.erpStatus)&&
      (markStarted||['start','plan-order','dispatch','daily-plan','link-assembly'].includes(command?.type))){
      return reply({error:'國內外 S- 商品由倉管領料後直接待出貨，無須派工或生產。',code:'order_rejected_before_write'},409);
    }
    if(markStarted){
      if(!issue.writable||!['待排程','生產中'].includes(order.erpStatus)){
        return reply({error:issue.block||'須先確認正式領料才可開始生產。',code:'order_rejected_before_write'},409);
      }
      orderMayHaveWritten=true;
      if(await workstationAdvanceOrder(notionToken,order,'待排程','生產中')!=='生產中')return reply({error:'原單狀態已改變，請重新讀取。',code:'order_rejected_before_write'},409);
      return reply({ok:true,erpStatus:'生產中'});
    }
    const source=customerProduction?{...issue,customerProduction:true,pickingId:null,formalIssue:issue.writable,
      writable:workstationFloorStatus(order.erpStatus)&&!!order.productId&&Number.isSafeInteger(order.planned)&&order.planned>0}:issue;
    if(customerProduction&&(!order.productId||!Number.isSafeInteger(order.planned)||order.planned<=0))source.block='請在 ERP 原訂單核對單一料件關聯及有效數量。';
    if((independent||erpPlanning)&&workstationFloorStatus(order.erpStatus)&&(read||orderWork||command?.type==='start')){
      if(independent&&order.kind!=='assembly'){
        const links=await workstationLinkedOrders(notionToken,order.id);
        if(links.length){
          const linked=await store({kind:'list',ids:links.map(child=>child.id)});
          if(linked.status!==200)return reply(linked.data,linked.status);
          source.linkedAssembly=links.map(child=>({...child,progress:linked.data.totals[child.id]||null}));
        }
      }
      let releasedClaims=[];
      if(command?.type==='plan-order'&&!source.writable){
        const index=await store({kind:'order-work-index'});
        if(index.status!==200)return reply(index.data,index.status);
        if(index.data.planned.length){
          const active=await workstationOrderPages(notionToken,['待領料','待排程','生產中']);
          const plans=new Map(index.data.planned);
          const claims=active.filter(item=>plans.has(item.id));
          const ready=await workstationIssuedOrders(env,organization.id,claims);
          const activeIds=new Set(claims.map(item=>item.id));
          releasedClaims=index.data.planned.filter(([id])=>ready.has(id)||!activeIds.has(id));
        }
      }
      if(!source.writable&&(read||command?.type==='plan-order')){
        try{source.planning={...await workstationPlanMaterials(env,context,source),releasedClaims};}
        catch{source.planning={reason:'正式庫存暫時無法核對。'};}
      }
    }
    if(issue.partial&&['handoff','finish','short_close'].includes(command?.type))
      return reply({error:'尚有子件未領齊，請先停表保存進度，補領完成後再完工送檢。',code:'order_rejected_before_write'},409);
    if(transfer&&!['生產中','待檢驗'].includes(order.erpStatus))
      return reply({error:'原單已離開生產階段，請重新核對。',code:'order_rejected_before_write'},409);
    if(command?.type==='start'||transfer)orderMayHaveWritten=true;
    const {data,status}=await store({kind:orderWork?'order-work-event':read?'read':'event',source,command,floorView,erpPlanning,linkedOrder,includeOrderWork:independent});
    if(source.planning)delete source.planning.releasedClaims;
    if(status===200&&customerProduction)source.writable=data.customerReady===true;
    if(status===200&&command?.type==='start'&&data.event?.requestId===command.requestId){
      const from=order.erpStatus==='待排程'?'待排程':null;
      source.erpStatus=await workstationAdvanceOrder(notionToken,order,from,'生產中',{trackStart:true});
      if(source.erpStatus!=='生產中'){
        const settled=await store({kind:'start-source-conflict',source,command});
        if(settled.status!==200||!settled.data.receipt)throw Error('開工衝突回執未確認');
        return reply({error:'原訂單已變更（'+(source.erpStatus||'來源待核對')+'），本次開工未完成。請由生管核對原單與回執 '+settled.data.receipt+'。',
          startConflict:settled.data},409);
      }
    }
    if(status===200&&transfer&&data.event?.requestId===command.requestId){
      const batches=data.batches;
      // Advance only the original order after the final, fully evidenced handoff.
      const complete=batches.length>0&&batches.every(b=>b.status==='handedOff'&&b.handoff?.handoffQuantity===b.job.quantity&&
        b.job.orderId===id&&b.job.productId===order.productId&&b.job.orderQuantity===order.planned&&b.sourceMatches)&&
        batches.reduce((n,b)=>n+b.quantity,0)===order.planned;
      if(complete&&!data.duplicate&&order.erpStatus==='生產中'){
        const next=await workstationAdvanceOrder(notionToken,order,'生產中','待檢驗',{trackStart:true});
        if(next!=='待檢驗')return reply({error:'已登記交接，但原單有異動，未變更狀態。請主管核對原單。',code:'handoff_source_changed'},409);
        source.erpStatus=next;source.writable=false;source.block='已送檢，等待品管判定。';
      }
      data.transferState=source.erpStatus==='待檢驗'?'sent':data.totals?.handedOff===order.planned?'review':'partial';
    }
    // Workstation storage rolls back the submitted event on a 409. A normal
    // validation conflict must not strand this order in the unknown fence.
    if(status===409&&(transfer||command?.type==='start')&&data?.code==='workstation_rejected_before_write')return reply({...data,code:'order_rejected_before_write'},status);
    if(read&&status===200&&!operatorCode&&(erpPlanning||independent)){
      const outlook=await supplyOutlookIndex(env,organization.id).catch(()=>null);
      return reply({...data,source:{...source,arrivals:workstationArrivals(outlook,order.id)}},status);
    }
    return reply(status===200?{...data,source}:data,status);
  }catch{
    if(list)return reply({error:'暫時無法讀取生產訂單。請按「重新讀取」。'},503);
    if(summary||overdue)return reply({error:'生產回報暫時無法讀取，請重新載入。'},503);
    if(activate)return reply({error:'暫時無法完成裝置啟用，請在這個畫面點「重新連線」。'},503);
    return reply({error:orderMayHaveWritten?'暫時無法確認原訂單或領料。請重新讀取，已送出操作請續接原回執。':'暫時無法確認原訂單或領料，尚未送出操作，請重新讀取。',
      ...((write&&['start','mark-production','mark-issued','handoff'].includes(command?.type))?{code:orderMayHaveWritten?'order_result_unknown':'order_rejected_before_write'}:{})},503);
  }
}

async function erpBoardSummary(request, env, cors) {
  try {
    const url = new URL(request.url);
    const auth = request.headers.get('Authorization') || '';
    const token =
      env.NOTION_TOKEN ||
      env.ERP_NOTION_TOKEN ||
      url.searchParams.get('token') ||
      auth.replace(/^Bearer\s+/i, '');

    if (!token) {
      return new Response(JSON.stringify({
        error: 'Missing Notion token. Set Worker secret NOTION_TOKEN for this read-only summary endpoint.',
      }), { status: 401, headers: jh(cors) });
    }

    const [matPages, orderPages, inboundPages, corderPages, leavePages] = await Promise.all([
      notionQueryAll(token, BOARD_DB.materials),
      notionQueryAll(token, BOARD_DB.orders),
      notionQueryAll(token, BOARD_DB.inbound),
      notionQueryAll(token, BOARD_DB.corders),
      notionQueryAll(token, BOARD_DB.leave),
    ]);

    const mats = matPages.map((p) => ({
      stock: propNumber(p.properties, '目前庫存'),
      safe: propNumber(p.properties, '安全庫存'),
    }));
    const orders = orderPages.map((p) => ({
      status: propSelect(p.properties, '狀態'),
      deadline: propDate(p.properties, '交期'),
      shipDate: propDate(p.properties, '實際出貨日') || propDate(p.properties, '出貨日'),
    }));
    const inbounds = inboundPages.map((p) => ({
      qcStatus: propSelect(p.properties, '品管狀態') || '待品檢',
    }));
    const corders = corderPages.map((p) => ({
      status: propSelect(p.properties, '狀態') || '出貨中',
    }));
    const leaves = leavePages.map((p) => ({
      status: propSelect(p.properties, '審核狀態') || '待審核',
    }));

    const today = taipeiDateString();
    const todayShip = orders.filter((o) => o.shipDate === today).length;
    const waitingShip = orders.filter((o) => o.status === '待出貨').length;
    const waitingPick = orders.filter((o) => ['待領料','待排程'].includes(o.status)).length;
    const inProduction = orders.filter((o) => o.status === '生產中').length;
    const orderQcPending = orders.filter((o) => o.status === '待檢驗' || o.status === '品檢異常').length;
    const inboundQcPending = inbounds.filter((i) => i.qcStatus === '待品檢').length;
    const stockWarning = mats.filter((m) => m.stock <= m.safe).length;
    const overdue = orders.filter((o) => o.deadline && o.deadline < today && o.status !== '已完成' && o.status !== '取消').length;
    const corderShipping = corders.filter((o) => o.status === '出貨中').length;
    const leavePending = leaves.filter((l) => l.status === '待審核').length;
    const qcPending = orderQcPending + inboundQcPending;
    const totalPending = waitingShip + waitingPick + qcPending + stockWarning + overdue + corderShipping + leavePending;

    return respOK(cors, {
      updatedAt: taipeiISOString(),
      todayShip,
      waitingShip,
      waitingPick,
      inProduction,
      qcPending,
      stockWarning,
      overdue,
      corderShipping,
      leavePending,
      totalPending,
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

// Read the five office sources independently. No customer, supplier contact,
// employee identity, itinerary, cost, event history or unpublished copy on TVs.
async function officeSnapshot(request,env,role){
  const now=new Date(),day=taipeiDateString(now),token=erpBearerToken(request);
  const canTrace=['vic','manager','purchase','warehouse','sales'].includes(role);
  const openOrders=new Map(),allocationsByJob=new Map();
  const org=getSupabaseInventoryContext(env).then(({organization})=>encodeURIComponent(organization.id));
  const date=value=>!value?'':value.includes('T')?taipeiDateString(new Date(value)):value.slice(0,10);
  const text=parts=>cleanText((parts||[]).map(x=>x.plain_text||x.text?.content||'').join('')).replace(/\s+/g,' ');
  const active=pages=>{
    const rows=new Map();
    for(const p of pages){
      if(p.archived||p.in_trash)continue;
      if(!p.id||!p.properties)throw Error('incomplete page');
      rows.set(p.id,p.properties);
    }
    return [...rows.values()];
  };
  const orders=async()=>{
    // Select names absent from the Notion schema cannot be used in a filter.
    const pages=await notionQueryAll(token,BOARD_DB.orders,{or:[
      {property:'實際出貨日',date:{equals:day}},
      {and:['已完成','取消'].map(does_not_equal=>({property:'狀態',select:{does_not_equal}}))}
    ]});
    const rows=active(pages).map(p=>({
      number:text(p['訂單號']?.title),status:propSelect(p,'狀態'),due:date(propDate(p,'交期')),
      sent:date(propDate(p,'實際出貨日')||propDate(p,'出貨日'))===day,
    })).sort((a,b)=>(a.due||'9999').localeCompare(b.due||'9999')||a.number.localeCompare(b.number));
    if(canTrace)for(const page of pages){
      if(page.archived||page.in_trash)continue;
      const p=page.properties,status=propSelect(p,'狀態');
      if(!['已完成','取消','已取消'].includes(status))openOrders.set(canonicalNotionId(page.id),{
        number:text(p['訂單號']?.title),due:date(propDate(p,'交期')),status
      });
    }
    const shipping=rows.filter(r=>r.sent||r.status==='待出貨');
    return {
      shipped:rows.filter(r=>r.sent).length,ready:rows.filter(r=>r.status==='待出貨').length,
      shipping:role==='qc'?null:shipping.map(({number,due,sent,status})=>({number,due,sent,ready:status==='待出貨'})),
      checks:rows.filter(r=>['待檢驗','品檢異常'].includes(r.status)).map(({number,due,status})=>({number,due,status}))
    };
  };
  const incoming=async()=>{
    const rows=await supabaseAll(env,'/rest/v1/inbound_receipts?organization_id=eq.'+await org+
      '&archived_at=is.null&select=inbound_number,received_date,qc_status&order=received_date.asc,id.asc');
    return rows.filter(r=>!r.qc_status||r.qc_status==='待品檢').map(r=>({
      number:role==='sales'?'':cleanText(r.inbound_number),received:date(r.received_date)
    }));
  };
  const supply=async()=>{
    const rows=await supabaseAll(env,'/rest/v1/erp_supply_jobs?organization_id=eq.'+await org+
      '&archived_at=is.null&status=neq.'+encodeURIComponent('已結案')+
      '&select=id,work_number,material_sku,due_at,due_date,status,current_step,steps,events,related_order,quantity,unit,inbound_receipt_id,inbound_number&order=id.asc');
    const unique=new Map((await supplyProgressRows(env,await org,rows)).map((r,i)=>[r.id||i,r]));
    return [...unique.values()].filter(r=>!r.archived_at&&['待送出','加工中','待入料','待品檢','待決定'].includes(r.status)).map(r=>{
      const tracking=['待送出','加工中'].includes(r.status);
      const stage=r.status==='加工中'&&r.steps?.[r.current_step]?.due_at;
      const earlier=stage&&(!r.due_at&&!r.due_date|| (r.due_at?Date.parse(stage)<Date.parse(r.due_at):date(stage)<=r.due_date));
      const at=earlier?stage:r.due_at;
      const due=tracking?date(at||r.due_date):'';
      const plan=supplyPlan(r),step=Number(r.current_step||0),count=r.steps?.length||0;
      const job={number:cleanText(r.work_number),sku:cleanText(r.material_sku),status:r.status,fulfillment:r.fulfillment,
        due,stage:!!earlier,late:!!(tracking&&(at?Date.parse(at)<now.getTime():due&&due<day)),
        process:tracking?cleanText(r.steps?.[step]?.type):'',next:tracking?cleanText(r.steps?.[step+1]?.type):'',
        step:tracking&&step<count?step+1:0,count,remaining:plan.remaining,
        quantity:r.quantity??null,unit:cleanText(r.unit)||'件',
        back:tracking?plan.return_at:null,stock:plan.stock_at,finish:tracking?r.due_at||null:null};
      if(canTrace)allocationsByJob.set(job,plan.allocations);
      return job;
    }).sort((a,b)=>Number(b.late)-Number(a.late)||(a.due||'9999').localeCompare(b.due||'9999'));
  };
  const outings=async()=>{
    const res=await erpStaffOutings(request,env,{},new URL('https://erp-internal/staff-outings?day='+day));
    if(!res.ok)throw Error('outing read failed');
    const {active,returned}=await res.json();
    return {expected:active.map(r=>r.expected_at||null).sort((a,b)=>(a||Infinity)-(b||Infinity)),returned:returned.length};
  };
  const announcements=async()=>{
    const pages=await notionQueryAll(token,'e2950944-dbe2-43f6-afd5-ca0ff2980f86');
    return active(pages).filter(p=>['已發佈','發佈'].includes(propSelect(p,'狀態'))&&date(propDate(p,'發佈日期'))<=day)
      .map(p=>({title:text(p['標題']?.title).slice(0,100),excerpt:text(p['內容']?.rich_text).slice(0,180),
        pinned:!!p['置頂']?.checkbox,order:p['顯示順序']?.number||99,date:date(propDate(p,'發佈日期'))}))
      .sort((a,b)=>Number(b.pinned)-Number(a.pinned)||(a.pinned?a.order-b.order:0)||b.date.localeCompare(a.date));
  };
  const sections={orders,incoming,supply,outings,announcements};
  const result={day,readAt:now.toISOString()};
  await Promise.all(Object.entries(sections).map(async([name,read])=>{
    let timer;
    try{
      result[name]=await Promise.race([read(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('timeout')),12500);})]);
    }catch{result[name]=null;}finally{clearTimeout(timer);}
  }));
  // Bind by original UUID only. Never send raw events, supplier, notes or customer to a shared screen.
  if(canTrace)for(const job of result.supply||[]){
    job.links=result.orders?[]:null;
    if(!job.links)continue;
    for(const a of allocationsByJob.get(job)||[]){
      const order=openOrders.get(canonicalNotionId(a.order_id));
      if(order)job.links.push({...order,quantity:a.quantity,atRisk:!!(job.stock&&order.due&&date(job.stock)>order.due)});
    }
  }
  return result;
}

async function notionQueryAll(token, databaseId, filter = null) {
  let cursor = null;
  const results = [];
  const seen = new Set();
  do {
    const body = { page_size: 100 };
    if(filter)body.filter=filter;
    if (cursor) body.start_cursor = cursor;
    const res = await fetch(`https://api.notion.com/v1/databases/${databaseId}/query`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Notion-Version': '2022-06-28',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok || data.object === 'error') {
      throw new Error(data.message || `Notion query failed: ${databaseId}`);
    }
    if (!Array.isArray(data.results)) throw new Error('Notion list response format invalid');
    results.push(...data.results);
    cursor = data.has_more ? data.next_cursor : null;
    if (data.has_more && (!cursor || seen.has(cursor))) throw new Error('Notion pagination incomplete');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return results;
}

async function erpStaffOutings(request, env, cors, url) {
  const reply = (body, status = 200) => Response.json(body, {status, headers: {...cors, 'Cache-Control': 'no-store'}});
  const roster = url.pathname.endsWith('/roster');
  const reading = request.method === 'GET';
  if (!reading && (roster || request.method !== 'POST')) return reply({error: '不支援此操作。'}, 405);
  if (!(await erpClientAuthorized(request))) return reply({error: '請登入 ERP 後再查閱外出紀錄。'}, 401);
  const role = cleanText(request.headers.get('X-ERP-Role')).toLowerCase();
  if (!(reading ? outingReaders : outingWriters).includes(role)) return reply({error: '目前角色無法使用此外出功能。'}, 403);

  const names = async () => outingEmployeeNames(await notionQueryAll(erpBearerToken(request), BOARD_DB.leaveStats));
  try {
    if (roster) return reply({employees: await names()});
    let command;
    if (reading && url.searchParams.has('month')) {
      const month = url.searchParams.get('month');
      if (!outingMonthBounds(month) || url.searchParams.has('day')) return reply({error: '月份格式不符。'}, 400);
      command = {type: 'month', month};
    } else if (reading) {
      const day = url.searchParams.get('day') || new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
      if (!outingDayBounds(day)) return reply({error: '日期格式不符。'}, 400);
      command = {type: 'read', day, frequent: outingWriters.includes(role) && url.searchParams.get('frequent') === '1'};
    } else {
      if (!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') || '')) {
        return reply({error: '操作格式不符。'}, 415);
      }
      if (Number(request.headers.get('Content-Length')) > 4096) return reply({error: '操作內容過長。'}, 413);
      const raw = await request.text();
      if (raw.length > 4096) return reply({error: '操作內容過長。'}, 413);
      let body;
      try { body = JSON.parse(raw); } catch { return reply({error: '操作格式不符。'}, 400); }
      if (typeof body?.id !== 'string' || !workstationId.test(body.id) || !['start', 'return'].includes(body.type)) {
        return reply({error: '無法識別這筆外出操作。'}, 400);
      }
      command = {type: body.type, id: body.id.toLowerCase(), role};
      if (body.type === 'start') {
        const employee = typeof body.employee === 'string' ? body.employee.trim() : '';
        const destination = typeof body.destination === 'string' ? body.destination.trim() : '';
        if (!employee || employee.length > 120 || !destination || destination.length > 80 || /[\x00-\x1f\x7f]/.test(destination)) {
          return reply({error: '請選擇姓名，並填寫 80 字以內的去向。'}, 400);
        }
        if (!(await names()).includes(employee)) return reply({error: '姓名已不在請假單名單中，請更新名單。'}, 409);
        const expected_at = body.expected_at ?? null;
        if (expected_at !== null && (!Number.isSafeInteger(expected_at) || expected_at <= 0 || expected_at > 253402271999999)) {
          return reply({error:'預計返回時間格式有誤，請重新選擇或清除時間。'}, 400);
        }
        Object.assign(command, {employee, destination, expected_at});
      }
    }

    const binding = env.PRODUCTION_SCHEDULE_GUARD;
    const stub = binding.get(binding.idFromName('erp-staff-outings:v1:' + BOARD_DB.leaveStats));
    const response = await stub.fetch('https://erp-internal/staff-outings', {
      method: 'POST', body: JSON.stringify(command),
    });
    return reply(await response.json(), response.status);
  } catch {
    return reply({error: reading ? '暫時無法讀取外出資料，請稍後更新。' : '外出操作結果尚未確認，請更新看板或重試原操作。'}, 503);
  }
}

function shipmentDayValid(day){
  return typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(Date.parse(day))&&
    new Date(day).toISOString().slice(0,10)===day&&day<=taipeiISOString().slice(0,10);
}
async function erpShipBatch(request,env,cors){
  const b=await request.json().catch(()=>null);
  if(!['vic','manager','sales','warehouse','purchase'].includes(request.headers.get('X-ERP-Role')))
    return Response.json({error:'此角色不可登記出貨。'},{status:403,headers:cors});
  if(!b||![b.orderId,b.requestId,b.productId].every(id=>typeof id==='string'&&workstationId.test(id))||
     ![b.total,b.qty,b.expected].every(Number.isSafeInteger)||b.total<1||b.qty<1||b.expected<0||b.qty>b.total-b.expected||
     !shipmentDayValid(b.day)||typeof b.note!=='string'||b.note.length>160||typeof b.orderNo!=='string'||!b.orderNo.trim())
    return resp400(cors,'請核對原單，輸入有效出貨日期與本次件數，不可超過剩餘量。');
  const {orderId,requestId,productId,total,qty,expected,day,note,orderNo}=b;
  return guardedOrderOperation(request,env,cors,orderId,'shipmentBatch',{orderId,requestId,productId,total,qty,expected,day,note,orderNo});
}
async function writeShipmentBatch(b,headers,env,cors,verifyOnly=false){
  const token=headers.Authorization.slice(7),role=headers['X-ERP-Role'];
  const reject=error=>Response.json({error,code:'order_rejected_before_write'},{status:409,headers:cors});
  const unknown=()=>Response.json({error:'出貨結果待核對，請沿用原批次重查。'},{status:503,headers:cors});
  const read=async()=>{
    const page=await corderRecoveryNotion(token,b.orderId),o=workstationCandidate(page),props=page.properties;
    if(!o||!['domestic','overseas'].includes(o.kind)||o.id!==b.orderId||o.number!==b.orderNo||
      o.planned!==b.total||o.productId!==b.productId||!['待出貨','已完成'].includes(o.erpStatus))throw Error('stale');
    const field=props['出貨批次'];
    if(!Array.isArray(field?.rich_text)||field.has_more)throw Error('schema');
    const raw=field.rich_text.map(t=>t.plain_text??t.text?.content).join('');
    const rows=raw?JSON.parse(raw):[];
    if(!Array.isArray(rows))throw Error('history');
    let shipped=0,last='';
    const ids=new Set();
    for(const r of rows){
      if(!workstationId.test(r.id)||ids.has(r.id)||r.orderId!==o.id||r.productId!==o.productId||r.total!==o.planned||
        !Number.isSafeInteger(r.qty)||r.qty<1||r.qty>b.total-shipped||!shipmentDayValid(r.day)||r.day<last)throw Error('history');
      ids.add(r.id);shipped+=r.qty;last=r.day;
    }
    const finished=shipped===o.planned;
    if((o.erpStatus==='已完成')!==finished||(props['實際出貨日']?.date?.start||'')!==(finished?last:''))throw Error('stale');
    return {rows,shipped,last,status:o.erpStatus};
  };
  const receipt=(s,replayed=false)=>respOK(cors,{ok:true,replayed,orderId:b.orderId,requestId:b.requestId,shipped:s.shipped,
    remaining:b.total-s.shipped,status:s.status,shipDate:s.shipped===b.total?s.last:'',rows:s.rows});
  const matches=s=>{
    const i=s.rows.findIndex(r=>r.id===b.requestId),r=s.rows[i];
    return r&&r.qty===b.qty&&r.day===b.day&&r.note===b.note&&r.role===role&&
      s.rows.slice(0,i).reduce((v,x)=>v+x.qty,0)===b.expected;
  };
  let current;
  try{current=await read();}catch(e){
    return reject(e.message==='schema'?'出貨批次欄位尚未就緒，請通知管理者。':'原單或出貨紀錄無法核對，請同步後重開原單。');
  }
  if(matches(current))return receipt(current,true);
  if(verifyOnly)return unknown();
  if(current.rows.some(r=>r.id===b.requestId)||b.expected!==current.shipped||current.status!=='待出貨')
    return reject('出貨進度已變更，請同步後核對最新批次，不要重複登記。');
  if(b.day<current.last)return reject('本次日期不可早於上一批出貨日。');
  try{
    const ctx=await getSupabaseInventoryContext(env);
    const pending=await supabaseFetch(env,`/rest/v1/pick_lists?organization_id=eq.${ctx.organization.id}&source_order_notion_page_id=eq.${b.orderId}&archived_at=is.null&status=eq.${encodeURIComponent('待回料確認')}&select=id&limit=1`);
    if(!Array.isArray(pending)||pending.length)return reject('有回料申請待核對，請先聯絡倉管，不要重開訂單。');
  }catch{return reject('暫時無法核對回料狀態，尚未登記出貨。');}
  const rows=current.rows.concat({id:b.requestId,orderId:b.orderId,productId:b.productId,total:b.total,
    qty:b.qty,day:b.day,note:b.note,role,at:new Date().toISOString()});
  const chunks=JSON.stringify(rows).match(/[\s\S]{1,900}/gu);
  if(chunks.length>24)return reject('批次紀錄過長，請聯絡管理者。');
  const patch={'出貨批次':{rich_text:chunks.map(content=>({text:{content}}))}};
  if(current.shipped+b.qty===b.total){
    patch['實際出貨日']={date:{start:b.day}};
    patch['狀態']={select:{name:'已完成'}};
  }
  // Exactly one source PATCH. A lost response only permits readback of this batch ID.
  try{await corderRecoveryNotion(token,b.orderId,patch);}
  catch(e){if([400,401,403,404,422,429].includes(e.notionStatus))return reject('未能儲存批次，請核對權限和原單。');}
  try{
    const saved=await read();
    if(matches(saved)&&JSON.stringify(saved.rows)===JSON.stringify(rows))return receipt(saved);
  }catch{}
  return unknown();
}
async function crmShipment(request,env,cors){
  const token=erpBearerToken(request);
  if(!token||token!==cleanText(env.NOTION_TOKEN||env.ERP_NOTION_TOKEN||'')||!(await erpClientAuthorized(request)))
    return Response.json({error:'僅授權 CRM 連線可回寫。'},{status:403,headers:cors});
  const b=await request.json().catch(()=>null);
  const day=b?.shipDate;
  if(!b||b.operation!=='update-status'||b.humanConfirmed!==true||!workstationId.test(b.orderId)||
    !workstationId.test(b.operationId)||!cleanText(b.orderNo)||!Number.isFinite(Date.parse(b.expectedUpdatedAt))||
    b.expectedStatus!=='待出貨'||b.status!=='已完成'||!/^\d{4}-\d{2}-\d{2}$/.test(day)||
    !Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day||day>taipeiISOString().slice(0,10))
    return resp400(cors,'僅可確認待出貨原單，請填有效實際出貨日。其他狀態請回 ERP 原單處理。');
  return guardedOrderOperation(request,env,cors,b.orderId,'crmShipment',{
    requestId:b.operationId,orderId:b.orderId.toLowerCase(),orderNo:cleanText(b.orderNo),shipDate:day,expectedUpdatedAt:b.expectedUpdatedAt
  });
}
async function writeCrmShipment(b,token,cors,verifyOnly=false){
  const rejection=error=>Response.json({code:'order_rejected_before_write',error},{status:409,headers:cors});
  const unknown=()=>Response.json({error:'出貨結果待核對，請查 ERP 原單。'},{status:503,headers:cors});
  const read=async()=>{
    const page=await corderRecoveryNotion(token,b.orderId),row=workstationCandidate(page);
    if(!row||!['domestic','overseas'].includes(row.kind)||row.id!==b.orderId||row.number!==b.orderNo)return null;
    if(page.properties['出貨批次']?.rich_text?.length)return null;
    return {status:row.erpStatus,day:page.properties['實際出貨日']?.date?.start,version:page.last_edited_time};
  };
  const confirmed=r=>r?.status==='已完成'&&r.day===b.shipDate;
  const success=()=>respOK(cors,{ok:true,updated:true,readBack:true,orderId:b.orderId,orderNo:b.orderNo,status:'已完成',shipDate:b.shipDate});
  let row;
  try{row=await read();}catch{return rejection('無法讀取原單，請重新整理。');}
  if(verifyOnly)return confirmed(row)?success():rejection('原單已變更，請重新讀取。');
  if(!row||row.status!=='待出貨'||row.version!==b.expectedUpdatedAt||row.day&&row.day!==b.shipDate)
    return rejection('原單已變更或非待出貨，請重新整理並核對日期。');
  try{
    await corderRecoveryNotion(token,b.orderId,{'實際出貨日':{date:{start:b.shipDate}},'狀態':{select:{name:'已完成'}}});
    return confirmed(await read())?success():unknown();
  }catch{return unknown();}
}
const orderCurrencies=new Set('TWD USD EUR JPY CNY HKD GBP AUD CAD SGD'.split(' '));
const orderTitle=p=>(p['訂單號']?.title||[]).map(x=>x.plain_text??x.text?.content??'').join('').trim();
const priceText=value=>({rich_text:value?[{text:{content:value}}]:[]});
function pricingProblem(price,currency,reason){
  if(typeof price!=='number'||!Number.isFinite(price)||price<0)return '請填寫有效的產品單價。免費樣品或補寄請填 0 並選原因。';
  if(!orderCurrencies.has(currency))return '請選擇這張訂單的交易幣別。';
  if(price===0&&!['sample','replacement'].includes(reason))return '單價為 0，請選擇「樣品」或「補寄」。';
  if(price>0&&reason!=null&&reason!=='')return '有價品項請清除零價原因。';
  return '';
}
function orderPricing(p){
  const currency=saleText(p,'交易幣別')||null,zeroPriceReason=saleText(p,'零價原因')||null,productCode=saleText(p,'建單料號')||null;
  return {orderPricingVersion:currency&&productCode?1:null,currency,zeroPriceReason,productCode};
}
function samePricing(p,line){
  const x=orderPricing(p);
  return (p['產品單價']?.number??null)===line.unitPrice&&x.currency===(line.currency||null)&&
    x.zeroPriceReason===(line.zeroPriceReason||null)&&x.productCode===(line.productCode||null);
}
async function pricedMaterial(env,code,id){
  const sku=typeof code==='string'?code.trim():'';
  if(!sku||sku.length>250||/[\x00-\x1f]/.test(sku))return null;
  const {organization}=await getSupabaseInventoryContext(env);
  const row=await uniqueSkuRow(env,sku,'sku,notion_page_id','organization_id=eq.'+encodeURIComponent(organization.id));
  const page=row?.notion_page_id;
  if(!isUuid(page)||id&&canonicalNotionId(page)!==canonicalNotionId(id))return null;
  return {productPageId:page.toLowerCase(),productCode:row.sku.trim()};
}
const skuProblem='請核對正式料號與品項，兩者須與料件主檔完全相符。找不到時請先請倉管建檔。';
async function verifyPricedLine(env,p){
  if(!Number.isSafeInteger(p['訂購數量']?.number)||p['訂購數量'].number<=0)return '請填寫大於零的整數件數。';
  const {productCode,currency,zeroPriceReason}=orderPricing(p);
  const problem=pricingProblem(p['產品單價']?.number,currency,zeroPriceReason);
  if(problem)return problem;
  const ref=p['成品']?.relation;
  if(ref?.length!==1||!isUuid(ref[0]?.id))return skuProblem;
  try{
    const row=await pricedMaterial(env,productCode,ref[0].id);
    if(!row)return skuProblem;
    p['建單料號']=priceText(row.productCode);
    p['交易幣別']=priceText(currency);
    p['零價原因']=priceText(zeroPriceReason);
    return '';
  }catch{return '料號無法唯一查驗，請重新讀取或請倉管確認有無重複。';}
}
// Use the same order-number owner as CRM, including during concurrent appends.
async function guardedErpSale(owner,{body,token,notionVersionHeader}){
  const reject=message=>Response.json({object:'error',code:'order_rejected_before_write',message},{status:409});
  const unknown=()=>Response.json({object:'error',message:'建單結果待核對。請重新讀取訂單，勿重送。'},{status:502});
  if(owner.creating)return reject('同單正在處理，請稍後核對原單。');
  owner.creating=true;
  try{
    const p=body.properties,no=orderTitle(p),skuId=canonicalNotionId(p['成品'].relation[0].id);
    const rows=await notionQueryAll(token,BOARD_DB.orders,{property:'訂單號',title:{equals:no}});
    if(await owner.storage.get('pending'))return reject('前次建單尚待核對，請先查看原單。');
    if(!await erpSaleSettled(owner.storage,rows,no))return unknown();
    for(const page of rows){
      const q=page.properties;
      if(orderTitle(q)!==no)continue;
      if(['取消','已取消','作廢'].includes(q['狀態']?.select?.name))return reject('原單已取消或作廢，請核對訂單號。');
      if(saleText(q,'交易幣別')!==saleText(p,'交易幣別'))return reject('同單幣別不同或舊單缺少幣別，請先核對原單。');
      if(['客戶編號','客戶主檔ID'].some(k=>saleText(q,k)!==saleText(p,k))||q['客戶名稱']?.select?.name!==p['客戶名稱']?.select?.name||
          q['訂單類型']?.select?.name!==p['訂單類型']?.select?.name||q['下單日期']?.date?.start!==p['下單日期']?.date?.start)
        return reject('同號訂單的客戶或日期不同，請先核對原單。');
      if(q['成品']?.relation?.length!==1||canonicalNotionId(q['成品'].relation[0].id)===skuId)
        return reject('同號訂單已有此品項或料號待核對，請開啟原單確認。');
    }
    await owner.storage.put('erp-pending',{skuId,quantity:p['訂購數量'].number,...orderPricing(p),unitPrice:p['產品單價'].number});
    const r=await fetch('https://api.notion.com/v1/pages',{method:'POST',headers:{Authorization:'Bearer '+token,'Notion-Version':notionVersionHeader,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const page=await responseJson(r);
    if(!r.ok){
      if(![400,401,403,404,422,429].includes(r.status))return unknown();
      await owner.storage.delete('erp-pending');
      return reject('訂單未建立，請確認欄位及寫入權限。');
    }
    const q=page?.properties;
    if(!isUuid(page?.id)||!q||orderTitle(q)!==no||q['成品']?.relation?.length!==1||canonicalNotionId(q['成品'].relation[0].id)!==skuId||
       q['訂購數量']?.number!==p['訂購數量']?.number||!samePricing(q,{...orderPricing(p),unitPrice:p['產品單價'].number}))return unknown();
    await owner.storage.delete('erp-pending');
    return Response.json(page);
  }catch{return unknown();}finally{owner.creating=false;}
}
async function erpSaleSettled(storage,rows,no){
  const pending=await storage.get('erp-pending');
  if(!pending)return true;
  const hits=rows.filter(({properties:q})=>orderTitle(q)===no&&q['成品']?.relation?.length===1&&
    canonicalNotionId(q['成品'].relation[0].id)===pending.skuId&&q['訂購數量']?.number===pending.quantity&&samePricing(q,pending));
  if(hits.length!==1)return false;
  await storage.delete('erp-pending');
  return true;
}
async function erpB2bOrderCreate(request, env, cors) {
  try {
    if (!(await erpClientAuthorized(request))) return unauthorizedErpClient(cors);
    const body = await request.json();
    const order = body?.order || body || {};
    const orderNo = cleanText(order.orderNo || order.order_no);
    const customerName = cleanText(order.customerName || order.customer_name);
    let productPageId = cleanText(order.productPageId || order.product_page_id);
    const productCode = cleanText(order.productCode || order.product_code || order.product);
    const quantity = Number(order.quantity ?? order.qty);
    const deadline = cleanText(order.deadline);
    const reject=error=>Response.json({code:'order_rejected_before_write',error},{status:400,headers:cors});
    if(!productPageId&&!productCode)return reject(skuProblem);
    if (!orderNo || !customerName || !Number.isFinite(quantity) || quantity <= 0 || !deadline) {
      return reject('請完整填寫訂單號、客戶、正確件數及交期。');
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(deadline)) return resp400(cors, 'deadline must be YYYY-MM-DD');

    const authHeader = request.headers.get('Authorization') || '';
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    const priced=['currency','zeroPriceReason','orderPricingVersion'].some(k=>Object.hasOwn(order,k));
    let pricing;
    if(priced){
      if(Object.hasOwn(order,'orderPricingVersion')&&order.orderPricingVersion!==1)return reject('建單版本不符，請重新整理。');
      const problem=pricingProblem(order.unitPrice,order.currency,order.zeroPriceReason);
      if(problem)return reject(problem);
      if(typeof order.productCode!=='string'||!order.productCode.trim())return reject(skuProblem);
      if(/^[\da-f]{32}$/i.test(productPageId))productPageId=productPageId.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5');
      if(productPageId&&!isUuid(productPageId))return reject(skuProblem);
      let row;
      try{row=await pricedMaterial(env,order.productCode,productPageId);}catch{return reject('無法唯一核對正式料號，請核對主檔後重試。');}
      if(!row)return reject(skuProblem);
      productPageId=row.productPageId;
      pricing={currency:order.currency,zeroPriceReason:order.zeroPriceReason||null,productCode:row.productCode};
    }else if (!productPageId && productCode) {
      const materialPages = await notionQueryAll(token, BOARD_DB.materials);
      const normalizedCode = productCode.toLowerCase();
      const materials = materialPages.filter((page) => {
        const code = cleanText(page?.properties?.['料件編號']?.rich_text?.[0]?.plain_text || page?.properties?.['料件編號']?.title?.[0]?.plain_text || page?.properties?.['Name']?.title?.[0]?.plain_text).toLowerCase();
        return code === normalizedCode;
      });
      if(materials.length>1)return resp400(cors,'料號對應多筆資料，請先核對 ERP 料件。');
      const material=materials[0];
      if (!material) return resp400(cors, `ERP 找不到料號：${productCode}`);
      productPageId = material.id;
    }
    if(!workstationId.test(productPageId)||!Number.isSafeInteger(quantity))return resp400(cors,'請核對料號與整數件數。');
    const price=order.unitPrice??order.unit_price;
    const item={orderNo,customerName,productPageId:productPageId.toLowerCase(),quantity,deadline,
      orderType:cleanText(order.orderType||order.order_type)||'國外',piNo:cleanText(order.piNo||order.pi_no),
      note:cleanText(order.note||order.notes),unitPrice:price==null||price===''?null:Number(price)};
    if(!['國內','國外'].includes(item.orderType)||item.note.length>2000||item.unitPrice!==null&&(!Number.isFinite(item.unitPrice)||item.unitPrice<0))
      return resp400(cors,'請核對訂單類型、單價及備註長度。');
    // Keep the legacy signature for receipt recovery only. New creates require all three fields.
    if(['orderDate','customerNumber','customerId'].some(k=>Object.hasOwn(order,k))){
      const customerId=cleanText(order.customerId).toLowerCase().replace(/^([a-f0-9]{8})([a-f0-9]{4})([a-f0-9]{4})([a-f0-9]{4})([a-f0-9]{12})$/,'$1-$2-$3-$4-$5');
      if(typeof order.orderDate!=='string'||typeof order.customerNumber!=='string'||!isUuid(customerId)||
        order.customerNumber.trim()!==order.customerNumber||!order.customerNumber||!order.orderDate){
        return Response.json({code:'order_rejected_before_write',error:'請提供完整的下單日期、原客編與客戶主檔 ID。'},{status:400,headers:cors});
      }
      Object.assign(item,{orderDate:order.orderDate,customerNumber:order.customerNumber,customerId});
    }
    if(priced)Object.assign(item,pricing);
    const signature=await sha256Short(JSON.stringify(item)),draft=cleanText(body.artifactId);
    const key=draft?await sha256Short('draft:'+draft):signature;
    const guard=env.PRODUCTION_SCHEDULE_GUARD;
    if(!guard)return resp500(cors,'建單保護服務無法連線，未建立訂單。');
    const name=await sha256Short(orderNo);
    const stub=guard.get(guard.idFromName('crm-number:v1:'+name));
    const response=await stub.fetch('https://erp-internal/crm-create',{method:'POST',
      body:JSON.stringify({item,key,signature,token,claim:!!draft,append:!!draft&&body.appendLine===true})});
    return new Response(response.body,{status:response.status,headers:jh(cors)});
  } catch {
    return resp500(cors,'建立結果待核對。請保留原草稿並核對 ERP 原單，勿另建草稿。');
  }
}

// One durable owner per displayed order number. Only hashes and original IDs persist.
async function guardedCrmCreate(owner,{item:order,key,signature,token,claim,append}){
  const {storage}=owner;
  const error=(message,status=409)=>Response.json({error:message},{status});
  const pending='上次建立結果待核對。請沿用原草稿查詢，勿重複建立。';
  if(owner.creating)return error('同單正在建立，請稍後用原草稿核對。');
  owner.creating=true;
  try{
    const {orderNo,customerName,productPageId,quantity,deadline}=order;
    const before=await storage.get('pending'),saved=await storage.get('ok:'+key);
    if(before&&(before.key!==key||before.signature!==signature))return error(pending);
    if(saved&&saved.signature!==signature)return error('草稿已用於其他內容，請核對 ERP 原單。');
    const pages=await notionQueryAll(token,BOARD_DB.orders,{property:'訂單號',title:{equals:orderNo}});
    if(!await erpSaleSettled(storage,pages,orderNo))return error(pending);
    const txt=xs=>cleanText((xs||[]).map(x=>x.plain_text??x.text?.content).join(''));
    const same=pages.filter(p=>txt(p.properties?.['訂單號']?.title)===orderNo);
    const group=p=>!p.archived&&!p.in_trash&&!['取消','已取消','作廢'].includes(propSelect(p.properties,'狀態'))&&
      cleanText(p.properties['客戶名稱']?.select?.name)===customerName&&propSelect(p.properties,'訂單類型')===order.orderType&&
      (saleText(p.properties,'交易幣別')||null)===(order.currency||null)&&txt(p.properties['PI單號']?.rich_text)===order.piNo&&
      (p.properties['下單日期']?.date?.start||'')===(order.orderDate||'')&&
      saleText(p.properties,'客戶編號')===(order.customerNumber||'')&&
      saleText(p.properties,'客戶主檔ID').toLowerCase()===(order.customerId||'');
    const product=p=>p.properties['成品']?.relation?.length===1&&!p.properties['成品'].has_more&&
      canonicalNotionId(p.properties['成品'].relation[0].id)===canonicalNotionId(productPageId);
    const matches=same.filter(p=>group(p)&&product(p)&&p.properties['訂購數量']?.number===quantity&&
      p.properties['交期']?.date?.start===deadline&&samePricing(p.properties,order)&&
      txt(p.properties['業務備註']?.rich_text)===order.note);
    const confirm=async(page,idempotent)=>{
      const id=page.id,props=page.properties;
      // A successful HTTP response alone does not prove the expected order or its fields persisted.
      if(!props||txt(props['訂單號']?.title)!==orderNo||!group(page)||!product(page)||
         props['訂購數量']?.number!==quantity||props['交期']?.date?.start!==deadline||!samePricing(props,order)||
         props['下單日期']?.date?.end||props['客戶主檔ID']?.has_more||props['客戶編號']?.has_more||
         (page.parent?.database_id&&canonicalNotionId(page.parent.database_id)!==canonicalNotionId(BOARD_DB.orders))){
        return error(pending,502);
      }
      await storage.put('ok:'+key,{signature,id});
      await storage.delete('pending');
      return Response.json({ok:true,idempotent,formalOrderCreated:true,orderId:id,orderNo,
        orderEvidenceVersion:1,legacyReceipt:!order.orderDate,...orderPricing(props),unitPrice:order.unitPrice,productPageId:props['成品'].relation[0].id,
        orderDate:props['下單日期']?.date?.start||null,customerId:saleText(props,'客戶主檔ID').toLowerCase()||null,
        customerNumber:saleText(props,'客戶編號')||null});
    };
    const conflict='同號訂單資料不同或無法唯一核對，未新增。請查原單、單價與備註；不同產品請明確勾選追加。';
    if(saved&&matches[0]?.id!==saved.id)return error(conflict);
    if(matches.length>1)return error(conflict);
    if(!matches.length){
      if(before||saved)return error(pending);
      if(same.length&&(!append||same.some(p=>!group(p)||product(p)||p.properties['成品']?.relation?.length!==1||p.properties['成品'].has_more)))return error(conflict);
      if(!same.length&&append)return error('找不到相同單號的原單，未追加。');
    }
    const evidence={
      '下單日期':{date:{start:order.orderDate}},
      '客戶編號':{rich_text:[{text:{content:order.customerNumber}}]},
      '客戶主檔ID':{rich_text:[{text:{content:order.customerId}}]}
    };
    if(!matches.length){
      const problem=pricingProblem(order.unitPrice,order.currency,order.zeroPriceReason)||await verifySaleEvidence({...evidence,'訂單類型':{select:{name:order.orderType}},'客戶名稱':{select:{name:customerName}}},token);
      if(problem)return Response.json({code:'order_rejected_before_write',error:problem},{status:400});
    }
    if(claim){
      const guard=owner.env.PRODUCTION_SCHEDULE_GUARD;
      const lock=guard.get(guard.idFromName('crm-draft:v1:'+key));
      const result=await lock.fetch('https://erp-internal/crm-claim',{method:'POST',body:signature});
      if(!result.ok)return error('此草稿已用於其他訂單或內容，請先核對原單。');
    }
    if(matches.length)return await confirm(matches[0],true);
    await storage.put('pending',{key,signature});
    const properties = {
      '訂單號': { title: [{ text: { content: orderNo } }] },
      ...evidence,
      '交易幣別':priceText(order.currency),'建單料號':priceText(order.productCode),'零價原因':priceText(order.zeroPriceReason),
      '客戶名稱': { select: { name: customerName } },
      '訂購數量': { number: quantity },
      '狀態': { select: { name: '待領料' } },
      '訂單類型': { select: { name: cleanText(order.orderType || order.order_type) || '國外' } },
      '業務備註': { rich_text: [{ text: { content: cleanText(order.note || order.notes) } }] },
      '成品': { relation: [{ id: productPageId }] },
      '交期': { date: { start: deadline } },
    };
    const unitPrice = order.unitPrice ?? order.unit_price;
    if (unitPrice !== '' && unitPrice !== null && unitPrice !== undefined && Number.isFinite(Number(unitPrice))) {
      properties['產品單價'] = { number: Number(unitPrice) };
    }
    const piNo = cleanText(order.piNo || order.pi_no);
    if (piNo) properties['PI單號'] = { rich_text: [{ text: { content: piNo } }] };

    // A lost create receipt must be reconciled against the source before any retry.
    const response = await fetch('https://api.notion.com/v1/pages', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Notion-Version': '2022-06-28',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ parent: { database_id: BOARD_DB.orders }, properties }),
    });
    const payload = await responseJson(response);
    if(!response.ok||!workstationId.test(payload?.id)){
      if([400,401,403,404,422,429].includes(response.status))await storage.delete('pending');
      return error(response.ok||response.status>=500?pending:'ERP 未接受建立，請核對原資料與權限。',response.ok?502:response.status);
    }
    return await confirm(payload,false);
  }catch{return error(pending,500);}
  finally{owner.creating=false;}
}

// Customer scope only. Keep reference dates, UI labels and Notion select-option
// IDs out of the CRM order-date and customer-page identities.
const saleClaim=Symbol('verified customer lookup request');
const saleMasters={
  overseas:{db:'19fff6f4-24bb-80fe-b265-c62fa39c814c',field:'%5DciP',title:'Name'},
  domestic:{db:'987033cc-2ce6-48d3-9557-ed936dd42904',field:'~%7B%5D~',title:'客戶名稱'}
};
function saleText(props,key){
  const chunks=props?.[key]?.rich_text;
  return Array.isArray(chunks)?chunks.map(x=>x.plain_text??x.text?.content??'').join(''):'';
}
async function verifySaleEvidence(props,token,pending=false){
  const type=props['訂單類型']?.select?.name,kind=type==='國內'?'domestic':type==='國外'?'overseas':null;
  const label=cleanText(props['客戶名稱']?.select?.name);
  const day=props['下單日期']?.date;
  if(!kind||!label||/選擇(?:國內|國外)?客戶/.test(label))return '請重新選擇國內或國外客戶。';
  if(!day||day.end||!/^\d{4}-\d\d-\d\d$/.test(day.start)||!Number.isFinite(Date.parse(day.start))||
    new Date(day.start).toISOString().slice(0,10)!==day.start)return '請依客戶原單填寫有效的下單日期。';
  if(/^999TTT$/i.test(label))return '請核對客戶主檔，999TTT 不可作為客戶身分。';
  if(pending){
    if(kind!=='domestic'||['客戶主檔ID','客戶編號'].some(key=>Object.hasOwn(props,key)))return '僅國內未歸戶訂單可暫列客戶待核。';
    return null;
  }
  const number=saleText(props,'客戶編號'),id=saleText(props,'客戶主檔ID');
  if(!number||number.trim()!==number||/^999TTT$/i.test(number)||!isUuid(id)||
    ['客戶主檔ID','客戶編號'].some(k=>{
      const chunks=props[k]?.rich_text;
      return chunks?.length!==1||typeof chunks[0]?.text?.content!=='string'||chunks[0].text.content!==saleText(props,k);
    }))return '請選擇有正式客編與主檔 ID 的客戶，未建立訂單。';
  const {db,title}=saleMasters[kind];
  try{
    const res=await fetch('https://api.notion.com/v1/databases/'+db+'/query',{
      method:'POST',signal:AbortSignal.timeout(4000),headers:{Authorization:'Bearer '+token,'Notion-Version':'2022-06-28','Content-Type':'application/json'},
      body:JSON.stringify({filter:{property:'客戶編號',rich_text:{equals:number}},page_size:2})
    });
    if(!res.ok)throw Error('master');
    const data=await res.json(),page=data.results?.[0];
    const name=page?.properties?.[title]?.title?.map(x=>x.plain_text).join('').trim();
    if(data.has_more===false&&!data.next_cursor&&data.results?.length===1&&page?.object==='page'&&!page.archived&&!page.in_trash&&
      canonicalNotionId(page.parent?.database_id)===canonicalNotionId(db)&&isUuid(page.id)&&page.id.toLowerCase()===id.toLowerCase()&&
      saleText(page.properties,'客戶編號')===number&&(label===number||label===name))return null;
    return '客戶名稱、編號與主檔無法唯一核對，請重新選擇客戶。';
  }catch{return '目前無法查驗客戶主檔，尚未建單，請稍後再試。';}
}
function customerOrderEvidence(props) {
  const dateKeys=['下單日期','下單日','訂單日期','訂購日期'];
  const dates=dateKeys.filter(key=>props[key]?.date?.start);
  const date=dates.length?props[dates[0]].date.start:null;
  const valid=date&&/^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(Date.parse(date))&&
    new Date(date).toISOString().slice(0,10)===date&&dates.every(key=>
      props[key].type==='date'&&!props[key].date.end&&props[key].date.start===date);
  const type=cleanText(props['訂單類型']?.select?.name).toLowerCase();
  const label=cleanText(props['客戶名稱']?.select?.name);
  const overseas=['國外','overseas'].includes(type);
  const domestic=['國內','domestic'].includes(type);
  // The foreign create form persists the original number in the select label.
  // Taiwan trade labels may contain an unverified parenthesised legacy code.
  const isNumber=(overseas&&/^\d{2}0[12][A-Z]{2,3}\d{3}$/.test(label)) ||
    (domestic&&/^[A-Z]\d{4}$/.test(label));
  const entered=saleText(props,'客戶編號'),id=saleText(props,'客戶主檔ID');
  const explicit=!!(entered||id);
  const kind=overseas?'overseas':domestic?'domestic':null;
  // A dated domestic order with no stored identity stays out of CRM attribution.
  const pending=domestic&&!explicit&&!!props['下單日期']?.date?.start;
  const mismatch=/^999TTT$/i.test(label)||explicit&&(!kind||!label||!isUuid(id)||!entered||entered.trim()!==entered||/^999TTT$/i.test(entered)||
    (isNumber&&label!==entered)||/選擇(?:國內|國外)?客戶/.test(label));
  const number=pending||mismatch?null:entered||(isNumber?label:null);
  const possible=domestic?label.match(/^(?:[^()（）]+)(?:\(([A-Z]\d{4})\)|（([A-Z]\d{4})）)$/):null;
  return {
    orderDate:valid?date:null,orderDateSource:valid?dates[0]:null,
    orderDateGap:valid?null:dates.length?'invalid_or_conflicting_date':'missing_order_date',
    customerId:null,customerIdSource:null,
    ...(explicit?{[saleClaim]:{kind,id:id.toLowerCase()}}:{}),
    customerNumber:number,customerNumberSource:number?(explicit?'客戶編號':'客戶名稱.select.name'):null,
    customerNumberCandidate:pending||mismatch?null:possible?.[1]||possible?.[2]||null,
    customerIdGap:pending?'domestic_master_pending':mismatch?'conflicting_customer_fields':number?'master_unavailable':possible?'unverified_label':'missing_customer_number'
  };
}

// One bounded projected lookup per master, concurrent with the MES read. Never
// reuse a directory across callers. Incomplete responses cannot prove uniqueness.
async function enrichCustomerOrders(rows,token) {
  const sources=Object.entries(saleMasters).map(([kind,master])=>({kind,...master}));
  const signal=AbortSignal.timeout(4000);
  await Promise.all(sources.map(async ({kind,db,field})=>{
    const target=rows.filter(row=>row.customerNumber&&
      (row[saleClaim]?row[saleClaim].kind===kind:kind==='overseas'?/^\d/.test(row.customerNumber):/^[A-Z]/.test(row.customerNumber)));
    const numbers=[...new Set(target.map(row=>row.customerNumber))];
    try{
      for(let i=0;i<numbers.length;i+=80){
        const chunk=numbers.slice(i,i+80);
        const matches=new Map(chunk.map(n=>[n,new Set()]));
        const filter={or:chunk.map(equals=>({property:'客戶編號',rich_text:{equals}}))};
        const response=await fetch('https://api.notion.com/v1/databases/'+db+'/query?filter_properties='+field,{
          method:'POST',signal,headers:{Authorization:'Bearer '+token,'Notion-Version':'2022-06-28','Content-Type':'application/json'},
          body:JSON.stringify({filter,page_size:100})
        });
        if(!response.ok)return;
        const data=await response.json();
        if(!Array.isArray(data.results)||data.has_more!==false||data.next_cursor)return;
        for(const page of data.results){
          const code=page?.properties?.['客戶編號'];
          if(page?.object!=='page'||page.archived||page.in_trash||!isUuid(page.id)||
             canonicalNotionId(page.parent?.database_id)!==canonicalNotionId(db)||
             code?.type!=='rich_text'||!Array.isArray(code.rich_text))return;
          const raw=code.rich_text.map(r=>r.plain_text).join('');
          if(!matches.has(raw))return;
          matches.get(raw).add(page.id.toLowerCase());
        }
        for(const row of target){
          const ids=matches.get(row.customerNumber);
          if(!ids)continue;
          if(ids.size!==1){row.customerIdGap=ids.size?'ambiguous_customer_number':'customer_not_found';continue;}
          if(row[saleClaim]&&row[saleClaim].id!==ids.values().next().value){
            row.customerIdGap='customer_master_mismatch';continue;
          }
          row.customerId=ids.values().next().value;
          row.customerIdSource=kind+'.客戶編號';
          row.customerIdGap=null;
        }
      }
    }catch{/* preserve original rows and the explicit lookup gap */}
  }));
  for(const row of rows){
    if(row[saleClaim]&&!row.customerId){
      row.customerNumber=null;row.customerNumberSource=null;row.customerNumberCandidate=null;
    }
    delete row[saleClaim];
  }
}

async function erpB2bOrderList(request, env, cors) {
  try {
    if (!(await erpClientAuthorized(request))) return unauthorizedErpClient(cors);
    const url = new URL(request.url);
    const authHeader = request.headers.get('Authorization') || '';
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    if(url.searchParams.get('contract')==='1'){
      if(url.searchParams.get('scope')!=='customer')return resp400(cors,'請指定客戶訂單範圍。');
      return Response.json({orderEvidenceVersion:1,orderPricingVersion:1,customerFeed:true},{headers:{...cors,'Cache-Control':'no-store'}});
    }
    const orderNoFilter = cleanText(url.searchParams.get('orderNo'));
    const customerFilter = cleanText(url.searchParams.get('customerName')).toLowerCase();
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') || 200)));
    // Overlap paginated master reads with the Notion cursor. Request-scoped only.
    const context=getSupabaseInventoryContext(env).catch(()=>null);
    const preload={context,inputs:context.then(c=>c?readMaterialInputs(env,c):null).catch(()=>null)};
    const pages = await notionQueryAll(token, BOARD_DB.orders);
    const customerFeed=url.searchParams.get('scope')==='customer';
    const candidates=pages.map(workstationCandidate);
    const rows = pages.map((page) => {
      const props = page.properties || {};
      return {
        id: page.id,
        orderNo: cleanText(props['訂單號']?.title?.map(x=>x.plain_text??x.text?.content).join('')),
        customerName: cleanText(props['客戶名稱']?.select?.name),
        ...(customerFeed?{...customerOrderEvidence(props),...orderPricing(props)}:{}),
        quantity: Number(props['訂購數量']?.number || 0),
        unitPrice: props['產品單價']?.number ?? null,
        deadline: cleanText(props['交期']?.date?.start),
        shipDate: cleanText(props['實際出貨日']?.date?.start || props['出貨日']?.date?.start),
        status: cleanText(props['狀態']?.select?.name),
        orderType: cleanText(props['訂單類型']?.select?.name),
        note: cleanText(props['業務備註']?.rich_text?.[0]?.plain_text),
        piNo: cleanText(props['PI單號']?.rich_text?.[0]?.plain_text),
        productPageId: cleanText(props['成品']?.relation?.[0]?.id),
        createdAt: cleanText(page.created_time),
        updatedAt: cleanText(page.last_edited_time),
      };
    }).filter((row) => (!orderNoFilter || row.orderNo === orderNoFilter) && (!customerFilter || row.customerName.toLowerCase().includes(customerFilter)));
    rows.sort((a,b)=>(Date.parse(b.updatedAt||b.createdAt)||0)-(Date.parse(a.updatedAt||a.createdAt)||0));
    const ids=new Set(candidates.filter(o=>o&&['overseas','domestic'].includes(o.kind)).map(o=>o.id));
    // CRM already renders progressively. Do not truncate open orders or their history before classification.
    const pageRows=customerFeed?rows.filter(r=>ids.has(r.id.toLowerCase())):rows.slice(0,limit);
    const identities=customerFeed?enrichCustomerOrders(pageRows,token):null;
    // Do not delay the existing customer feed indefinitely if the optional projection is offline.
    let timer;
    try{
      const progress=await Promise.race([
        mesOrderRows(env,candidates,'sales',true,preload),
        new Promise(resolve=>{timer=setTimeout(()=>resolve([]),4500);})
      ]);
      const summaries=new Map(progress.map(row=>[row.id,row]));
      for(const row of pageRows){
        const m=summaries.get(String(row.id).toLowerCase());
        if(m&&m.planned===row.quantity&&m.status===row.status)row.mes=m;
      }
    }catch{/* ERP order data stays available without MES. */}
    finally{clearTimeout(timer);}
    if(identities)await identities;
    const mesPartial=pageRows.some(o=>workstationOpenStatuses.includes(o.status)&&(!o.mes||o.mes.material==='unknown'));
    return respOK(cors, { ok: true, source: 'notion', fetchedAt: taipeiISOString(), count: pageRows.length, orders: pageRows,
      customerFeed,...(customerFeed?{orderEvidenceVersion:1,orderPricingVersion:1}:{}),mesPartial,sourceCount:rows.length,truncated:!customerFeed&&rows.length>pageRows.length });
  } catch (error) {
    return resp500(cors, error.message);
  }
}

async function erpVideoLibraryList(request, env, cors) {
  try {
    const url = new URL(request.url);
    const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit') || 500)));
    const select = [
      'video_id',
      'title',
      'url',
      'thumbnail_url',
      'source',
      'video_type',
      'category',
      'model',
      'keywords',
      'duration_seconds',
      'view_count',
      'sort_order',
      'is_published',
      'synced_at',
      'updated_at',
    ].join(',');
    const rows = await supabaseAll(
      env,
      `/rest/v1/video_library_public?select=${select}&order=sort_order.asc,updated_at.desc`
    );
    const videos = rows
      .filter((row) => row && row.is_published !== false)
      .slice(0, limit);
    return respOK(cors, {
      ok: true,
      source: 'supabase_worker',
      fetchedAt: taipeiISOString(),
      count: videos.length,
      videos,
    });
  } catch (error) {
    return resp500(cors, error.message);
  }
}

function propNumber(props, key) {
  return props?.[key]?.number ?? 0;
}

function propSelect(props, key) {
  const prop = props?.[key];
  return prop?.select?.name || prop?.status?.name || '';
}

function propDate(props, key) {
  return props?.[key]?.date?.start || '';
}

function taipeiDateString(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function taipeiISOString(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date).reduce((acc, p) => {
    if (p.type !== 'literal') acc[p.type] = p.value;
    return acc;
  }, {});
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}+08:00`;
}

function chunkRows(rows, size = 100) {
  const chunks = [];
  for (let i = 0; i < rows.length; i += size) chunks.push(rows.slice(i, i + size));
  return chunks;
}

async function supabaseAll(env, path, pageSize = 1000, maxRows = Infinity) {
  if (!Number.isInteger(pageSize) || pageSize < 1) throw new Error('Invalid Supabase page size');
  const rows = [];
  const separator = path.includes('?') ? '&' : '?';
  for (let offset = 0; offset < maxRows; offset += pageSize) {
    const limit = Math.min(pageSize, maxRows - offset);
    const list = await supabaseFetch(env, `${path}${separator}limit=${limit}&offset=${offset}`);
    if (!Array.isArray(list)) throw new Error('Supabase list response format invalid');
    rows.push(...list);
    if (list.length < limit) break;
  }
  return rows;
}

async function sha256Short(value) {
  return [...new Uint8Array(await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(String(value || ''))
  ))].slice(0, 12).map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function supabaseTableVersion(env, table, organizationId, filters = {}) {
  const base = String(env.SUPABASE_URL || env.SUPABASE_REST_URL || '').replace(/\/+$/, '');
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_KEY || '';
  if (!base || !serviceKey) throw new Error('Supabase version env missing');
  const query = new URLSearchParams({
    organization_id: `eq.${organizationId}`,
    select: 'updated_at',
    order: 'updated_at.desc',
    limit: '1',
  });
  Object.entries(filters || {}).forEach(([key, value]) => {
    if (key && value !== undefined && value !== null && value !== '') query.set(key, String(value));
  });
  const res = await fetch(`${base}/rest/v1/${table}?${query}`, {
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      Accept: 'application/json',
      Prefer: 'count=exact',
      Range: '0-0',
    },
  });
  const text = await res.text();
  let rows = null;
  try { rows = text ? JSON.parse(text) : []; } catch { rows = null; }
  if (!res.ok || !Array.isArray(rows)) {
    throw new Error(rows?.message || text || `Supabase ${table} version HTTP ${res.status}`);
  }
  const contentRange = res.headers.get('Content-Range') || '';
  const countText = contentRange.includes('/') ? contentRange.split('/').pop() : '';
  const count = /^\d+$/.test(countText) ? Number(countText) : null;
  if (count === null) throw new Error(`Supabase ${table} exact count unavailable`);
  return { table, count, latest_updated_at: cleanText(rows[0]?.updated_at || '') };
}

async function supabaseActiveBomComponentsVersion(env, organizationId, latestUpdatedAt = '') {
  const base = String(env.SUPABASE_URL || env.SUPABASE_REST_URL || '').replace(/\/+$/, '');
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_KEY || '';
  if (!base || !serviceKey) throw new Error('Supabase active BOM version env missing');
  const query = new URLSearchParams({
    organization_id: `eq.${organizationId}`,
    select: 'organization_id',
    limit: '1',
  });
  const res = await fetch(`${base}/rest/v1/active_bom_components?${query}`, {
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      Accept: 'application/json',
      Prefer: 'count=exact',
      Range: '0-0',
    },
  });
  const text = await res.text();
  let rows = null;
  try { rows = text ? JSON.parse(text) : []; } catch { rows = null; }
  if (!res.ok || !Array.isArray(rows)) {
    throw new Error(rows?.message || text || `Supabase active BOM components version HTTP ${res.status}`);
  }
  const contentRange = res.headers.get('Content-Range') || '';
  const countText = contentRange.includes('/') ? contentRange.split('/').pop() : '';
  const count = /^\d+$/.test(countText) ? Number(countText) : null;
  if (count === null) throw new Error('Supabase active BOM components exact count unavailable');
  return { table: 'active_bom_components', count, latest_updated_at: cleanText(latestUpdatedAt) };
}

async function buildInventoryVersions(env) {
  const versionStep = async (label, work) => {
    try { return await work(); }
    catch (error) { throw new Error(`${label}: ${error?.message || error}`); }
  };
  const context = await versionStep('inventory context', () => getSupabaseInventoryContext(env));
  const organizationId = context.organization.id;
  const [materials, balances, bomHeaders, rawBomItems] = await Promise.all([
    versionStep('materials version', () => supabaseTableVersion(env, 'materials', organizationId, {archived_at: 'is.null'})),
    versionStep('inventory balances version', () => supabaseTableVersion(env, 'inventory_balances', organizationId)),
    versionStep('BOM headers version', () => supabaseTableVersion(env, 'bom_headers', organizationId, {archived_at: 'is.null'})),
    versionStep('BOM items version', () => supabaseTableVersion(env, 'bom_items', organizationId)),
  ]);
  const bomItems = await versionStep('active BOM items version', () =>
    supabaseActiveBomComponentsVersion(env, organizationId, rawBomItems.latest_updated_at)
  );
  const inventoryPayload = JSON.stringify({ materials, balances });
  const bomPayload = JSON.stringify({ materials, bomHeaders, bomItems });
  return {
    ok: true,
    source: 'supabase',
    inventory_version: await sha256Short(inventoryPayload),
    bom_version: await sha256Short(bomPayload),
    counts: {
      materials: materials.count,
      inventory_balances: balances.count,
      bom_headers: bomHeaders.count,
      bom_items: bomItems.count,
    },
    latest_updated_at: {
      materials: materials.latest_updated_at,
      inventory_balances: balances.latest_updated_at,
      bom_headers: bomHeaders.latest_updated_at,
      bom_items: bomItems.latest_updated_at,
    },
    checked_at: taipeiISOString(),
  };
}

function responseWithHeaders(response, extraHeaders = {}) {
  const headers = new Headers(response.headers);
  Object.entries(extraHeaders).forEach(([key, value]) => headers.set(key, value));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function cachedInventoryVersions(request, env, cors) {
  const cache = caches.default;
  const cacheUrl = new URL(request.url);
  cacheUrl.search = '';
  cacheUrl.pathname = '/__erp_inventory_versions__';
  const cacheKey = new Request(cacheUrl.toString(), { method: 'GET' });
  const cached = await cache.match(cacheKey);
  if (cached) return responseWithHeaders(cached, {...cors, 'X-ERP-Cache': 'HIT'});
  try {
    const payload = await buildInventoryVersions(env);
    const body = JSON.stringify(payload);
    const stored = new Response(body, {
      headers: {'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=15'},
    });
    await cache.put(cacheKey, stored.clone());
    return new Response(body, {
      headers: {...jh(cors), 'Cache-Control': 'public, max-age=15', 'X-ERP-Cache': 'MISS'},
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function versionedInventoryResponse(request, cors, loader) {
  const url = new URL(request.url);
  const revision = cleanText(url.searchParams.get('revision') || '');
  if (!revision || !/^[a-f0-9]{24}$/i.test(revision)) return loader();
  const cache = caches.default;
  const cacheKey = new Request(url.toString(), { method: 'GET' });
  const cached = await cache.match(cacheKey);
  if (cached) {
    return responseWithHeaders(cached, {
      ...cors,
      'X-ERP-Cache': 'HIT',
      'X-ERP-Data-Version': revision,
    });
  }
  const response = await loader();
  if (!response.ok) return response;
  const body = await response.text();
  const stored = new Response(body, {
    status: response.status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=604800, immutable',
      'X-ERP-Data-Version': revision,
    },
  });
  await cache.put(cacheKey, stored.clone());
  return responseWithHeaders(stored, {...cors, 'X-ERP-Cache': 'MISS'});
}

function migrationAuthorized(request, env) {
  const expected = cleanText(env.ERP_MIGRATION_TOKEN || env.NOTION_TOKEN || env.ERP_NOTION_TOKEN || '');
  const header = cleanText(request.headers.get('Authorization') || '');
  const supplied = header.replace(/^Bearer\s+/i, '');
  return !!expected && supplied === expected;
}

async function erpInventoryBomList(request, env, cors) {
  try {
    const context = await getSupabaseInventoryContext(env);
    const organizationId = context.organization.id;
    const materials = await supabaseAll(
      env,
      `/rest/v1/materials?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,sku,notion_page_id,archived_at`
    );
    const headers = await supabaseAll(
      env,
      `/rest/v1/bom_headers?organization_id=eq.${encodeURIComponent(organizationId)}&archived_at=is.null&select=id,parent_material_id,notion_page_id,status`
    );
    const headerIds = new Set(headers.map((row) => cleanText(row.id)).filter(Boolean));
    const items = await supabaseAll(
      env,
      `/rest/v1/bom_items?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,bom_header_id,component_material_id,quantity,notion_page_id,notes`
    );
    const materialById = new Map(materials.map((row) => [cleanText(row.id), row]));
    const headerById = new Map(headers.map((row) => [cleanText(row.id), row]));
    const rows = items.filter((item) => headerIds.has(cleanText(item.bom_header_id))).map((item) => {
      const header = headerById.get(cleanText(item.bom_header_id)) || {};
      const parent = materialById.get(cleanText(header.parent_material_id)) || {};
      const component = materialById.get(cleanText(item.component_material_id)) || {};
      return {
        id: item.id,
        notion_page_id: cleanText(item.notion_page_id || ''),
        parent_notion_page_id: cleanText(parent.notion_page_id || ''),
        child_notion_page_id: cleanText(component.notion_page_id || ''),
        parent_sku: cleanText(parent.sku || ''),
        child_sku: cleanText(component.sku || ''),
        quantity: Number(item.quantity || 0),
        notes: cleanText(item.notes || ''),
      };
    });
    return respOK(cors, {
      ok: true,
      source: 'supabase',
      parent_count: headers.length,
      row_count: rows.length,
      fetched_at: taipeiISOString(),
      rows,
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpInventoryBomMigrate(request, env, cors) {
  try {
    if (!migrationAuthorized(request, env)) {
      return new Response(JSON.stringify({error: 'Unauthorized BOM migration request'}), {
        status: 401,
        headers: jh(cors),
      });
    }

    const body = await request.json();
    const sourceMaterials = Array.isArray(body?.materials) ? body.materials : [];
    const sourceRows = Array.isArray(body?.bom_rows) ? body.bom_rows : [];
    const fullSnapshot = body?.full_snapshot === true;
    if (!sourceMaterials.length) return resp400(cors, 'Missing BOM material snapshot');
    if (!sourceRows.length) return resp400(cors, 'Missing BOM rows');

    const materialSourceByNotion = new Map();
    for (const row of sourceMaterials) {
      const notionId = cleanText(row.notion_page_id);
      const sku = cleanSku(row.sku || row.code || row.name || '');
      if (notionId && sku) materialSourceByNotion.set(notionId, {...row, sku});
    }

    const desiredPairs = new Set();
    const requiredMaterialNotionIds = new Set();
    for (const row of sourceRows) {
      const notionId = cleanText(row.notion_page_id);
      const parentNotionId = cleanText(row.parent_notion_page_id);
      const childNotionId = cleanText(row.child_notion_page_id);
      const quantity = Number(row.quantity);
      if (!notionId || !parentNotionId || !childNotionId) throw new Error('BOM row is missing a Notion page id');
      if (parentNotionId === childNotionId) throw new Error(`Self-referencing BOM is not allowed: ${notionId}`);
      if (!Number.isFinite(quantity) || quantity <= 0) throw new Error(`Invalid BOM quantity: ${notionId}`);
      const pair = `${parentNotionId}|${childNotionId}`;
      if (desiredPairs.has(pair)) throw new Error(`Duplicate BOM parent/component pair: ${pair}`);
      desiredPairs.add(pair);
      requiredMaterialNotionIds.add(parentNotionId);
      requiredMaterialNotionIds.add(childNotionId);
    }

    const context = await getSupabaseInventoryContext(env);
    const organizationId = context.organization.id;
    const warehouseId = context.warehouse.id;
    const existingMaterials = await supabaseAll(
      env,
      `/rest/v1/materials?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,sku,name,material_type,unit,safety_stock,status,notes,notion_page_id,archived_at`
    );
    const materialByNotion = new Map(
      existingMaterials.filter((row) => cleanText(row.notion_page_id)).map((row) => [cleanText(row.notion_page_id), row])
    );
    const materialBySku = inventorySkuIndex(existingMaterials);
    const archivedRequiredMaterialIds = existingMaterials
      .filter((row) => row.archived_at && requiredMaterialNotionIds.has(cleanText(row.notion_page_id)))
      .map((row) => cleanText(row.id));
    for (const chunk of chunkRows(archivedRequiredMaterialIds)) {
      await supabaseFetch(env, `/rest/v1/materials?id=in.(${chunk.join(',')})`, {
        method: 'PATCH',
        headers: {Prefer: 'return=minimal'},
        body: JSON.stringify({archived_at: null}),
      });
    }

    const newMaterialRows = [];
    for (const notionId of requiredMaterialNotionIds) {
      if (materialByNotion.has(notionId)) continue;
      const source = materialSourceByNotion.get(notionId);
      if (!source) throw new Error(`BOM material is absent from source snapshot: ${notionId}`);
      const existingBySku = materialBySku.get(cleanSku(source.sku));
      if (existingBySku) {
        const patched = await supabaseFetch(
          env,
          `/rest/v1/materials?id=eq.${encodeURIComponent(existingBySku.id)}&select=id,sku,notion_page_id`,
          {
            method: 'PATCH',
            headers: {Prefer: 'return=representation'},
            body: JSON.stringify({notion_page_id: notionId, archived_at: null}),
          }
        );
        const material = Array.isArray(patched) ? patched[0] : patched;
        materialByNotion.set(notionId, {...existingBySku, ...material});
        continue;
      }
      const id = crypto.randomUUID();
      newMaterialRows.push({
        id,
        organization_id: organizationId,
        sku: cleanSku(source.sku),
        name: cleanText(source.name || source.sku),
        material_type: cleanText(source.material_type || source.type),
        unit: cleanText(source.unit || ''),
        safety_stock: Number(source.safety_stock || 0),
        status: cleanText(existingMaterials[0]?.status || ''),
        notes: cleanText(source.notes || ''),
        notion_page_id: notionId,
        archived_at: null,
      });
      materialByNotion.set(notionId, {id, ...source});
    }

    for (const chunk of chunkRows(newMaterialRows)) {
      await supabaseFetch(env, '/rest/v1/materials?on_conflict=id&select=id', {
        method: 'POST',
        headers: {Prefer: 'resolution=merge-duplicates,return=representation'},
        body: JSON.stringify(chunk),
      });
    }
    const newBalanceRows = newMaterialRows.map((material) => ({
      organization_id: organizationId,
      warehouse_id: warehouseId,
      material_id: material.id,
      quantity: Number(materialSourceByNotion.get(material.notion_page_id)?.stock || 0),
    }));
    for (const chunk of chunkRows(newBalanceRows)) {
      await supabaseFetch(
        env,
        '/rest/v1/inventory_balances?on_conflict=organization_id,warehouse_id,material_id&select=id',
        {
          method: 'POST',
          headers: {Prefer: 'resolution=ignore-duplicates,return=representation'},
          body: JSON.stringify(chunk),
        }
      );
    }

    const allHeaders = await supabaseAll(
      env,
      `/rest/v1/bom_headers?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,parent_material_id,version,status,notion_page_id,archived_at`
    );
    const activeStatus = cleanText(allHeaders.find((row) => !row.archived_at)?.status || '');
    if (!activeStatus) throw new Error('Cannot determine the active Supabase BOM status');
    const headerByParent = new Map();
    for (const header of allHeaders) {
      const key = cleanText(header.parent_material_id);
      const current = headerByParent.get(key);
      if (
        !current ||
        (!header.archived_at && current.archived_at) ||
        (!!header.archived_at === !!current.archived_at && Number(header.version) < Number(current.version))
      ) {
        headerByParent.set(key, header);
      }
    }

    const desiredParentNotionIds = [...new Set(sourceRows.map((row) => cleanText(row.parent_notion_page_id)))];
    const headerRows = desiredParentNotionIds.map((parentNotionId) => {
      const parent = materialByNotion.get(parentNotionId);
      if (!parent?.id) throw new Error(`Supabase parent material mapping failed: ${parentNotionId}`);
      const existing = headerByParent.get(cleanText(parent.id));
      return {
        id: existing?.id || crypto.randomUUID(),
        organization_id: organizationId,
        parent_material_id: parent.id,
        version: Number(existing?.version || 1),
        status: activeStatus,
        notion_page_id: parentNotionId,
        notes: cleanText(existing?.notes || 'Migrated from Notion BOM'),
        archived_at: null,
      };
    });
    for (const chunk of chunkRows(headerRows)) {
      await supabaseFetch(env, '/rest/v1/bom_headers?on_conflict=id&select=id,parent_material_id', {
        method: 'POST',
        headers: {Prefer: 'resolution=merge-duplicates,return=representation'},
        body: JSON.stringify(chunk),
      });
    }
    const desiredHeaderByParentMaterial = new Map(headerRows.map((row) => [cleanText(row.parent_material_id), row]));

    const allItems = await supabaseAll(
      env,
      `/rest/v1/bom_items?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,bom_header_id,component_material_id,quantity,notion_page_id`
    );
    const existingItemByPair = new Map(
      allItems.map((row) => [`${cleanText(row.bom_header_id)}|${cleanText(row.component_material_id)}`, row])
    );
    const itemRows = sourceRows.map((source, index) => {
      const parent = materialByNotion.get(cleanText(source.parent_notion_page_id));
      const component = materialByNotion.get(cleanText(source.child_notion_page_id));
      const header = desiredHeaderByParentMaterial.get(cleanText(parent?.id));
      if (!header?.id || !component?.id) throw new Error(`Supabase BOM mapping failed: ${source.notion_page_id}`);
      const pair = `${header.id}|${component.id}`;
      const existing = existingItemByPair.get(pair);
      return {
        id: existing?.id || crypto.randomUUID(),
        organization_id: organizationId,
        bom_header_id: header.id,
        component_material_id: component.id,
        quantity: Number(source.quantity),
        sequence: Number(existing?.sequence || ((index + 1) * 10)),
        scrap_rate: Number(existing?.scrap_rate || 0),
        notes: cleanText(source.notes || ''),
        notion_page_id: cleanText(source.notion_page_id),
      };
    });
    for (const chunk of chunkRows(itemRows)) {
      await supabaseFetch(env, '/rest/v1/bom_items?on_conflict=id&select=id', {
        method: 'POST',
        headers: {Prefer: 'resolution=merge-duplicates,return=representation'},
        body: JSON.stringify(chunk),
      });
    }

    let deletedItems = 0;
    let archivedHeaders = 0;
    if (fullSnapshot) {
      const desiredHeaderIds = new Set(headerRows.map((row) => cleanText(row.id)));
      const desiredItemIds = new Set(itemRows.map((row) => cleanText(row.id)));
      const staleItemIds = allItems
        .filter((row) => desiredHeaderIds.has(cleanText(row.bom_header_id)) && !desiredItemIds.has(cleanText(row.id)))
        .map((row) => cleanText(row.id));
      for (const chunk of chunkRows(staleItemIds)) {
        await supabaseFetch(env, `/rest/v1/bom_items?id=in.(${chunk.join(',')})`, {method: 'DELETE'});
        deletedItems += chunk.length;
      }
      const desiredParentMaterialIds = new Set(headerRows.map((row) => cleanText(row.parent_material_id)));
      const staleHeaderIds = allHeaders
        .filter((row) => !row.archived_at && !desiredParentMaterialIds.has(cleanText(row.parent_material_id)))
        .map((row) => cleanText(row.id));
      for (const chunk of chunkRows(staleHeaderIds)) {
        await supabaseFetch(env, `/rest/v1/bom_headers?id=in.(${chunk.join(',')})`, {
          method: 'PATCH',
          headers: {Prefer: 'return=minimal'},
          body: JSON.stringify({archived_at: new Date().toISOString()}),
        });
        archivedHeaders += chunk.length;
      }
    }

    return respOK(cors, {
      ok: true,
      source: 'notion_export',
      target: 'supabase',
      full_snapshot: fullSnapshot,
      material_count: sourceMaterials.length,
      created_materials: newMaterialRows.length,
      parent_count: headerRows.length,
      bom_row_count: itemRows.length,
      deleted_stale_items: deletedItems,
      archived_stale_headers: archivedHeaders,
      migrated_at: taipeiISOString(),
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpInventoryBomUpsert(request, env, cors) {
  try {
    if (!migrationAuthorized(request, env)) {
      return new Response(JSON.stringify({error: 'Unauthorized BOM update request'}), {
        status: 401,
        headers: jh(cors),
      });
    }

    const body = await request.json();
    const sourceRows = Array.isArray(body?.rows) ? body.rows : [];
    const sourceMaterials = Array.isArray(body?.materials) ? body.materials : [];
    const replaceParentBoms = body?.replace_parent_boms === true;
    if (!sourceRows.length) return resp400(cors, 'Missing BOM rows');
    if (sourceRows.length > 5000) return resp400(cors, 'BOM update exceeds 5000 rows');

    const materialSpecBySku = new Map();
    for (const source of sourceMaterials) {
      const sku = cleanSku(source.sku || source.code || source.name || '');
      if (!sku) continue;
      materialSpecBySku.set(sku, {...source, sku});
    }

    const desiredPairs = new Set();
    const rows = sourceRows.map((source) => {
      const parentSku = cleanSku(source.parent_sku || source.parent || '');
      const childSku = cleanSku(source.child_sku || source.child || '');
      const quantity = Number(source.quantity ?? source.qty);
      if (!parentSku || !childSku) throw new Error('BOM row is missing parent or child SKU');
      if (parentSku === childSku && !parentSku.startsWith('S-')) throw new Error(`Self-referencing production BOM is not allowed: ${parentSku}`);
      if (!Number.isFinite(quantity) || quantity <= 0) throw new Error(`Invalid BOM quantity: ${parentSku} -> ${childSku}`);
      const pair = `${parentSku}|${childSku}`;
      if (desiredPairs.has(pair)) throw new Error(`Duplicate BOM parent/component pair: ${pair}`);
      desiredPairs.add(pair);
      return {
        parentSku,
        childSku,
        quantity,
        notes: cleanText(source.notes || ''),
        notionPageId: cleanText(source.notion_page_id || ''),
      };
    });

    const context = await getSupabaseInventoryContext(env);
    const organizationId = context.organization.id;
    const warehouseId = context.warehouse.id;
    const existingMaterials = await supabaseAll(
      env,
      `/rest/v1/materials?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,sku,name,material_type,unit,safety_stock,status,notes,notion_page_id,archived_at`
    );
    const materialBySku = inventorySkuIndex(existingMaterials);
    const requiredSkus = [...new Set(rows.flatMap((row) => [row.parentSku, row.childSku]))];
    let createdMaterials = 0;

    for (const sku of requiredSkus) {
      const current = materialBySku.get(sku);
      const spec = materialSpecBySku.get(sku) || {};
      let material = current;
      if (!current || current.archived_at) {
        material = await upsertSupabaseMaterial(env, organizationId, current, {
          sku,
          name: spec.name || sku,
          type: spec.material_type || spec.type || (/^S-/i.test(sku) ? '蝦皮用' : '零件'),
          unit: spec.unit || '個',
          safe: Number(spec.safety_stock ?? spec.safe ?? 0) || 0,
          note: spec.notes || spec.note || '',
          notion_page_id: spec.notion_page_id || current?.notion_page_id || '',
        });
        if (!current) createdMaterials++;
      }
      if (!material?.id) throw new Error(`Supabase material update failed: ${sku}`);
      materialBySku.set(sku, material);
      if (!current) {
        await insertSupabaseBalanceIfMissing(
          env,
          organizationId,
          warehouseId,
          material.id,
          Number(spec.stock ?? spec.quantity ?? 0) || 0
        );
      }
    }

    const allHeaders = await supabaseAll(
      env,
      `/rest/v1/bom_headers?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,parent_material_id,version,status,notion_page_id,notes,archived_at`
    );
    const activeStatus = cleanText(allHeaders.find((row) => !row.archived_at)?.status || '啟用');
    const headerByParent = new Map();
    for (const header of allHeaders) {
      const key = cleanText(header.parent_material_id);
      const current = headerByParent.get(key);
      if (!current || (!header.archived_at && current.archived_at)) headerByParent.set(key, header);
    }

    const parentSkus = [...new Set(rows.map((row) => row.parentSku))];
    const headerRows = parentSkus.map((sku) => {
      const parent = materialBySku.get(sku);
      const existing = headerByParent.get(cleanText(parent.id));
      return {
        id: existing?.id || crypto.randomUUID(),
        organization_id: organizationId,
        parent_material_id: parent.id,
        version: Number(existing?.version || 1),
        status: activeStatus,
        notion_page_id: cleanText(existing?.notion_page_id || parent.notion_page_id || ''),
        notes: cleanText(existing?.notes || 'ERP BOM'),
        archived_at: null,
      };
    });
    for (const chunk of chunkRows(headerRows)) {
      await supabaseFetch(env, '/rest/v1/bom_headers?on_conflict=id&select=id,parent_material_id', {
        method: 'POST',
        headers: {Prefer: 'resolution=merge-duplicates,return=representation'},
        body: JSON.stringify(chunk),
      });
    }
    const headerByParentMaterial = new Map(headerRows.map((row) => [cleanText(row.parent_material_id), row]));

    const allItems = await supabaseAll(
      env,
      `/rest/v1/bom_items?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,bom_header_id,component_material_id,quantity,notion_page_id,sequence,scrap_rate`
    );
    const existingItemByPair = new Map(
      allItems.map((row) => [`${cleanText(row.bom_header_id)}|${cleanText(row.component_material_id)}`, row])
    );
    const itemRows = rows.map((source, index) => {
      const parent = materialBySku.get(source.parentSku);
      const component = materialBySku.get(source.childSku);
      const header = headerByParentMaterial.get(cleanText(parent.id));
      const pair = `${header.id}|${component.id}`;
      const existing = existingItemByPair.get(pair);
      return {
        id: existing?.id || crypto.randomUUID(),
        organization_id: organizationId,
        bom_header_id: header.id,
        component_material_id: component.id,
        quantity: source.quantity,
        sequence: Number(existing?.sequence || ((index + 1) * 10)),
        scrap_rate: Number(existing?.scrap_rate || 0),
        notes: source.notes,
        notion_page_id: source.notionPageId || cleanText(existing?.notion_page_id || '') || null,
      };
    });
    for (const chunk of chunkRows(itemRows)) {
      await supabaseFetch(env, '/rest/v1/bom_items?on_conflict=id&select=id', {
        method: 'POST',
        headers: {Prefer: 'resolution=merge-duplicates,return=representation'},
        body: JSON.stringify(chunk),
      });
    }
    let deletedBomItems = 0;
    const deletedBomItemNotionPageIds = [];
    if (replaceParentBoms) {
      const desiredItemIds = new Set(itemRows.map((row) => cleanText(row.id)));
      const desiredHeaderIds = new Set(headerRows.map((row) => cleanText(row.id)));
      const extras = allItems
        .filter((row) => desiredHeaderIds.has(cleanText(row.bom_header_id)) && !desiredItemIds.has(cleanText(row.id)))
        .map((row) => ({
          id: cleanText(row.id),
          notion_page_id: cleanText(row.notion_page_id || ''),
        }))
        .filter((row) => row.id);
      for (const chunk of chunkRows(extras.map((row) => encodeURIComponent(row.id)))) {
        if (chunk.length) await supabaseFetch(env, `/rest/v1/bom_items?id=in.(${chunk.join(',')})`, {method: 'DELETE'});
      }
      deletedBomItems = extras.length;
      deletedBomItemNotionPageIds.push(...extras.map((row) => row.notion_page_id).filter(Boolean));
    }

    return respOK(cors, {
      ok: true,
      source: 'erp',
      target: 'supabase',
      material_count: requiredSkus.length,
      created_materials: createdMaterials,
      parent_count: headerRows.length,
      bom_row_count: itemRows.length,
      deleted_bom_items: deletedBomItems,
      deleted_bom_item_notion_page_ids: deletedBomItemNotionPageIds,
      updated_at: taipeiISOString(),
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

function inventoryPeriodRange(start,end){
  const parse=s=>{
    if(!/^\d{4}-\d{2}-\d{2}$/.test(s||''))throw new Error('請填寫有效起訖日期');
    const n=Date.parse(s+'T00:00:00Z');
    if(!Number.isFinite(n)||new Date(n).toISOString().slice(0,10)!==s)throw new Error('日期格式無效');
    return n;
  };
  const a=parse(start),b=parse(end);
  if(b<a||b-a>365*86400000)throw new Error('結束日期須不早於開始日期，每次最多查詢 366 天');
  return {start,end,from:new Date(a-8*3600000).toISOString(),until:new Date(b+16*3600000).toISOString()};
}
function inventoryPeriodCategory(tx){
  const d=Number(tx.quantity_delta),type=tx.transaction_type;
  if(tx.source_type==='shopee_transfer')return d>0?'transfer_in':'transfer_out';
  if(['盤點調整','手動調整','合併料號'].includes(type))return 'adjustment';
  if(d>0&&type==='入料入庫')return 'inbound';
  if(d>0&&type==='生產完成')return 'production';
  if(d>0&&type==='取消回料')return 'return_in';
  if(d<0&&['領料扣除','C端出貨'].includes(type))return 'outbound';
  return d>0?'other_in':'other_out';
}
function inventoryPeriodAggregate(transactions){
  const groups=new Map(),seen=new Set(),units=10000;
  const scaled=v=>{
    if(v===null||v===undefined||String(v).trim()===''||!Number.isFinite(Number(v)))return null;
    const n=Math.round(Number(v)*units);return Number.isSafeInteger(n)?n:null;
  };
  for(const tx of transactions){
    if(!tx.id||seen.has(tx.id))throw new Error('交易識別重複或缺失，無法產生完整報表');
    seen.add(tx.id);
    const key=tx.warehouse_id+':'+tx.material_id;
    let row=groups.get(key);
    if(!row){
      row={key,warehouse:tx.warehouses?.name||tx.warehouses?.code||tx.warehouse_id,sku:tx.materials?.sku||tx.material_id,name:tx.materials?.name||'主檔待核對',unit:tx.materials?.unit||'',opening:scaled(tx.quantity_before),closing:null,inbound:0,production:0,return_in:0,outbound:0,transfer_in:0,transfer_out:0,adjustment:0,other_in:0,other_out:0,net:0,count:0,checked:true};
      groups.set(key,row);
    }
    const before=scaled(tx.quantity_before),after=scaled(tx.quantity_after),delta=scaled(tx.quantity_delta);
    if(delta===null||delta===0)throw new Error('交易數量無效，未產生部分總表');
    if(before===null||after===null||before+delta!==after||(row.count&&row.closing!==before))row.checked=false;
    const cat=inventoryPeriodCategory(tx);
    row[cat]+=cat==='adjustment'?delta:Math.abs(delta);
    row.net+=delta;row.closing=after;row.count++;
    if(!Number.isSafeInteger(row.net)||!Number.isSafeInteger(row[cat]))throw new Error('數量超出安全計算範圍，請縮短期間');
  }
  return Array.from(groups.values()).map(row=>{
    if(row.opening===null||row.closing===null||row.opening+row.net!==row.closing)row.checked=false;
    for(const key of ['opening','closing','inbound','production','return_in','outbound','transfer_in','transfer_out','adjustment','other_in','other_out','net'])row[key]=row[key]===null?null:row[key]/units;
    if(!row.checked){row.opening=null;row.closing=null;}
    return row;
  }).sort((a,b)=>a.warehouse.localeCompare(b.warehouse)||a.sku.localeCompare(b.sku));
}
function purchaseLedgerSource(period){
  return typeof period==='string'&&/^20[0-9]{2}-(0[1-9]|1[0-2])$/.test(period)?(Number(period.slice(0,4))-1911)+'進貨明細表.xlsx':'';
}
function purchaseLedgerValidateBatch(body){
  if(!purchaseLedgerSource(body.period)||body.source_key!==purchaseLedgerSource(body.period)||!/^[a-f0-9]{64}$/.test(body.source_hash||''))throw Error('年度進貨明細表與帳務月份不符，或來源指紋無效');
  const rows=body.payload?.rows;
  if(!Array.isArray(rows)||rows.length<1||rows.length>2000)throw Error('進貨明細筆數不合法');
  const lines=new Set();
  for(const row of rows){
    if(!Number.isInteger(row.line)||row.line<2||lines.has(row.line))throw Error('來源列號重複或不合法');
    lines.add(row.line);
    if(typeof row.supplier!=='string'||!row.supplier.trim()||row.supplier.length>200||typeof row.label!=='string'||!row.label.trim()||row.label.length>500)throw Error('缺少原始廠商／品名');
    if(!Number.isFinite(row.quantity)||!(row.unit_price===null||Number.isFinite(row.unit_price))||!(row.amount===null||Number.isFinite(row.amount)))throw Error('數量／金額格式不合法');
    if(Object.keys(row).some(k=>!['line','supplier','label','quantity','unit_price','amount'].includes(k)))throw Error('只接受料號核對所需欄位');
  }
  if(typeof body.payload.sheet!=='string'||body.payload.sheet.length>100)throw Error('缺少來源工作表');
  return {rows,sheet:body.payload.sheet};
}
async function erpPurchaseLedger(request,env,cors,url){
  if(!(await erpClientAuthorized(request)))return unauthorizedErpClient(cors);
  const role=cleanText(request.headers.get('X-ERP-Role')).toLowerCase();
  const readRoles=['vic','manager','purchase','warehouse','ai'];
  const writeRoles=['vic','manager','purchase','warehouse'];
  if(!readRoles.includes(role)||(request.method!=='GET'&&!writeRoles.includes(role)))return new Response(JSON.stringify({error:'目前角色沒有進銷存資料權限'}),{status:403,headers:jh(cors)});
  try{
    const {organization}=await getSupabaseInventoryContext(env),org=encodeURIComponent(organization.id);
    const response=data=>new Response(JSON.stringify(data),{headers:{...jh(cors),'Cache-Control':'no-store'}});
    if(request.method==='GET'&&url.pathname==='/api/purchase-ledger/periods'){
      const periods=new Set();
      for(let offset=0;;offset+=500){
        const rows=await supabaseFetch(env,`/rest/v1/erp_purchase_batches?organization_id=eq.${org}&select=period,source_key&order=period.desc,id.desc&limit=500&offset=${offset}`);
        for(const row of rows)if(purchaseLedgerSource(row.period)===row.source_key)periods.add(row.period);
        if(rows.length<500)break;
      }
      return response({ok:true,periods:[...periods]});
    }
    if(request.method==='GET'&&url.pathname==='/api/purchase-ledger/list'){
      const period=url.searchParams.get('period');
      const sourceKey=purchaseLedgerSource(period);
      if(!sourceKey)return resp400(cors,'請選擇有效的帳務月份');
      const batch=await supabaseSingle(env,`/rest/v1/erp_purchase_batches?organization_id=eq.${org}&source_key=eq.${encodeURIComponent(sourceKey)}&period=eq.${period}&order=created_at.desc,id.desc&limit=1`,true);
      const mappings=[];
      for(let offset=0;;offset+=500){
        const part=await supabaseFetch(env,`/rest/v1/erp_purchase_mappings?organization_id=eq.${org}&order=supplier.asc,source_label.asc&limit=500&offset=${offset}`);
        mappings.push(...part);if(part.length<500)break;
        if(mappings.length>=10000)throw Error('對照資料超過第一版上限，未顯示部分結果');
      }
      return response({ok:true,batch,mappings,source:'accounting_snapshot',inventory_writes:false});
    }
    if(request.method==='POST'&&url.pathname==='/api/purchase-ledger/import'){
      if(!['vic','manager','purchase'].includes(role))return new Response(JSON.stringify({error:'只有管理者與採購可匯入來源'}),{status:403,headers:jh(cors)});
      const text=await request.text();if(text.length>1000000)return resp400(cors,'來源資料過大');
      const body=JSON.parse(text),payload=purchaseLedgerValidateBatch(body);
      const item={organization_id:organization.id,source_key:body.source_key,source_hash:body.source_hash,period:body.period,payload};
      await supabaseFetch(env,'/rest/v1/erp_purchase_batches?on_conflict=organization_id,source_key,source_hash,period',{method:'POST',headers:{Prefer:'resolution=ignore-duplicates'},body:JSON.stringify(item)});
      const saved=await supabaseSingle(env,`/rest/v1/erp_purchase_batches?organization_id=eq.${org}&source_key=eq.${encodeURIComponent(body.source_key)}&source_hash=eq.${body.source_hash}&period=eq.${body.period}&limit=1`);
      if(JSON.stringify(saved.payload)!==JSON.stringify(payload)){
        const canonical=x=>JSON.stringify(x,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).sort()):v);
        if(canonical(saved.payload)!==canonical(payload))throw Error('同一來源版本已有不同資料，請核對，不覆寫');
      }
      return response({ok:true,id:saved.id,rows:saved.payload.rows.length,inventory_writes:false});
    }
    if(request.method==='POST'&&url.pathname==='/api/purchase-ledger/mapping'){
      const text=await request.text();if(text.length>5000)return resp400(cors,'對照內容過長');
      const b=JSON.parse(text);
      if(!isUuid(b.batch_id)||!isUuid(b.request_id)||!Number.isInteger(b.version)||b.version<0||!['material','expense','pending'].includes(b.kind))return resp400(cors,'對照識別或版本不合法');
      if(typeof b.supplier!=='string'||typeof b.label!=='string'||typeof b.note!=='string'||b.note.length>1000)return resp400(cors,'對照欄位不合法');
      if(b.kind==='material'&&!isUuid(b.material_id))return resp400(cors,'請選擇既有倉庫料號');
      if(b.kind!=='material'&&(b.material_id!==null||b.factor!==null))return resp400(cors,'非物料不得指定料號或換算');
      if(b.factor!==null&&(!Number.isFinite(b.factor)||b.factor<=0||b.factor>1000000))return resp400(cors,'換算係數不合法');
      const batch=await supabaseSingle(env,`/rest/v1/erp_purchase_batches?organization_id=eq.${org}&id=eq.${encodeURIComponent(b.batch_id)}&limit=1`);
      if(!batch.payload.rows.some(x=>x.supplier===b.supplier&&x.label===b.label))return resp400(cors,'找不到該來源品名，請重新讀取');
      const result=await supabaseFetch(env,'/rest/v1/rpc/erp_purchase_mapping_save',{method:'POST',body:JSON.stringify({p_org:organization.id,p_supplier:b.supplier,p_label:b.label,p_kind:b.kind,p_material:b.kind==='material'?b.material_id:null,p_factor:b.factor,p_version:b.version,p_request:b.request_id,p_actor:role,p_note:b.note})});
      return response({ok:true,mapping:result,inventory_writes:false});
    }
    return new Response(JSON.stringify({error:'進銷存路徑不存在'}),{status:404,headers:jh(cors)});
  }catch(e){return resp400(cors,e.message||'進銷存讀寫失敗；請重新讀取核對');}
}
async function erpInventoryPeriodReport(request,env,cors){
  if(!(await erpClientAuthorized(request)))return unauthorizedErpClient(cors);
  const role=cleanText(request.headers.get('X-ERP-Role')).toLowerCase();
  if(!['vic','manager','warehouse','purchase','sales','viewer','ai'].includes(role))return new Response(JSON.stringify({error:'目前角色沒有庫存報表檢視權限'}),{status:403,headers:jh(cors)});
  let range;
  try{const url=new URL(request.url);range=inventoryPeriodRange(url.searchParams.get('start'),url.searchParams.get('end'));}catch(e){return resp400(cors,e.message);}
  try{
    const context=await getSupabaseInventoryContext(env),generatedAt=new Date().toISOString(),rows=[];
    const fields='id,warehouse_id,material_id,transaction_type,quantity_delta,quantity_before,quantity_after,source_type,source_id,source_number,idempotency_key,reason,occurred_at,created_at,materials(sku,name,unit),warehouses(code,name)';
    const path='/rest/v1/inventory_transactions?organization_id=eq.'+encodeURIComponent(context.organization.id)+'&occurred_at=gte.'+encodeURIComponent(range.from)+'&occurred_at=lt.'+encodeURIComponent(range.until)+'&created_at=lte.'+encodeURIComponent(generatedAt)+'&select='+fields+'&order=occurred_at.asc,created_at.asc,id.asc';
    for(let offset=0;;offset+=500){
      const batch=await supabaseFetch(env,path+'&limit=500&offset='+offset);
      if(!Array.isArray(batch))throw new Error('正式交易回傳格式異常');
      rows.push(...batch);
      if(rows.length>50000)throw new Error('交易超過 50,000 筆，請縮短查詢期間；未輸出部分資料');
      if(batch.length<500)break;
    }
    return new Response(JSON.stringify({ok:true,complete:true,source:'inventory_transactions',timezone:'Asia/Taipei',...range,generated_at:generatedAt,rows:inventoryPeriodAggregate(rows),transactions:rows}),{headers:{...jh(cors),'Cache-Control':'no-store'}});
  }catch(e){return resp500(cors,e.message||'期間總表讀取失敗');}
}
// Import and reconciliation must not silently choose the first/last of two IDs.
function inventorySkuIndex(rows) {
  const index=new Map();
  for(const row of rows){
    const key=cleanSku(row.sku);
    if(!key)continue;
    if(index.has(key)&&index.get(key).id!==row.id)throw Error('料號對應多筆，請先核對：'+key);
    index.set(key,row);
  }
  return index;
}

// ILIKE only narrows the server query. A wildcard must never select a different part.
// Never choose the first row of a case collision, even when the caller asks for limit=1.
async function uniqueSkuRow(env,sku,select,filter='',field='sku',includeArchived=false){
  const key=String(sku||'').trim().toUpperCase();
  if(!key)return null;
  const table=field==='material_sku'?'erp_supply_templates':'materials';
  const pattern=key.replace(/[\\%_]/g,'\\$&');
  const path='/rest/v1/'+table+'?'+(filter?filter+'&':'')+(includeArchived?'':'archived_at=is.null&')+
    field+'=ilike.'+encodeURIComponent(pattern)+'&select='+encodeURIComponent(select)+'&limit=100';
  const rows=await supabaseFetch(env,path);
  if(!Array.isArray(rows)||rows.length>=100)throw Error('料號查詢不完整，請重新核對');
  const hits=rows.filter(row=>String(row[field]||'').trim().toUpperCase()===key);
  if(hits.length>1)throw Error('料號忽略大小寫後對應多筆，請先核對：'+key);
  return hits[0]||null;
}

async function erpInventoryList(request, env, cors) {
  try {
    const url = new URL(request.url);
    const sku = cleanText(url.searchParams.get('sku') || '');
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit') || 5000) || 5000, 1), 20000);
    const pageSize = Math.min(Number(url.searchParams.get('page_size') || 1000) || 1000, 1000);
    const rows = [];

    const select = [
      'id',
      'sku',
      'name',
      'material_type',
      'unit',
      'safety_stock',
      'notes',
      'notion_page_id',
      'status',
      'updated_at',
      'inventory_balances(quantity,reserved_quantity,updated_at,warehouses(code))',
    ].join(',');

    if(sku){
      const hit=await uniqueSkuRow(env,sku,select);
      if(hit)rows.push(hit);
    }
    for (let offset = 0; !sku && offset < limit; offset += pageSize) {
      const batch = await supabaseFetch(
        env,
        `/rest/v1/materials?archived_at=is.null&select=${encodeURIComponent(select)}&order=sku.asc&limit=${pageSize}&offset=${offset}`
      );
      const list = Array.isArray(batch) ? batch : [];
      rows.push(...list);
      if (list.length < pageSize || rows.length >= limit) break;
    }

    const materials = rows.slice(0, limit).map((row) => {
      const balances = Array.isArray(row.inventory_balances) ? row.inventory_balances : [];
      const main = balances.find((b) => b?.warehouses?.code === 'MAIN') || balances[0] || {};
      const quantity = Number(main.quantity || 0);
      const reserved = Number(main.reserved_quantity || 0);
      return {
        id: row.id,
        supabase_id: row.id,
        notion_page_id: cleanText(row.notion_page_id || ''),
        sku: cleanText(row.sku || ''),
        code: cleanText(row.sku || ''),
        name: cleanText(row.name || row.sku || ''),
        material_type: cleanText(row.material_type || ''),
        type: cleanText(row.material_type || ''),
        unit: cleanText(row.unit || ''),
        stock: quantity,
        qty: quantity,
        reserved_quantity: reserved,
        available_quantity: quantity - reserved,
        safety_stock: Number(row.safety_stock || 0),
        safe: Number(row.safety_stock || 0),
        note: cleanText(row.notes || ''),
        status: cleanText(row.status || ''),
        updated_at: main.updated_at || row.updated_at || '',
        balance_version: main.updated_at || '',
        source: 'supabase',
      };
    }).filter((row) => row.sku || row.name);

    return respOK(cors, {
      ok: true,
      source: 'supabase',
      count: materials.length,
      raw_count: rows.length,
      fetched_at: taipeiISOString(),
      materials,
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpInventorySync(request, env, cors) {
  try {
    const body = await request.json();
    const task = body?.task || body;
    const payload = task?.payload || {};
    const sku = cleanSku(payload.sku || payload.code || payload.name || '');
    if (!task?.kind) return resp400(cors, 'Missing inventory sync kind');
    if (task.kind==='set_stock') return resp400(cors,'舊版庫存覆寫已停止，請同步並核對原異動，勿重送。');
    if (!sku) return resp400(cors, 'Missing inventory SKU');

    const context = await getSupabaseInventoryContext(env);
    const organization = context.organization;
    const warehouse = context.warehouse;

    let material = null;
    if (payload.notion_page_id) {
      material = await supabaseSingle(env, `/rest/v1/materials?notion_page_id=eq.${encodeURIComponent(payload.notion_page_id)}&select=id,sku,name,material_type,notion_page_id,organization_id&limit=1`, true);
    }
    if(material?.organization_id&&material.organization_id!==organization.id)throw Error('料件組織不符，請重新核對');
    if (!material||cleanSku(material.sku)!==sku) {
      const hit=await uniqueSkuRow(env,sku,'id,sku,name,material_type,notion_page_id,organization_id,archived_at','organization_id=eq.'+encodeURIComponent(organization.id),'sku',true);
      if(hit&&((material&&hit.id!==material.id)||hit.archived_at||
         (payload.notion_page_id&&hit.notion_page_id&&canonicalNotionId(hit.notion_page_id)!==canonicalNotionId(payload.notion_page_id))))
        throw Error('料號已被其他料件使用或已封存，請核對原料件。');
      material=material||hit;
    }

    const existedBeforeSync = !!material;
    if (task.kind === 'upsert_material' || task.kind === 'update_material' || !material) {
      material = await upsertSupabaseMaterial(env, organization.id, material, {...payload, sku});
    }
    if (!material?.id) throw new Error(`Supabase material sync failed: ${sku}`);

    const stock = Number(payload.stock);
    if (task.kind === 'upsert_material' && Number.isFinite(stock)) {
      // A delayed material-link retry must never reset stock that an inbound already committed.
      await insertSupabaseBalanceIfMissing(env, organization.id, warehouse.id, material.id, stock);
    }

    const currentBalance = await getSupabaseBalance(env, organization.id, warehouse.id, material.id);

    return respOK(cors, {
      ok: true,
      kind: task.kind,
      sku,
      material_id: material.id,
      notion_page_id: cleanText(material.notion_page_id || ''),
      stock: currentBalance?.id ? Number(currentBalance.quantity) : null,
      created: !existedBeforeSync,
      mirrored_at: taipeiISOString(),
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function activeSupabaseBomReferences(env, materialId) {
  const parentRows = await supabaseFetch(
    env,
    `/rest/v1/bom_headers?parent_material_id=eq.${encodeURIComponent(materialId)}&archived_at=is.null&select=id,notion_page_id&limit=2000`
  );
  const componentRows = await supabaseFetch(
    env,
    `/rest/v1/bom_items?component_material_id=eq.${encodeURIComponent(materialId)}&select=id,bom_header_id&limit=2000`
  );
  const headerIds = [...new Set((Array.isArray(componentRows) ? componentRows : [])
    .map((row) => cleanText(row.bom_header_id))
    .filter(Boolean))];
  let activeComponentRows = [];
  if (headerIds.length) {
    const filter = headerIds.join(',');
    activeComponentRows = await supabaseFetch(
      env,
      `/rest/v1/bom_headers?id=in.(${encodeURIComponent(filter)})&archived_at=is.null&select=id,notion_page_id&limit=2000`
    );
  }
  const parent = Array.isArray(parentRows) ? parentRows : [];
  const component = Array.isArray(activeComponentRows) ? activeComponentRows : [];
  return {
    parent,
    component,
    all: [...new Map([...parent, ...component].map((row) => [row.id, row])).values()],
  };
}

async function erpInventoryMaterialArchive(request, env, cors) {
  try {
    const body = await request.json();
    const payload = body?.payload || body || {};
    const requested = Array.isArray(payload.items) ? payload.items : [payload];
    if (!requested.length) return resp400(cors, 'Missing inventory materials');

    const context = await getSupabaseInventoryContext(env);
    const resolved = [];
    const seen = new Set();
    const allowedBomNotionIds = new Set(
      (Array.isArray(payload.bom_notion_page_ids) ? payload.bom_notion_page_ids : [])
        .map((id) => cleanText(id))
        .filter(Boolean)
    );
    for (const item of requested) {
      const sku = cleanSku(item?.sku || item?.code || item?.name || '');
      const material = await resolveSupabaseMaterial(
        env,
        context.organization.id,
        item || {},
        sku,
        false
      );
      if (!material?.id) {
        if (payload.ignore_missing === true || item?.ignore_missing === true) continue;
        throw new Error(`Supabase 找不到料號：${sku || item?.notion_page_id || '未知料號'}`);
      }
      if (seen.has(material.id)) continue;
      seen.add(material.id);
      resolved.push({material});
    }

    if (!resolved.length) {
      return respOK(cors, {
        ok: true,
        mode: cleanText(payload.mode || 'archive'),
        dry_run: payload.dry_run === true,
        count: 0,
        materials: [],
        bom_headers_archived: 0,
      });
    }

    const allowNonzero = payload.allow_nonzero === true ||
      (requested.length > 0 && requested.every((item) => item?.allow_nonzero === true));
    const rpcResult = await supabaseFetch(env, '/rest/v1/rpc/archive_inventory_materials', {
      method: 'POST',
      body: JSON.stringify({
        p_organization_id: context.organization.id,
        p_warehouse_id: context.warehouse.id,
        p_material_ids: resolved.map((row) => row.material.id),
        p_allowed_bom_notion_ids: [...allowedBomNotionIds],
        p_allow_nonzero: allowNonzero,
        p_dry_run: payload.dry_run === true,
      }),
    });
    const materials = Array.isArray(rpcResult?.materials) ? rpcResult.materials : [];
    const archivedCount = materials.filter((item) => item?.already_archived !== true).length;

    return respOK(cors, {
      ok: true,
      mode: cleanText(payload.mode || 'archive'),
      count: payload.dry_run === true ? materials.length : archivedCount,
      ...rpcResult,
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpShopeeTransfer(request, env, cors) {
  try {
    const body=await request.json(), payload=body.payload||body;
    const orderId=cleanText(payload.source_id);
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId))return resp400(cors,'Invalid transfer order ID');
    const response=await fetch(`https://api.notion.com/v1/pages/${orderId}`,{headers:{Authorization:`Bearer ${erpBearerToken(request)}`,'Notion-Version':'2022-06-28'}});
    const order=await response.json(),p=order.properties||{};
    if(!response.ok||order.object!=='page'||order.archived||order.in_trash||canonicalNotionId(order.parent?.database_id)!==canonicalNotionId(BOARD_DB.orders))throw new Error('無法確認蝦皮補庫單');
    const qty=Number(p['訂購數量']?.number),status=p['狀態']?.select?.name,refs=p['成品']?.relation||[];
    if(!['蝦皮','shopee'].includes(p['訂單類型']?.select?.name)||!['待排程','已完成'].includes(status)||refs.length!==1||!Number.isSafeInteger(qty)||qty<=0)throw new Error('此單不適用一對一轉庫；已領料舊單請先核對，不可重扣');
    const ctx=await getSupabaseInventoryContext(env),org=ctx.organization.id;
    const target=await supabaseSingle(env,`/rest/v1/materials?organization_id=eq.${org}&notion_page_id=eq.${refs[0].id}&archived_at=is.null&select=id,sku,notion_page_id&limit=1`);
    if(!/^S-/i.test(target.sku)||/^S-S-/i.test(target.sku))throw new Error('蝦皮補庫目標須為單一 S- 前綴料號');
    // Explicit user-approved sources; resolve from the server-read target, never the caller.
    const confirmedSources={"S-LEI-16":"LEI-16(碳化矽#100)","S-LEI-17":"LEI-17(棕剛玉#60)","S-LEI-17-1":"LEI-17-1(棕剛玉#120)","S-LEI-17-2":"LEI-17-2(棕剛玉#220)","S-Y-IS502-1":"Y-IS502-01","S-Y-IS502-2":"Y-IS502-02","S-Y-IS502-2A":"Y-IS502-02A","S-LEI-18-01":"LEI-18-1"};
    const sourceSku=confirmedSources[cleanSku(target.sku)]||target.sku.slice(2);
    const candidates=await supabaseFetch(env,`/rest/v1/materials?organization_id=eq.${org}&sku=ilike.${encodeURIComponent(sourceSku)}&archived_at=is.null&select=id,sku,notion_page_id&limit=50`);
    const matches=(Array.isArray(candidates)?candidates:[]).filter(row=>cleanSku(row.sku)===cleanSku(sourceSku));
    if(matches.length>1)throw new Error('一般倉庫來源料號大小寫重複，請先核對：'+sourceSku);
    const source=matches[0]||null;
    if(!source?.notion_page_id)throw new Error('一般倉庫來源尚未建檔：'+sourceSku);
    const expected=[{...source,delta:-qty},{...target,delta:qty}];
    // The browser snapshot uppercases SKUs. Keep punctuation, page identity and signed quantities exact.
    // The two authoritative materials below still come from the original order and its unique warehouse match.
    const matchesLeg=(x,m)=>typeof x?.sku==='string'&&x.sku.toUpperCase()===m.sku.toUpperCase()&&
      (x.notion_page_id===undefined||canonicalNotionId(x.notion_page_id)===canonicalNotionId(m.notion_page_id))&&
      Number(x.delta)===m.delta;
    if(!Array.isArray(payload.items)||payload.items.length!==2||expected.some(m=>!payload.items.some(x=>matchesLeg(x,m))))
      throw new Error('轉庫預覽與原單的料號、料件或數量不符。請重新整理後核對轉出與轉入明細。');
    const key=`shopee_transfer:${orderId}`;
    const prior=await supabaseFetch(env,`/rest/v1/inventory_transactions?organization_id=eq.${org}&idempotency_key=like.${encodeURIComponent(key+':*')}&select=id,material_id,quantity_delta`);
    if(prior.length&&(prior.length!==2||expected.some(m=>!prior.some(tx=>tx.material_id===m.id&&Number(tx.quantity_delta)===m.delta))))throw new Error('既有轉庫交易與訂單不一致，已停止重複轉庫');
    if(status==='已完成'&&!prior.length)throw new Error('舊完成單不可直接轉庫，請先核對');
    const picks=await supabaseFetch(env,`/rest/v1/pick_lists?organization_id=eq.${org}&source_order_notion_page_id=eq.${orderId}&archived_at=is.null&select=id,status`);
    if(picks.some(x=>!['取消','待領料','待確認','缺料待補'].includes(x.status)))throw new Error('舊領料單已領料或需核對，未再次轉庫');
    // The database trigger checks formal ledger evidence and cancels untouched
    // pending picks atomically with BOTH stock legs, including concurrent old clients.
    const orderNo=(p['訂單號']?.title||[]).map(x=>x.plain_text||x.text?.content||'').join('')||orderId;
    const adjusted=await erpInventoryBatchAdjust(new Request(request.url,{method:'POST',headers:request.headers,body:JSON.stringify({payload:{
      items:expected.map(m=>({sku:m.sku,notion_page_id:m.notion_page_id,delta:m.delta})),idempotency_key:key,
      source_type:'shopee_transfer',source_id:orderId,ref_no:orderNo,reason:'一般倉庫轉入蝦皮庫存',
    }})}),env,cors);
    if(!adjusted.ok)return adjusted;
    const result=await adjusted.json();
    if(!Array.isArray(result.items)||result.items.length!==2||expected.some(m=>!result.items.some(x=>x.material_id===m.id&&Number(x.delta)===m.delta)))throw new Error('既有轉庫交易與目前訂單不符，請核對；未重複轉庫');
    if(result.duplicate){
      for(const row of result.items){
        const balance=await getSupabaseBalance(env,org,ctx.warehouse.id,row.material_id);
        if(!balance)throw new Error('轉庫已完成，但最新庫存讀取失敗，請重新整理');
        row.after_stock=Number(balance.quantity);
      }
    }
    return respOK(cors,result);
  } catch(e) { return resp400(cors,e.message); }
}

async function erpAssemblyComplete(request, env, cors) {
  try {
    const body = await request.json();
    const orderId = cleanText(body.order_id), inspectionId = cleanText(body.inspection_id);
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuid.test(orderId) || !uuid.test(inspectionId)) return resp400(cors, 'Invalid assembly or inspection ID');
    const readPage = async id => {
      const response = await fetch(`https://api.notion.com/v1/pages/${id}`, {headers:{Authorization:`Bearer ${erpBearerToken(request)}`, 'Notion-Version':'2022-06-28'}});
      const page = await response.json();
      if (!response.ok || page.object !== 'page' || page.archived || page.in_trash) throw new Error('組立或品檢資料無法讀取');
      return page;
    };
    const sameId = (a,b) => String(a||'').replace(/-/g,'').toLowerCase() === String(b||'').replace(/-/g,'').toLowerCase();
    const order = await readPage(orderId), inspection = await readPage(inspectionId);
    if (!sameId(order.parent?.database_id, BOARD_DB.orders) || !sameId(inspection.parent?.database_id,'48f1a7b9-1e89-4f9c-a4db-6df8e5ee7e5f')) throw new Error('組立或品檢資料來源不符');
    const p = order.properties, q = inspection.properties;
    const status = p['狀態']?.select?.name, type = p['訂單類型']?.select?.name;
    const qty = Number(p['訂購數量']?.number), parents = p['成品']?.relation || [];
    if (!['半成品','sfg'].includes(type) || !['待檢驗','已完成'].includes(status)) throw new Error('組立單須完成領料並送品管，取消單不可入庫');
    if (!Number.isSafeInteger(qty) || qty <= 0 || parents.length !== 1) throw new Error('組立數量或母件關聯無效');
    const linked = (q['關聯訂單號']?.rich_text || []).map(x=>x.plain_text || x.text?.content || '').join('').split('|')[0];
    if (!sameId(linked,orderId) || q['檢驗結果']?.select?.name !== '通過') throw new Error('須由本張組立單的品檢通過後入庫');
    if (Number(q['實檢數量']?.number) !== qty || Number(q['不良數量']?.number || 0) !== 0) throw new Error('整單入庫需全數實檢通過，請確認實檢與不良數量');
    const ctx = await getSupabaseInventoryContext(env), org = ctx.organization.id;
    const picks = await supabaseFetch(env, `/rest/v1/pick_lists?organization_id=eq.${org}&source_order_notion_page_id=eq.${orderId}&archived_at=is.null&select=id,status,production_quantity`);
    const active = (picks || []).filter(x=>!['取消','已取消','已沖銷','已退料','作廢','封存'].includes(x.status));
    if (active.length !== 1 || !['已領料','已確認扣料'].includes(active[0].status) || Number(active[0].production_quantity) !== qty) throw new Error('組立領料尚未完成或數量不一致');
    const items = await supabaseFetch(env, `/rest/v1/pick_items?pick_list_id=eq.${active[0].id}&select=required_quantity,picked_quantity`);
    if (!items?.length || items.some(x=>!(Number(x.required_quantity)>0) || Number(x.required_quantity)!==Number(x.picked_quantity))) throw new Error('組立子件尚未全數領料');
    const material = await supabaseSingle(env, `/rest/v1/materials?organization_id=eq.${org}&notion_page_id=eq.${parents[0].id}&select=id,sku&limit=1`);
    const key = `erp:sfg_complete:${orderId}`;
    // Recognize both legacy completion entrances; do not re-stock previously accepted orders.
    const prior = await supabaseFetch(env, `/rest/v1/inventory_transactions?organization_id=eq.${org}&or=(idempotency_key.eq.${encodeURIComponent(key)},idempotency_key.like.${encodeURIComponent('erp:sfg_qc_pass:'+orderId+':*')},idempotency_key.like.${encodeURIComponent('erp:sfg_inspection_result_pass:'+orderId+':*')})&select=id,material_id,quantity_delta,quantity_before,quantity_after`);
    if (prior.length > 1 || prior.some(x=>x.material_id!==material.id || Number(x.quantity_delta)!==qty)) throw new Error('組立入庫歷史與目前資料不一致，請先核對');
    if (!prior.length && status === '已完成') throw new Error('此單已標完成但缺入庫證據，請走人工核對，不自動補庫');
    const data = prior.length ? prior : await supabaseFetch(env, '/rest/v1/rpc/apply_inventory_transaction', {method:'POST',body:JSON.stringify({
      p_organization_id:org,p_warehouse_id:ctx.warehouse.id,p_material_id:material.id,p_transaction_type:'生產完成',p_quantity_delta:qty,
      p_reason:'組立品管通過入庫',p_idempotency_key:key,p_source_type:'sfg_complete',p_source_id:null,p_source_number:orderId,
    })});
    const tx = Array.isArray(data) ? data[0] : data;
    if (!tx?.id) throw new Error('組立入庫未取得交易確認');
    if (tx.material_id!==material.id || Number(tx.quantity_delta)!==qty) throw new Error('組立交易與目前母件／數量不一致，請核對；未重複入庫');
    const balance = await supabaseSingle(env, `/rest/v1/inventory_balances?organization_id=eq.${org}&warehouse_id=eq.${ctx.warehouse.id}&material_id=eq.${material.id}&select=quantity&limit=1`);
    return respOK(cors,{ok:true,page_id:parents[0].id,sku:material.sku,delta:qty,before_stock:Number(tx.quantity_before),after_stock:Number(balance.quantity),transaction_after:Number(tx.quantity_after),duplicate:prior.length>0,transaction_id:tx.id});
  } catch(e) { return resp400(cors,e.message); }
}

async function inventorySetReceipt(request,env,cors,p,sku) {
  const role=cleanText(request.headers.get('X-ERP-Role')).toLowerCase();
  const merge=p.source_type==='duplicate_material_merge';
  // Preserve V.600 retry signatures. Only the role checked by enforceErpRouteRole identifies the account.
  const operator=merge?'角色操作':(cleanText(p.operator_name)||'ERP account: '+role);
  const reason=cleanText(p.reason);
  const raw=canonicalNotionId(p.notion_page_id);
  const page=raw.replace(/^(.{8})(.{4})(.{4})(.{4})(.+)$/,'$1-$2-$3-$4-$5');
  if(!['vic','manager','sales','warehouse','purchase'].includes(role)||merge&&!['vic','manager'].includes(role))
    return new Response(JSON.stringify({error:'此角色不能修改庫存'}),{status:403,headers:jh(cors)});
  if(!isUuid(p.operation_id)||!isUuid(page)||canonicalNotionId(p.source_id)!==raw||
     !Number.isFinite(p.expected_stock)||!Number.isFinite(Date.parse(p.expected_balance_version))||
     !Number.isFinite(p.stock)||p.stock<0||p.stock>=1e12||(!merge&&!Number.isSafeInteger(p.stock))||
     p.stock===p.expected_stock||p.allow_negative===true||p.delta!==undefined)
    return resp400(cors,'修改資料不完整或數量沒有改變，請重新整理並核對最新庫存。');
  if(!/\p{L}/u.test(operator)||operator.length>48||!/[一-龥a-zA-Z0-9]/.test(reason)||reason.length>500)
    return resp400(cors,'請核對操作帳號並填寫修改原因。');
  const {organization,warehouse}=await getSupabaseInventoryContext(env);
  const material=await resolveSupabaseMaterial(env,organization.id,p,sku,false);
  if(!material?.id||canonicalNotionId(material.notion_page_id)!==raw||cleanSku(material.sku)!==sku)
    return resp400(cors,'原料件與料號不符，請重新整理後核對。');
  const receipt=await supabaseFetch(env,'/rest/v1/rpc/erp_set_inventory_with_receipt',{
    method:'POST',body:JSON.stringify({p_org:organization.id,p_warehouse:warehouse.id,p_material:material.id,
      p_page:page,p_sku:material.sku,p_expected:p.expected_stock,p_version:p.expected_balance_version,
      p_target:p.stock,p_op:p.operation_id,p_source:p.source_type,p_role:role,p_operator:operator,p_reason:reason})
  });
  if(!receipt?.transaction_id||!receipt.stock_log_id||receipt.material_id!==material.id||
     receipt.ref_no!=='ADJ-'+p.operation_id||receipt.after_stock!==p.stock||receipt.before_stock!==p.expected_stock)
    throw Error('SET_MISSING_LOG');
  return respOK(cors,{...receipt,ok:true,sku,adjusted_at:taipeiISOString()});
}

async function erpInventoryAdjust(request, env, cors) {
  try {
    const body = await request.json();
    const payload = body?.payload || body || {};
    if(['order_pick_reversal','order_pick_reversal_shortfall','order_stockin_reversal','order_identity_reversal'].includes(payload.source_type))return resp400(cors,'舊版回料已停止；請重新整理並依原訂單 ID 核對原交易');
    if (['sfg_qc_pass','sfg_inspection_result_pass','sfg_complete'].includes(payload.source_type)) return resp400(cors, '組立入庫請重新整理並使用品管完成流程');
    const sku = cleanSku(payload.sku || payload.code || payload.name || '');
    if(['corder_ship','corder_ship_bundle','corder_ship_recoverable'].includes(payload.source_type))return resp400(cors,'舊版 C端扣料已停止；請更新 ERP 並從原訂單核對續接，勿換號重建');
    const delta = Number(payload.delta);
    if (!sku) return resp400(cors, 'Missing inventory SKU');
    if(['manual_stock_edit','duplicate_material_merge'].includes(payload.source_type))
      return await inventorySetReceipt(request,env,cors,payload,sku);
    if(!Number.isFinite(delta)||delta===0||!cleanText(payload.idempotency_key)||payload.allow_negative===true||
        cleanText(payload.idempotency_key).startsWith('erp-stock-set:'))
      return resp400(cors,'缺少有效異動數量或操作編號，請更新 ERP 後再操作。');

    const context = await getSupabaseInventoryContext(env);
    const shouldCreateMaterial = payload.source_type !== 'notion_conflict_resolution' && delta > 0;
    const material = await resolveSupabaseMaterial(
      env,
      context.organization.id,
      payload,
      sku,
      shouldCreateMaterial
    );
    if (!material?.id) {
      throw new Error(`Supabase material not found; inventory was not changed: ${sku}`);
    }

    let adjusted;
    const idempotencyKey = cleanText(payload.idempotency_key || '');
    const conflictAdjustment = payload.source_type === 'notion_conflict_resolution';
    if (conflictAdjustment && (!idempotencyKey || !Number.isFinite(delta) || payload.allow_negative === true ||
      typeof payload.expected_stock !== 'number' || !Number.isFinite(payload.expected_stock) ||
      !cleanText(payload.expected_balance_version) || !Number.isFinite(Date.parse(payload.expected_balance_version)))) {
      return resp400(cors, 'Conflict adjustment requires original operation ID, quantity and balance version; refresh ERP');
    }
    {
      const existingTx = await supabaseSingle(
        env,
        `/rest/v1/inventory_transactions?organization_id=eq.${encodeURIComponent(context.organization.id)}&idempotency_key=eq.${encodeURIComponent(idempotencyKey)}&select=id&limit=1`,
        true
      );
      const sourceId = cleanText(payload.source_id || '');
      const rpcData = await supabaseFetch(env, conflictAdjustment ? '/rest/v1/rpc/apply_inventory_conflict_transaction' : '/rest/v1/rpc/apply_inventory_transaction', {
        method: 'POST',
        body: JSON.stringify({
          p_organization_id: context.organization.id,
          p_warehouse_id: context.warehouse.id,
          p_material_id: material.id,
          p_transaction_type: inventoryTransactionType(payload.source_type, delta),
          p_quantity_delta: delta,
          p_reason: cleanText(payload.reason || 'ERP inventory adjustment'),
          p_idempotency_key: idempotencyKey,
          p_source_type: cleanText(payload.source_type || 'erp'),
          p_source_id: isUuid(sourceId) ? sourceId : null,
          p_source_number: cleanText(payload.ref_no || sourceId || sku),
          ...(conflictAdjustment ? {p_expected_quantity: payload.expected_stock, p_expected_updated_at: payload.expected_balance_version} : {}),
        }),
      });
      const tx = Array.isArray(rpcData) ? rpcData[0] : rpcData;
      if (!tx?.id) throw new Error(`Supabase inventory transaction failed: ${sku}`);
      adjusted = {
        beforeStock: Number(tx.quantity_before),
        afterStock: Number(tx.quantity_after),
        transactionId: tx.id,
        duplicate: !!existingTx?.id,
      };
    }
    return respOK(cors, {
      ok: true,
      sku,
      material_id: material.id,
      before_stock: adjusted.beforeStock,
      after_stock: adjusted.afterStock,
      delta: adjusted.afterStock - adjusted.beforeStock,
      transaction_id: adjusted.transactionId || null,
      idempotency_key: idempotencyKey || null,
      duplicate: adjusted.duplicate === true,
      adjusted_at: taipeiISOString(),
    });
  } catch (e) {
    if (/ERP_INVENTORY_CONFLICT|SET_MATERIAL_CHANGED/.test(e.message)) return new Response(JSON.stringify({error:'庫存或料件已變更，請重新同步後核對，避免覆蓋其他操作。',code:'inventory_conflict'}),{status:409,headers:jh(cors)});
    if (/SET_KEY_CONFLICT|SET_MISSING_LOG/.test(e.message)) return resp400(cors,'操作編號與原回執不一致，請先核對異動紀錄，勿重送。');
    return resp500(cors, e.message);
  }
}

async function erpInventoryBatchAdjust(request, env, cors) {
  try {
    const body = await request.json();
    const payload = body?.payload || body || {};
    if(['order_pick_reversal','order_pick_reversal_shortfall','order_stockin_reversal','order_identity_reversal'].includes(payload.source_type))return resp400(cors,'舊版回料已停止；請重新整理並依原訂單 ID 核對原交易');
    if(payload.source_type==='corder_return_batch')return resp400(cors,'此為舊版 C端回料方式，已停止；請更新 ERP 後使用原單取消／退貨流程');
    if(['corder_ship','corder_ship_bundle','corder_ship_recoverable'].includes(payload.source_type))return resp400(cors,'舊版 C端扣料已停止；請更新 ERP 並從原訂單核對續接，勿換號重建');
    const items = Array.isArray(payload.items) ? payload.items : [];
    let idempotencyKey = cleanText(payload.idempotency_key || '');
    if (!items.length) return resp400(cors, 'Missing inventory batch items');
    if (items.length > 100) return resp400(cors, 'Inventory batch exceeds 100 items');
    if (!idempotencyKey) return resp400(cors, 'Missing inventory batch idempotency key');

    const context = await getSupabaseInventoryContext(env);
    const resolved = [];
    const materialIds = new Set();
    for (const item of items) {
      const sku = cleanSku(item.sku || item.code || item.name || '');
      const delta = Number(item.delta);
      if (!sku) throw new Error('Inventory batch contains a missing SKU');
      if (!Number.isFinite(delta) || delta === 0) {
        throw new Error(`Inventory batch contains an invalid delta: ${sku}`);
      }
      const material = await resolveSupabaseMaterial(
        env,
        context.organization.id,
        item,
        sku,
        delta > 0
      );
      if (!material?.id) {
        throw new Error(`Supabase material not found; inventory batch was not changed: ${sku}`);
      }
      if (materialIds.has(material.id)) throw new Error(`Inventory batch contains a duplicate material: ${sku}`);
      materialIds.add(material.id);
      resolved.push({
        material_id: material.id,
        notion_page_id: cleanText(item.notion_page_id || material.notion_page_id || ''),
        sku: cleanSku(material.sku || sku),
        delta,
      });
    }

    const orderPick=payload.source_type==='order_pick_batch';
    const sourceId=orderPick?cleanText(payload.source_id).toLowerCase():cleanText(payload.source_id);
    if (orderPick) {
      if(!workstationId.test(sourceId))return resp400(cors,'缺少有效的原訂單 ID，未扣料');
      const salesOrder=resolved.some(item=>cleanSku(item.sku).startsWith('S-'))
        ? await readSSalesOrder(request,env,context.organization.id,sourceId):null;
      const receipt=await validateOrderPickBatch(env,context,sourceId,cleanText(payload.ref_no),resolved,salesOrder);
      if(receipt)return respOK(cors,{ok:true,duplicate:true,items:receipt,adjusted_at:taipeiISOString()});
      const keyPrefix=salesOrder?'order_s_sales_bom':'order_pick';
      idempotencyKey=`${keyPrefix}:${canonicalNotionId(sourceId)}`;
    }
    const rpcData = await supabaseFetch(env, '/rest/v1/rpc/apply_inventory_batch', {
      method: 'POST',
      body: JSON.stringify({
        p_organization_id: context.organization.id,
        p_warehouse_id: context.warehouse.id,
        p_items: resolved,
        p_transaction_type: inventoryTransactionType(payload.source_type, -1),
        p_reason: cleanText(payload.reason || 'ERP inventory batch'),
        p_idempotency_key: idempotencyKey,
        p_source_type: cleanText(payload.source_type || 'erp_batch'),
        p_source_id: orderPick || isUuid(sourceId) ? sourceId : null,
        p_source_number: cleanText(payload.ref_no || sourceId || idempotencyKey),
      }),
    });
    const result = Array.isArray(rpcData) ? rpcData[0] : rpcData;
    const rows = Array.isArray(result?.items) ? result.items : [];
    if (rows.length !== resolved.length) {
      throw new Error('Supabase inventory batch returned an unexpected item count');
    }
    const metadata = new Map(resolved.map(item => [item.material_id, item]));
    return respOK(cors, {
      ok: true,
      duplicate: result.duplicate === true,
      idempotency_key: idempotencyKey,
      items: rows.map(row => ({
        ...row,
        notion_page_id: metadata.get(row.material_id)?.notion_page_id || '',
        sku: metadata.get(row.material_id)?.sku || row.sku || '',
      })),
      adjusted_at: taipeiISOString(),
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

function canonicalNotionId(value) {
  return cleanText(value || '').replace(/-/g, '').toLowerCase();
}

// S- customer sales share C-end's direct-child rule; transfer/assembly remain separate.
// Read the original order, never trust the displayed SKU or a client-supplied flow type.
async function readSSalesOrder(request, env, organizationId, orderId) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId)) throw Error('缺少原訂單 ID，已停止 S- 領料');
  const page = await corderRecoveryNotion(erpBearerToken(request), orderId);
  if (page.archived || page.in_trash || canonicalNotionId(page.id)!==canonicalNotionId(orderId) || canonicalNotionId(page.parent?.database_id)!==canonicalNotionId(BOARD_DB.orders)) throw Error('原訂單不存在或已封存，未扣料');
  const p=page.properties||{},type=cleanText(p['訂單類型']?.select?.name).toLowerCase();
  if (!['國內','國外','domestic','overseas'].includes(type)) return null;
  const refs=p['成品']?.relation||[];
  if (refs.length!==1) throw Error('原訂單料號關聯不完整，未扣料');
  const parent=await supabaseSingle(env,`/rest/v1/materials?organization_id=eq.${encodeURIComponent(organizationId)}&notion_page_id=eq.${encodeURIComponent(refs[0].id)}&archived_at=is.null&select=id,sku,archived_at&limit=1`,true);
  if (!parent || parent.archived_at) throw Error('原訂單料號尚未建檔，未扣料');
  if (!cleanSku(parent.sku).startsWith('S-')) return null;
  const quantity=Number(p['訂購數量']?.number);
  if (!Number.isSafeInteger(quantity)||quantity<=0) throw Error('原訂單數量無效，未扣料');
  if (['取消','已取消'].includes(p['狀態']?.select?.name)) throw Error('原訂單已取消，未扣料');
  return {parent,quantity};
}

async function sSalesExpectedItems(env, organizationId, order) {
  const headers=await supabaseAll(env,`/rest/v1/bom_headers?organization_id=eq.${encodeURIComponent(organizationId)}&parent_material_id=eq.${encodeURIComponent(order.parent.id)}&archived_at=is.null&select=id`);
  const edges=headers.length?await supabaseAll(env,`/rest/v1/bom_items?organization_id=eq.${encodeURIComponent(organizationId)}&bom_header_id=in.(${headers.map(h=>encodeURIComponent(h.id)).join(',')})&select=component_material_id,quantity`):[];
  const direct=edges.length?edges:[{component_material_id:order.parent.id,quantity:1}];
  const ids=[...new Set(direct.map(e=>e.component_material_id))];
  const materials=await supabaseAll(env,`/rest/v1/materials?organization_id=eq.${encodeURIComponent(organizationId)}&id=in.(${ids.map(encodeURIComponent).join(',')})&select=id,sku,archived_at`);
  const grouped=new Map();
  for(const edge of direct){
    const child=materials.find(m=>m.id===edge.component_material_id),amount=Number(edge.quantity)*order.quantity;
    if(!child||child.archived_at||!cleanSku(child.sku).startsWith('S-'))throw Error('S- 客戶訂單 BOM 只能扣有效的 S- 直接子件，未扣一般倉庫');
    if(!Number.isSafeInteger(Number(edge.quantity))||Number(edge.quantity)<=0||!Number.isSafeInteger(amount)||amount<=0)throw Error('S- BOM 子件用量無效，未扣料');
    const total=(grouped.get(child.id)||0)+amount;
    if(!Number.isSafeInteger(total))throw Error('S- BOM 總用量無效，未扣料');
    grouped.set(child.id,total);
  }
  return [...grouped].map(([material_id,quantity])=>({material_id,quantity}));
}

function assertSSalesManifest(actual, expected) {
  const signature=rows=>rows.map(r=>`${r.material_id}:${r.quantity}`).sort().join('|');
  if(!actual.length||actual.some(r=>!Number.isSafeInteger(r.quantity)||r.quantity<=0)||signature(actual)!==signature(expected))throw Error('S- 領料明細與原訂單／BOM 或原扣料憑證不一致，已停止；請重新整理核對原領料單，勿重建訂單');
}

async function validateOrderPickBatch(env,context,orderId,pickNumber,resolved,salesOrder) {
  const org=context.organization.id;
  const masters=await supabaseAll(env,`/rest/v1/pick_lists?organization_id=eq.${encodeURIComponent(org)}&source_order_notion_page_id=eq.${encodeURIComponent(orderId)}&archived_at=is.null&select=id,pick_number,status`);
  const pick=masters.length===1?masters[0]:null;
  if(!pickNumber||pick?.pick_number!==pickNumber||!['待確認','待領料','缺料待補','已領料','已確認扣料'].includes(pick.status)){
    throw Error('找不到相符且可續接的原領料單，未扣料');
  }
  const stored=await supabaseAll(env,`/rest/v1/pick_items?pick_list_id=eq.${encodeURIComponent(pick.id)}&select=material_id,required_quantity,picked_quantity`);
  const actual=resolved.map(i=>({material_id:i.material_id,quantity:-Number(i.delta)}));
  const sameQuantities=(left,right)=>{
    const signature=rows=>rows.map(row=>`${row.material_id}:${Math.round(row.quantity*10000)}`).sort().join('|');
    return left.length>0&&left.every(row=>Math.round(row.quantity*10000)>0)&&signature(left)===signature(right);
  };
  if(!sameQuantities(actual,stored.map(i=>({material_id:i.material_id,quantity:Number(i.required_quantity)})))){
    throw Error('本次料件或數量與原領料單不一致，未扣料；請核對原單明細');
  }
  const transactions=await supabaseAll(env,`/rest/v1/inventory_transactions?organization_id=eq.${encodeURIComponent(org)}&source_id=eq.${encodeURIComponent(orderId)}&select=id,material_id,warehouse_id,quantity_delta,quantity_before,quantity_after,source_type,source_number`);
  // Any returned/ambiguous historical batch must be reconciled, never charged again.
  if(transactions.some(t=>t.source_type==='order_identity_reversal'))throw Error('原訂單已有回料紀錄，請先核對，未再次扣料');
  if(transactions.some(t=>t.source_type!=='order_pick_batch'))throw Error('原訂單已有其他庫存憑證，請先核對，未再次扣料');
  const unowned=await supabaseAll(env,`/rest/v1/inventory_transactions?organization_id=eq.${encodeURIComponent(org)}&source_type=eq.order_pick_batch&source_number=eq.${encodeURIComponent(pickNumber)}&source_id=is.null&select=id`);
  if(unowned.length)throw Error('查到尚未綁定原訂單 ID 的舊領料憑證，請先核對，未再次扣料');
  const receipts=transactions.filter(t=>t.source_type==='order_pick_batch');
  if(receipts.length){
    if(receipts.some(t=>t.source_number!==pickNumber||t.warehouse_id!==context.warehouse.id))throw Error('原訂單扣料憑證需核對，未再次扣料');
    if(!sameQuantities(actual,receipts.map(t=>({material_id:t.material_id,quantity:-Number(t.quantity_delta)})))){
      throw Error('原領料只有部分扣庫憑證或數量不一致，已停止重試；請由倉管核對原領料憑證');
    }
    const byMaterial=new Map(resolved.map(item=>[item.material_id,item]));
    return receipts.map(t=>({material_id:t.material_id,notion_page_id:byMaterial.get(t.material_id).notion_page_id,
      sku:byMaterial.get(t.material_id).sku,delta:Number(t.quantity_delta),before_stock:Number(t.quantity_before),
      after_stock:Number(t.quantity_after),transaction_id:t.id}));
  }
  if(['已領料','已確認扣料'].includes(pick.status)||stored.some(item=>Number(item.picked_quantity)>0)){
    throw Error('原領料已有實領紀錄但未找到相符扣庫憑證；請由倉管核對原單，未再次扣料');
  }
  if(salesOrder)assertSSalesManifest(actual,await sSalesExpectedItems(env,org,salesOrder));
  return null;
}

function pickingDateTime(value) {
  const text = cleanText(value || '');
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return `${text}T00:00:00+08:00`;
  return text;
}

async function deterministicUuid(value) {
  const bytes = new Uint8Array(await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(String(value || ''))
  )).slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function normalizePickingItems(rows) {
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    id: cleanText(row.id),
    material_id: cleanText(row.material_id),
    material_notion_page_id: cleanText(row.source_material_notion_page_id),
    notion_page_id: cleanText(row.notion_page_id),
    sku: cleanSku(row?.source_payload?.sku || ''),
    name: cleanText(row.item_display || row?.source_payload?.name || row?.source_payload?.sku || ''),
    type: cleanText(row.item_type || row?.source_payload?.type || ''),
    required_quantity: Number(row.required_quantity || 0),
    picked_quantity: Number(row.picked_quantity || 0),
    status: cleanText(row.status || ''),
    notes: cleanText(row.notes || ''),
  }));
}

async function erpPickingList(request, env, cors) {
  try {
    const context = await getSupabaseInventoryContext(env);
    const organizationId = context.organization.id;
    const url = new URL(request.url);
    const requestedLimit = Number(url.searchParams.get('limit') || 5000);
    const orderId = cleanText(url.searchParams.get('order_id') || '');
    // Notion page IDs include UUID v8; the inventory UUID helper is v1-v5 only.
    if(orderId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId))return resp400(cors,'Invalid order_id');
    const orderFilter=orderId?`&source_order_notion_page_id=eq.${encodeURIComponent(orderId)}`:'';
    const limit = Math.max(1, Math.min(5000, Number.isFinite(requestedLimit) ? Math.trunc(requestedLimit) : 5000));
    const masters = await supabaseAll(
      env,
      `/rest/v1/pick_lists?organization_id=eq.${encodeURIComponent(organizationId)}&archived_at=is.null${orderFilter}&select=id,pick_number,pick_type,status,production_quantity,picked_at,notes,notion_page_id,product_display,picker_display,source_order_notion_page_id,source,source_payload,created_at,updated_at&order=created_at.desc,id.desc`,
      1000, limit,
    );
    const masterIds = (Array.isArray(masters) ? masters : []).map((row) => cleanText(row.id)).filter(Boolean);
    const grouped = new Map();
    if (masterIds.length) {
      // Keep order-scoped requests below the URL limit even when an order has many pick lists.
      const batches = orderId || limit < 5000 ? chunkRows(masterIds) : [null];
      for (const ids of batches) {
        const filter = ids ? `&pick_list_id=in.(${ids.map(encodeURIComponent).join(',')})` : '';
        const rows = await supabaseAll(
          env,
          `/rest/v1/pick_items?organization_id=eq.${encodeURIComponent(organizationId)}${filter}&select=id,pick_list_id,material_id,required_quantity,picked_quantity,notes,notion_page_id,item_display,item_type,status,source_material_notion_page_id,source_payload,created_at,updated_at&order=created_at.asc,id.asc`
        );
        for (const row of rows) {
          const key = cleanText(row.pick_list_id);
          if (!grouped.has(key)) grouped.set(key, []);
          grouped.get(key).push(row);
        }
      }
    }
    return respOK(cors, {
      ok: true,
      source: 'supabase',
      rows: (Array.isArray(masters) ? masters : []).map((row) => ({
        id: cleanText(row.id),
        pick_number: cleanText(row.pick_number),
        pick_type: cleanText(row.pick_type),
        status: cleanText(row.status),
        production_quantity: Number(row.production_quantity || 0),
        pick_date: cleanText(row.picked_at || row.created_at).slice(0, 10),
        picked_at: cleanText(row.picked_at),
        picker_display: cleanText(row.picker_display),
        product_display: cleanText(row.product_display),
        notes: cleanText(row.notes),
        notion_page_id: cleanText(row.notion_page_id),
        source_order_notion_page_id: cleanText(row.source_order_notion_page_id),
        source: cleanText(row.source),
        staged:row?.source_payload?.mode==='staged608',
        fingerprint: cleanText(row?.source_payload?.fingerprint),
        created_at: cleanText(row.created_at),
        updated_at: cleanText(row.updated_at),
        items: normalizePickingItems(grouped.get(cleanText(row.id)) || []),
      })),
      checked_at: taipeiISOString(),
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpPickingCreate(request, env, cors) {
  try {
    const body = await request.json();
    const pickNumber = cleanText(body?.pick_number);
    const source = cleanText(body?.source || 'ERP');
    const sourceOrderNotionId = cleanText(body?.source_order_notion_page_id);
    const sourceItems = Array.isArray(body?.items) ? body.items : [];
    const dryRun = body?.dry_run === true;
    if (!pickNumber) return resp400(cors, 'Missing pick_number');
    if (!sourceItems.length) return resp400(cors, 'Missing picking items');
    if (sourceItems.length > 500) return resp400(cors, 'Picking item limit exceeded');

    const context = await getSupabaseInventoryContext(env);
    const organizationId = context.organization.id;
    const [existingMasters, orderRows] = await Promise.all([
      supabaseAll(
        env,
        `/rest/v1/pick_lists?organization_id=eq.${encodeURIComponent(organizationId)}&archived_at=is.null&select=id,pick_number,status,production_quantity,notion_page_id,source_order_notion_page_id,source_payload`
      ),
      sourceOrderNotionId
        ? supabaseAll(
            env,
            `/rest/v1/orders?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,notion_page_id`
          )
        : Promise.resolve([]),
    ]);
    const existing = existingMasters.find((row) =>
      sourceOrderNotionId
        ? canonicalNotionId(row.source_order_notion_page_id) === canonicalNotionId(sourceOrderNotionId)
        : cleanText(row.pick_number) === pickNumber
    ) || null;

    if(existing?.source_payload?.mode==='staged608')return resp400(cors,'已分批領料，請回組立原單核對或補領。');
    if (existing && ['已領料', '已確認扣料'].includes(cleanText(existing.status))) {
      const currentItems = await supabaseAll(
        env,
        `/rest/v1/pick_items?pick_list_id=eq.${encodeURIComponent(existing.id)}&select=id,pick_list_id,material_id,required_quantity,picked_quantity,notes,notion_page_id,item_display,item_type,status,source_material_notion_page_id,source_payload`
      );
      return respOK(cors, {
        ok: true,
        existing: true,
        completed: true,
        row: {
          id: existing.id,
          pick_number: existing.pick_number,
          status: existing.status,
          production_quantity: existing.production_quantity,
          notion_page_id: cleanText(existing.notion_page_id),
          items: normalizePickingItems(currentItems),
        },
      });
    }

    const resolved = [];
    const seenMaterialIds = new Set();
    for (const item of sourceItems) {
      const requiredQuantity = Number(item?.required_quantity ?? item?.quantity ?? 0);
      const sku = cleanSku(item?.sku || item?.code || '');
      if (!(requiredQuantity > 0)) throw new Error(`Invalid picking quantity: ${sku || 'unknown material'}`);
      const material = await resolveSupabaseMaterial(
        env,
        organizationId,
        { notion_page_id: cleanText(item?.material_notion_page_id || item?.notion_page_id) },
        sku,
        false
      );
      if (!material?.id) throw new Error(`Material not found in Supabase: ${sku || item?.material_notion_page_id || 'unknown'}`);
      if (seenMaterialIds.has(material.id)) throw new Error(`Duplicate picking material: ${material.sku || sku}`);
      seenMaterialIds.add(material.id);
      resolved.push({
        material,
        required_quantity: requiredQuantity,
        picked_quantity: Number(item?.picked_quantity || 0),
        item_display: cleanText(item?.name || item?.item_display || material.name || material.sku),
        item_type: cleanText(item?.type || item?.item_type || material.material_type),
        status: cleanText(item?.status || '足夠'),
        notes: cleanText(item?.notes || ''),
      });
    }
    const fingerprintSource = resolved
      .map((item) => `${item.material.id}:${item.required_quantity}`)
      .sort()
      .join('|');
    const fingerprint = await sha256Short(fingerprintSource);
    const existingFingerprint = cleanText(existing?.source_payload?.fingerprint);
    if (existingFingerprint && existingFingerprint !== fingerprint) {
      return new Response(JSON.stringify({
        error: '原領料明細與本次 BOM／數量不一致，已停止；請核對原領料單，勿重建或再次扣料。',
        existing_fingerprint: existingFingerprint,
        requested_fingerprint: fingerprint,
      }), { status: 409, headers: jh(cors) });
    }

    let sSalesOrder=null;
    if(source==='ERP_ORDER'&&resolved.some(i=>cleanSku(i.material.sku).startsWith('S-'))){
      sSalesOrder=await readSSalesOrder(request,env,organizationId,sourceOrderNotionId);
      if(sSalesOrder)assertSSalesManifest(resolved.map(i=>({material_id:i.material.id,quantity:i.required_quantity})),await sSalesExpectedItems(env,organizationId,sSalesOrder));
    }

    const pickKey = sourceOrderNotionId
      ? `order:${canonicalNotionId(sourceOrderNotionId)}`
      : `manual:${pickNumber}`;
    const pickId = cleanText(existing?.id) || await deterministicUuid(`${organizationId}:pick:${pickKey}`);
    const order = orderRows.find((row) =>
      canonicalNotionId(row.notion_page_id) === canonicalNotionId(sourceOrderNotionId)
    ) || null;
    const masterRow = {
      id: pickId,
      organization_id: organizationId,
      pick_number: cleanText(existing?.pick_number || pickNumber),
      pick_type: cleanText(body?.pick_type || (sourceOrderNotionId ? '訂單領料' : '臨時補料')),
      order_id: order?.id || null,
      status: '待領料',
      production_quantity: Number(body?.production_quantity || resolved.reduce((sum, item) => sum + item.required_quantity, 0)),
      notes: cleanText(body?.notes || ''),
      product_display: cleanText(body?.product_display || ''),
      picker_display: cleanText(body?.picker_display || ''),
      source_order_notion_page_id: sourceOrderNotionId || null,
      source,
      source_payload: {
        fingerprint,
        fingerprint_source: fingerprintSource,
        created_from: source,
        ...(sSalesOrder?{deduction_rule:'s_sales_bom_v1',parent_material_id:sSalesOrder.parent.id,order_quantity:sSalesOrder.quantity}:{}),
      },
      updated_at: taipeiISOString(),
    };
    if (dryRun) {
      return respOK(cors, {
        ok: true,
        dry_run: true,
        existing: Boolean(existing),
        row: {
          ...masterRow,
          notion_page_id: cleanText(existing?.notion_page_id),
          items: resolved.map((item) => ({
            material_id: item.material.id,
            material_notion_page_id: cleanText(item.material.notion_page_id),
            sku: cleanSku(item.material.sku),
            name: item.item_display,
            type: item.item_type,
            required_quantity: item.required_quantity,
          })),
        },
      });
    }

    let savedMaster = null;
    if (existing?.id) {
      const data = await supabaseFetch(
        env,
        `/rest/v1/pick_lists?id=eq.${encodeURIComponent(pickId)}&select=id,pick_number,status,notion_page_id,source_order_notion_page_id,source_payload`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify(masterRow),
        }
      );
      savedMaster = Array.isArray(data) ? data[0] : data;
    } else {
      const data = await supabaseFetch(env, '/rest/v1/pick_lists?on_conflict=id&select=id,pick_number,status,notion_page_id,source_order_notion_page_id,source_payload', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify(masterRow),
      });
      savedMaster = Array.isArray(data) ? data[0] : data;
    }
    if (!savedMaster?.id) throw new Error('Supabase picking master write failed');

    const existingItemRows = await supabaseAll(
      env,
      `/rest/v1/pick_items?pick_list_id=eq.${encodeURIComponent(pickId)}&select=id,material_id,required_quantity,notion_page_id`
    );
    const existingByMaterial = new Map(existingItemRows.map((row) => [cleanText(row.material_id), row]));
    const savedItems = [];
    for (const item of resolved) {
      const existingItem = existingByMaterial.get(item.material.id) || null;
      if (existingItem && Number(existingItem.required_quantity) !== item.required_quantity) {
        throw new Error(`Picking quantity changed for ${item.material.sku}`);
      }
      const itemId = cleanText(existingItem?.id) || await deterministicUuid(`${pickId}:material:${item.material.id}`);
      const itemRow = {
        id: itemId,
        organization_id: organizationId,
        pick_list_id: pickId,
        material_id: item.material.id,
        required_quantity: item.required_quantity,
        picked_quantity: item.picked_quantity,
        notes: item.notes,
        item_display: item.item_display,
        item_type: item.item_type,
        status: item.status,
        source_material_notion_page_id: cleanText(item.material.notion_page_id) || null,
        source_payload: {
          sku: cleanSku(item.material.sku),
          name: item.item_display,
          type: item.item_type,
        },
        is_historical_migration: false,
        updated_at: taipeiISOString(),
      };
      let savedItem = null;
      if (existingItem?.id) {
        if(source==='ERP_ORDER'){
          delete itemRow.picked_quantity;
          delete itemRow.status;
        }
        const data = await supabaseFetch(
          env,
          `/rest/v1/pick_items?id=eq.${encodeURIComponent(itemId)}&select=id,pick_list_id,material_id,required_quantity,picked_quantity,notion_page_id,item_display,item_type,status,source_material_notion_page_id,source_payload`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: JSON.stringify(itemRow),
          }
        );
        savedItem = Array.isArray(data) ? data[0] : data;
      } else {
        const data = await supabaseFetch(
          env,
          '/rest/v1/pick_items?on_conflict=id&select=id,pick_list_id,material_id,required_quantity,picked_quantity,notion_page_id,item_display,item_type,status,source_material_notion_page_id,source_payload',
          {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
            body: JSON.stringify(itemRow),
          }
        );
        savedItem = Array.isArray(data) ? data[0] : data;
      }
      if (!savedItem?.id) throw new Error(`Supabase picking item write failed: ${item.material.sku}`);
      savedItems.push(savedItem);
    }

    return respOK(cors, {
      ok: true,
      existing: Boolean(existing),
      completed: false,
      row: {
        id: savedMaster.id,
        pick_number: savedMaster.pick_number,
        status: savedMaster.status,
        notion_page_id: cleanText(savedMaster.notion_page_id),
        source_order_notion_page_id: cleanText(savedMaster.source_order_notion_page_id),
        fingerprint,
        items: normalizePickingItems(savedItems),
      },
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpPickingReturnRequest(request, env, cors, lockedOrder='', verifyOnly=false) {
  let writing=false;
  try {
    const body = await request.json();
    if(lockedOrder)delete body.orderId;
    const pickId = cleanText(body?.pick_id);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(pickId)) return resp400(cors, 'Invalid pick_id');
    // Request-only boundary: never accept quantities, item updates or arbitrary status.
    if (Object.keys(body).some(key => !['pick_id', 'notes'].includes(key))) return resp400(cors, 'Only pick_id and notes are allowed');
    const path = `/rest/v1/pick_lists?id=eq.${encodeURIComponent(pickId)}`;
    const existing = await supabaseSingle(env, `${path}&select=id,status,notes,source_order_notion_page_id&limit=1`);
    const conflict = () => new Response(JSON.stringify({code:'order_rejected_before_write',error:'領料狀態已變更，請同步後重試'}), {status:409, headers:jh(cors)});
    if (!existing?.id) return conflict();
    const orderId=existing.source_order_notion_page_id;
    if(lockedOrder&&orderId!==lockedOrder)return conflict();
    if(orderId&&!lockedOrder)return guardedOrderOperation(request,env,cors,orderId,'returnRequest',{...body,orderId});
    if (existing.status === '待回料確認') return respOK(cors, {ok:true, row:existing, already_requested:true});
    if(verifyOnly)return conflict();
    if(orderId){
      const page=await corderRecoveryNotion(erpBearerToken(request),orderId);
      if(page.archived||page.in_trash||canonicalNotionId(page.parent?.database_id)!==canonicalNotionId(BOARD_DB.orders))return conflict();
      if(page.properties?.['出貨批次']?.rich_text?.length)return resp400(cors,'已出貨的原單不能直接回料。後續批次請從原單按「出貨」。');
    }
    if (!['已領料', '已確認扣料'].includes(existing.status)) return conflict();
    // Compare-and-set prevents a stale request from reopening an already reversed pick.
    writing=true;
    const data = await supabaseFetch(env, `${path}&status=eq.${encodeURIComponent(existing.status)}&select=id,status,notes`, {
      method:'PATCH', headers:{Prefer:'return=representation'},
      body:JSON.stringify({status:'待回料確認', notes:cleanText(body.notes || existing.notes || ''), updated_at:taipeiISOString()}),
    });
    const saved = Array.isArray(data) ? data[0] : data;
    if (!saved?.id) return conflict();
    return respOK(cors, {ok:true, row:saved});
  } catch (e) {
    if(lockedOrder&&!writing)return resp400(cors,'無法核對原單出貨紀錄，未送出回料申請。');
    return resp500(cors, e.message);
  }
}

async function erpPickingStatus(request, env, cors) {
  try {
    const body = await request.json();
    const pickId = cleanText(body?.pick_id);
    const status = cleanText(body?.status);
    const allowedStatuses = new Set(['待確認', '待領料', '已領料', '已確認扣料', '缺料待補', '待回料確認', '取消', '已沖銷', '已退料']);
    if (!pickId) return resp400(cors, 'Missing pick_id');
    if (!allowedStatuses.has(status)) return resp400(cors, 'Invalid picking status');
    const existing = await supabaseSingle(
      env,
      `/rest/v1/pick_lists?id=eq.${encodeURIComponent(pickId)}&select=id,status,picked_at,notion_page_id,pick_number,source,source_payload,source_order_notion_page_id&limit=1`
    );
    if(existing.source_payload?.mode==='staged608')return resp400(cors,'分批領料請從原單補領或沖銷。');
    if (['已領料', '已確認扣料'].includes(cleanText(existing.status)) && !['已領料', '已確認扣料', '待回料確認', '已沖銷', '已退料'].includes(status)) {
      return new Response(JSON.stringify({ error: 'Completed picking cannot move back to an incomplete status' }), {
        status: 409,
        headers: jh(cors),
      });
    }
    const masterPatch = {
      status,
      picker_display: cleanText(body?.picker_display || ''),
      updated_at: taipeiISOString(),
    };
    if (Object.prototype.hasOwnProperty.call(body || {}, 'notes')) {
      masterPatch.notes = cleanText(body?.notes || '');
    }
    if (['已領料', '已確認扣料'].includes(status)) {
      masterPatch.picked_at = cleanText(existing.picked_at) || taipeiISOString();
    }
    const itemPatches = Array.isArray(body?.items) ? body.items : [];
    if (['已領料', '已確認扣料'].includes(status)) {
      const storedItems = await supabaseAll(
        env,
        `/rest/v1/pick_items?pick_list_id=eq.${encodeURIComponent(pickId)}&select=id,material_id,required_quantity`
      );
      const submitted = new Map(itemPatches.map(item => [cleanText(item?.id), Number(item?.picked_quantity)]));
      if (!storedItems.length || submitted.size !== storedItems.length ||
          storedItems.some(item => !submitted.has(cleanText(item.id)) ||
            !(Number(item.required_quantity) > 0) ||
            submitted.get(cleanText(item.id)) !== Number(item.required_quantity))) {
        return new Response(JSON.stringify({error:'領料明細不完整或數量不符，尚未標示已領料'}),{status:409,headers:jh(cors)});
      }
      if (['ERP_ORDER', 'ERP_MANUAL'].includes(cleanText(existing.source))) {
        const sourceType = existing.source === 'ERP_ORDER' ? 'order_pick_batch' : 'manual_pick_batch';
        const sourceId = existing.source === 'ERP_ORDER'
          ? cleanText(existing.source_order_notion_page_id) : pickId;
        if (!sourceId || !cleanText(existing.pick_number)) {
          return new Response(JSON.stringify({error:'原領料單缺少正式交易識別，尚未標示已領料'}),{status:409,headers:jh(cors)});
        }
        const context = await getSupabaseInventoryContext(env);
        const transactions = await supabaseAll(env,
          `/rest/v1/inventory_transactions?organization_id=eq.${encodeURIComponent(context.organization.id)}`+
          `&source_type=eq.${encodeURIComponent(sourceType)}&source_id=eq.${encodeURIComponent(sourceId)}`+
          `&source_number=eq.${encodeURIComponent(existing.pick_number)}&select=id,material_id,quantity_delta`
        );
        const expected = new Map(), actual = new Map();
        const units = value => Math.round(Number(value) * 10000);
        for (const item of storedItems) {
          const key = cleanText(item.material_id);
          expected.set(key, (expected.get(key) || 0) + units(item.required_quantity));
        }
        for (const tx of transactions) {
          const key = cleanText(tx.material_id);
          actual.set(key, (actual.get(key) || 0) - units(tx.quantity_delta));
        }
        if (!transactions.length || expected.size !== actual.size ||
            [...expected].some(([key, quantity]) => !key || !(quantity > 0) || actual.get(key) !== quantity)) {
          return new Response(JSON.stringify({error:'尚未查到與原領料單、料號及數量相符的正式扣庫交易；請核對憑證，未更新領料狀態'}),{status:409,headers:jh(cors)});
        }
      }
    }
    for (const item of itemPatches) {
      const itemId = cleanText(item?.id);
      if (!itemId) continue;
      const patch = {
        status: cleanText(item?.status || (['已領料', '已確認扣料'].includes(status) ? '足夠' : '')),
        picked_quantity: Number(item?.picked_quantity ?? item?.required_quantity ?? 0),
        updated_at: taipeiISOString(),
      };
      const itemData = await supabaseFetch(
        env,
        `/rest/v1/pick_items?id=eq.${encodeURIComponent(itemId)}&pick_list_id=eq.${encodeURIComponent(pickId)}&select=id`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify(patch),
        }
      );
      if (!Array.isArray(itemData) || itemData.length !== 1 || cleanText(itemData[0]?.id) !== itemId) {
        throw new Error(`Picking detail update not confirmed: ${itemId}`);
      }
    }
    // Keep the master incomplete until every detail write is confirmed. A retry
    // can safely repeat detail updates; it must never expose a completed master
    // with an unfinished detail after a partial API failure.
    const data = await supabaseFetch(
      env,
      `/rest/v1/pick_lists?id=eq.${encodeURIComponent(pickId)}&select=id,pick_number,status,picked_at,notion_page_id`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify(masterPatch),
      }
    );
    const saved = Array.isArray(data) ? data[0] : data;
    if (!saved?.id || cleanText(saved.id) !== pickId) throw new Error(`Picking master update not confirmed: ${pickId}`);
    return respOK(cors, { ok: true, row: saved });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpPickingLinkNotion(request, env, cors) {
  try {
    const body = await request.json();
    const pickId = cleanText(body?.pick_id);
    const notionPageId = cleanText(body?.notion_page_id);
    if (!pickId) return resp400(cors, 'Missing pick_id');
    if (!notionPageId) return resp400(cors, 'Missing notion_page_id');
    const data = await supabaseFetch(
      env,
      `/rest/v1/pick_lists?id=eq.${encodeURIComponent(pickId)}&select=id,notion_page_id`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ notion_page_id: notionPageId, updated_at: taipeiISOString() }),
      }
    );
    const saved = Array.isArray(data) ? data[0] : data;
    if (!saved?.id) throw new Error('Supabase picking master link failed');
    for (const item of (Array.isArray(body?.items) ? body.items : [])) {
      const itemId = cleanText(item?.id);
      const itemNotionPageId = cleanText(item?.notion_page_id);
      if (!itemId || !itemNotionPageId) continue;
      await supabaseFetch(
        env,
        `/rest/v1/pick_items?id=eq.${encodeURIComponent(itemId)}&pick_list_id=eq.${encodeURIComponent(pickId)}&select=id`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({ notion_page_id: itemNotionPageId, updated_at: taipeiISOString() }),
        }
      );
    }
    return respOK(cors, { ok: true, row: saved });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpPickingSummary(request, env, cors) {
  try {
    const context = await getSupabaseInventoryContext(env);
    const organizationId = context.organization.id;
    const masters = await supabaseAll(
      env,
      `/rest/v1/pick_lists?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,pick_number,status,notion_page_id,source_order_notion_page_id`
    );
    const items = await supabaseAll(
      env,
      `/rest/v1/pick_items?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,pick_list_id,material_id,status,notion_page_id,source_material_notion_page_id`
    );
    const statusCounts = {};
    for (const row of masters) {
      const status = cleanText(row.status || '未設定') || '未設定';
      statusCounts[status] = Number(statusCounts[status] || 0) + 1;
    }
    return respOK(cors, {
      ok: true,
      source: 'supabase',
      master_count: masters.length,
      item_count: items.length,
      status_counts: statusCounts,
      missing_master_notion_ids: masters.filter((row) => !cleanText(row.notion_page_id)).length,
      missing_item_notion_ids: items.filter((row) => !cleanText(row.notion_page_id)).length,
      missing_item_material_links: items.filter((row) => !cleanText(row.material_id)).length,
      master_notion_ids: masters.map((row) => cleanText(row.notion_page_id)).filter(Boolean),
      item_notion_ids: items.map((row) => cleanText(row.notion_page_id)).filter(Boolean),
      checked_at: taipeiISOString(),
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpPickingMigrate(request, env, cors) {
  try {
    if (!migrationAuthorized(request, env)) {
      return new Response(JSON.stringify({error: 'Unauthorized picking migration request'}), {
        status: 401,
        headers: jh(cors),
      });
    }

    const body = await request.json();
    const sourceMasters = Array.isArray(body?.masters) ? body.masters : [];
    const sourceItems = Array.isArray(body?.items) ? body.items : [];
    const dryRun = body?.dry_run !== false;
    if (!sourceMasters.length) return resp400(cors, 'Missing picking master rows');
    if (!sourceItems.length) return resp400(cors, 'Missing picking item rows');
    if (sourceMasters.length > 5000 || sourceItems.length > 20000) {
      return resp400(cors, 'Picking migration exceeds the safety row limit');
    }

    const context = await getSupabaseInventoryContext(env);
    const organizationId = context.organization.id;
    const [existingMasters, existingItems, materials, orders] = await Promise.all([
      supabaseAll(
        env,
        `/rest/v1/pick_lists?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,pick_number,notion_page_id`
      ),
      supabaseAll(
        env,
        `/rest/v1/pick_items?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,notion_page_id`
      ),
      supabaseAll(
        env,
        `/rest/v1/materials?organization_id=eq.${encodeURIComponent(organizationId)}&archived_at=is.null&select=id,sku,notion_page_id`
      ),
      supabaseAll(
        env,
        `/rest/v1/orders?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,order_number,notion_page_id`
      ),
    ]);

    const existingMasterByNotion = new Map(
      existingMasters
        .filter((row) => canonicalNotionId(row.notion_page_id))
        .map((row) => [canonicalNotionId(row.notion_page_id), row])
    );
    const existingItemByNotion = new Map(
      existingItems
        .filter((row) => canonicalNotionId(row.notion_page_id))
        .map((row) => [canonicalNotionId(row.notion_page_id), row])
    );
    const materialByNotion = new Map(
      materials
        .filter((row) => canonicalNotionId(row.notion_page_id))
        .map((row) => [canonicalNotionId(row.notion_page_id), row])
    );
    const materialBySku = inventorySkuIndex(materials);
    const orderByNotion = new Map(
      orders
        .filter((row) => canonicalNotionId(row.notion_page_id))
        .map((row) => [canonicalNotionId(row.notion_page_id), row])
    );

    const allowedStatuses = new Set(['待確認', '待領料', '已領料', '已確認扣料', '缺料待補', '待回料確認', '取消', '已沖銷', '已退料']);
    const masterRows = [];
    const masterBySourceNotion = new Map();
    const masterHoldbacks = [];
    const masterExclusions = [];
    const seenMasterNotionIds = new Set();
    for (const source of sourceMasters) {
      const notionId = cleanText(source.notion_page_id || '');
      const notionKey = canonicalNotionId(notionId);
      const pickNumber = cleanText(source.pick_number || source.name || '');
      const productionQuantity = source.production_quantity == null || source.production_quantity === ''
        ? null
        : Number(source.production_quantity);
      const isEmptyHistoricalPage = notionKey
        && !pickNumber
        && !cleanText(source.source_order_notion_page_id || '')
        && !cleanText(source.product_display || '')
        && !cleanText(source.status || '')
        && productionQuantity === null
        && !cleanText(source.picker_display || '')
        && !cleanText(source.pick_date || '')
        && !cleanText(source.notes || '');
      if (isEmptyHistoricalPage) {
        masterExclusions.push({notion_page_id: notionId, reason: 'empty_historical_page'});
        continue;
      }
      if (!notionKey || !pickNumber) {
        masterHoldbacks.push({notion_page_id: notionId, pick_number: pickNumber, reason: 'missing_identity'});
        continue;
      }
      if (seenMasterNotionIds.has(notionKey)) {
        masterHoldbacks.push({notion_page_id: notionId, pick_number: pickNumber, reason: 'duplicate_source_identity'});
        continue;
      }
      if (productionQuantity !== null && (!Number.isFinite(productionQuantity) || productionQuantity <= 0)) {
        masterHoldbacks.push({notion_page_id: notionId, pick_number: pickNumber, reason: 'invalid_production_quantity'});
        continue;
      }
      seenMasterNotionIds.add(notionKey);
      const existing = existingMasterByNotion.get(notionKey);
      const sourceOrderNotionId = cleanText(source.source_order_notion_page_id || '');
      const order = orderByNotion.get(canonicalNotionId(sourceOrderNotionId));
      const rawStatus = cleanText(source.status || '');
      const status = allowedStatuses.has(rawStatus) ? rawStatus : '待領料';
      const row = {
        id: existing?.id || crypto.randomUUID(),
        organization_id: organizationId,
        pick_number: pickNumber,
        pick_type: cleanText(source.pick_type || (sourceOrderNotionId ? '訂單領料' : '臨時補料')),
        order_id: order?.id || null,
        status,
        production_quantity: productionQuantity,
        picked_at: pickingDateTime(source.picked_at || source.pick_date),
        notes: cleanText(source.notes || ''),
        notion_page_id: notionId,
        product_display: cleanText(source.product_display || ''),
        picker_display: cleanText(source.picker_display || ''),
        source_order_notion_page_id: sourceOrderNotionId || null,
        source: cleanText(source.source || 'Notion migration'),
        notion_created_at: pickingDateTime(source.notion_created_at),
        notion_last_edited_at: pickingDateTime(source.notion_last_edited_at),
        source_payload: source.source_payload || null,
        archived_at: null,
      };
      masterRows.push(row);
      masterBySourceNotion.set(notionKey, row);
    }

    const itemRows = [];
    const itemHoldbacks = [];
    const seenItemNotionIds = new Set();
    let materialMappedByRelation = 0;
    let materialMappedByExactSku = 0;
    let materialMappedByLegacyYAlias = 0;
    let materialUnlinkedHistorical = 0;
    for (const source of sourceItems) {
      const notionId = cleanText(source.notion_page_id || '');
      const notionKey = canonicalNotionId(notionId);
      const masterKey = canonicalNotionId(source.master_notion_page_id || '');
      const materialKey = canonicalNotionId(source.material_notion_page_id || '');
      const requiredQuantity = Number(source.required_quantity);
      const pickedQuantity = source.picked_quantity == null || source.picked_quantity === ''
        ? null
        : Number(source.picked_quantity);
      const master = masterBySourceNotion.get(masterKey);
      let material = materialByNotion.get(materialKey);
      let mapping = 'relation';
      if (!material) {
        const exactSku = cleanSku(source.item_display || '');
        material = materialBySku.get(exactSku);
        mapping = 'exact_sku';
        if (!material && cleanText(source.item_type || '') === '零件' && exactSku && !exactSku.startsWith('Y-')) {
          material = materialBySku.get(cleanSku(`Y-${exactSku}`));
          mapping = 'legacy_y_alias';
        }
      }
      if (!material) mapping = 'unlinked_historical';
      let reason = '';
      if (!notionKey) reason = 'missing_identity';
      else if (seenItemNotionIds.has(notionKey)) reason = 'duplicate_source_identity';
      else if (!master) reason = 'missing_master_relation';
      else if (!Number.isFinite(requiredQuantity) || requiredQuantity <= 0) reason = 'invalid_required_quantity';
      else if (pickedQuantity !== null && !Number.isFinite(pickedQuantity)) reason = 'invalid_picked_quantity';
      if (reason) {
        itemHoldbacks.push({
          notion_page_id: notionId,
          master_notion_page_id: cleanText(source.master_notion_page_id || ''),
          material_notion_page_id: cleanText(source.material_notion_page_id || ''),
          item_display: cleanText(source.item_display || ''),
          reason,
        });
        continue;
      }
      seenItemNotionIds.add(notionKey);
      if (mapping === 'relation') materialMappedByRelation++;
      else if (mapping === 'exact_sku') materialMappedByExactSku++;
      else if (mapping === 'legacy_y_alias') materialMappedByLegacyYAlias++;
      else materialUnlinkedHistorical++;
      const existing = existingItemByNotion.get(notionKey);
      itemRows.push({
        id: existing?.id || crypto.randomUUID(),
        organization_id: organizationId,
        pick_list_id: master.id,
        material_id: material?.id || null,
        required_quantity: requiredQuantity,
        picked_quantity: pickedQuantity,
        notes: cleanText(source.notes || ''),
        notion_page_id: notionId,
        item_display: cleanText(source.item_display || material.sku || ''),
        item_type: cleanText(source.item_type || ''),
        status: cleanText(source.status || ''),
        source_material_notion_page_id: cleanText(source.material_notion_page_id || '') || null,
        notion_created_at: pickingDateTime(source.notion_created_at),
        notion_last_edited_at: pickingDateTime(source.notion_last_edited_at),
        source_payload: source.source_payload || null,
        is_historical_migration: true,
      });
    }

    const result = {
      ok: masterHoldbacks.length === 0 && itemHoldbacks.length === 0,
      dry_run: dryRun,
      source_master_count: sourceMasters.length,
      source_item_count: sourceItems.length,
      importable_master_count: masterRows.length,
      importable_item_count: itemRows.length,
      material_mapped_by_relation: materialMappedByRelation,
      material_mapped_by_exact_sku: materialMappedByExactSku,
      material_mapped_by_legacy_y_alias: materialMappedByLegacyYAlias,
      material_unlinked_historical: materialUnlinkedHistorical,
      master_exclusions: masterExclusions,
      master_holdbacks: masterHoldbacks,
      item_holdbacks: itemHoldbacks,
      migrated_at: taipeiISOString(),
    };
    if (dryRun || !result.ok) return respOK(cors, result);

    for (const chunk of chunkRows(masterRows)) {
      await supabaseFetch(env, '/rest/v1/pick_lists?on_conflict=id&select=id,notion_page_id,pick_number', {
        method: 'POST',
        headers: {Prefer: 'resolution=merge-duplicates,return=representation'},
        body: JSON.stringify(chunk),
      });
    }
    for (const chunk of chunkRows(itemRows)) {
      await supabaseFetch(env, '/rest/v1/pick_items?on_conflict=id&select=id,notion_page_id,pick_list_id,material_id', {
        method: 'POST',
        headers: {Prefer: 'resolution=merge-duplicates,return=representation'},
        body: JSON.stringify(chunk),
      });
    }
    return respOK(cors, {...result, applied: true});
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function verifiedCorderStockLogRepair(env,item) {
  const trace=cleanText(item.client_trace_id),id=trace.slice('inventory-tx:'.length);
  if(!trace.startsWith('inventory-tx:')||!isUuid(id))throw Error('修復明細必須提供正式交易識別');
  const {organization}=await getSupabaseInventoryContext(env);
  const tx=await supabaseSingle(env,`/rest/v1/inventory_transactions?organization_id=eq.${encodeURIComponent(organization.id)}&id=eq.${id}&select=id,source_number,source_type,quantity_delta,quantity_before,quantity_after,materials(sku,notion_page_id)&limit=1`,true);
  const mat=tx?.materials;
  const matches=row=>tx&&mat&&/^SHPTW\d+$/.test(tx.source_number||'')&&String(tx.source_type||'').startsWith('corder_ship')&&Number(tx.quantity_delta)<0
    &&row.ref_no===tx.source_number&&cleanSku(row.material_code)===cleanSku(mat.sku)&&canonicalNotionId(row.material_id)===canonicalNotionId(mat.notion_page_id)
    &&Number(row.quantity)===Math.abs(Number(tx.quantity_delta))&&Number(row.before_stock)===Number(tx.quantity_before)&&Number(row.after_stock)===Number(tx.quantity_after);
  if(!matches(item))throw Error('修復明細與正式交易不符');
  return matches;
}
async function erpStockLogSync(request, env, cors) {
  try {
    const body = await request.json();
    const item = body?.item || body || {};
    const trace = cleanText(item.client_trace_id || '');
    const requestedSource = cleanText(item.source || 'erp_frontend') || 'erp_frontend';
    const repairCheck=requestedSource==='inventory_reconcile'?await verifiedCorderStockLogRepair(env,item):null;
    const source = ['erp_frontend', 'notion_backfill', 'codex_sync','inventory_reconcile'].includes(requestedSource)
      ? requestedSource
      : 'erp_frontend';
    if (trace) {
      const existing = await supabaseSingle(env, `/rest/v1/erp_stock_logs?client_trace_id=eq.${encodeURIComponent(trace)}&select=*&limit=1`, true);
      if (existing?.id) {
        if(repairCheck&&existing.source==='codex_sync'){
          if(!repairCheck(existing))throw Error('既有明細與正式交易不符，未解除隱藏');
          await supabaseFetch(env,`/rest/v1/erp_stock_logs?id=eq.${existing.id}`,{method:'PATCH',body:JSON.stringify({source:'inventory_reconcile'})});
        }
        return respOK(cors, {
          ok: true,
          duplicate: true,
          id: existing.id,
          client_trace_id: trace,
          notion_page_id: existing.notion_page_id || '',
          created_at: existing.created_at || '',
        });
      }
    }

    const row = {
      notion_page_id: cleanText(item.notion_page_id || '') || null,
      item_title: cleanText(item.item_title || ''),
      material_id: cleanText(item.material_id || ''),
      material_name: cleanText(item.material_name || ''),
      material_code: cleanText(item.material_code || ''),
      change_type: cleanText(item.change_type || '手動調整'),
      original_action: cleanText(item.original_action || item.change_type || '手動調整'),
      quantity: Number(item.quantity) || 0,
      before_stock: Number(item.before_stock) || 0,
      after_stock: Number(item.after_stock) || 0,
      change_date: cleanDate(item.change_date),
      ref_no: cleanText(item.ref_no || ''),
      operator_role: cleanText(item.operator_role || ''),
      note: cleanText(item.note || ''),
      source,
      client_trace_id: trace || `worker-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    };

    const data = await supabaseFetch(env, '/rest/v1/erp_stock_logs?select=id,client_trace_id,created_at', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(row),
    });
    const saved = Array.isArray(data) ? data[0] : data;
    if (!saved?.id) throw new Error('Supabase stock log insert did not return a saved row');
    return respOK(cors, { ok: true, id: saved.id, client_trace_id: saved.client_trace_id, created_at: saved.created_at });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpStockLogList(request, env, cors) {
  try {
    const url = new URL(request.url);
    const mode = cleanText(url.searchParams.get('mode') || 'recent');
    const from = cleanText(url.searchParams.get('from') || '');
    const to = cleanText(url.searchParams.get('to') || '');
    const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(Date.parse(value + 'T00:00:00Z')) &&
      new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
    if ((from || to) && (!validDate(from) || !validDate(to) || from > to)) {
      return resp400(cors, 'Invalid stock log date range');
    }
    const days = Math.max(1, Math.min(365, Number(url.searchParams.get('days') || 30) || 30));
    // Keep one row below PostgREST's common 1,000-row response cap so the
    // extra look-ahead row remains available for reliable pagination.
    const limit = Math.max(1, Math.min(995, Number(url.searchParams.get('limit') || 300) || 300));
    const offset = Math.max(0, Number(url.searchParams.get('offset') || 0) || 0);
    const pendingNotion = url.searchParams.get('pending_notion') === 'true';
    const fields = 'id,notion_page_id,item_title,material_id,material_name,material_code,change_type,original_action,quantity,before_stock,after_stock,change_date,ref_no,operator_role,note,source,client_trace_id,created_at';
    const filters = [`select=${fields}`];
    const refNo=cleanText(url.searchParams.get('ref_no')||'');
    const refPrefix=cleanText(url.searchParams.get('ref_prefix')||'');
    if(refNo)filters.push(`ref_no=eq.${encodeURIComponent(refNo)}`);
    else if(refPrefix){
      if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(refPrefix))return resp400(cors,'Invalid stock log reference prefix');
      filters.push(`ref_no=like.${encodeURIComponent(refPrefix)}*`);
    }
    if (from && to) {
      filters.push(`change_date=gte.${from}`);
      filters.push(`change_date=lte.${to}`);
    } else if (mode !== 'all') {
      const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
      filters.push(`change_date=gte.${since}`);
    }
    if (pendingNotion) {
      filters.push('or=(notion_page_id.is.null,notion_page_id.eq.)');
    }
    filters.push('order=change_date.desc,created_at.desc,id.desc');
    filters.push(`limit=${limit + 1}`);
    filters.push(`offset=${offset}`);
    const rawRows = await supabaseFetch(env, `/rest/v1/stock_logs_public?${filters.join('&')}`);
    if (!Array.isArray(rawRows)) throw new Error('庫存異動資料格式異常，請重新讀取');
    const hasMore = rawRows.length > limit;
    const visibleRows = rawRows.slice(0, limit).filter((row) => !isStockLogTestRow(row));
    return respOK(cors, {
      ok: true,
      rows: visibleRows,
      has_more: hasMore,
      next_offset: hasMore ? offset + limit : null,
      mode,
      days,
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

function isStockLogTestRow(row) {
  const trace = String(row?.client_trace_id || '').toLowerCase();
  const code = String(row?.material_code || '').toUpperCase();
  const ref = String(row?.ref_no || '').toUpperCase();
  const source = String(row?.source || '').toLowerCase();
  return (
    trace.startsWith('codex-') ||
    code.startsWith('TEST-') ||
    ref.includes('SMOKE_TEST') ||
    ref.includes('WORKER_WRITE_TEST') ||
    ref.endsWith('_TEST') ||
    source === 'codex_sync'
  );
}

async function erpStockLogMarkNotion(request, env, cors) {
  try {
    const body = await request.json();
    const id = Number(body?.id || 0);
    const notionPageId = cleanText(body?.notion_page_id || '');
    if (!id) return resp400(cors, 'Missing stock log id');
    if (!notionPageId) return resp400(cors, 'Missing notion_page_id');
    const data = await supabaseFetch(env, `/rest/v1/erp_stock_logs?id=eq.${encodeURIComponent(String(id))}&select=id,notion_page_id`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ notion_page_id: notionPageId }),
    });
    const saved = Array.isArray(data) ? data[0] : data;
    if (!saved?.id) throw new Error('Supabase stock log mark did not return a saved row');
    return respOK(cors, { ok: true, id: saved.id, notion_page_id: saved.notion_page_id });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

function stockLogNumber(value) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? Number(number.toFixed(4)) : 0;
}

function stockLogTransactionKey(refNo, sku, beforeStock, afterStock, quantity) {
  return [
    cleanText(refNo).toUpperCase(),
    cleanSku(sku).toUpperCase(),
    stockLogNumber(beforeStock),
    stockLogNumber(afterStock),
    Math.abs(stockLogNumber(quantity)),
  ].join('|');
}

function transactionDisplayType(transactionType, delta) {
  const type = cleanText(transactionType);
  if (type === '取消回料') return 'C端退料';
  if (type === '入料入庫' || type === '生產完成') return '入料';
  if (type === '領料扣除') return '領料';
  if (type === 'C端出貨') return 'C端出貨';
  if (type === '盤點調整' || type === '合併料號') return '手動調整';
  return Number(delta) < 0 ? '領料' : Number(delta) > 0 ? '入料' : '手動調整';
}

function taipeiDateFromTimestamp(value) {
  const date = new Date(value || Date.now());
  if (Number.isNaN(date.getTime())) return taipeiDateString();
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date);
}

async function buildStockLogReconcilePlan(env, days = 60) {
  const context = await getSupabaseInventoryContext(env);
  const organizationId = context.organization.id;
  const since = new Date(Date.now() - Math.max(1, Math.min(180, days)) * 86400000).toISOString();
  const sinceDate = since.slice(0, 10);
  const [transactions, materials, logs] = await Promise.all([
    supabaseAll(env, `/rest/v1/inventory_transactions?organization_id=eq.${encodeURIComponent(organizationId)}&occurred_at=gte.${encodeURIComponent(since)}&select=id,material_id,transaction_type,quantity_delta,quantity_before,quantity_after,source_number,reason,occurred_at,created_at&order=occurred_at.asc`),
    supabaseAll(env, `/rest/v1/materials?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,notion_page_id,sku,name`),
    // The reconciliation scan can span thousands of rows. Keep offset pagination
    // stable so records do not shift between pages and appear falsely missing.
    supabaseAll(env, `/rest/v1/erp_stock_logs?change_date=gte.${encodeURIComponent(sinceDate)}&select=id,material_code,ref_no,before_stock,after_stock,quantity,client_trace_id&order=id.asc`),
  ]);
  const materialById = new Map(materials.map(row => [cleanText(row.id), row]));
  const existingTraces = new Set(logs.map(row => cleanText(row.client_trace_id)).filter(Boolean));
  const existingKeys = new Set(logs.map(row => stockLogTransactionKey(
    row.ref_no, row.material_code, row.before_stock, row.after_stock, row.quantity
  )));
  const missing = [];
  for (const tx of transactions) {
    const material = materialById.get(cleanText(tx.material_id));
    if (!material?.sku) continue;
    const trace = `inventory-tx:${tx.id}`;
    const refNo = cleanText(tx.source_number || tx.id);
    const key = stockLogTransactionKey(refNo, material.sku, tx.quantity_before, tx.quantity_after, tx.quantity_delta);
    if (existingTraces.has(trace) || existingKeys.has(key)) continue;
    const changeType = transactionDisplayType(tx.transaction_type, tx.quantity_delta);
    const date = taipeiDateFromTimestamp(tx.occurred_at || tx.created_at);
    missing.push({
      transaction_id: tx.id,
      client_trace_id: trace,
      notion_page_id: null,
      item_title: `${date} ${changeType} ${material.name || material.sku}`,
      material_id: cleanText(material.notion_page_id || material.id),
      material_name: cleanText(material.name || material.sku),
      material_code: cleanSku(material.sku),
      change_type: changeType,
      original_action: cleanText(tx.reason || tx.transaction_type || changeType),
      quantity: Math.abs(stockLogNumber(tx.quantity_delta)),
      before_stock: stockLogNumber(tx.quantity_before),
      after_stock: stockLogNumber(tx.quantity_after),
      change_date: date,
      ref_no: refNo,
      operator_role: '系統修復',
      note: `由 Supabase 正式庫存交易 ${tx.id} 重建`,
      source: 'inventory_reconcile',
    });
  }
  return {days, checked: transactions.length, missing};
}

async function erpStockLogReconcile(request, env, cors) {
  try {
    if (!(await erpClientAuthorized(request))) return unauthorizedErpClient(cors);
    const url = new URL(request.url);
    const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};
    const days = Math.max(1, Math.min(180, Number(body?.days || url.searchParams.get('days') || 60)));
    const apply = request.method === 'POST' && body?.apply === true;
    const max = Math.max(1, Math.min(500, Number(body?.max || 200)));
    const plan = await buildStockLogReconcilePlan(env, days);
    const selected = plan.missing.slice(0, max);
    let repaired = 0;
    if (apply && selected.length) {
      for (const row of selected) {
        const {transaction_id, ...insertRow} = row;
        try {
          await supabaseFetch(env, '/rest/v1/erp_stock_logs?select=id', {
            method: 'POST', headers: {Prefer: 'return=representation'}, body: JSON.stringify(insertRow),
          });
          repaired++;
        } catch (error) {
          if (!/duplicate|unique/i.test(String(error?.message || error))) throw error;
        }
      }
    }
    return respOK(cors, {
      ok: true,
      dry_run: !apply,
      days,
      checked_transactions: plan.checked,
      missing_count: plan.missing.length,
      repaired_count: repaired,
      remaining_count: Math.max(0, plan.missing.length - repaired),
      items: selected.slice(0, 50).map(row => ({
        transaction_id: row.transaction_id,
        ref_no: row.ref_no,
        material_code: row.material_code,
        quantity: row.quantity,
        change_date: row.change_date,
      })),
      checked_at: taipeiISOString(),
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

function normalizeNotesShadowRow(item, organizationId) {
  const notionPageId = cleanText(item?.notion_page_id || item?.notionPageId || item?.id || '');
  if (!notionPageId) throw new Error('Missing note notion_page_id');
  const list = (value, max = 20) => {
    const source = Array.isArray(value) ? value : String(value || '').split(/[,\s、，]+/);
    return [...new Set(source.map(cleanText).filter(Boolean))].slice(0, max);
  };
  const text = (value, max = 2000) => cleanText(value || '').slice(0, max);
  const nullableDate = (value) => {
    const result = cleanText(value || '');
    return /^\d{4}-\d{2}-\d{2}/.test(result) ? result : null;
  };
  const sourcePayload = item && typeof item === 'object' ? item : {};
  return {
    organization_id: organizationId,
    notion_page_id: notionPageId,
    actual_notion_page_id: text(item.actual_notion_page_id || item.actualNotionPageId, 120) || null,
    title: text(item.title, 300) || '未命名記事',
    note_date: nullableDate(item.note_date || item.noteDate || item.date),
    note_time: text(item.note_time || item.noteTime || item.time, 30),
    note_type: text(item.note_type || item.noteType || item.type, 40) || '一般',
    status: text(item.status, 40) || '未處理',
    body: text(item.body, 5000),
    owner_role: text(item.owner_role || item.ownerRole || item.owner, 80),
    priority: text(item.priority, 40),
    remind_date: nullableDate(item.remind_date || item.remindDate),
    tags: list(item.tags, 30),
    customer_code: text(item.customer_code || item.customerCode, 120),
    linked_customer: text(item.linked_customer || item.linkedCustomer, 500),
    linked_order: text(item.linked_order || item.linkedOrder, 500),
    linked_material: text(item.linked_material || item.linkedMaterial, 1000),
    target_roles: list(item.target_roles || item.targetRoles, 20),
    author_name: text(item.author_name || item.authorName || item.author, 120),
    author_role: text(item.author_role || item.authorRole, 80),
    need_ack: Boolean(item.need_ack ?? item.needAck),
    ack_roles: list(item.ack_roles || item.ackRoles, 20),
    pending_roles: list(item.pending_roles || item.pendingRoles, 20),
    reply_action: text(item.reply_action || item.replyAction, 120),
    replies: text(item.replies, 10000),
    reply_count: Math.max(0, Number(item.reply_count ?? item.replyCount) || 0),
    last_reply: text(item.last_reply || item.lastReply, 2000),
    last_reply_by: text(item.last_reply_by || item.lastReplyBy, 120),
    last_reply_at: nullableDate(item.last_reply_at || item.lastReplyAt),
    completed_at: nullableDate(item.completed_at || item.completedAt),
    customer_notes_page_id: text(item.customer_notes_page_id || item.customerNotesPageId, 120),
    event_page_id: text(item.event_page_id || item.eventPageId, 120),
    backend_url: text(item.backend_url || item.backendUrl || item.notionUrl || item.url, 2000),
    attachment_count: Math.max(
      0,
      Number(item.attachment_count ?? item.attachmentCount)
        || (Array.isArray(item.attachments) ? item.attachments.length : 0)
    ),
    notion_created_at: nullableDate(item.notion_created_at || item.notionCreatedAt || item.createdAt),
    notion_last_edited_at: nullableDate(item.notion_last_edited_at || item.notionLastEditedAt || item.lastEditedAt),
    source_payload: sourcePayload,
    payload_hash: '',
    shadow_synced_at: taipeiISOString(),
    notion_sync_status: text(item.notion_sync_status || item.notionSyncStatus, 30) || 'synced',
    notion_sync_error: text(item.notion_sync_error || item.notionSyncError, 2000) || null,
    notion_synced_at: nullableDate(item.notion_synced_at || item.notionSyncedAt),
    archived_at: nullableDate(item.archived_at || item.archivedAt),
    updated_at: taipeiISOString(),
  };
}

function notesShadowBackfillKey(id) {
  const compact = canonicalNotionId(id);
  return /^[a-f0-9]{32}$/.test(compact)
    ? compact.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
    : id;
}

function qualityNoteSourceKeys(body) {
  return String(body || '').split(/\r?\n/).map(line =>
    line.trim().match(/^來源識別[：:]\s*(bridge:factory:quality:\S+)$/)?.[1]
  ).filter(Boolean);
}

function erpNoteHistoryPolicy(env) {
  if (!env.ERP_NOTE_HISTORY_GROUPS) return [];
  const groups = JSON.parse(env.ERP_NOTE_HISTORY_GROUPS);
  if (!Array.isArray(groups)) throw new Error('Invalid ERP Note history policy');
  const used = new Set();
  return groups.map(({sourceKey, canonicalKey, mirrorPage, secondPage, holdWrites}) => {
    const [canonical, mirror, secondary] = [canonicalKey, mirrorPage, secondPage].map(notesShadowBackfillKey);
    for (const value of [sourceKey, canonical, mirror, secondary]) {
      if (!value || used.has(value)) throw new Error('Invalid ERP Note history policy identity');
      used.add(value);
    }
    if (!/^bridge:factory:quality:[^\s]+$/.test(sourceKey) ||
        ![canonical, mirror, secondary].every(key => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(key))) {
      throw new Error('Invalid ERP Note history policy format');
    }
    return {sourceKey, canonical, mirror, secondary, holdWrites: holdWrites === true};
  });
}

function historyNoteGroup(policy, id) {
  const key = notesShadowBackfillKey(id);
  return policy.find(g => g.mirror === key || g.secondary === key);
}

function erpNoteHistoryConflict(cors) {
  return new Response(JSON.stringify({
    ok: false, code: 'NOTE_HISTORY_READ_ONLY',
    error: '歷史記事僅供查看，請回原記事操作。',
    object: 'error', message: '歷史記事僅供查看，請回原記事操作。',
  }), {status: 409, headers: jh(cors)});
}

async function erpNoteHistoryProxyAllowed(env, method, endpoint, body, noteKey, token) {
  const policy = erpNoteHistoryPolicy(env);
  if (!policy.length) return true;
  if (historyNoteGroup(policy, noteKey)) return false;
  const raw = String(endpoint || '');
  const path = decodeURIComponent(new URL('https://api.notion.com/v1/' + raw).pathname).replace(/^\/v1\//, '').replace(/\/+$/, '');
  const [, id] = path.match(/^(?:pages|blocks)\/([0-9a-f-]{32,36})(?:\/children|\/move)?$/i) || [];
  const notionParent = body?.parent?.page_id || body?.parent?.block_id || body?.block_id || body?.page_id;
  if (historyNoteGroup(policy, notionParent)) return false;
  if (method === 'POST' && path === 'pages') {
    const segments = body?.properties?.['內容']?.rich_text || [];
    const sources = qualityNoteSourceKeys(segments.map(s => s.text?.content || s.plain_text || '').join(''));
    if (policy.some(g => sources.includes(g.sourceKey))) return false;
  }
  if (historyNoteGroup(policy, id)) return false;
  if (path.startsWith('blocks/') && id && !await nonHistoricalNotionLocation(policy, token, id)) return false;
  if (notionParent && !await nonHistoricalNotionLocation(policy, token, notionParent)) return false;
  return true;
}

async function nonHistoricalNotionLocation(policy, token, start) {
  let id = notesShadowBackfillKey(start);
  for (let depth = 0; id && depth < 12; depth++) {
    if (historyNoteGroup(policy, id)) return false;
    const entry = await aiNotionRead(token, `blocks/${id}`) || await aiNotionRead(token, `pages/${id}`);
    if (!entry?.parent) return false;
    const parent = entry.parent;
    if (parent.workspace || parent.database_id || parent.data_source_id) return true;
    id = notesShadowBackfillKey(parent.page_id || parent.block_id);
  }
  return false;
}

async function erpNoteHistoryRead(request, env, cors) {
  try {
    if (!(await erpClientAuthorized(request))) return unauthorizedErpClient(cors);
    const key = notesShadowBackfillKey(new URL(request.url).searchParams.get('id'));
    const group = historyNoteGroup(erpNoteHistoryPolicy(env), key);
    if (!group) return resp400(cors, '找不到歷史記事');
    const {organization} = await getSupabaseInventoryContext(env);
    const org = encodeURIComponent(organization.id);
    const row = await supabaseSingle(env,
      `/rest/v1/erp_notes_shadow?organization_id=eq.${org}&notion_page_id=eq.${key}&archived_at=is.null&select=body`, true);
    if (!row || !qualityNoteSourceKeys(row.body).includes(group.sourceKey)) return resp400(cors, '找不到歷史記事');
    const [events, assignments] = await Promise.all([
      supabaseAll(env, `/rest/v1/erp_note_replies?organization_id=eq.${org}&note_key=eq.${key}&select=id,actor_role,action,comment,created_at&order=created_at.asc,id.asc`),
      supabaseAll(env, `/rest/v1/erp_note_assignments?organization_id=eq.${org}&note_key=eq.${key}&select=role_name,status,seen_at,acknowledged_at&order=role_name.asc`),
    ]);
    return respOK(cors, {ok: true, note_key: key, notion_page_id: key, events, assignments});
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpQualityNoteTarget(request, env, cors) {
  try {
    if (!(await erpClientAuthorized(request))) return unauthorizedErpClient(cors);
    const source = new URL(request.url).searchParams.get('source_key');
    const group = erpNoteHistoryPolicy(env).find(g => g.sourceKey === source);
    if (!group) return resp400(cors, '來源識別尚未核定');
    const {organization} = await getSupabaseInventoryContext(env);
    const query = new URLSearchParams({
      organization_id: `eq.${organization.id}`, archived_at: 'is.null',
      body: `like.*${source}*`, select: 'notion_page_id,actual_notion_page_id,body,updated_at', order: 'id.asc',
    });
    const rows = (await supabaseAll(env, `/rest/v1/erp_notes_shadow?${query}`))
      .filter(row => qualityNoteSourceKeys(row.body).includes(source));
    const canonical = rows.find(row => row.notion_page_id === group.canonical);
    if (rows.length !== 3 || !canonical || canonical.actual_notion_page_id !== group.mirror ||
        ![group.mirror, group.secondary].every(key => rows.some(row => row.notion_page_id === key && !row.actual_notion_page_id)) ||
        rows.some(row => qualityNoteSourceKeys(row.body).length !== 1)) {
      return new Response(JSON.stringify({ok: false, code: 'NOTE_QUALITY_IDENTITY_CONFLICT', error: '來源識別與核定記事不符'}), {status: 409, headers: jh(cors)});
    }
    return respOK(cors, {ok: true, source_key: source, note_key: group.canonical, notion_page_id: group.mirror,
      revision: canonical.updated_at, write_paused: group.holdWrites});
  } catch (e) {
    return resp500(cors, e.message);
  }
}

function protectedNoteOperationKey(value) {
  const key = cleanText(value);
  return /^[A-Za-z0-9_.:/%+()=-]{1,160}$/.test(key) ? key : '';
}

async function erpNoteOperationReceipt(request, env, cors) {
  try {
    if (!(await erpClientAuthorized(request))) return unauthorizedErpClient(cors);
    const params = new URL(request.url).searchParams;
    const key = notesShadowBackfillKey(params.get('note_key'));
    const operationKey = protectedNoteOperationKey(params.get('operation_key'));
    const group = erpNoteHistoryPolicy(env).find(g => g.canonical === key);
    if (!group || !operationKey || operationKey === group.sourceKey) return resp400(cors, '缺少原記事與操作識別');
    const {organization} = await getSupabaseInventoryContext(env);
    const org = encodeURIComponent(organization.id);
    const query = new URLSearchParams({
      organization_id: `eq.${organization.id}`, note_key: `eq.${key}`,
      operation_key: `eq.${operationKey}`, select: 'operation_key,event_id,revision,recorded_at',
    });
    const receipt = await supabaseSingle(env, `/rest/v1/erp_note_operation_receipts?${query}`, true);
    if (!receipt) return respOK(cors, {ok: true, status: 'unknown', operation_key: operationKey});
    const row = await supabaseSingle(env,
      `/rest/v1/erp_notes_shadow?organization_id=eq.${org}&notion_page_id=eq.${key}&archived_at=is.null&select=*`, true);
    if (!row || row.actual_notion_page_id !== group.mirror) return erpNoteHistoryConflict(cors);
    return respOK(cors, {ok: true, status: 'recorded', ...receipt, row: {...row, history_protected: true}});
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpProtectedNoteWrite(env, cors, group, row, body) {
  if (group.holdWrites) return erpNoteHistoryConflict(cors);
  const opKey = protectedNoteOperationKey(body.operation_key || body.operationKey);
  const revision = cleanText(body.expected_revision || body.expectedRevision);
  if (!opKey || opKey === group.sourceKey || !revision || !Number.isFinite(Date.parse(revision))) {
    return new Response(JSON.stringify({ok: false, code: 'NOTE_OPERATION_REQUIRED', definitive: true,
      error: '請帶入原記事版本及本次操作識別。若先前未收到回執，請先查詢上次送出。'}), {status: 428, headers: jh(cors)});
  }
  const e = body.event;
  const event = e ? {
    actor_role: cleanText(e.actor_role || e.actorRole), action: cleanText(e.action),
    comment: cleanText(e.comment).slice(0,10000), created_at: cleanText(e.created_at || e.createdAt),
  } : null;
  const result = await supabaseFetch(env, '/rest/v1/rpc/erp_protected_note_write', {
    method: 'POST',
    body: JSON.stringify({p_organization: row.organization_id, p_key: group.canonical, p_operation_key: opKey,
      p_revision: revision, p_item: row, p_event: event}),
  });
  if (result?.status === 'recorded' && result.row) {
    return respOK(cors, {ok: true, ...result, row: {...result.row, history_protected: true}});
  }
  const errors = {
    revision_conflict: '記事已更新。請重新讀取再決定是否重新送出。',
    operation_conflict: '同一操作識別已用於其他內容。請先查看原回執。',
    identity_conflict: '原記事或 Notion 頁的對應已變動，請交管理人員核對。',
    unsupported_fields: '這三張品質記事的原頁與既有關聯已保留，這次只接受 ERP 記事內容變更。',
    invalid: '操作資料不完整，請重新確認。',
  };
  if (!errors[result?.status]) throw new Error('Note operation receipt result unknown');
  return new Response(JSON.stringify({ok: false, code: result.status, definitive: true, error: errors[result.status]}),
    {status: 409, headers: jh(cors)});
}

async function erpNotesShadowSync(request, env, cors) {
  try {
    if (!(await erpClientAuthorized(request))) return unauthorizedErpClient(cors);
    const body = await request.json();
    const items = Array.isArray(body?.items) ? body.items : [];
    if (!items.length) return resp400(cors, 'Missing notes shadow items');
    if (items.length > 500) return resp400(cors, 'Notes shadow batch exceeds 500 rows');
    const {organization} = await getSupabaseInventoryContext(env);
    const policy = erpNoteHistoryPolicy(env);
    const candidates = new Map();
    for (const item of items) {
      const row = normalizeNotesShadowRow(item, organization.id);
      row.notion_page_id = notesShadowBackfillKey(row.notion_page_id);
      if (policy.some(g => g.canonical === row.notion_page_id || historyNoteGroup([g], row.notion_page_id) ||
          qualityNoteSourceKeys(row.body).includes(g.sourceKey))) continue;
      if (!candidates.has(row.notion_page_id)) candidates.set(row.notion_page_id, row);
    }
    // A Notion page can be the mirror of a different ERP key. Include archived
    // rows so neither a retired mirror nor an archived ERP note can be revived.
    for (const keys of chunkRows([...candidates.keys()], 25)) {
      const ids = [...new Set(keys.flatMap(key => /^[a-f0-9-]{36}$/.test(key)
        ? [key, canonicalNotionId(key)] : [key]))];
      const values = ids.map(id => JSON.stringify(id)).join(',');
      const query = new URLSearchParams({
        organization_id: `eq.${organization.id}`,
        or: `(notion_page_id.in.(${values}),actual_notion_page_id.in.(${values}))`,
        select: 'notion_page_id,actual_notion_page_id',
        order: 'id.asc',
      });
      const known = await supabaseAll(env, `/rest/v1/erp_notes_shadow?${query}`);
      for (const row of known) {
        candidates.delete(notesShadowBackfillKey(row.notion_page_id));
        candidates.delete(notesShadowBackfillKey(row.actual_notion_page_id));
      }
    }
    let savedCount = 0;
    for (const chunk of chunkRows([...candidates.values()], 100)) {
      for (const row of chunk) {
        row.payload_hash = await sha256Short(JSON.stringify(row.source_payload));
      }
      const saved = await supabaseFetch(
        env,
        '/rest/v1/erp_notes_shadow?on_conflict=organization_id,notion_page_id&select=id,notion_page_id',
        {
          method: 'POST',
          headers: {Prefer: 'resolution=ignore-duplicates,return=representation'},
          body: JSON.stringify(chunk),
        }
      );
      if (!Array.isArray(saved)) throw new Error('Notes shadow insert response format invalid');
      savedCount += saved.length;
    }
    return respOK(cors, {
      ok: true,
      source: 'notion',
      target: 'supabase_shadow',
      received: items.length,
      saved: savedCount,
      skipped: items.length - savedCount,
      synced_at: taipeiISOString(),
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpNotesShadowList(request, env, cors) {
  try {
    if (!(await erpClientAuthorized(request))) return unauthorizedErpClient(cors);
    const url = new URL(request.url);
    const limit = Math.max(1, Math.min(1000, Number(url.searchParams.get('limit') || 500) || 500));
    const offset = Math.max(0, Number(url.searchParams.get('offset') || 0) || 0);
    const {organization} = await getSupabaseInventoryContext(env);
    const fields = [
      'id','notion_page_id','actual_notion_page_id','title','note_date','note_time','note_type','status',
      'body','owner_role','priority','remind_date','tags','customer_code','linked_customer',
      'linked_order','linked_material','target_roles','author_name','author_role','need_ack',
      'ack_roles','pending_roles','reply_action','replies','reply_count','last_reply',
      'last_reply_by','last_reply_at','completed_at','customer_notes_page_id','event_page_id',
      'backend_url','attachment_count','notion_created_at','notion_last_edited_at',
      'shadow_synced_at','notion_sync_status','notion_sync_error','notion_synced_at','archived_at','updated_at'
    ].join(',');
    const rows = await supabaseFetch(
      env,
      `/rest/v1/erp_notes_shadow?organization_id=eq.${encodeURIComponent(organization.id)}&archived_at=is.null&select=${fields}&order=note_date.desc,last_reply_at.desc&limit=${limit + 1}&offset=${offset}`
    );
    const list = Array.isArray(rows) ? rows : [];
    const hasMore = list.length > limit;
    const policy = erpNoteHistoryPolicy(env);
    return respOK(cors, {
      ok: true,
      source: 'supabase_shadow',
      rows: list.slice(0, limit).map(row => {
        if (historyNoteGroup(policy, row.notion_page_id)) return {...row, history_read_only: true};
        if (policy.some(g => g.canonical === row.notion_page_id)) return {...row, history_protected: true};
        return row;
      }),
      has_more: hasMore,
      next_offset: hasMore ? offset + limit : null,
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpNotesShadowDelete(request, env, cors) {
  try {
    if (!(await erpClientAuthorized(request))) return unauthorizedErpClient(cors);
    const body = await request.json();
    const notionPageId = cleanText(body?.notion_page_id || body?.notionPageId || '');
    if (!notionPageId) return resp400(cors, 'Missing note notion_page_id');
    if (erpNoteHistoryPolicy(env).some(g => [g.canonical,g.mirror,g.secondary].includes(notesShadowBackfillKey(notionPageId)))) {
      return erpNoteHistoryConflict(cors);
    }
    const {organization} = await getSupabaseInventoryContext(env);
    await supabaseFetch(
      env,
      `/rest/v1/erp_notes_shadow?organization_id=eq.${encodeURIComponent(organization.id)}&notion_page_id=eq.${encodeURIComponent(notionPageId)}`,
      {method: 'DELETE', headers: {Prefer: 'return=minimal'}}
    );
    return respOK(cors, {ok: true, deleted: notionPageId});
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpNotesShadowSummary(request, env, cors) {
  try {
    if (!(await erpClientAuthorized(request))) return unauthorizedErpClient(cors);
    const {organization} = await getSupabaseInventoryContext(env);
    const rows = await supabaseAll(
      env,
      `/rest/v1/erp_notes_shadow?organization_id=eq.${encodeURIComponent(organization.id)}&select=notion_page_id,note_date,status,pending_roles,reply_count,customer_code,linked_order,linked_material`
    );
    const summary = rows.reduce((acc, row) => {
      acc.total += 1;
      if (!['完成', '取消', '拒絕'].includes(row.status)) acc.active += 1;
      if ((row.pending_roles || []).length) acc.pending += 1;
      if (Number(row.reply_count || 0) > 0) acc.with_replies += 1;
      if (row.customer_code) acc.with_customer += 1;
      if (row.linked_order) acc.with_order += 1;
      if (row.linked_material) acc.with_material += 1;
      if (row.note_date) acc.dated += 1;
      return acc;
    }, {total: 0, active: 0, pending: 0, with_replies: 0, with_customer: 0, with_order: 0, with_material: 0, dated: 0});
    return respOK(cors, {
      ok: true,
      source: 'supabase_shadow',
      summary,
      checked_at: taipeiISOString(),
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpNotesPrimaryWrite(request, env, cors) {
  try {
    if (!(await erpClientAuthorized(request))) return unauthorizedErpClient(cors);
    const body = await request.json();
    const operation = cleanText(body?.operation || 'upsert').toLowerCase();
    const item = body?.item && typeof body.item === 'object' ? body.item : {};
    const noteKey = cleanText(
      body?.note_key || body?.noteKey || item?.notion_page_id || item?.notionPageId || item?.id || ''
    );
    if (!noteKey) return resp400(cors, 'Missing note key');
    const policy = erpNoteHistoryPolicy(env);
    const normalizedKey = notesShadowBackfillKey(noteKey);
    const current = policy.find(g => g.canonical === normalizedKey);
    const payloadKeys = [item.notion_page_id, item.notionPageId, item.id].filter(Boolean).map(notesShadowBackfillKey);
    const mirror = notesShadowBackfillKey(item.actual_notion_page_id || item.actualNotionPageId);
    const declared = qualityNoteSourceKeys(item.body);
    if (historyNoteGroup(policy, noteKey) || payloadKeys.some(key => historyNoteGroup(policy, key) ||
        ((current || policy.some(g => g.canonical === key)) && key !== normalizedKey)) ||
        (current && (noteKey !== current.canonical || operation === 'archive' ||
          mirror !== current.mirror || declared.length !== 1 || declared[0] !== current.sourceKey)) ||
        policy.some(g => g !== current && (declared.includes(g.sourceKey) || mirror === g.mirror || mirror === g.secondary))) {
      return erpNoteHistoryConflict(cors);
    }
    const {organization} = await getSupabaseInventoryContext(env);
    const now = taipeiISOString();

    if (operation === 'archive') {
      const saved = await supabaseFetch(
        env,
        `/rest/v1/erp_notes_shadow?organization_id=eq.${encodeURIComponent(organization.id)}&notion_page_id=eq.${encodeURIComponent(noteKey)}&select=id,notion_page_id,archived_at`,
        {
          method: 'PATCH',
          headers: {Prefer: 'return=representation'},
          body: JSON.stringify({
            archived_at: now,
            notion_sync_status: 'pending',
            notion_sync_error: null,
            updated_at: now,
          }),
        }
      );
      return respOK(cors, {ok: true, operation, note_key: noteKey, row: Array.isArray(saved) ? saved[0] : saved});
    }

    const row = normalizeNotesShadowRow({...item, notionPageId: noteKey}, organization.id);
    row.notion_sync_status = cleanText(body?.notion_sync_status || item?.notionSyncStatus || 'pending') || 'pending';
    row.notion_sync_error = null;
    row.archived_at = null;
    row.payload_hash = await sha256Short(JSON.stringify(row.source_payload));
    if (current) return await erpProtectedNoteWrite(env, cors, current, row, body);
    const assignmentPath = `/rest/v1/erp_note_assignments?organization_id=eq.${encodeURIComponent(organization.id)}&note_key=eq.${encodeURIComponent(noteKey)}`;
    const savedRows = await supabaseFetch(
      env,
      '/rest/v1/erp_notes_shadow?on_conflict=organization_id,notion_page_id&select=*',
      {
        method: 'POST',
        headers: {Prefer: 'resolution=merge-duplicates,return=representation'},
        body: JSON.stringify(row),
      }
    );
    const saved = Array.isArray(savedRows) ? savedRows[0] : savedRows;
    if (!saved?.id) throw new Error('Supabase note write did not return a saved row');

    const event = body?.event && typeof body.event === 'object' ? body.event : null;
    if (event) {
      await supabaseFetch(env, '/rest/v1/erp_note_replies', {
        method: 'POST',
        headers: {Prefer: 'return=minimal'},
        body: JSON.stringify({
          organization_id: organization.id,
          note_key: noteKey,
          actor_role: cleanText(event.actor_role || event.actorRole || ''),
          action: cleanText(event.action || operation),
          comment: cleanText(event.comment || ''),
          created_at: event.created_at || event.createdAt || now,
        }),
      });
    }

    const targetRoles = Array.isArray(saved.target_roles) ? saved.target_roles : [];
    const ack = new Set(Array.isArray(saved.ack_roles) ? saved.ack_roles : []);
    const pending = new Set(Array.isArray(saved.pending_roles) ? saved.pending_roles : []);
    const assignments = targetRoles.map(role => {
      return {
        organization_id: organization.id, note_key: noteKey, role_name: role,
        status: pending.has(role) ? 'pending' : ack.has(role) ? 'read' : 'assigned',
        seen_at: ack.has(role) ? now : null,
        acknowledged_at: ack.has(role) ? now : null,
        updated_at: now,
      };
    });
    await supabaseFetch(env, assignmentPath, {method: 'DELETE', headers: {Prefer: 'return=minimal'}});
    if (assignments.length) {
      await supabaseFetch(env, '/rest/v1/erp_note_assignments', {
        method: 'POST',
        headers: {Prefer: 'return=minimal'},
        body: JSON.stringify(assignments),
      });
    }

    return respOK(cors, {
      ok: true,
      source: 'supabase_primary',
      operation,
      note_key: noteKey,
      row: saved,
      saved_at: now,
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpSupabaseUsage(request, env, cors) {
  try {
    if (!(await erpClientAuthorized(request))) return unauthorizedErpClient(cors);
    const rows = await supabaseFetch(env, '/rest/v1/rpc/erp_resource_usage', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    const usage = Array.isArray(rows) ? rows[0] : rows;
    if (!usage) throw new Error('Supabase usage RPC returned no data');
    const limits = {
      database_bytes: 500 * 1024 * 1024,
      storage_bytes: 1024 * 1024 * 1024,
    };
    const percentOf = (used, limit) => (
      Number.isFinite(Number(used)) && Number(limit) > 0
        ? Math.round((Number(used) / Number(limit)) * 1000) / 10
        : null
    );
    const databaseBytes = Number(usage.database_bytes || 0);
    const storageBytes = Number(usage.storage_bytes || 0);
    const storageObjects = Number(usage.storage_objects || 0);
    const resources = {
      database: {
        used_bytes: databaseBytes,
        limit_bytes: limits.database_bytes,
        percent: percentOf(databaseBytes, limits.database_bytes),
        source: 'supabase_rpc',
      },
      storage: {
        used_bytes: storageBytes,
        limit_bytes: limits.storage_bytes,
        object_count: storageObjects,
        percent: percentOf(storageBytes, limits.storage_bytes),
        source: 'supabase_rpc',
      },
    };
    return respOK(cors, {
      ok: true,
      plan: 'free',
      usage: {
        database_bytes: databaseBytes,
        storage_bytes: storageBytes,
        storage_objects: storageObjects,
      },
      limits,
      resources,
      measured_at: usage.measured_at || taipeiISOString(),
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpPublicHealth(request, env, cors) {
  const checkedAt = taipeiISOString();
  const modules = [];
  const addModule = (name, scope, status, detail, extra = {}) => {
    modules.push({name, scope, status, detail: cleanText(detail), ...extra});
  };
  const runPublic = async (name, detail, work) => {
    try {
      const result = await work();
      addModule(name, 'public', 'ok', detail, result && typeof result === 'object' ? result : {});
    } catch (error) {
      addModule(name, 'public', 'error', error?.message || String(error));
    }
  };

  await runPublic('inventory_versions', 'Inventory and BOM version probe uses Supabase through Worker.', async () => {
    const versions = await buildInventoryVersions(env);
    return {
      source: versions.source,
      counts: versions.counts,
      latest_updated_at: versions.latest_updated_at,
    };
  });

  await runPublic('corder_sequence', 'C-order SHPTW state is read-only; reserve/set are excluded.', async () => {
    const context = await getSupabaseInventoryContext(env);
    const data = await supabaseFetch(env, '/rest/v1/rpc/get_corder_number_state', {
      method: 'POST',
      body: JSON.stringify({p_organization_id: context.organization.id}),
    });
    const state = Array.isArray(data) ? data[0] : data;
    if (!state) throw new Error('C-order sequence state missing');
    return {
      prefix: cleanText(state.prefix),
      next_number: Number(state.next_number || 0),
      updated_at: cleanText(state.updated_at),
    };
  });

  const failed = modules.filter((item) => item.status === 'error').length;
  return respOK(cors, {
    ok: failed === 0,
    version: 'erp-health-v2',
    checked_at: checkedAt,
    public_checks: modules,
    authorized_checks: [
      {route: '/api/notes/shadow/summary', reason: 'Notes counts and fallback state require ERP bearer token.'},
      {route: '/api/health/supabase-usage', reason: 'Supabase usage details require ERP bearer token.'},
      {route: '/api/reliability/summary', reason: 'Mirror jobs and missing mirror counts require ERP bearer token.'},
    ],
    manual_checks: [
      {item: 'Failed mirror jobs >= 5 attempts', reason: 'Needs staff review before marking complete or retrying indefinitely.'},
      {item: 'Sequence-mutating C-order checks', reason: 'Use reserve/set only for real orders or intentional admin correction.'},
    ],
  });
}

const ERP_AUTH_REQUEST_CACHE = new WeakMap();
async function erpClientAuthorized(request) {
  if (ERP_AUTH_REQUEST_CACHE.has(request)) return ERP_AUTH_REQUEST_CACHE.get(request);
  const check = (async () => {
    const match = String(request.headers.get('Authorization') || '').match(/^Bearer\s+(\S+)$/i);
    if (!match) return false;
    try {
      // Match the existing ERP login boundary: a valid Notion integration alone
      // is not enough. It must be able to read our fixed materials database.
      const response = await fetch(`https://api.notion.com/v1/databases/${BOARD_DB.materials}`, {
        headers: {
          Authorization: `Bearer ${match[1]}`,
          'Notion-Version': '2022-06-28',
        },
      });
      if (!response.ok) return false;
      const database = await response.json();
      return database?.object === 'database' &&
        cleanText(database.id).replace(/-/g, '').toLowerCase() ===
        BOARD_DB.materials.replace(/-/g, '').toLowerCase();
    } catch {
      return false;
    }
  })();
  ERP_AUTH_REQUEST_CACHE.set(request, check);
  return check;
}

// Operational scope for the shared-token AI role. Individual credentials are required
// before a role header can be treated as a security identity.
async function aiNotionRead(token, endpoint, notionVersion = '2022-06-28') {
  const response = await fetch(`https://api.notion.com/v1/${endpoint}`, {
    headers: {'Authorization': `Bearer ${token}`, 'Notion-Version': notionVersion},
  });
  return response.ok ? await response.json() : null;
}

async function aiNoteDatabaseAllowed(token, dbId) {
  const db = await aiNotionRead(token, `databases/${dbId}`);
  const title = (db?.title || []).map(item => item.plain_text || item.text?.content || '').join('').trim();
  return title === 'ERP 記事行事曆' &&
    canonicalNotionId(db?.parent?.page_id) === canonicalNotionId('b60823b3-452c-467b-a2f9-dc54f3799464');
}

async function aiNotePageKind(token, pageId, depth = 0) {
  if (depth > 3) return '';
  const page = await aiNotionRead(token, `pages/${pageId}`);
  if (!page || page.archived || page.in_trash) return '';
  const parent = page.parent || {};
  if (parent.data_source_id) {
    if (canonicalNotionId(parent.data_source_id) === canonicalNotionId('19fff6f4-24bb-81b5-85d4-000bdabccfbb')) return 'customer';
    const source = await aiNotionRead(token, `data_sources/${parent.data_source_id}`, '2026-03-11');
    if (source?.parent?.database_id && await aiNoteDatabaseAllowed(token, source.parent.database_id)) return 'note';
    return '';
  }
  if (parent.database_id) {
    if (canonicalNotionId(parent.database_id) === canonicalNotionId('19fff6f4-24bb-80fe-b265-c62fa39c814c')) return 'customer';
    return (await aiNoteDatabaseAllowed(token, parent.database_id)) ? 'note' : '';
  }
  if (!parent.page_id) return '';
  const ancestor = await aiNotePageKind(token, parent.page_id, depth + 1);
  const title = Object.values(page.properties || {}).flatMap(value => value?.title || []).map(item => item.plain_text || item.text?.content || '').join('').trim();
  if (ancestor === 'customer' && title === '記事') return 'notes-root';
  if (ancestor === 'notes-root' && /^\d{4}-\d{2}-\d{2}$/.test(title)) return 'date';
  if (ancestor === 'date') return 'event';
  return '';
}

function aiNewPageTitle(body) {
  const value = body?.properties?.title;
  const items = Array.isArray(value) ? value : value?.title || [];
  return items.map(item => item.plain_text || item.text?.content || '').join('').trim();
}

async function aiNoteProxyMutationAllowed(method, endpoint, body, scope, token) {
  if (scope !== 'notes' || !body || typeof body !== 'object') return false;
  const path = String(endpoint || '').replace(/\?.*$/, '');
  if (method === 'POST' && path === 'pages') {
    if (body.parent?.database_id) return !!body.properties && await aiNoteDatabaseAllowed(token, body.parent.database_id);
    if (!body.parent?.page_id) return false;
    const kind = await aiNotePageKind(token, body.parent.page_id);
    const title = aiNewPageTitle(body);
    return (kind === 'customer' && title === '記事') ||
      (kind === 'notes-root' && /^\d{4}-\d{2}-\d{2}$/.test(title)) ||
      (kind === 'date' && !!title);
  }
  if (method === 'PATCH' && /^pages\/[0-9a-f-]{32,36}$/i.test(path)) {
    return (!!body.properties || body.archived === true) &&
      (await aiNotePageKind(token, path.slice(6))) === 'note';
  }
  if (method === 'PATCH' && /^blocks\/[0-9a-f-]{32,36}\/children$/i.test(path)) {
    if (!Array.isArray(body.children) || !body.children.length) return false;
    const kind = await aiNotePageKind(token, path.split('/')[1]);
    if (kind === 'note' || kind === 'event') return true;
    if (body.children.length !== 1 || body.children[0]?.type !== 'child_page') return false;
    const title = body.children[0].child_page?.title || '';
    return (kind === 'customer' && title === '記事') ||
      (kind === 'notes-root' && /^\d{4}-\d{2}-\d{2}$/.test(title)) ||
      (kind === 'date' && !!title);
  }
  return false;
}

const ERP_ROUTE_ROLES = {
  '/api/instructions': ['vic','manager'],
  '/api/instruction-tasks': ['warehouse','purchase','production','qc'],
  '/api/inventory/sync': ['vic', 'manager', 'sales', 'warehouse', 'purchase'],
  '/api/inventory/adjust': ['vic', 'manager', 'sales', 'warehouse', 'purchase'],
  '/api/inventory/adjust-batch': ['vic', 'manager', 'sales', 'warehouse', 'purchase'],
  '/api/inventory/material/archive': ['vic', 'manager', 'warehouse'],
  '/api/inventory/bom/migrate': ['vic', 'manager', 'warehouse', 'purchase'],
  '/api/inventory/bom/upsert': ['vic', 'manager', 'warehouse', 'purchase'],
  '/api/picking/migrate': ['vic', 'manager'],
  '/api/picking/create': ['vic', 'manager', 'warehouse', 'purchase'],
  '/api/picking/status': ['vic', 'manager', 'warehouse', 'purchase'],
  '/api/picking/return-request': ['vic', 'manager', 'sales', 'warehouse', 'purchase'],
  '/api/picking/link-notion': ['vic', 'manager', 'warehouse', 'purchase'],
  '/api/inbound/migrate': ['vic', 'manager'],
  '/api/inbound/create': ['vic', 'manager', 'warehouse', 'purchase'],
  '/api/inbound/action': ['vic', 'manager', 'warehouse', 'purchase', 'qc'],
  '/api/inbound/cancel': ['vic', 'manager', 'warehouse', 'purchase'],
  '/api/inbound/link-notion': ['vic', 'manager', 'warehouse', 'purchase', 'qc'],
  '/api/supply/write': ['vic', 'manager', 'purchase', 'warehouse'],
  '/api/stock-log/sync': ['vic', 'manager', 'sales', 'warehouse', 'purchase', 'qc'],
  '/api/stock-log/mark-notion': ['vic', 'manager', 'sales', 'warehouse', 'purchase', 'qc'],
  '/api/stock-log/reconcile': ['vic', 'manager', 'warehouse'],
  '/api/notes/shadow/sync': ['vic', 'manager', 'sales', 'warehouse', 'purchase', 'qc', 'ai'],
  '/api/notes/shadow/delete': ['vic', 'manager', 'sales', 'warehouse', 'purchase', 'qc', 'ai'],
  '/api/notes/write': ['vic', 'manager', 'sales', 'warehouse', 'purchase', 'qc', 'ai'],
  '/api/orders/create': ['vic', 'manager', 'sales', 'purchase'],
  '/api/orders/update': ['system'],
  '/api/orders/ship-batch': ['vic','manager','sales','warehouse','purchase'],
  '/api/assembly/complete': ['vic', 'manager', 'qc'],
  '/api/shopee/transfer': ['vic', 'manager', 'warehouse', 'purchase', 'sales'],
  '/api/reliability/mirror/enqueue': ['vic', 'manager', 'sales', 'warehouse', 'purchase', 'qc', 'ai'],
  '/api/reliability/mirror/complete': ['vic', 'manager', 'sales', 'warehouse', 'purchase', 'qc', 'ai'],
  '/api/reliability/mirror/fail': ['vic', 'manager', 'sales', 'warehouse', 'purchase', 'qc', 'ai'],
  '/api/corder/number-reserve': ['vic', 'manager', 'sales'],
  '/api/corder/identity-check': ['vic', 'manager', 'sales'],
  '/api/corder/number-set': ['vic', 'manager', 'sales'],
  '/api/corder/resume': ['vic', 'manager', 'sales'],
  '/api/corder/reversal': ['vic', 'manager', 'sales', 'warehouse', 'purchase'],
  '/api/orders/stock-action': ['vic','manager','sales','warehouse','purchase'],
};

function erpBearerToken(request) {
  return String(request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
}

async function enforceErpRouteRole(request, env, cors, pathname, method) {
  if (String(method || '').toUpperCase() !== 'POST') return null;
  const allowed = ERP_ROUTE_ROLES[pathname];
  if (!allowed) return null;
  const token = erpBearerToken(request);
  let role = cleanText(request.headers.get('X-ERP-Role') || '').toLowerCase();
  const trustedAutomation = !!token && token === cleanText(env.NOTION_TOKEN || env.ERP_NOTION_TOKEN || '');
  if (!role && trustedAutomation) role = 'system';
  if (!token || !(await erpClientAuthorized(request))) return unauthorizedErpClient(cors);
  if (role === 'system' && trustedAutomation) return null;
  if (role === 'ai' && pathname.startsWith('/api/reliability/mirror/')) {
    const payload = await request.clone().json().catch(() => ({}));
    const job = payload.job || payload;
    const key = cleanText(job.dedupe_key);
    if (!key.startsWith('notes_notion:') ||
        (pathname.endsWith('/enqueue') && cleanText(job.module) !== 'notes_notion')) {
      return new Response(JSON.stringify({error: 'AI role may manage Notes mirror jobs only'}), {status: 403, headers: jh(cors)});
    }
  }
  if (!role || !allowed.includes(role)) {
    return new Response(JSON.stringify({
      error: 'ERP role is not allowed for this operation',
      role: role || 'missing',
      route: pathname,
    }), {status: 403, headers: jh(cors)});
  }
  return null;
}

function unauthorizedErpClient(cors) {
  return new Response(JSON.stringify({error: 'Unauthorized ERP client request'}), {
    status: 401,
    headers: jh(cors),
  });
}

function normalizeMirrorJob(row) {
  return {
    id: cleanText(row?.id),
    dedupe_key: cleanText(row?.dedupe_key),
    module: cleanText(row?.module),
    action: cleanText(row?.action),
    entity_id: cleanText(row?.entity_id),
    payload: row?.payload && typeof row.payload === 'object' ? row.payload : {},
    status: cleanText(row?.status || 'pending'),
    attempt_count: Number(row?.attempt_count) || 0,
    last_error: cleanText(row?.last_error),
    next_retry_at: cleanText(row?.next_retry_at),
    created_at: cleanText(row?.created_at),
    updated_at: cleanText(row?.updated_at),
  };
}

function historicalNotesMirrorJob(env, dedupeKey, job = {}) {
  if (!String(dedupeKey || '').startsWith('notes_notion:') && job.module !== 'notes_notion') return false;
  const policy = erpNoteHistoryPolicy(env);
  const ids = [String(dedupeKey || '').split(':')[1], job.entity_id, job.payload?.task?.noteKey, job.payload?.task?.note?.id];
  return ids.some(id => historyNoteGroup(policy, id) || policy.some(g => g.canonical === notesShadowBackfillKey(id)));
}

async function erpMirrorJobEnqueue(request, env, cors) {
  try {
    if (!(await erpClientAuthorized(request))) return unauthorizedErpClient(cors);
    const body = await request.json();
    const job = body?.job || body || {};
    const dedupeKey = cleanText(job.dedupe_key);
    const module = cleanText(job.module);
    const action = cleanText(job.action);
    if (!dedupeKey || !module || !action) return resp400(cors, 'Missing mirror job identity');
    if (dedupeKey.length > 240) return resp400(cors, 'Mirror job dedupe_key is too long');
    if (historicalNotesMirrorJob(env, dedupeKey, job)) return erpNoteHistoryConflict(cors);
    const context = await getSupabaseInventoryContext(env);
    const now = taipeiISOString();
    const data = await supabaseFetch(
      env,
      '/rest/v1/erp_mirror_jobs?on_conflict=organization_id,dedupe_key&select=id,dedupe_key,module,action,entity_id,payload,status,attempt_count,last_error,next_retry_at,created_at,updated_at',
      {
        method: 'POST',
        headers: {Prefer: 'resolution=merge-duplicates,return=representation'},
        body: JSON.stringify({
          organization_id: context.organization.id,
          dedupe_key: dedupeKey,
          module,
          action,
          entity_id: cleanText(job.entity_id) || null,
          payload: job.payload && typeof job.payload === 'object' ? job.payload : {},
          status: 'pending',
          attempt_count: 0,
          last_error: null,
          next_retry_at: now,
          completed_at: null,
          updated_at: now,
        }),
      }
    );
    const saved = Array.isArray(data) ? data[0] : data;
    if (!saved?.id) throw new Error('Supabase mirror job enqueue did not return a saved row');
    return respOK(cors, {ok: true, job: normalizeMirrorJob(saved)});
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpMirrorJobList(request, env, cors) {
  try {
    if (!(await erpClientAuthorized(request))) return unauthorizedErpClient(cors);
    const context = await getSupabaseInventoryContext(env);
    const url = new URL(request.url);
    const limit = Math.max(1, Math.min(300, Number(url.searchParams.get('limit') || 200) || 200));
    const rows = await supabaseFetch(
      env,
      `/rest/v1/erp_mirror_jobs?organization_id=eq.${encodeURIComponent(context.organization.id)}&status=in.(pending,retrying,failed)&select=id,dedupe_key,module,action,entity_id,payload,status,attempt_count,last_error,next_retry_at,created_at,updated_at&order=created_at.asc&limit=${limit}`
    );
    const jobs = (Array.isArray(rows) ? rows : []).filter(row => !historicalNotesMirrorJob(env, row.dedupe_key, row));
    return respOK(cors, {ok: true, jobs: jobs.map(normalizeMirrorJob)});
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpMirrorJobComplete(request, env, cors) {
  try {
    if (!(await erpClientAuthorized(request))) return unauthorizedErpClient(cors);
    const body = await request.json();
    const dedupeKey = cleanText(body?.dedupe_key);
    if (!dedupeKey) return resp400(cors, 'Missing mirror job dedupe_key');
    if (historicalNotesMirrorJob(env, dedupeKey)) return erpNoteHistoryConflict(cors);
    const context = await getSupabaseInventoryContext(env);
    const now = taipeiISOString();
    const data = await supabaseFetch(
      env,
      `/rest/v1/erp_mirror_jobs?organization_id=eq.${encodeURIComponent(context.organization.id)}&dedupe_key=eq.${encodeURIComponent(dedupeKey)}&select=id,dedupe_key,status,completed_at`,
      {
        method: 'PATCH',
        headers: {Prefer: 'return=representation'},
        body: JSON.stringify({
          status: 'completed',
          last_error: null,
          next_retry_at: null,
          completed_at: now,
          updated_at: now,
        }),
      }
    );
    const saved = Array.isArray(data) ? data[0] : data;
    if (!saved?.id) throw new Error('Mirror job not found');
    return respOK(cors, {ok: true, job: saved});
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpMirrorJobFail(request, env, cors) {
  try {
    if (!(await erpClientAuthorized(request))) return unauthorizedErpClient(cors);
    const body = await request.json();
    const dedupeKey = cleanText(body?.dedupe_key);
    if (!dedupeKey) return resp400(cors, 'Missing mirror job dedupe_key');
    if (historicalNotesMirrorJob(env, dedupeKey)) return erpNoteHistoryConflict(cors);
    const context = await getSupabaseInventoryContext(env);
    const current = await supabaseSingle(
      env,
      `/rest/v1/erp_mirror_jobs?organization_id=eq.${encodeURIComponent(context.organization.id)}&dedupe_key=eq.${encodeURIComponent(dedupeKey)}&select=id,attempt_count&limit=1`,
      true
    );
    if (!current?.id) throw new Error('Mirror job not found');
    const attempts = (Number(current.attempt_count) || 0) + 1;
    const retryMinutes = Math.min(360, Math.max(1, 2 ** Math.min(attempts - 1, 8)));
    const nextRetry = new Date(Date.now() + retryMinutes * 60000).toISOString();
    const status = attempts >= 5 ? 'failed' : 'retrying';
    const data = await supabaseFetch(
      env,
      `/rest/v1/erp_mirror_jobs?id=eq.${encodeURIComponent(current.id)}&select=id,dedupe_key,status,attempt_count,last_error,next_retry_at`,
      {
        method: 'PATCH',
        headers: {Prefer: 'return=representation'},
        body: JSON.stringify({
          status,
          attempt_count: attempts,
          last_error: cleanText(body?.error || 'Mirror sync failed').slice(0, 2000),
          next_retry_at: nextRetry,
          updated_at: taipeiISOString(),
        }),
      }
    );
    const saved = Array.isArray(data) ? data[0] : data;
    return respOK(cors, {ok: true, job: saved});
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpReliabilitySummary(request, env, cors) {
  try {
    if (!(await erpClientAuthorized(request))) return unauthorizedErpClient(cors);
    const context = await getSupabaseInventoryContext(env);
    const organizationId = context.organization.id;
    const [jobs, stockLogs, pickMasters, pickItems, inboundReceipts] = await Promise.all([
      supabaseAll(
        env,
        `/rest/v1/erp_mirror_jobs?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,module,status,attempt_count,last_error,next_retry_at,created_at,updated_at`
      ),
      supabaseAll(env, '/rest/v1/erp_stock_logs?select=id,notion_page_id'),
      supabaseAll(env, `/rest/v1/pick_lists?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,notion_page_id`),
      supabaseAll(env, `/rest/v1/pick_items?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,notion_page_id`),
      supabaseAll(env, `/rest/v1/inbound_receipts?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,notion_page_id`),
    ]);
    const activeJobs = jobs.filter((row) => row.status !== 'completed');
    const byStatus = {};
    const byModule = {};
    for (const row of activeJobs) {
      const status = cleanText(row.status || 'pending') || 'pending';
      const module = cleanText(row.module || 'unknown') || 'unknown';
      byStatus[status] = Number(byStatus[status] || 0) + 1;
      byModule[module] = Number(byModule[module] || 0) + 1;
    }
    const oldest = activeJobs
      .map((row) => cleanText(row.created_at))
      .filter(Boolean)
      .sort()[0] || '';
    return respOK(cors, {
      ok: true,
      source: 'supabase',
      mirror_jobs: {
        active: activeJobs.length,
        pending: Number(byStatus.pending || 0) + Number(byStatus.retrying || 0),
        failed: Number(byStatus.failed || 0),
        by_status: byStatus,
        by_module: byModule,
        oldest_created_at: oldest,
      },
      missing_notion_mirrors: {
        stock_logs: stockLogs.filter((row) => !cleanText(row.notion_page_id)).length,
        pick_masters: pickMasters.filter((row) => !cleanText(row.notion_page_id)).length,
        pick_items: pickItems.filter((row) => !cleanText(row.notion_page_id)).length,
        inbound_receipts: inboundReceipts.filter((row) => !cleanText(row.notion_page_id)).length,
      },
      checked_at: taipeiISOString(),
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

function normalizeInboundStockStatus(value) {
  const status = cleanText(value || '待入庫');
  if (status === '已取消') return '已取消';
  if (status === '已入庫') return '已入庫';
  if (status === '退回' || status === '退回倉管' || status === '退回供應商') return '退回';
  if (status === '未入庫') return '未入庫';
  return '待入庫';
}

function normalizeInboundQcStatus(value) {
  const status = cleanText(value || '待品檢');
  const allowed = new Set(['待品檢', '品檢通過', '品檢不合格', '退回倉管', '退回供應商', '已取消']);
  return allowed.has(status) ? status : '待品檢';
}

function inboundReturnTarget(value, stockStatus = '') {
  const target = cleanText(value || '');
  if (target === '供應商' || cleanText(stockStatus).includes('供應商')) return '供應商';
  if (target === '倉管' || cleanText(stockStatus).includes('倉管')) return '倉管';
  return null;
}

function normalizeInboundRows(receipts, items, materials) {
  const materialById = new Map((Array.isArray(materials) ? materials : []).map((row) => [cleanText(row.id), row]));
  const grouped = new Map();
  for (const item of (Array.isArray(items) ? items : [])) {
    const key = cleanText(item.inbound_receipt_id);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(item);
  }
  return (Array.isArray(receipts) ? receipts : []).map((receipt) => {
    const receiptItems = grouped.get(cleanText(receipt.id)) || [];
    const item = receiptItems[0] || {};
    const material = materialById.get(cleanText(item.material_id)) || {};
    return {
      id: cleanText(receipt.id),
      inbound_number: cleanText(receipt.inbound_number),
      supplier_display: cleanText(receipt.supplier_display),
      received_date: cleanText(receipt.received_date),
      qc_status: cleanText(receipt.qc_status),
      stock_status: cleanText(receipt.stock_status),
      return_target: cleanText(receipt.return_target),
      return_reason_type: cleanText(receipt.return_reason_type),
      return_reason: cleanText(receipt.return_reason),
      notes: cleanText(receipt.notes),
      notion_page_id: cleanText(receipt.notion_page_id),
      resubmitted_at: cleanText(receipt.resubmitted_at),
      created_at: cleanText(receipt.created_at),
      updated_at: cleanText(receipt.updated_at),
      item: {
        id: cleanText(item.id),
        material_id: cleanText(item.material_id),
        material_notion_page_id: cleanText(material.notion_page_id),
        sku: cleanSku(material.sku),
        name: cleanText(material.name || material.sku),
        type: cleanText(material.material_type),
        quantity: Number(item.quantity || 0),
        accepted_quantity: item.accepted_quantity == null ? null : Number(item.accepted_quantity),
        rejected_quantity: item.rejected_quantity == null ? null : Number(item.rejected_quantity),
        inventory_transaction_id: cleanText(item.inventory_transaction_id),
        notion_page_id: cleanText(item.notion_page_id),
        notes: cleanText(item.notes),
      },
    };
  });
}

async function erpInboundList(request, env, cors) {
  try {
    const context = await getSupabaseInventoryContext(env);
    const organizationId = context.organization.id;
    const url = new URL(request.url);
    const requestedLimit = Number(url.searchParams.get('limit') || 5000);
    const limit = Math.max(1, Math.min(10000, Number.isFinite(requestedLimit) ? Math.trunc(requestedLimit) : 5000));
    const receiptPath = `/rest/v1/inbound_receipts?organization_id=eq.${encodeURIComponent(organizationId)}&archived_at=is.null&select=id,inbound_number,supplier_display,received_date,qc_status,stock_status,return_target,return_reason_type,return_reason,resubmitted_at,notes,notion_page_id,created_at,updated_at&order=received_date.desc,created_at.desc,id.desc`;
    const receipts = await supabaseAll(env, receiptPath, 1000, limit);
    const receiptIds = receipts.map((row) => cleanText(row.id)).filter(Boolean);
    const relatedRows = async (path, column, ids) => {
      if (!ids.length) return [];
      // Scope small reads to their IDs. Large lists keep one paginated scan per table.
      if (ids.length <= 100) return supabaseAll(env, `${path}&${column}=in.(${ids.map(encodeURIComponent).join(',')})`);
      const wanted = new Set(ids);
      return (await supabaseAll(env, path)).filter(row => wanted.has(cleanText(row[column])));
    };
    const items = await relatedRows(
      `/rest/v1/inbound_items?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,inbound_receipt_id,material_id,quantity,accepted_quantity,rejected_quantity,inventory_transaction_id,notes,notion_page_id,created_at,updated_at&order=created_at.asc,id.asc`,
      'inbound_receipt_id', receiptIds,
    );
    const materialIds = [...new Set(items.map((row) => cleanText(row.material_id)).filter(Boolean))];
    const materials = await relatedRows(
      `/rest/v1/materials?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,sku,name,material_type,notion_page_id&order=id.asc`,
      'id', materialIds,
    );
    return respOK(cors, {
      ok: true,
      source: 'supabase',
      rows: normalizeInboundRows(receipts, items, materials),
      checked_at: taipeiISOString(),
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

// Supply-chain work is a tracking ledger. None of these routes mutates inventory.
// The existing inbound/QC route remains the only path from finished work to stock.
const ERP_SUPPLY_TYPES = new Set(['電鍍', '噴砂', '攻牙', '清洗', '塑膠射出', '金屬射出', '沖壓', '電子廠', '外包組裝', '採購原料', 'CNC 加工', '陽極處理', '回廠品檢']);
const ERP_SUPPLY_NOTION_TYPES_DB = '2d8b97a9-6a34-4eb0-b14c-107a140a0c87';
const ERP_SUPPLY_NOTION_SUPPLIERS_DB = 'ea2b3fe6-7a2c-49da-88d9-4835d405eeda';
const ERP_SUPPLY_JOB_SELECT = 'id,organization_id,work_number,title,material_sku,quantity,unit,due_date,due_at,related_order,notes,status,current_step,steps,events,version,inbound_number,inbound_receipt_id,archived_at,archived_reason,created_role,created_at,updated_at';
const ERP_SUPPLY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function supplyText(value, max = 160) { return cleanText(value).slice(0, max); }
function supplyDueAt(value,label='單關') {
  if (value===null||value===undefined||value==='') return null;
  const raw=String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(raw)) throw new Error(`${label}預計完成時間無效`);
  const date=new Date(raw);
  if (Number.isNaN(date.getTime())) throw new Error(`${label}預計完成時間無效`);
  return date.toISOString();
}
function supplyConflict(cors, message, row = null) {
  return new Response(JSON.stringify({ok:false,error:message,...(row ? {row} : {})}), {status:409,headers:jh(cors)});
}
function supplyStep(input, requireSupplier = false, allowedTypes = ERP_SUPPLY_TYPES) {
  const type = supplyText(input?.type, 40);
  const supplier = supplyText(input?.supplier, 120);
  if (!allowedTypes.has(type)) throw new Error('請選擇已建立的加工工項');
  if (requireSupplier && !supplier) throw new Error('請指定接手供應商');
  if(input?.days!=null&&(!Number.isSafeInteger(input.days)||input.days<0||input.days>3650))throw Error('工序天數須為 0 到 3650 的整數');
  return {type,supplier,...(input?.days!=null?{days:input.days}:{}),...(Object.prototype.hasOwnProperty.call(input||{},'due_at')?{due_at:supplyDueAt(input.due_at)}:{})};
}
function supplyCanonical(value) {
  if(Array.isArray(value))return value.map(supplyCanonical);
  if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,supplyCanonical(value[key])]));
  return value;
}
async function supplyRequestHash(body) {
  const {operation_id,expected_version,...intent}=body;
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(supplyCanonical(intent))));
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}
function supplyEvent(operationId, action, role, detail = {},requestHash='') {
  return {event_id:operationId,action,recorded_at:new Date().toISOString(),role,detail,...(requestHash?{request_hash:requestHash}:{})};
}
function supplyReplay(cors,row,event,action,requestHash,body) {
  if(!event||event.action!==action||event.request_hash&&event.request_hash!==requestHash)
    return supplyConflict(cors,'操作編號與原操作不一致，請重新核對；未執行新操作');
  if(!event.request_hash){
    const detail=event.detail||{};
    const legacyLink=['link_shortage_order','unlink_shortage_order'].includes(action)&&
      canonicalNotionId(detail.order_id)===canonicalNotionId(body.order_id)&&
      (action!=='unlink_shortage_order'||cleanText(detail.reason)===cleanText(body.reason));
    if(!legacyLink)return supplyConflict(cors,'舊操作無法完整核對內容，請查看工作單紀錄後再處理');
  }
  return respOK(cors,{ok:true,existing:true,row:supplyWithPlan(row)});
}
function supplyLinkedOrders(job) {
  const found=new Map();
  if (ERP_SUPPLY_ID.test(cleanText(job.related_order))) found.set(canonicalNotionId(job.related_order),{order_id:job.related_order});
  for (const event of Array.isArray(job.events)?job.events:[]) {
    const detail=event?.detail||{};
    if(!['link_shortage_order','unlink_shortage_order'].includes(event?.action)||!ERP_SUPPLY_ID.test(cleanText(detail.order_id))) continue;
    if(event.action==='unlink_shortage_order'){found.delete(canonicalNotionId(detail.order_id));continue;}
    if(detail.material_sku&&cleanSku(detail.material_sku)!==cleanSku(job.material_sku)) continue;
    found.set(canonicalNotionId(detail.order_id),{order_id:detail.order_id,needed:detail.needed,missing:detail.missing,recorded_at:event.recorded_at});
  }
  return [...found.values()];
}
async function supplyGetJob(env, organizationId, id) {
  return supabaseSingle(env, `/rest/v1/erp_supply_jobs?organization_id=eq.${encodeURIComponent(organizationId)}&id=eq.${encodeURIComponent(id)}&select=${ERP_SUPPLY_JOB_SELECT}&limit=1`, true);
}
function supplyReceiptAssessment(job,receipt,items,material,tx) {
  if (!receipt) return {state:'unknown',label:'入料憑證待核對'};
  if (!cleanText(job.inbound_number)||cleanText(job.inbound_number)!==cleanText(receipt.inbound_number)||!cleanSku(job.material_sku)) return {state:'unknown',label:'入料憑證待核對'};
  if (receipt.qc_status==='已取消'||receipt.stock_status==='已取消') return {state:'cancelled',label:'入料已取消'};
  if (receipt.qc_status==='品檢不合格'||receipt.stock_status==='退回') return {state:'rejected',label:'品檢不合格／退回'};
  if (receipt.qc_status!=='品檢通過'||receipt.stock_status!=='已入庫') return {state:'pending',label:'待品檢或入庫'};
  const item=items.length===1?items[0]:null;
  const qty=Number(item?.accepted_quantity),delta=Number(tx?.quantity_delta);
  if (!item||!material||!tx||!cleanText(item.inventory_transaction_id)||item.inventory_transaction_id!==tx.id||
      cleanSku(material.sku)!==cleanSku(job.material_sku)||item.material_id!==material.id||tx.material_id!==material.id||
      tx.source_type!=='inbound_qc_pass'||canonicalNotionId(tx.source_id)!==canonicalNotionId(receipt.id)||
      tx.idempotency_key!=='inbound_qc_pass:'+receipt.id||!(qty>0)||!Number.isFinite(delta)||Math.abs(qty-delta)>1e-8)
    return {state:'unknown',label:'入庫證據待核對'};
  return {state:'stocked',label:'正式入庫已確認',quantity:qty,inbound_number:receipt.inbound_number,transaction_id:tx.id};
}
async function erpSupplyReceiptStatus(request,env,cors) {
  try {
    if (!(await erpClientAuthorized(request))) return unauthorizedErpClient(cors);
    const role=cleanText(request.headers.get('X-ERP-Role')).toLowerCase();
    if (!['vic','manager','purchase'].includes(role)) return new Response(JSON.stringify({error:'無權查看此進度'}),{status:403,headers:jh(cors)});
    const id=new URL(request.url).searchParams.get('job_id')||'';
    if (!ERP_SUPPLY_ID.test(id)) return resp400(cors,'工作單 ID 無效');
    const {organization}=await getSupabaseInventoryContext(env),org=encodeURIComponent(organization.id);
    const job=await supplyGetJob(env,organization.id,id);
    if (!job||!job.inbound_receipt_id) return respOK(cors,{ok:true,state:'unknown',label:'尚無正式入料憑證'});
    const receipt=await supabaseSingle(env,`/rest/v1/inbound_receipts?organization_id=eq.${org}&id=eq.${encodeURIComponent(job.inbound_receipt_id)}&select=id,inbound_number,qc_status,stock_status&limit=1`,true);
    if (!receipt) return respOK(cors,{ok:true,state:'unknown',label:'入料憑證待核對'});
    const items=await supabaseFetch(env,`/rest/v1/inbound_items?organization_id=eq.${org}&inbound_receipt_id=eq.${encodeURIComponent(receipt.id)}&select=id,material_id,accepted_quantity,inventory_transaction_id&limit=2`);
    if (!Array.isArray(items)) throw Error('入料明細讀取失敗');
    const item=items.length===1?items[0]:null;
    const material=item?.material_id?await supabaseSingle(env,`/rest/v1/materials?organization_id=eq.${org}&id=eq.${encodeURIComponent(item.material_id)}&select=id,sku&limit=1`,true):null;
    const tx=item?.inventory_transaction_id?await supabaseSingle(env,`/rest/v1/inventory_transactions?organization_id=eq.${org}&id=eq.${encodeURIComponent(item.inventory_transaction_id)}&select=id,material_id,source_type,source_id,idempotency_key,quantity_delta&limit=1`,true):null;
    return respOK(cors,{ok:true,...supplyReceiptAssessment(job,receipt,items,material,tx)});
  } catch {return resp500(cors,'正式入料狀態暫時無法核對');}
}
async function supplyAllowedTypes(env, organizationId, preservedTypes=[]) {
  const rows=await supabaseFetch(env,`/rest/v1/erp_supply_work_types?organization_id=eq.${encodeURIComponent(organizationId)}&select=name&limit=1000`);
  const notion=await supplyNotionCatalog(env);
  const disabled=new Set(notion.disabled_work_types.map(name=>name.toLocaleLowerCase()));
  return new Set([...ERP_SUPPLY_TYPES,...(Array.isArray(rows)?rows.map(row=>row.name):[])].filter(name=>!disabled.has(name.toLocaleLowerCase())).concat(notion.work_types.map(row=>row.name),preservedTypes));
}
function supplyNotionTitle(page){return (page?.properties?.['名稱']?.title||[]).map(part=>part.plain_text||part.text?.content||'').join('').trim();}
async function supplyNotionCatalog(env){
  const token=env.NOTION_TOKEN||env.ERP_NOTION_TOKEN;
  const links={suppliers:`https://app.notion.com/p/${ERP_SUPPLY_NOTION_SUPPLIERS_DB.replace(/-/g,'')}`,work_types:`https://app.notion.com/p/${ERP_SUPPLY_NOTION_TYPES_DB.replace(/-/g,'')}`};
  if(!token)return {suppliers:[],work_types:[],disabled_work_types:[],disabled_suppliers:[],links,error:'Worker 尚未設定 Notion 讀取憑證'};
  try{
    const [typePages,supplierPages]=await Promise.all([notionQueryAll(token,ERP_SUPPLY_NOTION_TYPES_DB),notionQueryAll(token,ERP_SUPPLY_NOTION_SUPPLIERS_DB)]);
    const allTypes=new Map(typePages.filter(page=>!page.archived&&page.properties?.['啟用']?.checkbox===true).map(page=>[page.id,supplyNotionTitle(page)]));
    const activeTypeNames=new Set([...allTypes.values()].map(name=>name.toLocaleLowerCase()));
    const disabled_work_types=typePages.filter(page=>!page.archived&&page.properties?.['啟用']?.checkbox===false).map(supplyNotionTitle).filter(name=>name&&!activeTypeNames.has(name.toLocaleLowerCase()));
    const work_types=[...allTypes.entries()].filter(([,name])=>name).map(([id,name])=>({id,name,notion_page_id:id,notion_url:`https://app.notion.com/p/${id.replace(/-/g,'')}`,source:'notion'}));
    const suppliers=supplierPages.filter(page=>!page.archived&&page.properties?.['啟用']?.checkbox===true).map(page=>({
      id:page.id,name:supplyNotionTitle(page),notion_page_id:page.id,notion_url:`https://app.notion.com/p/${page.id.replace(/-/g,'')}`,source:'notion',
      work_type_names:(page.properties?.['可承接工項']?.relation||[]).map(link=>allTypes.get(link.id)).filter(Boolean),
    })).filter(row=>row.name);
    const activeSupplierNames=new Set(suppliers.map(row=>row.name.toLocaleLowerCase()));
    const disabled_suppliers=supplierPages.filter(page=>!page.archived&&page.properties?.['啟用']?.checkbox===false).map(supplyNotionTitle).filter(name=>name&&!activeSupplierNames.has(name.toLocaleLowerCase()));
    return {suppliers,work_types,disabled_work_types,disabled_suppliers,links,error:null};
  }catch(error){return {suppliers:[],work_types:[],disabled_work_types:[],disabled_suppliers:[],links,error:`Notion 主檔暫時無法讀取：${error.message}`};}
}
// All promises and allocations live in the existing append-only supply ledger.
// They are never stock reservations. Preserve the original deadline in history.
function supplyPlan(job){
  const quantities=new Map();
  let dates=null;
  for(const ev of job.events||[]){
    const d=ev.detail||{};
    if(d.delivery)dates=d.delivery;
    if(ev.action==='unlink_shortage_order')quantities.delete(canonicalNotionId(d.order_id));
    if(ev.action==='link_shortage_order'&&d.allocated!=null)quantities.set(canonicalNotionId(d.order_id),d.allocated);
    if(ev.action==='plan_supply'&&d.allocations){
      quantities.clear();
      for(const item of d.allocations)quantities.set(canonicalNotionId(item.order_id),item.quantity);
    }
  }
  const allocations=supplyLinkedOrders(job).map(link=>({order_id:link.order_id,quantity:quantities.get(canonicalNotionId(link.order_id))??null}));
  const allocated=allocations.reduce((sum,a)=>sum+Math.round((a.quantity||0)*10000),0)/10000;
  const shift=dates&&job.due_at?Date.parse(job.due_at)-Date.parse(dates.base):0;
  const forecast=key=>dates?.[key]?new Date(Date.parse(dates[key])+shift).toISOString():null;
  const working=['待送出','加工中'].includes(job.status);
  return {allocations,allocated,return_at:forecast('return_at'),stock_at:forecast('stock_at'),
    remaining:working?Math.max(0,(job.steps?.length||0)-Number(job.current_step||0)-(job.status==='加工中'?1:0)):0};
}
function supplyInternalQc(steps){
  return steps?.length>1&&steps.at(-1).type==='回廠品檢'&&['','公司內部'].includes(steps.at(-1).supplier||'');
}
function supplyDelivery(input,base,steps=[]){
  const ret=supplyDueAt(input?.return_at,'回廠'),stock=supplyDueAt(input?.stock_at,'入庫');
  const finish=supplyInternalQc(steps)?steps.at(-2).due_at||base:base;
  if((ret&&!base)||(stock&&!ret)||(ret&&Date.parse(ret)<Date.parse(finish))||(stock&&(Date.parse(stock)<Date.parse(base)||Date.parse(stock)<Date.parse(ret))))
    throw Error('請依序填寫加工完成、回廠、入庫時間');
  return {base,return_at:ret,stock_at:stock};
}
function supplyPlanQuantity(value){
  if(value==null||value==='')return null;
  const n=Number(value);
  if(!['number','string'].includes(typeof value)||!Number.isFinite(n)||n<=0||n>1e9||Math.abs(n-Math.round(n*10000)/10000)>1e-10||Math.round(n*10000)<1)
    throw Error('分配量請填正數，最多四位小數');
  return Math.round(n*10000)/10000;
}
function supplyPushDates(current,changes,at,detail){
  const steps=changes.steps;
  const prior=current.steps[at]?.due_at,now=steps[at]?.due_at;
  if(!now)return;
  const delay=prior?Math.max(0,Date.parse(now)-Date.parse(prior)):0;
  let latest=Date.parse(now);
  for(let i=at+1;i<steps.length;i++){
    if(!steps[i].due_at)continue;
    latest=Math.max(latest,Date.parse(steps[i].due_at)+delay);
    steps[i].due_at=new Date(latest).toISOString();
  }
  const end=Date.parse(current.due_at);
  const minEnd=Math.max(latest,Number.isFinite(end)?end+delay:0);
  if(!(Date.parse(changes.due_at||current.due_at)>=minEnd)){
    changes.due_at=new Date(minEnd).toISOString();
    changes.due_date=new Date(minEnd+28800000).toISOString().slice(0,10);
  }
  if(delay||changes.due_at&&changes.due_at!==current.due_at){
    detail.shift={delay_minutes:Math.round(delay/60000),from:current.due_at,to:changes.due_at||current.due_at};
    if(detail.after?.step){detail.after.due_at=changes.due_at||current.due_at;detail.after.due_date=changes.due_date||current.due_date;}
  }
}
function supplyWithPlan(job){return {...job,outlook:supplyPlan(job)};}
// Read-only projections. The inbound transaction stays the only stock authority.
function supplyStageInfo(job,proof,now=Date.now()){
  const plan=supplyPlan(job), active=['加工中','待送出'].includes(job.status);
  const step=job.steps?.[job.current_step],working=job.status==='加工中';
  const expired=t=>Number.isFinite(Date.parse(t))&&Date.parse(t)<now;
  const state=proof?.state||'open', stocked=state==='stocked';
  const partial=stocked&&Number(job.quantity)>proof.quantity;
  const label=partial?'部分入庫':stocked?'已入庫':proof?.label||job.status;
  const risks=[];
  if(active&&(expired(job.due_at)||working&&expired(step?.due_at)))risks.push('加工逾期');
  if(active&&expired(plan.return_at))risks.push('回廠逾時');
  if(!stocked&&!['cancelled','rejected'].includes(state)&&job.status!=='已結案'&&expired(plan.stock_at))risks.push('入庫逾期');
  return {state,label,quantity:proof?.quantity??null,partial,risks,at:proof?.at||null};
}
async function supplyProofs(env,org,rows){
  const jobs=rows.filter(j=>!j.archived_at&&j.status==='待品檢');
  const proofs=new Map(jobs.map(j=>[j.id,{state:'unknown',label:'入料憑證待核對'}]));
  if(!jobs.length)return proofs;
  const read=async(table,field,ids,cols)=>{
    const keys=[...new Set(ids.filter(id=>ERP_SUPPLY_ID.test(id)))];
    return (await Promise.all(chunkRows(keys,60).map(batch=>supabaseAll(env,'/rest/v1/'+table+'?organization_id=eq.'+encodeURIComponent(org)+'&'+field+'=in.('+batch.join(',')+')'+(table==='inbound_receipts'?'&archived_at=is.null':'')+'&select='+cols+'&order=id')))).flat();
  };
  const ids=jobs.map(j=>j.inbound_receipt_id);
  const [rs,items]=await Promise.all([
    read('inbound_receipts','id',ids,'id,inbound_number,qc_status,stock_status'),
    read('inbound_items','inbound_receipt_id',ids,'id,material_id,inbound_receipt_id,accepted_quantity,inventory_transaction_id')
  ]);
  const [materials,txs]=await Promise.all([
    read('materials','id',items.map(x=>x.material_id),'id,sku'),
    read('inventory_transactions','id',items.map(x=>x.inventory_transaction_id),'id,material_id,source_type,source_id,idempotency_key,quantity_delta,occurred_at')
  ]);
  const byId=a=>new Map(a.map(x=>[x.id,x])), receipts=byId(rs),mats=byId(materials),moves=byId(txs),lines=new Map();
  for(const x of items){if(!lines.has(x.inbound_receipt_id))lines.set(x.inbound_receipt_id,[]);lines.get(x.inbound_receipt_id).push(x);}
  for(const job of jobs){
    const receipt=receipts.get(job.inbound_receipt_id),list=lines.get(job.inbound_receipt_id)||[];
    if(!receipt||list.length!==1||!job.inbound_number||receipt.inbound_number!==job.inbound_number||!job.material_sku)continue;
    const material=mats.get(list[0].material_id),tx=moves.get(list[0].inventory_transaction_id);
    if(!material||cleanSku(material.sku)!==cleanSku(job.material_sku))continue;
    const proof=supplyReceiptAssessment(job,receipt,list,material,tx);
    if(proof.state==='stocked')proof.at=tx.occurred_at;
    if(proof.state==='pending'){
      if(['退回倉管','退回供應商'].includes(receipt.qc_status)||['退回倉管','退回供應商'].includes(receipt.stock_status)){
        proof.state='rejected';proof.label='已退回，請跟進';
      }else if(receipt.stock_status==='已入庫'){proof.state='unknown';proof.label='品檢與入庫待核對';}
      else if(receipt.qc_status==='品檢通過'){proof.state='approved';proof.label='品檢通過待入庫';}
      else proof.label='待品檢';
    }
    proofs.set(job.id,proof);
  }
  return proofs;
}
async function supplyProgressRows(env,org,rows){
  let proofs;
  try{proofs=await supplyProofs(env,org,rows);}catch{proofs=new Map();}
  return rows.map(job=>({...job,fulfillment:supplyStageInfo(job,job.status==='待品檢'?
    proofs.get(job.id)||{state:'unknown',label:'入料憑證待核對'}:null)}));
}
async function supplyOpenRows(env,org){
  const jobs=await supabaseAll(env,'/rest/v1/erp_supply_jobs?organization_id=eq.'+encodeURIComponent(org)+
    '&archived_at=is.null&status=neq.'+encodeURIComponent('已結案')+'&select=id,work_number,material_sku,status,current_step,steps,due_at,related_order,events,unit,quantity,inbound_number,inbound_receipt_id&order=id.asc');
  return supplyProgressRows(env,org,jobs);
}
function supplyAttention(jobs,orders,ready,plans,now){
  const alerts=new Map(),day=t=>new Date(t+28800000).toISOString().slice(0,10);
  const open=new Map(orders.map(o=>[canonicalNotionId(o.id),o]));
  const managers=['manager','vic'],buyers=[...managers,'purchase'],planning=[...buyers,'production'];
  function add(key,roles,subject,message,job,order){
    alerts.set(key,{key,roles,subject,message,job:job?.work_number||'',order:order?.id||'',ib:job?.inbound_number||''});
  }
  const coverage=new Map();
  for(const j of jobs){
    const p=supplyPlan(j),f=j.fulfillment,key=j.id,subject=[j.work_number,j.material_sku].filter(Boolean).join(' · ');
    const active=['待送出','加工中'].includes(j.status);
    const eta=t=>t?new Date(Date.parse(t)+28800000).toISOString().slice(5,16).replace('T',' '):'待確認';
    if(f.partial||['cancelled','rejected','unknown'].includes(f.state))
      add(key+'-check',[...buyers,'warehouse'],subject,f.label+'，核對入料單與後續補料',j);
    if(f.state==='pending')add(key+'-qc',['qc',...managers],subject,'已收料，請查驗 '+(j.inbound_number||''),j);
    if(f.state==='approved'||['待入料','待決定'].includes(j.status))add(key+'-receive',['warehouse',...managers],subject,f.label+'，請核對收料進度',j);
    if(!p.stock_at&&active)add(key+'-eta',['purchase'],subject,'請補預計入庫時間',j);
    if(active&&p.return_at&&day(Date.parse(p.return_at))===day(now+86400000))
      add(key+'-tomorrow',['warehouse'],subject,'明日預計回廠 '+eta(p.return_at),j);
    if(f.risks.length)add(key+'-late',f.risks.includes('入庫逾期')?[...planning,'warehouse',...(f.state==='pending'?['qc']:[])]:buyers,
      subject,f.risks.join('、')+' · '+f.label+' · 預計入庫 '+eta(p.stock_at),j);
    for(const a of p.allocations){
      const id=canonicalNotionId(a.order_id),o=open.get(id);
      if(!o||!j.material_sku)continue;
      const code=id+'/'+cleanSku(j.material_sku).toUpperCase();
      const list=coverage.get(code)||[];list.push({j,a});coverage.set(code,list);
      if(['stocked','cancelled','rejected'].includes(f.state)||!p.stock_at)continue;
      const plan=plans?.[o.id]?.plan?.startAt,late=plan&&Date.parse(p.stock_at)>Date.parse(plan)&&o.erpStatus!=='生產中';
      if(late||o.due&&day(Date.parse(p.stock_at))>o.due)
        add(key+'-need-'+id,planning,o.number+' · '+j.material_sku,'預計入庫 '+eta(p.stock_at)+(late?' 晚於開工 '+eta(plan):' 晚於交期 '+o.due),j,o);
    }
  }
  for(const r of ready){
    const id=canonicalNotionId(r.id),o=open.get(id);
    if(!o||!['partial','shortage','pending'].includes(r.state))continue;
    for(const l of r.lines){
      const code=id+'/'+cleanSku(l.code).toUpperCase(),links=coverage.get(code)||[],subject=o.number+' · '+l.code;
      const active=links.filter(({j})=>!['stocked','cancelled','rejected'].includes(j.fulfillment.state));
      if(l.missing>0){
        let note='';
        if(!active.length)note='缺 '+l.missing+'，尚無有效關聯，請先核對採購';
        else if(active.some(({a,j})=>a.quantity==null||j.status==='待送出'||j.fulfillment.state==='unknown'))note='缺 '+l.missing+'，請核對分配與供應進度';
        else if(new Set(active.map(({j})=>j.unit||'件')).size===1){
          const gap=Math.round((l.missing-active.reduce((n,{a})=>n+a.quantity,0))*10000)/10000;
          if(gap>0)note='已安排數量仍少 '+gap+'，請確認補料';
        }else note='分配單位不同，請核對';
        if(note)add('lack-'+code,buyers,subject,note,null,o);
      }
      if(r.state==='partial'&&l.needed>0&&l.stock>0&&links.some(({j})=>j.fulfillment.state==='stocked'))
        add('pick-'+code,['warehouse','production',...managers],subject,'有入庫紀錄，最多可補領 '+Math.min(l.stock,l.needed)+'，領料前再核對',null,o);
    }
    if(r.state==='pending'&&jobs.some(j=>j.fulfillment.state==='stocked'&&supplyLinkedOrders(j).some(a=>canonicalNotionId(a.order_id)===id)))
      add('issue-'+id,['warehouse','production',...managers],o.number,'已齊料待領，請核對原單',null,o);
  }
  return [...alerts.values()];
}
function supplyNoticeStore(env,org){
  const ns=env.PRODUCTION_SCHEDULE_GUARD;
  return ns.get(ns.idFromName('erp-supply-watch:v1:'+org));
}
async function supplySweep(env,t){
  const {organization}=await getSupabaseInventoryContext(env);
  const response=await supplyNoticeStore(env,organization.id).fetch('https://internal/supply-watch?slot='+Math.floor(t/300000),{method:'POST'});
  if(!response.ok)throw Error('Supply watch unavailable');
}
async function supplyWatch(storage,env,request){
  const url=new URL(request.url),slot=Number(url.searchParams.get('slot'));
  const current=await storage.get('watch615');
  if(request.method==='GET'){
    const role=url.searchParams.get('role');
    const alerts=(await Promise.all(Array.from({length:current?.count||0},(_,i)=>storage.get('supply:'+current.slot+':'+i)))).flat();
    return Response.json({readAt:current?.at||null,partial:!!current?.partial||alerts.some(a=>!a),
      rows:alerts.filter(Boolean).filter(a=>a.roles.includes(role)).map(({roles,key,...row})=>row)});
  }
  if(!Number.isSafeInteger(slot)||slot<=0)return new Response(null,{status:400});
  if(current?.slot>=slot)return Response.json({existing:true});
  const context=await getSupabaseInventoryContext(env),org=context.organization.id;
  const jobs=await supplyOpenRows(env,org);
  let orders=[],ready=[],plans={},partial=false;
  try{
    const token=env.NOTION_TOKEN||env.WORKSTATION_NOTION_TOKEN;
    if(!token)throw Error('No order source');
    orders=await workstationOrderPages(token,['待領料','待排程','生產中']);
    orders=await managerResolveOrderSkus(env,org,orders);
    ready=await readOrderReadiness(env,context,orders,null,false,true);
    const ns=env.PRODUCTION_SCHEDULE_GUARD,stub=ns.get(ns.idFromName('erp-workstation:v1:'+org));
    const res=await stub.fetch('https://erp-internal/workstation',{method:'POST',body:JSON.stringify({
      kind:'list',ids:orders.map(o=>o.id),includeOrderWork:true,erpPlanning:true,actorRole:'production'})});
    if(!res.ok)throw Error('Schedule unavailable');
    plans=(await res.json()).orderWork||{};
  }catch{partial=true;}
  const at=Date.now(),alerts=supplyAttention(jobs,orders,ready,plans,at);
  partial ||= ready.some(r=>r.state==='review')||jobs.some(j=>j.fulfillment.state==='unknown');
  // Replace the active set, never append notifications on retry.
  await storage.transaction(async tx=>{
    const old=await tx.get('watch615');
    if(old?.slot>=slot)return;
    const groups=chunkRows(alerts,40);
    for(let i=0;i<groups.length;i++)await tx.put('supply:'+slot+':'+i,groups[i]);
    await tx.put('watch615',{slot,at,count:groups.length,partial});
    for(let i=0;i<(old?.count||0);i++)await tx.delete('supply:'+old.slot+':'+i);
  });
  return Response.json({ok:true,count:alerts.length});
}
async function erpSupplyNotice(request,env,cors){
  if(!await erpClientAuthorized(request))return unauthorizedErpClient(cors);
  const role=cleanText(request.headers.get('X-ERP-Role')).toLowerCase();
  if(!['vic','manager','production','warehouse','purchase','qc'].includes(role))return Response.json({error:'無權查看供料提醒'},{status:403,headers:cors});
  try{
    const {organization}=await getSupabaseInventoryContext(env);
    const res=await supplyNoticeStore(env,organization.id).fetch('https://internal/supply-watch?role='+role);
    if(!res.ok)throw Error();
    return Response.json(await res.json(),{headers:{...cors,'Cache-Control':'no-store'}});
  }catch{return Response.json({error:'供料提醒暫時無法讀取'},{status:503,headers:cors});}
}
async function supplyOutlookIndex(env,org){
  const jobs=await supplyOpenRows(env,org);
  const index=new Map(),seen=new Set();
  for(const job of jobs){
    if(!job.id||seen.has(job.id)||job.status==='已結案'||job.archived_at)continue;
    seen.add(job.id);
    const plan=supplyPlan(job);
    for(const link of plan.allocations){
      const id=canonicalNotionId(link.order_id),list=index.get(id)||[];
      list.push({job_id:job.id,order_id:link.order_id,number:job.work_number,sku:job.material_sku,status:job.status,fulfillment:job.fulfillment,quantity:link.quantity,unit:job.unit||'件',
        remaining:plan.remaining,return_at:plan.return_at,stock_at:plan.stock_at,step:job.steps[job.current_step]?.type||''});
      index.set(id,list);
    }
  }
  return index;
}
function supplyForOrder(index,id){
  if(!index)return null;
  return index.get(canonicalNotionId(id))||[];
}
async function erpSupplyJobs(request, env, cors) {
  try {
    if (!(await erpClientAuthorized(request))) return unauthorizedErpClient(cors);
    const {organization} = await getSupabaseInventoryContext(env);
    const query=new URL(request.url).searchParams;
    if(query.has('order_id')){
      const id=query.get('order_id');
      if(!ERP_SUPPLY_ID.test(id))return resp400(cors,'請核對原單');
      const role=cleanText(request.headers.get('X-ERP-Role')).toLowerCase();
      if(!['vic','manager','purchase','warehouse','production','sales'].includes(role))return resp400(cors,'此角色無法查看');
      return respOK(cors,{ok:true,order_id:id,rows:supplyForOrder(await supplyOutlookIndex(env,organization.id),id)});
    }
    const prefix=`/rest/v1/erp_supply_jobs?organization_id=eq.${encodeURIComponent(organization.id)}`;
    const readPages=async(archiveFilter,pageSize,maxRows)=>{
      const rows=[];
      while(rows.length<maxRows){
        const offset=rows.length;
        const page=await supabaseFetch(env,`${prefix}&archived_at=${archiveFilter}&select=${ERP_SUPPLY_JOB_SELECT}&order=updated_at.desc,id.desc&limit=${pageSize}&offset=${offset}`);
        if(!Array.isArray(page))throw new Error('供應鏈資料格式異常');
        rows.push(...page);
        if(page.length<pageSize)return {rows,truncated:false};
      }
      const probe=await supabaseFetch(env,`${prefix}&archived_at=${archiveFilter}&select=id&order=updated_at.desc,id.desc&limit=1&offset=${rows.length}`);
      if(!Array.isArray(probe))throw new Error('供應鏈資料範圍無法確認');
      return {rows,truncated:probe.length>0};
    };
    const [active,archived]=await Promise.all([
      readPages('is.null',500,5000),
      readPages('not.is.null',100,1000),
    ]);
    return respOK(cors,{ok:true,rows:(await supplyProgressRows(env,organization.id,[...active.rows,...archived.rows])).map(supplyWithPlan),active_truncated:active.truncated,archived_truncated:archived.truncated});
  } catch (error) { return resp500(cors,error.message); }
}
async function erpSupplyCatalog(request, env, cors) {
  try {
    if (!(await erpClientAuthorized(request))) return unauthorizedErpClient(cors);
    const {organization} = await getSupabaseInventoryContext(env);
    const id=encodeURIComponent(organization.id);
    const [suppliers,templates,workTypes,notion]=await Promise.all([
      supabaseFetch(env,`/rest/v1/erp_supply_suppliers?organization_id=eq.${id}&select=id,name,created_at&order=name.asc&limit=500`),
      supabaseFetch(env,`/rest/v1/erp_supply_templates?organization_id=eq.${id}&archived_at=is.null&select=id,name,steps,material_sku,version,updated_at,created_at&order=name.asc&limit=200`),
      supabaseFetch(env,`/rest/v1/erp_supply_work_types?organization_id=eq.${id}&select=id,name,created_at&order=name.asc&limit=1000`),
      supplyNotionCatalog(env),
    ]);
    const merge=(base,linked,disabledNames=[])=>{
      const disabled=new Set(disabledNames.map(name=>name.toLocaleLowerCase()));
      const byName=new Map((Array.isArray(base)?base:[]).filter(row=>!disabled.has(row.name.trim().toLocaleLowerCase())).map(row=>[row.name.trim().toLocaleLowerCase(),{...row,source:'erp'}]));
      for(const row of linked)byName.set(row.name.trim().toLocaleLowerCase(),{...(byName.get(row.name.trim().toLocaleLowerCase())||{}),...row});
      return [...byName.values()].sort((a,b)=>a.name.localeCompare(b.name,'zh-TW'));
    };
    return respOK(cors,{ok:true,suppliers:merge(suppliers,notion.suppliers,notion.disabled_suppliers),templates,work_types:merge(workTypes,notion.work_types,notion.disabled_work_types),disabled_work_types:notion.disabled_work_types,notion_links:notion.links,notion_error:notion.error});
  } catch (error) { return resp500(cors,error.message); }
}
// A BOM relationship alone is not proof of a shortage. Read remaining quantities
// only from the same readiness calculation used by the warehouse.
async function supplyOptions(request,env,context,sku){
  const [inputs,orders]=await Promise.all([readMaterialInputs(env,context),
    workstationOrderPages(erpBearerToken(request),['待領料','待排程','生產中'])]);
  const [materials,,headers,parts]=inputs;
  const matches=materials.filter(m=>cleanText(m.sku).toUpperCase()===cleanText(sku).toUpperCase());
  if(!cleanSku(sku)||matches.length!==1)throw Error('找不到唯一料號，請核對主檔');
  const mat=matches[0], parentByHeader=new Map(headers.map(h=>[h.id,h.parent_material_id]));
  const parents=new Set(parts.filter(p=>p.component_material_id===mat.id&&Number(p.quantity)>0)
    .map(p=>parentByHeader.get(p.bom_header_id)).filter(Boolean));
  const products=new Map(materials.filter(m=>m.notion_page_id&&(m.id===mat.id||parents.has(m.id)))
    .map(m=>[canonicalNotionId(m.notion_page_id),m.id]));
  const unique=new Map();
  for(const order of orders){
    if(!['domestic','overseas','assembly'].includes(order.kind))continue;
    const product=order.productId?products.get(canonicalNotionId(order.productId)):cleanSku(order.sku)===cleanSku(sku)?mat.id:null;
    if(product)unique.set(canonicalNotionId(order.id),{...order,direct:product===mat.id});
  }
  const selected=[...unique.values()];
  const readiness=await readOrderReadiness(env,context,selected,inputs,false,true);
  const byId=new Map(readiness.map(r=>[r.id,r]));
  return selected.map(order=>{
    const r=byId.get(order.id),line=r?.lines?.find(l=>cleanSku(l.code)===cleanSku(sku));
    const group=r?.state==='partial'&&line?.needed>0?'partial':
      r?.state==='shortage'&&line?.missing>0?'shortage':'other';
    return {id:order.id,number:order.number,due:order.due,erpStatus:order.erpStatus,
      basis:order.direct?'同料號':'BOM 子件',group,needed:line?.needed??null,missing:line?.missing??null,
      review:!r||r.state==='review'};
  });
}
async function erpSupplyOptions(request,env,cors){
  if(!await erpClientAuthorized(request))return unauthorizedErpClient(cors);
  if(!['vic','manager','purchase'].includes(cleanText(request.headers.get('X-ERP-Role')).toLowerCase()))
    return Response.json({error:'無權查詢採購關聯'},{status:403,headers:cors});
  try{
    const rows=await supplyOptions(request,env,await getSupabaseInventoryContext(env),new URL(request.url).searchParams.get('sku'));
    return Response.json({ok:true,rows},{headers:{...cors,'Cache-Control':'no-store'}});
  }catch{return Response.json({error:'無法核對料號與相關訂單，請重新整理'},{status:503,headers:cors});}
}
async function supplyBatchLinks(request,env,context,sku,body,role,operationId,requestHash,current){
  const requested=body.order_links;
  if(!Array.isArray(requested)||!requested.length||!sku)throw Error('訂單關聯資料不完整');
  const available=await supplyOptions(request,env,context,sku);
  const rows=new Map(available.map(r=>[canonicalNotionId(r.id),r]));
  for(const link of current?supplyLinkedOrders(current):[])rows.delete(canonicalNotionId(link.order_id));
  const events=[];
  for(const item of requested){
    const id=canonicalNotionId(item?.id),row=rows.get(id);
    if(!row||!ERP_SUPPLY_ID.test(row.id)||['group','needed','missing','erpStatus','review','basis'].some(k=>row[k]!==item[k]))
      throw Error('訂單關聯已變更或重複，請重新核對');
    rows.delete(id);
    const eventId=await deterministicUuid('supply-link:'+operationId+':'+id);
    events.push(supplyEvent(eventId,'link_shortage_order',role,{order_id:row.id,material_sku:sku,
      readiness:row.group,needed:row.needed,missing:row.missing,basis:row.basis},requestHash));
  }
  return events;
}

async function erpSupplyWrite(request, env, cors) {
  try {
    if (!(await erpClientAuthorized(request))) return unauthorizedErpClient(cors);
    const body=await request.json();
    const action=supplyText(body?.action,40);
    const operationId=supplyText(body?.operation_id,40);
    if (!ERP_SUPPLY_ID.test(operationId)) return resp400(cors,'操作編號無效，請重新整理後再試');
    // Normalize the SKU alone. Titles, order IDs, quantities and step details remain exact.
    const normalizedSku=action==='create'&&typeof body.material_sku==='string'?body.material_sku.trim().toUpperCase():'';
    const requestHash=await supplyRequestHash(normalizedSku?{...body,material_sku:normalizedSku}:body);
    const role=supplyText(request.headers.get('X-ERP-Role')||'system',20).toLowerCase();
    const inventoryContext=await getSupabaseInventoryContext(env);
    const {organization}=inventoryContext;
    if((action==='link_orders'||body.order_links!==undefined)&&!['vic','manager','purchase'].includes(role))
      return Response.json({error:'此角色不可批次關聯訂單'},{status:403,headers:cors});
    if(action==='save_template'&&!['vic','manager','purchase','warehouse'].includes(role))
      return Response.json({error:'此角色不可編輯固定流程'},{status:403,headers:cors});
    const organizationId=organization.id;
    const orgFilter=`organization_id=eq.${encodeURIComponent(organizationId)}`;

    if (action==='add_supplier') {
      const name=supplyText(body?.name,120);
      if (!name) return resp400(cors,'請輸入供應商名稱');
      const notion=await supplyNotionCatalog(env);
      if(notion.disabled_suppliers.some(item=>item.toLocaleLowerCase()===name.toLocaleLowerCase()))return resp400(cors,'此供應商已在 Notion 停用；請到主檔重新啟用或使用其他名稱');
      const linked=notion.suppliers.find(item=>item.name.toLocaleLowerCase()===name.toLocaleLowerCase());
      if(linked)return respOK(cors,{ok:true,existing:true,row:linked});
      const id=await deterministicUuid(`${organizationId}:supply-supplier:${name.toLocaleLowerCase()}`);
      await supabaseFetch(env,'/rest/v1/erp_supply_suppliers?on_conflict=id',{
        method:'POST',headers:{Prefer:'resolution=ignore-duplicates,return=minimal'},
        body:JSON.stringify({id,organization_id:organizationId,name,created_role:role}),
      });
      const row=await supabaseSingle(env,`/rest/v1/erp_supply_suppliers?${orgFilter}&id=eq.${id}&select=id,name,created_at&limit=1`);
      return respOK(cors,{ok:true,row});
    }
    if (action==='add_work_type') {
      const name=supplyText(body?.name,40);
      if (!name) return resp400(cors,'請輸入加工工項名稱');
      const notion=await supplyNotionCatalog(env);
      if(notion.disabled_work_types.some(item=>item.toLocaleLowerCase()===name.toLocaleLowerCase()))return resp400(cors,'此工項已在 Notion 停用；請到主檔重新啟用或使用其他名稱');
      const linked=notion.work_types.find(item=>item.name.toLocaleLowerCase()===name.toLocaleLowerCase());
      if(linked)return respOK(cors,{ok:true,existing:true,row:linked});
      const id=await deterministicUuid(`${organizationId}:supply-work-type:${name.toLocaleLowerCase()}`);
      await supabaseFetch(env,'/rest/v1/erp_supply_work_types?on_conflict=id',{
        method:'POST',headers:{Prefer:'resolution=ignore-duplicates,return=minimal'},
        body:JSON.stringify({id,organization_id:organizationId,name,created_role:role}),
      });
      const row=await supabaseSingle(env,`/rest/v1/erp_supply_work_types?${orgFilter}&id=eq.${id}&select=id,name,created_at&limit=1`);
      return respOK(cors,{ok:true,row});
    }
    if (action==='save_template') {
      const name=supplyText(body?.name,120);
      const sourceJobId=supplyText(body?.source_job_id,40);
      if (sourceJobId&&!ERP_SUPPLY_ID.test(sourceJobId)) return resp400(cors,'來源工作單 ID 無效');
      const sourceJob=sourceJobId?await supplyGetJob(env,organizationId,sourceJobId):null;
      if (sourceJobId&&!sourceJob) return resp400(cors,'找不到來源工作單，請重新整理');
      const steps=sourceJob?.steps||(Array.isArray(body?.steps)?body.steps:[]);
      let materialSku=supplyText(body?.material_sku,120);
      if (!name||!steps.length||steps.length>25) return resp400(cors,'範本名稱與 1–25 個工項為必填');
      if (materialSku) {
        const material=await uniqueSkuRow(env,materialSku,'sku',orgFilter);
        if (!material) return resp400(cors,'綁定料號不存在於正式庫存主檔，請選擇已建檔料號');
        materialSku=material.sku;
      }
      const allowedTypes=await supplyAllowedTypes(env,organizationId);
      const cleanSteps=steps.map(step=>{
        const {type,supplier}=supplyStep(step,false,allowedTypes);
        if(step.days==null)return {type,supplier};
        return {type,supplier,days:step.days};
      });
      const select='id,name,steps,material_sku,version,last_operation_id,updated_at,created_at';
      const target=body.template_id;
      if(target&&!ERP_SUPPLY_ID.test(target))return resp400(cors,'固定流程編號錯誤');
      let existing=materialSku?await uniqueSkuRow(env,materialSku,select,orgFilter,'material_sku'):null;
      if(target){
        if(existing&&existing.id!==target)return supplyConflict(cors,'此料號已綁定另一個固定流程');
        existing=await supabaseSingle(env,`/rest/v1/erp_supply_templates?${orgFilter}&id=eq.${target}&archived_at=is.null&select=${select}&limit=1`,true);
        if(!existing)return supplyConflict(cors,'找不到原固定流程');
      }
      if (!existing) {
        const sameName=await supabaseSingle(env,`/rest/v1/erp_supply_templates?${orgFilter}&name=eq.${encodeURIComponent(name)}&archived_at=is.null&select=${select}&limit=1`,true);
        if (sameName?.material_sku&&sameName.material_sku.toUpperCase()!==materialSku.toUpperCase()) return resp400(cors,'這個範本名稱已綁定其他料號，請換一個名稱');
        existing=sameName;
      }
      if(existing?.last_operation_id===operationId){
        if(existing.name!==name||(existing.material_sku||'')!==materialSku||JSON.stringify(supplyCanonical(existing.steps))!==JSON.stringify(supplyCanonical(cleanSteps)))
          return supplyConflict(cors,'固定流程操作編號已用於其他內容');
        return respOK(cors,{ok:true,existing:true,row:existing});
      }
      if(existing&&((!target&&body.expected_version===0)||(target&&body.expected_version!==existing.version)))
        return supplyConflict(cors,'此流程已有新版本，請更新清單後再編輯');
      if (existing) {
        const rows=await supabaseFetch(env,`/rest/v1/erp_supply_templates?${orgFilter}&id=eq.${existing.id}&version=eq.${existing.version}&select=${select}`,{
          method:'PATCH',headers:{Prefer:'return=representation'},
          body:JSON.stringify({name,steps:cleanSteps,material_sku:materialSku||null,version:Number(existing.version)+1,last_operation_id:operationId,updated_at:new Date().toISOString()}),
        });
        const row=Array.isArray(rows)?rows[0]:rows;
        if (!row) return supplyConflict(cors,'固定流程已被其他人更新，請重新整理後再儲存');
        return respOK(cors,{ok:true,row});
      }
      const id=operationId;
      await supabaseFetch(env,'/rest/v1/erp_supply_templates?on_conflict=id',{
        method:'POST',headers:{Prefer:'resolution=ignore-duplicates,return=minimal'},
        body:JSON.stringify({id,organization_id:organizationId,name,steps:cleanSteps,material_sku:materialSku||null,created_role:role,last_operation_id:operationId}),
      });
      const row=await supabaseSingle(env,`/rest/v1/erp_supply_templates?${orgFilter}&id=eq.${id}&select=${select}&limit=1`);
      if(row.last_operation_id!==operationId||row.name!==name||(row.material_sku||'')!==materialSku||
         JSON.stringify(supplyCanonical(row.steps))!==JSON.stringify(supplyCanonical(cleanSteps)))
        return supplyConflict(cors,'固定流程回執不符，請重新整理');
      return respOK(cors,{ok:true,row});
    }
    if (action==='create') {
      const existing=await supplyGetJob(env,organizationId,operationId);
      if(existing){
        const original=(existing.events||[]).find(event=>event.event_id===operationId);
        // Older receipts used the original spelling. Reconstruct only that field for comparison.
        const legacy=original?.request_hash!==requestHash&&normalizedSku&&existing.material_sku?.trim().toUpperCase()===normalizedSku;
        const expected=legacy?await supplyRequestHash({...body,material_sku:existing.material_sku}):requestHash;
        return supplyReplay(cors,existing,original,'WORK_CREATED',expected,body);
      }
      const title=supplyText(body?.title,160);
      const steps=Array.isArray(body?.steps)?body.steps:[];
      if (!title||!steps.length||steps.length>25) return resp400(cors,'工作名稱與 1–25 個工項為必填');
      const allowedTypes=await supplyAllowedTypes(env,organizationId);
      const cleanSteps=steps.map((step,index)=>supplyStep(step,index===0,allowedTypes));
      const rawQuantity=body?.quantity;
      const quantity=rawQuantity===null||rawQuantity===undefined||rawQuantity===''?null:Number(rawQuantity);
      if (quantity!==null&&(!Number.isFinite(quantity)||quantity<=0||quantity>1e9)) return resp400(cors,'數量必須是正數');
      const dueDate=supplyText(body?.due_date,10);
      if (!body?.due_at&&!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return resp400(cors,'整段流程預計完成時間為必填');
      const dueAt=supplyDueAt(body?.due_at||`${dueDate}T23:59:00+08:00`,'整段流程');
      const wholeDueDate=new Date(new Date(dueAt).getTime()+8*3600000).toISOString().slice(0,10);
      const links=body.order_links===undefined?[]:await supplyBatchLinks(request,env,inventoryContext,normalizedSku,body,role,operationId,requestHash);
      if(links.length&&body.related_order!==links[0].detail.order_id)return resp400(cors,'關聯主單不符');
      const created=supplyEvent(operationId,'WORK_CREATED',role,{title,to:cleanSteps[0].supplier,type:cleanSteps[0].type},requestHash);
      if(body.delivery)created.detail.delivery=supplyDelivery(body.delivery,dueAt,cleanSteps);
      if(cleanSteps.some(s=>s.due_at&&Date.parse(s.due_at)>Date.parse(dueAt)))return resp400(cors,'工序晚於全程日期，請核對');
      cleanSteps[0].started_at=created.recorded_at;
      const workNumber=`SC-${taipeiISOString().slice(2,10).replace(/-/g,'')}-${operationId.replace(/-/g,'').slice(0,8).toUpperCase()}`;
      const row={id:operationId,organization_id:organizationId,work_number:workNumber,title,
        material_sku:supplyText(body?.material_sku,120)||null,quantity,unit:supplyText(body?.unit,20)||null,
        due_date:wholeDueDate,due_at:dueAt,related_order:supplyText(body?.related_order,120)||null,notes:supplyText(body?.notes,2000)||null,
        status:'加工中',current_step:0,steps:cleanSteps,events:[created,...links],created_role:role};
      await supabaseFetch(env,'/rest/v1/erp_supply_jobs?on_conflict=id',{
        method:'POST',headers:{Prefer:'resolution=ignore-duplicates,return=minimal'},body:JSON.stringify(row),
      });
      const saved=await supplyGetJob(env,organizationId,operationId);
      if (!saved) throw new Error('工作單建立後回讀失敗');
      const savedEvent=(saved.events||[]).find(event=>event.event_id===operationId);
      if(!savedEvent||savedEvent.action!=='WORK_CREATED'||savedEvent.request_hash!==requestHash) return supplyConflict(cors,'工作單操作編號與原內容不一致，請重新核對');
      return respOK(cors,{ok:true,row:supplyWithPlan(saved)});
    }

    const jobId=supplyText(body?.job_id,40);
    if (!ERP_SUPPLY_ID.test(jobId)) return resp400(cors,'工作單編號無效');
    const current=await supplyGetJob(env,organizationId,jobId);
    if (!current) return resp400(cors,'找不到工作單，請重新整理');
    if(['link_shortage_order','unlink_shortage_order'].includes(action)&&!['vic','manager','purchase'].includes(role)) return new Response(JSON.stringify({error:'目前角色無權操作缺料關聯'}),{status:403,headers:jh(cors)});
    const previous=(current.events||[]).find(event=>event.event_id===operationId);
    if (previous) return supplyReplay(cors,current,previous,action,requestHash,body);
    if (Number(body?.expected_version)!==Number(current.version)) return supplyConflict(cors,'工作單已有較新的變更，請重新整理後再操作',current);
    if (current.archived_at&&action!=='restore') return resp400(cors,'工作單已移至已移除清單，請先還原');
    const steps=Array.isArray(current.steps)?current.steps.map(step=>({...step})):[];
    const index=Number(current.current_step)||0;
    const changes={};
    let detail={};
    if(action==='plan_supply'){
      if(!['vic','manager','purchase'].includes(role))return new Response(JSON.stringify({error:'僅限廠長、採購或 Vic 分配'}),{status:403,headers:jh(cors)});
      if(!['待送出','加工中','待決定','待入料'].includes(current.status))return resp400(cors,'工作已交入料流程或結案，請重新核對');
      const ids=new Set(supplyLinkedOrders(current).map(a=>canonicalNotionId(a.order_id)));
      if(!Array.isArray(body.allocations)||body.allocations.length!==ids.size)return resp400(cors,'訂單關聯已變更，請重新核對');
      const allocations=[];
      for(const item of body.allocations){
        if(!ERP_SUPPLY_ID.test(item?.order_id||'')||!ids.delete(canonicalNotionId(item.order_id)))return resp400(cors,'分配訂單不符或重複');
        allocations.push({order_id:item.order_id,quantity:supplyPlanQuantity(item.quantity)});
      }
      const base=current.due_at||(current.due_date?current.due_date+'T23:59:00+08:00':null);
      detail={allocations,delivery:supplyDelivery(body.delivery,base,steps)};
    } else if(action==='link_orders'){
      if(!['加工中','待送出'].includes(current.status)||current.related_order&&!ERP_SUPPLY_ID.test(current.related_order))
        return supplyConflict(cors,'請先核對工作單狀態與原關聯');
      const links=await supplyBatchLinks(request,env,inventoryContext,current.material_sku,body,role,operationId,requestHash,current);
      changes.events=[...(current.events||[]),...links];
      if(!current.related_order)changes.related_order=links[0].detail.order_id;
      detail={count:links.length};
    } else if (action==='link_shortage_order') {
      if (!['vic','manager','purchase'].includes(role)) return new Response(JSON.stringify({error:'只有廠長、採購或 Vic 可確認缺料關聯'}),{status:403,headers:jh(cors)});
      if (!['待送出','加工中'].includes(current.status)) return resp400(cors,'工作單已離開加工階段，請重新核對');
      const orderId=supplyText(body?.order_id,40);
      if (!ERP_SUPPLY_ID.test(orderId)) return resp400(cors,'原訂單 ID 無效');
      if (current.related_order && !ERP_SUPPLY_ID.test(cleanText(current.related_order))) return supplyConflict(cors,'工作單有舊文字關聯，請先核對原紀錄');
      if (supplyLinkedOrders(current).some(link=>canonicalNotionId(link.order_id)===canonicalNotionId(orderId))) return respOK(cors,{ok:true,existing:true,row:supplyWithPlan(current)});
      if (!cleanText(current.material_sku)) return resp400(cors,'工作單尚未指定料號，請先核對');
      if(!await uniqueSkuRow(env,current.material_sku,'id,sku',orgFilter))return resp400(cors,'工作單料號無法唯一對應正式物料，請先核對');
      const page=await corderRecoveryNotion(erpBearerToken(request),orderId);
      const order=workstationCandidate(page);
      if (!order||canonicalNotionId(order.id)!==canonicalNotionId(orderId)||!['待領料','待排程','生產中'].includes(order.erpStatus)) return resp400(cors,'原訂單已離開備料或生產階段，請重新讀取');
      const context=await getSupabaseInventoryContext(env);
      const [readiness]=await readOrderReadiness(env,context,[order]);
      const line=readiness?.lines?.find(item=>cleanSku(item.code)===cleanSku(current.material_sku));
      if (!['shortage','partial'].includes(readiness?.state)||!line||!(Number(line.needed)>0)||!(Number(line.missing)>0)) return resp400(cors,'此工作料號不是原訂單目前確認的缺料，請重新核對');
      const allocated=supplyPlanQuantity(body.allocated);
      if(allocated!=null&&allocated>Number(line.missing))return resp400(cors,'分配超過目前缺料量，請核對');
      if(!current.related_order) changes.related_order=order.id;
      detail={order_id:order.id,material_sku:current.material_sku,needed:Number(line.needed),missing:Number(line.missing),readiness:'shortage',note:'僅追蹤關聯，不預留或異動庫存'};
    } else if (action==='unlink_shortage_order') {
      if (!['vic','manager','purchase'].includes(role)) return new Response(JSON.stringify({error:'只有廠長、採購或 Vic 可解除缺料關聯'}),{status:403,headers:jh(cors)});
      const orderId=supplyText(body?.order_id,40),reason=supplyText(body?.reason,500);
      if(!ERP_SUPPLY_ID.test(orderId)) return resp400(cors,'原訂單 ID 無效');
      if(!reason) return resp400(cors,'請填寫解除原因');
      const links=supplyLinkedOrders(current),matched=links.find(link=>canonicalNotionId(link.order_id)===canonicalNotionId(orderId));
      if(!matched) return supplyConflict(cors,'此關聯已不存在或已有變更，請重新讀取');
      if(canonicalNotionId(current.related_order)===canonicalNotionId(orderId)) changes.related_order=links.find(link=>canonicalNotionId(link.order_id)!==canonicalNotionId(orderId))?.order_id||null;
      detail={order_id:matched.order_id,material_sku:current.material_sku,reason,previous:matched,note:'僅解除追蹤關係，未異動訂單、工作單流程或庫存'};
    } else if (action==='edit') {
      const editableStep=['待送出','加工中'].includes(current.status);
      if (!editableStep&&!['待決定','已結案'].includes(current.status)) return resp400(cors,'此工作已進入正式入料流程，不能再修改');
      const title=supplyText(body?.title,160);
      const quantity=body?.quantity===null||body?.quantity===undefined||body?.quantity===''?null:Number(body.quantity);
      const dueDate=supplyText(body?.due_date,10);
      if (!editableStep&&body?.step) return resp400(cors,'已完成工項不可修改');
      const step=editableStep?supplyStep(body?.step,true,await supplyAllowedTypes(env,organizationId,[steps[index]?.type].filter(Boolean))):steps[index];
      if (!title||quantity!==null&&(!Number.isFinite(quantity)||quantity<=0||quantity>1e9)||!body?.due_at&&!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return resp400(cors,'工作名稱、數量或整段流程預計完成時間無效');
      const dueAt=supplyDueAt(body?.due_at||(current.due_at&&dueDate===current.due_date?current.due_at:`${dueDate}T23:59:00+08:00`),'整段流程');
      const wholeDueDate=new Date(new Date(dueAt).getTime()+8*3600000).toISOString().slice(0,10);
      const unit=supplyText(body?.unit,20)||null;
      const relatedOrder=supplyText(body?.related_order,120)||null;
      if((current.events||[]).some(event=>event.action==='link_shortage_order') && relatedOrder!==current.related_order) return resp400(cors,'此工作已建立缺料追蹤關聯，請勿在此覆寫原訂單');
      const notes=supplyText(body?.notes,2000)||null;
      const before={title:current.title,quantity:current.quantity,unit:current.unit,due_date:current.due_date,due_at:current.due_at,related_order:current.related_order,notes:current.notes,step:steps[index]};
      if(editableStep)steps[index]={...steps[index],...step};
      Object.assign(changes,{title,quantity,unit,due_date:wholeDueDate,due_at:dueAt,related_order:relatedOrder,notes,...(editableStep?{steps}:{})});
      detail={before,after:{title,quantity,unit,due_date:wholeDueDate,due_at:dueAt,related_order:relatedOrder,notes,step}};
    } else if (action==='archive') {
      if (current.inbound_receipt_id||current.status==='待品檢') return resp400(cors,'此工作已連到正式入料單，不能從工作清單移除');
      const reason=supplyText(body?.reason,500);
      if (!reason) return resp400(cors,'請填寫移除原因，方便日後查核');
      changes.archived_at=new Date().toISOString();changes.archived_reason=reason;
      detail={reason,previous_status:current.status};
    } else if (action==='restore') {
      if (!current.archived_at) return resp400(cors,'工作單尚未移除');
      changes.archived_at=null;changes.archived_reason=null;
      detail={previous_reason:current.archived_reason||''};
    } else if (action==='insert_step') {
      const at=Number(body?.at);
      if (!['待送出','加工中'].includes(current.status)||!Number.isInteger(at)||at<=index||at>steps.length||steps.length>=25) return resp400(cors,'只能在目前工項之後插入，最多 25 關');
      const step=supplyStep(body?.step,false,await supplyAllowedTypes(env,organizationId));
      steps.splice(at,0,step);changes.steps=steps;detail={at,step};
    } else if (action==='move_step') {
      const from=Number(body?.from),to=Number(body?.to);
      if (!['待送出','加工中'].includes(current.status)||!Number.isInteger(from)||!Number.isInteger(to)||from<=index||to<=index||from>=steps.length||to>=steps.length||from===to) return resp400(cors,'只能調整尚未執行的工項');
      const [step]=steps.splice(from,1);steps.splice(to,0,step);changes.steps=steps;detail={from,to};
    } else if (action==='remove_step') {
      const at=Number(body?.at);
      if (!['待送出','加工中'].includes(current.status)||!Number.isInteger(at)||at<=index||at>=steps.length) return resp400(cors,'只能移除尚未執行的工項');
      const [step]=steps.splice(at,1);changes.steps=steps;detail={at,step};
    } else if (action==='set_step_due') {
      const at=Number(body?.at);
      if (!['待送出','加工中'].includes(current.status)||!Number.isInteger(at)||at<index||at>=steps.length) return resp400(cors,'只能調整目前或尚未開始關卡的預計時間');
      const dueAt=supplyDueAt(body?.due_at);
      detail={at,before:steps[at].due_at||null,after:dueAt};
      steps[at].due_at=dueAt;changes.steps=steps;
    } else if (action==='send') {
      if (current.status!=='待送出'||!steps[index]?.supplier) return resp400(cors,'待送出工作須先指定目前供應商');
      const startedAt=new Date().toISOString();
      steps[index].started_at=startedAt;changes.steps=steps;
      changes.status='加工中';detail={to:steps[index].supplier,type:steps[index].type};
    } else if (action==='advance') {
      if(supplyInternalQc(steps)&&index===steps.length-2)return resp400(cors,'回廠品檢請走正式入料流程');
      if (current.status!=='加工中'||index+1>=steps.length) return resp400(cors,'目前沒有可轉交的下一關');
      const supplier=supplyText(body?.supplier||steps[index+1].supplier,120);
      if (!supplier) return resp400(cors,'請指定下一關供應商');
      const transferredAt=new Date().toISOString();
      steps[index].completed_at=transferredAt;
      steps[index+1].supplier=supplier;changes.steps=steps;changes.current_step=index+1;
      steps[index+1].started_at=transferredAt;
      detail={from:steps[index],to:steps[index+1]};
    } else if (action==='complete') {
      const qc=supplyInternalQc(steps)&&index>=steps.length-2;
      if(current.status!=='加工中'||!qc&&index!==steps.length-1)return resp400(cors,'仍有未完成的工項，請先轉交');
      if(!qc||index===steps.length-2)steps[index].completed_at=new Date().toISOString();
      changes.steps=steps;detail={last_step:steps[qc?steps.length-2:index]};
      if(qc||body.to_inbound===true){
        changes.status='待入料';changes.inbound_number='IB-SC-'+jobId.replace(/-/g,'').slice(0,16).toUpperCase();
        detail.inbound_number=changes.inbound_number;
      }else changes.status='待決定';
    } else if (action==='prepare_inbound') {
      if (current.status!=='待決定') return resp400(cors,'只有已完成加工的工作可轉入入料');
      changes.status='待入料';changes.inbound_number=`IB-SC-${jobId.replace(/-/g,'').slice(0,16).toUpperCase()}`;
      detail={inbound_number:changes.inbound_number};
    } else if (action==='link_inbound') {
      if (current.status!=='待入料'||!current.inbound_number) return resp400(cors,'工作單尚未進入待入料');
      const receiptId=supplyText(body?.inbound_receipt_id,40);
      if (!ERP_SUPPLY_ID.test(receiptId)) return resp400(cors,'入料單 ID 無效');
      const receipt=await supabaseSingle(env,`/rest/v1/inbound_receipts?organization_id=eq.${encodeURIComponent(organizationId)}&id=eq.${encodeURIComponent(receiptId)}&inbound_number=eq.${encodeURIComponent(current.inbound_number)}&select=id,inbound_number&limit=1`,true);
      if (!receipt) return resp400(cors,'找不到對應的正式入料單，請先完成入料');
      changes.status='待品檢';changes.inbound_receipt_id=receipt.id;detail={inbound_number:receipt.inbound_number};
    } else if (action==='close') {
      if (current.status!=='待決定') return resp400(cors,'只有已完成加工的工作可直接結案');
      changes.status='已結案';detail={reason:supplyText(body?.reason,500)};
    } else return resp400(cors,'不支援的供應鏈操作');
    if(action==='link_shortage_order'&&body.allocated!=null)detail.allocated=supplyPlanQuantity(body.allocated);
    if(action==='edit'&&changes.steps&&changes.steps[index].due_at!==current.steps[index]?.due_at)supplyPushDates(current,changes,index,detail);
    if(action==='set_step_due')supplyPushDates(current,changes,Number(body.at),detail);
    if(action==='insert_step'&&detail.step.due_at){
      const at=Number(body.at),prior=steps[at-1]?.due_at,days=Number(body.days||0);
      if(days&&(!prior||!Number.isInteger(days)||days<1||days>365||Date.parse(detail.step.due_at)-Date.parse(prior)!==days*86400000))return resp400(cors,'工序天數與前站不符');
      if(prior&&Date.parse(detail.step.due_at)<Date.parse(prior))return resp400(cors,'完成時間早於前站');
      const reference=[];if(days)reference[at]={due_at:prior};
      supplyPushDates({...current,steps:reference},changes,at,detail);
    }
    if(changes.due_at&&(changes.steps||steps).slice(index).some(s=>Date.parse(s.due_at)>Date.parse(changes.due_at)))return resp400(cors,'全程時間早於後續工序，請重新核對');
    changes.events=[...(changes.events||current.events||[]),supplyEvent(operationId,action,role,detail,requestHash)];
    const planned={...current,...changes};
    const total=supplyPlan(planned).allocated;
    if(total>0&&(!planned.quantity||total>Number(planned.quantity)))return resp400(cors,'已分配合計超過工作單數量，請先核對本批數量');
    if(action==='edit'&&supplyPlan(current).allocated&&(changes.unit!==current.unit&&String(changes.unit||'')!==String(current.unit||'')||changes.related_order!==(current.related_order||null)))return resp400(cors,'已分配，請先取消分配再更換訂單或單位');
    changes.version=Number(current.version)+1;
    changes.updated_at=new Date().toISOString();
    const result=await supabaseFetch(env,`/rest/v1/erp_supply_jobs?${orgFilter}&id=eq.${encodeURIComponent(jobId)}&version=eq.${encodeURIComponent(current.version)}&select=${ERP_SUPPLY_JOB_SELECT}`,{
      method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify(changes),
    });
    const saved=Array.isArray(result)?result[0]:result;
    if (!saved) {
      const latest=await supplyGetJob(env,organizationId,jobId);
      const prior=(latest?.events||[]).find(event=>event.event_id===operationId);
      if (prior) return supplyReplay(cors,latest,prior,action,requestHash,body);
      return supplyConflict(cors,'工作單已被其他人更新，請重新整理後再操作',latest);
    }
    return respOK(cors,{ok:true,row:supplyWithPlan(saved)});
  } catch (error) {
    if(/SUPPLY_OPERATION_ID_CONFLICT/.test(error.message)) return supplyConflict(cors,'操作編號已用於其他工作或不同內容，請重新核對；本次未寫入');
    if(/SUPPLY_HISTORY_IMMUTABLE|SUPPLY_OPERATION_ID_INVALID|SUPPLY_JOB_ID_IMMUTABLE/.test(error.message)) return supplyConflict(cors,'工作紀錄無法安全核對，請重新讀取並聯絡管理人員');
    return /訂單關聯|找不到唯一料號|工序天數|預計完成時間無效|請依序填寫|分配量請填/.test(error.message)?resp400(cors,error.message):resp500(cors,error.message);
  }
}

async function erpInboundCreate(request, env, cors) {
  try {
    const body = await request.json();
    const inboundNumber = cleanText(body?.inbound_number);
    const quantity = Number(body?.quantity || 0);
    const sku = cleanSku(body?.sku || body?.code || '');
    const materialNotionPageId = cleanText(body?.material_notion_page_id);
    if (!inboundNumber) return resp400(cors, 'Missing inbound_number');
    if (!(quantity > 0)) return resp400(cors, 'Invalid inbound quantity');
    if (!sku && !materialNotionPageId) return resp400(cors, 'Missing inbound material');

    const context = await getSupabaseInventoryContext(env);
    const organizationId = context.organization.id;
    const existing = await supabaseSingle(
      env,
      `/rest/v1/inbound_receipts?organization_id=eq.${encodeURIComponent(organizationId)}&inbound_number=eq.${encodeURIComponent(inboundNumber)}&select=id,inbound_number,qc_status,stock_status,notion_page_id&limit=1`,
      true
    );
    if (existing?.id) {
      const currentItems = await supabaseAll(
        env,
        `/rest/v1/inbound_items?inbound_receipt_id=eq.${encodeURIComponent(existing.id)}&select=id,inbound_receipt_id,material_id,quantity,accepted_quantity,rejected_quantity,inventory_transaction_id,notes,notion_page_id`
      );
      if (currentItems.length !== 1) {
        return new Response(JSON.stringify({
          error: `Inbound number ${inboundNumber} already exists with an invalid item count`,
        }), { status: 409, headers: jh(cors) });
      }
      const currentItem = currentItems[0];
      const currentMaterial = await supabaseSingle(
        env,
        `/rest/v1/materials?id=eq.${encodeURIComponent(currentItem.material_id)}&organization_id=eq.${encodeURIComponent(organizationId)}&select=id,sku,name,material_type,notion_page_id&limit=1`
      );
      const sameMaterial = (materialNotionPageId || sku)
        && (!materialNotionPageId || canonicalNotionId(currentMaterial?.notion_page_id) === canonicalNotionId(materialNotionPageId))
        && (!sku || cleanSku(currentMaterial?.sku) === sku);
      if (!sameMaterial || Number(currentItem.quantity) !== quantity) {
        return new Response(JSON.stringify({
          error: `Inbound number ${inboundNumber} already exists with different material or quantity`,
        }), { status: 409, headers: jh(cors) });
      }
      return respOK(cors, {
        ok: true,
        existing: true,
        row: normalizeInboundRows([existing], currentItems, [currentMaterial])[0],
      });
    }

    const material = await resolveSupabaseMaterial(
      env,
      organizationId,
      {
        notion_page_id: materialNotionPageId,
        name: cleanText(body?.material_name || sku),
        type: cleanText(body?.material_type || '零件'),
      },
      sku,
      false
    );
    if (!material?.id) throw new Error(`Material not found in Supabase: ${sku || materialNotionPageId}`);

    const receiptId = await deterministicUuid(`${organizationId}:inbound:${inboundNumber}`);
    const receiptRow = {
      id: receiptId,
      organization_id: organizationId,
      inbound_number: inboundNumber,
      supplier_display: cleanText(body?.supplier_display || '') || null,
      received_date: cleanText(body?.received_date || '').slice(0, 10) || taipeiISOString().slice(0, 10),
      qc_status: '待品檢',
      stock_status: '待入庫',
      notes: cleanText(body?.notes || ''),
      updated_at: taipeiISOString(),
    };
    const savedReceiptData = await supabaseFetch(
      env,
      '/rest/v1/inbound_receipts?on_conflict=id&select=id,inbound_number,supplier_display,received_date,qc_status,stock_status,return_target,return_reason_type,return_reason,resubmitted_at,notes,notion_page_id,created_at,updated_at',
      {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify(receiptRow),
      }
    );
    const savedReceipt = Array.isArray(savedReceiptData) ? savedReceiptData[0] : savedReceiptData;
    if (!savedReceipt?.id) throw new Error(`Supabase inbound receipt write failed: ${inboundNumber}`);

    const itemId = await deterministicUuid(`${receiptId}:material:${material.id}`);
    const itemRow = {
      id: itemId,
      organization_id: organizationId,
      inbound_receipt_id: receiptId,
      material_id: material.id,
      quantity,
      notes: cleanText(body?.item_notes || ''),
      updated_at: taipeiISOString(),
    };
    let savedItemData;
    try {
      savedItemData = await supabaseFetch(
        env,
        '/rest/v1/inbound_items?on_conflict=id&select=id,inbound_receipt_id,material_id,quantity,accepted_quantity,rejected_quantity,inventory_transaction_id,notes,notion_page_id,created_at,updated_at',
        {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
          body: JSON.stringify(itemRow),
        }
      );
    } catch (itemError) {
      await supabaseFetch(
        env,
        `/rest/v1/inbound_receipts?id=eq.${encodeURIComponent(receiptId)}&notion_page_id=is.null`,
        { method: 'DELETE' }
      ).catch(() => null);
      throw itemError;
    }
    const savedItem = Array.isArray(savedItemData) ? savedItemData[0] : savedItemData;
    if (!savedItem?.id) throw new Error(`Supabase inbound item write failed: ${inboundNumber}`);
    return respOK(cors, {
      ok: true,
      existing: false,
      row: normalizeInboundRows([savedReceipt], [savedItem], [material])[0],
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpInboundCancel(request,env,cors){
  try{
    const body=await request.json(),id=cleanText(body.inbound_id),reason=cleanText(body.reason);
    if(!id||!reason||reason.length>500)return resp400(cors,'請填寫取消原因（1～500字）');
    const context=await getSupabaseInventoryContext(env);
    const data=await supabaseFetch(env,'/rest/v1/rpc/cancel_erp_inbound',{method:'POST',body:JSON.stringify({p_organization_id:context.organization.id,p_inbound_id:id,p_role:cleanText(request.headers.get('X-ERP-Role')).toLowerCase(),p_reason:reason})});
    const result=Array.isArray(data)?data[0]:data;
    if(!result?.receipt?.id)throw new Error('取消結果無法確認，請重新載入核對');
    const items=await supabaseAll(env,'/rest/v1/inbound_items?inbound_receipt_id=eq.'+encodeURIComponent(id)+'&select=*');
    const materialIds=[...new Set(items.map(i=>i.material_id).filter(Boolean))];
    const materials=materialIds.length?await supabaseAll(env,'/rest/v1/materials?organization_id=eq.'+encodeURIComponent(context.organization.id)+'&id=in.('+materialIds.join(',')+')&select=id,sku,name,material_type,notion_page_id'):[];
    return respOK(cors,{ok:true,duplicate:result.duplicate,audit:result.audit,row:normalizeInboundRows([result.receipt],items,materials)[0]});
  }catch(e){return resp500(cors,e.message);}
}
async function erpInboundAction(request, env, cors) {
  try {
    const body = await request.json();
    const inboundId = cleanText(body?.inbound_id);
    const action = cleanText(body?.action);
    if (!inboundId) return resp400(cors, 'Missing inbound_id');
    if (!['approve', 'reject', 'resubmit'].includes(action)) return resp400(cors, 'Invalid inbound action');

    const context = await getSupabaseInventoryContext(env);
    const organizationId = context.organization.id;
    const receipt = await supabaseSingle(
      env,
      `/rest/v1/inbound_receipts?id=eq.${encodeURIComponent(inboundId)}&organization_id=eq.${encodeURIComponent(organizationId)}&select=id,inbound_number,qc_status,stock_status,notion_page_id,notes&limit=1`
    );
    const items = await supabaseAll(
      env,
      `/rest/v1/inbound_items?inbound_receipt_id=eq.${encodeURIComponent(inboundId)}&select=id,material_id,quantity,accepted_quantity,rejected_quantity,inventory_transaction_id,notion_page_id,notes`
    );
    if (receipt.qc_status === '已取消' || receipt.stock_status === '已取消') return resp400(cors, '已取消入料單不可品檢、退回或重新提交');
    if (items.length !== 1) throw new Error(`Inbound ${receipt.inbound_number} must have exactly one item`);
    let item = items[0];

    if (action === 'resubmit') {
      if (cleanText(item.inventory_transaction_id)) {
        return new Response(JSON.stringify({ error: 'Stocked inbound cannot be resubmitted' }), {
          status: 409,
          headers: jh(cors),
        });
      }
      const quantity = Number(body?.quantity || item.quantity || 0);
      const sku = cleanSku(body?.sku || body?.code || '');
      const materialNotionPageId = cleanText(body?.material_notion_page_id);
      if (!(quantity > 0)) return resp400(cors, 'Invalid inbound quantity');
      const material = await resolveSupabaseMaterial(
        env,
        organizationId,
        { notion_page_id: materialNotionPageId },
        sku,
        false
      );
      if (!material?.id) throw new Error(`Material not found in Supabase: ${sku || materialNotionPageId}`);
      const itemData = await supabaseFetch(
        env,
        `/rest/v1/inbound_items?id=eq.${encodeURIComponent(item.id)}&select=id,inbound_receipt_id,material_id,quantity,accepted_quantity,rejected_quantity,inventory_transaction_id,notes,notion_page_id`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({
            material_id: material.id,
            quantity,
            accepted_quantity: null,
            rejected_quantity: null,
            notes: cleanText(body?.notes || item.notes || ''),
            updated_at: taipeiISOString(),
          }),
        }
      );
      item = Array.isArray(itemData) ? itemData[0] : itemData;
      const receiptData = await supabaseFetch(
        env,
        `/rest/v1/inbound_receipts?id=eq.${encodeURIComponent(inboundId)}&select=id,inbound_number,supplier_display,received_date,qc_status,stock_status,return_target,return_reason_type,return_reason,resubmitted_at,notes,notion_page_id,created_at,updated_at`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({
            qc_status: '待品檢',
            stock_status: '待入庫',
            return_target: null,
            return_reason_type: null,
            return_reason: null,
            resubmitted_at: taipeiISOString(),
            notes: cleanText(body?.notes || receipt.notes || ''),
            updated_at: taipeiISOString(),
          }),
        }
      );
      const savedReceipt = Array.isArray(receiptData) ? receiptData[0] : receiptData;
      return respOK(cors, {
        ok: true,
        action,
        row: normalizeInboundRows([savedReceipt], [item], [material])[0],
      });
    }

    if (action === 'reject') {
      if (cleanText(item.inventory_transaction_id)) {
        return new Response(JSON.stringify({ error: 'Stocked inbound cannot be rejected' }), {
          status: 409,
          headers: jh(cors),
        });
      }
      const target = inboundReturnTarget(body?.return_target || '倉管') || '倉管';
      const reasonType = ['質量異常', '數量異常', '其他'].includes(cleanText(body?.reason_type))
        ? cleanText(body.reason_type)
        : '其他';
      const reason = cleanText(body?.reason || reasonType);
      const itemData = await supabaseFetch(
        env,
        `/rest/v1/inbound_items?id=eq.${encodeURIComponent(item.id)}&select=id,inbound_receipt_id,material_id,quantity,accepted_quantity,rejected_quantity,inventory_transaction_id,notes,notion_page_id`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({
            accepted_quantity: 0,
            rejected_quantity: Number(item.quantity || 0),
            updated_at: taipeiISOString(),
          }),
        }
      );
      item = Array.isArray(itemData) ? itemData[0] : itemData;
      const receiptData = await supabaseFetch(
        env,
        `/rest/v1/inbound_receipts?id=eq.${encodeURIComponent(inboundId)}&select=id,inbound_number,supplier_display,received_date,qc_status,stock_status,return_target,return_reason_type,return_reason,resubmitted_at,notes,notion_page_id,created_at,updated_at`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({
            qc_status: '品檢不合格',
            stock_status: '退回',
            return_target: target,
            return_reason_type: reasonType,
            return_reason: reason,
            notes: cleanText(body?.notes || receipt.notes || ''),
            updated_at: taipeiISOString(),
          }),
        }
      );
      const savedReceipt = Array.isArray(receiptData) ? receiptData[0] : receiptData;
      const material = await supabaseSingle(
        env,
        `/rest/v1/materials?id=eq.${encodeURIComponent(item.material_id)}&organization_id=eq.${encodeURIComponent(organizationId)}&select=id,sku,name,material_type,notion_page_id&limit=1`
      );
      return respOK(cors, {
        ok: true,
        action,
        row: normalizeInboundRows([savedReceipt], [item], [material])[0],
      });
    }

    const material = await supabaseSingle(
      env,
      `/rest/v1/materials?id=eq.${encodeURIComponent(item.material_id)}&organization_id=eq.${encodeURIComponent(organizationId)}&select=id,sku,name,material_type,notion_page_id&limit=1`
    );
    const quantity = Number(item.quantity || 0);
    if (!(quantity > 0)) throw new Error(`Invalid inbound quantity: ${receipt.inbound_number}`);
    const idempotencyKey = `inbound_qc_pass:${inboundId}`;
    let transaction = null;
    let duplicate = false;
    if (cleanText(item.inventory_transaction_id)) {
      transaction = await supabaseSingle(
        env,
        `/rest/v1/inventory_transactions?id=eq.${encodeURIComponent(item.inventory_transaction_id)}&select=id,quantity_before,quantity_after&limit=1`
      );
      duplicate = true;
    } else {
      const existingTx = await supabaseSingle(
        env,
        `/rest/v1/inventory_transactions?organization_id=eq.${encodeURIComponent(organizationId)}&idempotency_key=eq.${encodeURIComponent(idempotencyKey)}&select=id,quantity_before,quantity_after&limit=1`,
        true
      );
      const rpcData = await supabaseFetch(env, '/rest/v1/rpc/apply_inventory_transaction', {
        method: 'POST',
        body: JSON.stringify({
          p_organization_id: organizationId,
          p_warehouse_id: context.warehouse.id,
          p_material_id: material.id,
          p_transaction_type: inventoryTransactionType('inbound_qc_pass', quantity),
          p_quantity_delta: quantity,
          p_reason: cleanText(body?.reason || '入料品管通過入庫'),
          p_idempotency_key: idempotencyKey,
          p_source_type: 'inbound_qc_pass',
          p_source_id: inboundId,
          p_source_number: cleanText(receipt.inbound_number),
        }),
      });
      transaction = Array.isArray(rpcData) ? rpcData[0] : rpcData;
      if (!transaction?.id) throw new Error(`Supabase inbound inventory transaction failed: ${receipt.inbound_number}`);
      duplicate = Boolean(existingTx?.id);
    }
    const itemData = await supabaseFetch(
      env,
      `/rest/v1/inbound_items?id=eq.${encodeURIComponent(item.id)}&select=id,inbound_receipt_id,material_id,quantity,accepted_quantity,rejected_quantity,inventory_transaction_id,notes,notion_page_id`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          accepted_quantity: quantity,
          rejected_quantity: 0,
          inventory_transaction_id: transaction.id,
          updated_at: taipeiISOString(),
        }),
      }
    );
    item = Array.isArray(itemData) ? itemData[0] : itemData;
    const receiptData = await supabaseFetch(
      env,
      `/rest/v1/inbound_receipts?id=eq.${encodeURIComponent(inboundId)}&select=id,inbound_number,supplier_display,received_date,qc_status,stock_status,return_target,return_reason_type,return_reason,resubmitted_at,notes,notion_page_id,created_at,updated_at`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          qc_status: '品檢通過',
          stock_status: '已入庫',
          return_target: null,
          return_reason_type: null,
          return_reason: null,
          updated_at: taipeiISOString(),
        }),
      }
    );
    const savedReceipt = Array.isArray(receiptData) ? receiptData[0] : receiptData;
    return respOK(cors, {
      ok: true,
      action,
      duplicate,
      transaction_id: transaction.id,
      before_stock: Number(transaction.quantity_before),
      after_stock: Number(transaction.quantity_after),
      row: normalizeInboundRows([savedReceipt], [item], [material])[0],
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpInboundLinkNotion(request, env, cors) {
  try {
    const body = await request.json();
    const inboundId = cleanText(body?.inbound_id);
    const notionPageId = cleanText(body?.notion_page_id);
    if (!inboundId) return resp400(cors, 'Missing inbound_id');
    if (!notionPageId) return resp400(cors, 'Missing notion_page_id');
    const receiptData = await supabaseFetch(
      env,
      `/rest/v1/inbound_receipts?id=eq.${encodeURIComponent(inboundId)}&select=id,notion_page_id`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ notion_page_id: notionPageId, updated_at: taipeiISOString() }),
      }
    );
    const saved = Array.isArray(receiptData) ? receiptData[0] : receiptData;
    if (!saved?.id) throw new Error('Supabase inbound link failed');
    const itemId = cleanText(body?.item_id);
    if (itemId) {
      await supabaseFetch(
        env,
        `/rest/v1/inbound_items?id=eq.${encodeURIComponent(itemId)}&inbound_receipt_id=eq.${encodeURIComponent(inboundId)}&select=id`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({ notion_page_id: notionPageId, updated_at: taipeiISOString() }),
        }
      );
    }
    return respOK(cors, { ok: true, row: saved });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpInboundSummary(request, env, cors) {
  try {
    const context = await getSupabaseInventoryContext(env);
    const organizationId = context.organization.id;
    const receipts = await supabaseAll(
      env,
      `/rest/v1/inbound_receipts?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,inbound_number,qc_status,stock_status,notion_page_id`
    );
    const items = await supabaseAll(
      env,
      `/rest/v1/inbound_items?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,inbound_receipt_id,material_id,inventory_transaction_id,notion_page_id`
    );
    const statusCounts = {};
    for (const row of receipts) {
      const key = `${cleanText(row.qc_status) || '未設定'} / ${cleanText(row.stock_status) || '未設定'}`;
      statusCounts[key] = Number(statusCounts[key] || 0) + 1;
    }
    return respOK(cors, {
      ok: true,
      source: 'supabase',
      receipt_count: receipts.length,
      item_count: items.length,
      status_counts: statusCounts,
      missing_receipt_notion_ids: receipts.filter((row) => !cleanText(row.notion_page_id)).length,
      missing_item_material_links: items.filter((row) => !cleanText(row.material_id)).length,
      stocked_item_count: items.filter((row) => cleanText(row.inventory_transaction_id)).length,
      receipt_notion_ids: receipts.map((row) => cleanText(row.notion_page_id)).filter(Boolean),
      checked_at: taipeiISOString(),
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function erpInboundMigrate(request, env, cors) {
  try {
    if (!migrationAuthorized(request, env)) {
      return new Response(JSON.stringify({ error: 'Unauthorized inbound migration request' }), {
        status: 401,
        headers: jh(cors),
      });
    }
    const body = await request.json();
    const sourceRows = Array.isArray(body?.rows) ? body.rows : [];
    const dryRun = body?.dry_run !== false;
    if (!sourceRows.length) return resp400(cors, 'Missing inbound rows');
    if (sourceRows.length > 20000) return resp400(cors, 'Inbound migration exceeds the safety row limit');

    const context = await getSupabaseInventoryContext(env);
    const organizationId = context.organization.id;
    const [existingReceipts, existingItems, materials] = await Promise.all([
      supabaseAll(
        env,
        `/rest/v1/inbound_receipts?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,inbound_number,notion_page_id`
      ),
      supabaseAll(
        env,
        `/rest/v1/inbound_items?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,inbound_receipt_id,notion_page_id,inventory_transaction_id`
      ),
      supabaseAll(
        env,
        `/rest/v1/materials?organization_id=eq.${encodeURIComponent(organizationId)}&archived_at=is.null&select=id,sku,name,material_type,notion_page_id`
      ),
    ]);
    const materialByNotion = new Map(
      materials.filter((row) => canonicalNotionId(row.notion_page_id)).map((row) => [canonicalNotionId(row.notion_page_id), row])
    );
    const materialBySku = inventorySkuIndex(materials);
    const existingReceiptByNotion = new Map(
      existingReceipts.filter((row) => canonicalNotionId(row.notion_page_id)).map((row) => [canonicalNotionId(row.notion_page_id), row])
    );
    const existingItemByReceipt = new Map(existingItems.map((row) => [cleanText(row.inbound_receipt_id), row]));
    const normalized = [];
    for (const source of sourceRows) {
      const notionPageId = cleanText(source?.notion_page_id);
      const inboundNumber = cleanText(source?.inbound_number);
      const quantity = Number(source?.quantity || 0);
      if (!notionPageId || !inboundNumber || !(quantity > 0)) {
        throw new Error(`Invalid inbound source row: ${inboundNumber || notionPageId || 'unknown'}`);
      }
      const material = materialByNotion.get(canonicalNotionId(source?.material_notion_page_id))
        || materialBySku.get(cleanSku(source?.sku || source?.material_code || ''));
      const existingReceipt = existingReceiptByNotion.get(canonicalNotionId(notionPageId)) || null;
      const receiptId = cleanText(existingReceipt?.id) || await deterministicUuid(`${organizationId}:inbound:notion:${canonicalNotionId(notionPageId)}`);
      const existingItem = existingItemByReceipt.get(receiptId) || null;
      const materialId = cleanText(material?.id);
      const stockStatusSource = cleanText(source?.stock_status);
      const qcStatus = normalizeInboundQcStatus(source?.qc_status);
      normalized.push({
        receipt: {
          id: receiptId,
          organization_id: organizationId,
          inbound_number: inboundNumber,
          supplier_display: cleanText(source?.supplier_display || '') || null,
          received_date: cleanText(source?.received_date || '').slice(0, 10) || taipeiISOString().slice(0, 10),
          qc_status: qcStatus,
          stock_status: normalizeInboundStockStatus(stockStatusSource),
          return_target: inboundReturnTarget(source?.return_target, stockStatusSource),
          return_reason_type: ['質量異常', '數量異常', '其他'].includes(cleanText(source?.return_reason_type))
            ? cleanText(source.return_reason_type)
            : null,
          return_reason: cleanText(source?.return_reason || '') || null,
          notes: cleanText(source?.notes || ''),
          notion_page_id: notionPageId,
          updated_at: cleanText(source?.notion_last_edited_at) || taipeiISOString(),
        },
        item: {
          id: cleanText(existingItem?.id) || await deterministicUuid(`${receiptId}:material:${materialId || `unmapped:${canonicalNotionId(notionPageId)}`}`),
          organization_id: organizationId,
          inbound_receipt_id: receiptId,
          material_id: materialId || null,
          quantity,
          accepted_quantity: qcStatus === '品檢通過' ? quantity : (qcStatus === '品檢不合格' ? 0 : null),
          rejected_quantity: qcStatus === '品檢不合格' ? quantity : (qcStatus === '品檢通過' ? 0 : null),
          inventory_transaction_id: existingItem?.inventory_transaction_id || null,
          notes: cleanText(source?.item_notes || ''),
          notion_page_id: notionPageId,
          updated_at: cleanText(source?.notion_last_edited_at) || taipeiISOString(),
        },
      });
    }
    if (dryRun) {
      return respOK(cors, {
        ok: true,
        dry_run: true,
        source_count: sourceRows.length,
        receipt_count: normalized.length,
        item_count: normalized.length,
        unmapped_material_count: normalized.filter((row) => !row.item.material_id).length,
        existing_receipt_count: normalized.filter((row) => existingReceiptByNotion.has(canonicalNotionId(row.receipt.notion_page_id))).length,
      });
    }
    for (const chunk of chunkRows(normalized.map((row) => row.receipt))) {
      await supabaseFetch(
        env,
        '/rest/v1/inbound_receipts?on_conflict=id&select=id',
        {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
          body: JSON.stringify(chunk),
        }
      );
    }
    for (const chunk of chunkRows(normalized.map((row) => row.item))) {
      await supabaseFetch(
        env,
        '/rest/v1/inbound_items?on_conflict=id&select=id',
        {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
          body: JSON.stringify(chunk),
        }
      );
    }
    return respOK(cors, {
      ok: true,
      dry_run: false,
      source: 'notion_export',
      target: 'supabase',
      receipt_count: normalized.length,
      item_count: normalized.length,
      migrated_at: taipeiISOString(),
    });
  } catch (e) {
    return resp500(cors, e.message);
  }
}

async function supabaseFetch(env, path, options = {}) {
  const base = String(env.SUPABASE_URL || env.SUPABASE_REST_URL || '').replace(/\/+$/, '');
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_KEY || '';
  if (!base || !serviceKey) throw new Error('Supabase sync env missing: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY on Worker');
  const headers = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  const res = await fetch(`${base}${path}`, {...options, headers});
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    throw new Error((data && data.message) || text || `Supabase HTTP ${res.status}`);
  }
  return data;
}

async function supabaseSingle(env, path, allowMissing = false) {
  const data = await supabaseFetch(env, path);
  const row = Array.isArray(data) ? data[0] : data;
  if (!row && !allowMissing) throw new Error(`Supabase row not found: ${path}`);
  return row || null;
}

function corderRecoverySnapshot(page) {
  const text=name=>(page.properties?.[name]?.rich_text||page.properties?.[name]?.title||[]).map(x=>x.plain_text||x.text?.content||'').join('');
  if(page.archived||canonicalNotionId(page.parent?.database_id)!==canonicalNotionId(BOARD_DB.corders))throw Error('不是有效的 C端訂單');
  const no=text('訂單號碼'),sku=text('品名'),note=text('備註'),qty=page.properties?.['數量']?.number;
  const manualV3=note.includes('[ERP_CORDER_V3]');
  if((!/^SHPTW\d+$/.test(no)&&!manualV3)||!no.trim()||no.length>100||!/^S-/i.test(sku)||!Number.isSafeInteger(qty)||qty<=0)throw Error('訂單識別或數量不完整');
  if(!note.includes('[ERP_CORDER_V2]')&&!manualV3)throw Error('舊格式單據需人工核對原交易；系統未重新扣料');
  const refs=text('料件ID').split(';').filter(Boolean).map(entry=>{
    const [id,n,...extra]=entry.split(':');const quantity=Number(n);
    if(extra.length||!isUuid(id)||!Number.isSafeInteger(quantity)||quantity<=0)throw Error('原始扣料快照不完整');
    return {id,qty:quantity};
  });
  if(!refs.length||refs.length>100||new Set(refs.map(r=>canonicalNotionId(r.id))).size!==refs.length)throw Error('原始扣料快照無效');
  return {no,sku,qty,refs,manualV3,note,platform:text('蝦皮訂單號碼').normalize('NFKC').trim().toUpperCase(),buyer:text('買家帳號').trim(),status:page.properties?.['狀態']?.select?.name||'',signature:JSON.stringify([no,sku.toUpperCase(),qty,text('料件ID'),text('蝦皮訂單號碼'),text('買家帳號')])};
}
function assertCorderRecoveryReceipt(items,receipt) {
  const rows=receipt?.items;
  if(!Array.isArray(rows)||rows.length!==items.length||new Set(rows.map(r=>r.material_id)).size!==items.length)throw Error('扣庫憑證不完整，已停止續接');
  for(const item of items){
    const row=rows.find(r=>r.material_id===item.material_id);
    if(!row||Number(row.delta)!==item.delta||!isUuid(row.transaction_id)||!Number.isFinite(Number(row.before_stock))||!Number.isFinite(Number(row.after_stock)))throw Error('原扣庫憑證與訂單快照不符，已停止續接');
  }
  return rows;
}
async function corderRecoveryNotion(token,id,properties) {
  const res=await fetch(`https://api.notion.com/v1/pages/${id}`,{method:properties?'PATCH':'GET',headers:{Authorization:`Bearer ${token}`,'Notion-Version':'2022-06-28','Content-Type':'application/json'},...(properties?{body:JSON.stringify({properties})}:{})});
  const page=await res.json();
  if(!res.ok||!page?.id)throw Object.assign(Error(page?.message||'訂單讀寫未確認'),{notionStatus:res.status});
  return page;
}
async function assertCorderShipOriginal(token,page,snap,env,org){
  const filter=snap.platform?{property:'蝦皮訂單號碼',rich_text:{equals:snap.platform}}:{property:'訂單號碼',title:{equals:snap.no}};
  const response=await fetch(`https://api.notion.com/v1/databases/${BOARD_DB.corders}/query`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Notion-Version':'2022-06-28','Content-Type':'application/json'},body:JSON.stringify({page_size:100,filter})});
  const data=await response.json();
  if(!response.ok||!Array.isArray(data.results)||data.has_more)throw Error('原始蝦皮訂單查核不完整，已停止扣料');
  const sku=s=>String(s||'').normalize('NFKC').trim().toUpperCase();
  const matches=data.results.filter(p=>!p.archived&&!p.in_trash&&sku((p.properties?.['品名']?.rich_text||[]).map(x=>x.plain_text||x.text?.content||'').join(''))===sku(snap.sku));
  const original=matches.sort((a,b)=>String(a.created_time||'').localeCompare(String(b.created_time||''))||a.id.localeCompare(b.id))[0];
  if(original&&canonicalNotionId(original.id)!==canonicalNotionId(page.id)){
    const no=(original.properties?.['訂單號碼']?.title||[]).map(x=>x.plain_text||x.text?.content||'').join('');
    throw Object.assign(Error(`此蝦皮單與品項已有原單 ${no}；請回原單核對續接，換號不會再次扣料`),{code:'corder_identity_conflict',original_page_id:original.id,original_order_number:no});
  }
  if(snap.platform){
    // Legacy direct Excel receipts retain the platform identity even when the old page was archived.
    const escaped=snap.platform;
    const rows=await supabaseAll(env,`/rest/v1/inventory_transactions?organization_id=eq.${encodeURIComponent(org)}&idempotency_key=like.${encodeURIComponent('erp:corder_ship:excel:*:'+escaped+':row-*')}&select=id,idempotency_key,source_number`);
    const parent=await uniqueSkuRow(env,snap.sku,'id,sku,notion_page_id','organization_id=eq.'+encodeURIComponent(org));
    if(parent&&rows.some(r=>String(r.idempotency_key).includes(':'+snap.platform+':row-')&&[parent.id,parent.notion_page_id].filter(Boolean).some(id=>String(r.idempotency_key).includes(':'+id+':'))))
      throw Error(`查到同一蝦皮單與品項的舊扣料憑證；請核對原單，未再次扣料`);
  }
}
async function erpCorderIdentityCheck(request,env,cors){
  try{
    if(!(await erpClientAuthorized(request)))return unauthorizedErpClient(cors);
    const role=cleanText(request.headers.get('X-ERP-Role'));
    if(!['vic','manager','sales'].includes(role))throw Error('此角色無法匯入 C端訂單');
    const url=new URL(request.url);
    const platform=cleanText(url.searchParams.get('platform')).normalize('NFKC').trim().toUpperCase();
    const sku=cleanText(url.searchParams.get('sku')).normalize('NFKC').trim().toUpperCase();
    if(!platform||platform.length>200||!sku.startsWith('S-')||sku.length>200)throw Error('蝦皮原單或商品料號無效');
    const {organization}=await getSupabaseInventoryContext(env);
    const org=encodeURIComponent(organization.id);
    // The formal claim survives an archived Notion page; it must block a new page until reviewed.
    const claims=await supabaseFetch(env,`/rest/v1/erp_corder_ship_identities?organization_id=eq.${org}&snapshot->>platform=eq.${encodeURIComponent(platform)}&snapshot->>sku=eq.${encodeURIComponent(sku)}&select=page_id,original_number,snapshot&limit=2`);
    if(claims.length>1)throw Error('同一蝦皮原單與料號有多筆正式身分，已停止建單');
    const token=erpBearerToken(request);
    const response=await fetch(`https://api.notion.com/v1/databases/${BOARD_DB.corders}/query`,{
      method:'POST',headers:{Authorization:`Bearer ${token}`,'Notion-Version':'2022-06-28','Content-Type':'application/json'},
      body:JSON.stringify({page_size:100,filter:{property:'蝦皮訂單號碼',rich_text:{equals:platform}}})
    });
    const data=await response.json();
    if(!response.ok||!Array.isArray(data.results)||data.has_more)throw Error('蝦皮原單查核不完整，已停止建單');
    const normalize=value=>String(value||'').normalize('NFKC').trim().toUpperCase();
    const active=data.results.filter(page=>!page.archived&&!page.in_trash&&normalize((page.properties?.['品名']?.rich_text||[]).map(x=>x.plain_text||x.text?.content||'').join(''))===sku)
      .map(page=>({page_id:page.id,order_number:(page.properties?.['訂單號碼']?.title||[]).map(x=>x.plain_text||x.text?.content||'').join(''),status:page.properties?.['狀態']?.select?.name||''}));
    const claim=claims[0]?{page_id:claims[0].page_id,order_number:claims[0].original_number}:null;
    return respOK(cors,{ok:true,complete:true,platform,sku,claim,active});
  }catch(e){return new Response(JSON.stringify({ok:false,error:e.message||String(e),recoverable:true}),{status:409,headers:jh(cors)});}
}
async function erpCorderResume(request,env,cors) {
  let committed=false;
  try{
    if(!(await erpClientAuthorized(request)))return unauthorizedErpClient(cors);
    const {page_id}=await request.json();if(!isUuid(page_id))return resp400(cors,'缺少訂單頁識別');
    const token=erpBearerToken(request),page=await corderRecoveryNotion(token,page_id),snap=corderRecoverySnapshot(page);
    if(!['需確認','出貨中'].includes(snap.status))throw Error('此狀態不能續接扣庫');
    const {organization,warehouse}=await getSupabaseInventoryContext(env),items=[],materials=[];
    for(const ref of snap.refs){
      const mat=await supabaseSingle(env,`/rest/v1/materials?organization_id=eq.${encodeURIComponent(organization.id)}&notion_page_id=eq.${encodeURIComponent(ref.id)}&archived_at=is.null&select=id,sku,name,notion_page_id&limit=1`,true);
      if(!mat?.id||!/^S-/i.test(mat.sku))throw Error('原扣料快照包含不存在或非 S- 料號');
      items.push({material_id:mat.id,delta:-ref.qty});materials.push(mat);
    }
    // A fixed page identity, independent of Excel row position/current BOM, is never recycled.
    const key=`erp-corder-page:${canonicalNotionId(page_id)}`;
    const prior=await supabaseFetch(env,`/rest/v1/inventory_transactions?organization_id=eq.${encodeURIComponent(organization.id)}&idempotency_key=like.${encodeURIComponent(key+':*')}&select=id,material_id,quantity_delta,quantity_before,quantity_after`);
    if(!prior.length)await assertCorderShipOriginal(token,page,snap,env,organization.id);
    if(snap.status==='出貨中'&&!prior.length)throw Error('訂單已出貨但找不到此作業憑證，需人工核對');
    let receipt=await supabaseFetch(env,'/rest/v1/rpc/apply_corder_ship_once',{method:'POST',body:JSON.stringify({p_organization_id:organization.id,p_warehouse_id:warehouse.id,p_page_id:page_id,p_order_number:snap.no,p_platform_order:snap.platform,p_sku:snap.sku.normalize('NFKC').trim().toUpperCase(),p_buyer:snap.buyer,p_quantity:snap.qty,p_items:items})});
    receipt=Array.isArray(receipt)?receipt[0]:receipt;
    if(receipt?.identity_conflict)throw Object.assign(Error(`此蝦皮單與品項已由原單 ${receipt.original_order_number} 受理；請回原單續接，未再次扣料`),{code:'corder_identity_conflict',original_page_id:receipt.original_page_id,original_order_number:receipt.original_order_number});
    const rows=assertCorderRecoveryReceipt(items,receipt);committed=true;
    for(const row of rows){
      const mat=materials.find(m=>m.id===row.material_id),trace=`inventory-tx:${row.transaction_id}`;
      const existing=await supabaseFetch(env,`/rest/v1/erp_stock_logs?client_trace_id=eq.${encodeURIComponent(trace)}&select=id&limit=1`);
      if(!existing.length){
        const tx=await supabaseSingle(env,`/rest/v1/inventory_transactions?organization_id=eq.${encodeURIComponent(organization.id)}&id=eq.${row.transaction_id}&select=occurred_at&limit=1`);
        const day=taipeiDateFromTimestamp(tx.occurred_at);
        try{await supabaseFetch(env,'/rest/v1/erp_stock_logs',{method:'POST',body:JSON.stringify({client_trace_id:trace,item_title:`${day} C端出貨 ${mat.sku}`,material_id:mat.notion_page_id,material_name:mat.name||mat.sku,material_code:mat.sku,change_type:'C端出貨',original_action:'C端出貨',quantity:Math.abs(Number(row.delta)),before_stock:Number(row.before_stock),after_stock:Number(row.after_stock),change_date:day,ref_no:snap.no,operator_role:cleanText(request.headers.get('X-ERP-Role')),source:'inventory_reconcile',note:`正式交易 ${row.transaction_id}`})});}catch(e){if(!/duplicate|unique/i.test(e.message))throw e;}
      }
      // Existing queue consumers reread current balances before updating a Notion mirror.
      const now=new Date().toISOString();
      await supabaseFetch(env,'/rest/v1/erp_mirror_jobs?on_conflict=organization_id,dedupe_key',{method:'POST',headers:{Prefer:'resolution=merge-duplicates'},body:JSON.stringify({organization_id:organization.id,dedupe_key:`inventory_notion:${mat.notion_page_id}`,module:'inventory_notion',action:'retry',entity_id:mat.notion_page_id,payload:{page_id:mat.notion_page_id,stock:Number(row.after_stock),sku:mat.sku},status:'pending',attempt_count:0,next_retry_at:now,updated_at:now,completed_at:null})});
    }
    const current=await corderRecoveryNotion(token,page_id),nowSnap=corderRecoverySnapshot(current);
    if(nowSnap.signature!==snap.signature||!['需確認','出貨中'].includes(nowSnap.status))throw Error('訂單已變更；扣庫憑證保留，需重新核對');
    if(nowSnap.status==='需確認'){
      await corderRecoveryNotion(token,page_id,{'狀態':{select:{name:'出貨中'}},'備註':{rich_text:[{text:{content:(snap.manualV3?snap.note+' / ':'')+'[ERP_CORDER_V2] 已核對正式扣庫憑證；重試不重複扣料'}}]}});
      const saved=corderRecoverySnapshot(await corderRecoveryNotion(token,page_id));
      if(saved.status!=='出貨中'||saved.signature!==snap.signature)throw Error('訂單狀態回讀未確認');
    }
    return respOK(cors,{ok:true,inventory_committed:true,duplicate:receipt.duplicate===true,page_id,status:'出貨中',transaction_ids:rows.map(r=>r.transaction_id),mirror_pending:true});
  }catch(e){return new Response(JSON.stringify({ok:false,error:e.message,code:e.code||'corder_resume_unconfirmed',original_page_id:e.original_page_id||null,original_order_number:e.original_order_number||null,inventory_committed:committed?true:null,recoverable:e.code!=='corder_identity_conflict'}),{status:409,headers:jh(cors)});}
}
// Authoritative B2B/production order scope. Never associate by visible-number substring.
async function orderStockAll(env,path){
  const rows=[];
  for(let offset=0;offset<100000;offset+=1000){
    const page=await supabaseFetch(env,path+`&limit=1000&offset=${offset}`);
    if(!Array.isArray(page))throw Error('正式憑證回應格式不完整，已停止');
    rows.push(...page);if(page.length<1000)return rows;
  }
  throw Error('正式憑證超過完整讀取上限，已停止');
}
async function orderStockScope(env,token,orderId){
  if(!isUuid(orderId))throw Error('缺少有效的原訂單 ID，已停止');
  const page=await corderRecoveryNotion(token,orderId);
  if(canonicalNotionId(page.parent?.database_id)!==canonicalNotionId(BOARD_DB.orders))throw Error('不是一般訂單原始頁面');
  const props=page.properties||{},no=(props['訂單號']?.title||[]).map(x=>x.plain_text||x.text?.content||'').join('');
  const context=await getSupabaseInventoryContext(env),org=context.organization.id;
  const picks=await orderStockAll(env,`/rest/v1/pick_lists?organization_id=eq.${org}&source_order_notion_page_id=eq.${orderId}&select=id,pick_number,status,source_order_notion_page_id,notion_page_id,archived_at&order=id.asc`);
  if(picks.some(p=>canonicalNotionId(p.source_order_notion_page_id)!==canonicalNotionId(orderId)))throw Error('領料來源 ID 不一致，已停止');
  const refs=picks.map(p=>p.pick_number);if(refs.some(r=>!/^PK-[A-Za-z0-9-]+$/.test(r)))throw Error('領料單識別無效');
  if(refs.length){
    const allRefs=await orderStockAll(env,`/rest/v1/pick_lists?organization_id=eq.${org}&pick_number=in.(${refs.join(',')})&select=source_order_notion_page_id&order=id.asc`);
    if(allRefs.some(p=>canonicalNotionId(p.source_order_notion_page_id)!==canonicalNotionId(orderId)))throw Error('領料單號同時關聯其他原訂單，請人工核對');
  }
  const ors=[`source_id.eq.${orderId}`,`source_number.eq.${orderId}`,...refs.map(r=>`source_number.eq.${r}`)];
  const transactions=await orderStockAll(env,`/rest/v1/inventory_transactions?organization_id=eq.${org}&or=(${ors.join(',')})&select=id,material_id,warehouse_id,source_id,source_type,source_number,quantity_delta,quantity_before,quantity_after,idempotency_key,occurred_at,materials(sku,name,notion_page_id)&order=created_at.asc,id.asc`);
  const legacyTypes=['order_pick_reversal','order_pick_reversal_shortfall','order_stockin_reversal'];
  // Only a conservative blocker may use an exact old reference; never derive stock from it.
  const ambiguous=await orderStockAll(env,`/rest/v1/inventory_transactions?organization_id=eq.${org}&source_id=is.null&source_number=eq.${encodeURIComponent(no)}&select=id,source_type&order=id.asc`);
  if(ambiguous.some(t=>legacyTypes.includes(t.source_type)||['order_pick_batch','order_pick','bom_deduct','shopee_transfer','sfg_complete','shopee_order_complete'].includes(t.source_type)))throw Error('舊交易缺少原單 ID，請人工核對；未推算回料');
  const original=[],reversed=new Map();
  for(const tx of transactions){
    if(tx.source_id&&canonicalNotionId(tx.source_id)!==canonicalNotionId(orderId))throw Error('庫存交易屬於其他訂單 ID，已停止');
    if(legacyTypes.includes(tx.source_type))throw Error('舊回料憑證需核對，未重複回料');
    if(tx.source_type==='order_identity_reversal'){reversed.set(tx.idempotency_key,tx);continue;}
    if(!['order_pick_batch','order_pick','bom_deduct','shopee_transfer','sfg_complete','shopee_order_complete'].includes(tx.source_type))throw Error('庫存交易來源尚未支援安全沖銷，請人工核對');
    if(!tx.materials?.notion_page_id||!Number.isFinite(Number(tx.quantity_delta))||Number(tx.quantity_delta)===0)throw Error('正式交易明細不完整，未推算回料');
    original.push(tx);
  }
  const outstanding=original.filter(tx=>{
    const back=reversed.get(`order-undo:${tx.id}:${tx.material_id}`);
    if(back&&(back.source_id!==orderId||Number(back.quantity_delta)!==-Number(tx.quantity_delta)||back.material_id!==tx.material_id))throw Error('沖銷憑證不一致，請人工核對');
    return !back;
  });
  if(picks.some(p=>/已領料|已確認|待回料確認/.test(p.status))&&!original.length)throw Error('領料顯示已扣料但缺正式憑證，請人工核對');
  const signature=JSON.stringify([orderId,no,props['訂購數量']?.number,props['成品']?.relation||[],page.archived,props['狀態']?.select?.name,original.map(t=>t.id).sort()]);
  const rows=original.map(tx=>({id:tx.id,material_id:tx.materials.notion_page_id,material_code:tx.materials.sku,material_name:tx.materials.name,quantity:Math.abs(Number(tx.quantity_delta)),before_stock:Number(tx.quantity_before),after_stock:Number(tx.quantity_after),change_type:Number(tx.quantity_delta)<0?'領料':'成品入庫',original_action:Number(tx.quantity_delta)<0?'訂單領料扣庫':'成品入庫',ref_no:tx.source_number,created_at:tx.occurred_at,order_id:orderId}));
  for(const tx of original){const back=reversed.get(`order-undo:${tx.id}:${tx.material_id}`);if(back)rows.push({id:back.id,material_id:tx.materials.notion_page_id,material_code:tx.materials.sku,material_name:tx.materials.name,quantity:Math.abs(Number(back.quantity_delta)),before_stock:Number(back.quantity_before),after_stock:Number(back.quantity_after),change_type:Number(tx.quantity_delta)<0?'領料沖銷':'入庫沖銷',ref_no:tx.source_number,order_id:orderId});}
  return {page,context,order_id:orderId,order_number:no,picks,original,outstanding,signature,rows};
}
async function orderStockMirrorReceipt(env,scope,original,receipt,role){
  const row=assertCorderRecoveryReceipt([{material_id:original.material_id,delta:-Number(original.quantity_delta)}],receipt)[0];
  const mat=original.materials,trace=`inventory-tx:${row.transaction_id}`;
  const found=await supabaseFetch(env,`/rest/v1/erp_stock_logs?client_trace_id=eq.${trace}&select=id&limit=1`);
  if(!found.length)await supabaseFetch(env,'/rest/v1/erp_stock_logs',{method:'POST',body:JSON.stringify({client_trace_id:trace,item_title:`原單沖銷 ${mat.sku}`,material_id:mat.notion_page_id,material_code:mat.sku,material_name:mat.name,change_type:Number(original.quantity_delta)<0?'領料沖銷':'入庫沖銷',original_action:'原訂單交易沖銷',quantity:Math.abs(row.delta),before_stock:row.before_stock,after_stock:row.after_stock,change_date:taipeiDateFromTimestamp(new Date().toISOString()),ref_no:scope.order_number,operator_role:role,source:'inventory_reconcile',note:`原訂單 ID ${scope.order_id}；原交易 ${original.id}；沖銷 ${row.transaction_id}`})});
  await supabaseFetch(env,'/rest/v1/erp_mirror_jobs?on_conflict=organization_id,dedupe_key',{method:'POST',headers:{Prefer:'resolution=merge-duplicates'},body:JSON.stringify({organization_id:scope.context.organization.id,dedupe_key:`inventory_notion:${mat.notion_page_id}`,module:'inventory_notion',action:'retry',entity_id:mat.notion_page_id,payload:{page_id:mat.notion_page_id,sku:mat.sku},status:'pending',attempt_count:0,next_retry_at:new Date().toISOString()})});
}
async function erpOrderStockAction(request,env,cors,orderGuarded=false){
  let mayHaveWritten=false;
  try{
    if(!(await erpClientAuthorized(request)))return unauthorizedErpClient(cors);
    const body=request.method==='GET'?{order_id:new URL(request.url).searchParams.get('order_id')}:await request.json();
    if(!orderGuarded&&request.method==='POST')return guardedOrderOperation(request,env,cors,body.order_id,'stock',body);
    const token=erpBearerToken(request),role=cleanText(request.headers.get('X-ERP-Role')),scope=await orderStockScope(env,token,body.order_id);
    if(body.action==='issue_components'||request.method==='GET'&&new URL(request.url).searchParams.get('components')==='1'){
      if(!['vic','manager','warehouse','purchase'].includes(role))throw Error('請由倉管確認領料');
      const order=workstationCandidate(scope.page),ctx=scope.context;
      if(!order||order.kind!=='assembly'||order.id!==scope.order_id||!['待領料','待排程','生產中'].includes(order.erpStatus)||
        !order.productId||!Number.isSafeInteger(order.planned)||order.planned<1)throw Error('原組立單已變更，請重新讀取');
      if(request.method==='GET'){
        const [view]=await readOrderReadiness(env,ctx,[order],null,true);
        if(!view?.components?.length)throw Error(view?.reason||'請核對原領料單，無需再次領料');
        return respOK(cors,{ok:true,...view,planned:order.planned,productId:order.productId});
      }
      if(!workstationId.test(body.requestId||'')||order.productId!==body.productId||order.planned!==body.planned||
        !Array.isArray(body.lines)||!body.lines.length||body.lines.length>500||body.lines.some(l=>!workstationId.test(l.id||'')||
         ![l.need,l.was,l.take].every(n=>Number.isFinite(n)&&n>=0))||!body.lines.some(l=>l.take>0))
        throw Error('請重新預覽原單並輸入本次實領數量');
      const parentRows=await supabaseAll(env,'/rest/v1/materials?organization_id=eq.'+ctx.organization.id+
        '&notion_page_id=eq.'+order.productId+'&archived_at=is.null&select=id');
      const [parent]=parentRows;
      if(parentRows.length!==1||parent.id!==body.parentId)throw Error('組立料號已變更，請重新核對');
      const pickId=await deterministicUuid(ctx.organization.id+':pick:order:'+canonicalNotionId(order.id));
      const args={p_org:ctx.organization.id,p_wh:ctx.warehouse.id,p_order:order.id,p_parent:parent.id,p_pick:pickId,p_plan:order.planned,
        p_operation:body.requestId,p_role:role,p_lines:body.lines};
      let receipt;
      try{
        receipt=await supabaseFetch(env,'/rest/v1/rpc/erp_assembly_issue_v608',{method:'POST',body:JSON.stringify(args)});
      }catch(e){
        if(e.message.includes('Insufficient inventory'))throw Error('可用庫存不足，本次整批未扣料。請重新預覽。');
        if(/異動|操作編號|不符|已有回料|已領齊|實領數量|權限不足/.test(e.message))throw e;
        throw Error('尚未取得扣料回執，請保留本次操作並核對原領料紀錄。');
      }
      if(receipt?.order_id!==order.id||receipt?.operation!==body.requestId||!receipt.transactions?.length)
        throw Error('領料回執待核對，請重新讀取原單。');
      return respOK(cors,{ok:true,...receipt});
    }
    if(request.method==='GET')return respOK(cors,{ok:true,complete:true,order_id:scope.order_id,order_number:scope.order_number,signature:scope.signature,rows:scope.rows,picks:scope.picks});
    if(!['vic','manager','sales','warehouse','purchase'].includes(role))throw Error('此角色無操作權限');
    const action=body.action;
    if(scope.page.properties?.['出貨批次']?.rich_text?.length)throw Error('原單已有出貨紀錄，不可直接沖銷、取消或刪除。');
    if(!['reverse_picking','reverse_stockin','archive','cancel'].includes(action))throw Error('未知原單操作');
    if(body.expected_signature!==scope.signature)throw Error('原訂單或正式憑證已變更，請重新核對');
    if(action.startsWith('reverse_')){
      if(!['vic','manager','warehouse','purchase'].includes(role))throw Error('業務請先送出回料申請，由倉管確認實物回來');
      const selected=scope.original.filter(t=>action==='reverse_picking'?Number(t.quantity_delta)<0:Number(t.quantity_delta)>0);
      for(const tx of selected){
        mayHaveWritten=true;
        const data=await supabaseFetch(env,'/rest/v1/rpc/reverse_order_stock_receipt',{method:'POST',body:JSON.stringify({p_org:scope.context.organization.id,p_order:scope.order_id,p_transaction:tx.id,p_order_number:scope.order_number})});
        await orderStockMirrorReceipt(env,scope,tx,Array.isArray(data)?data[0]:data,role);
      }
      if(action==='reverse_picking')for(const pick of scope.picks){
        if(!/已領料|已確認|待回料確認|缺料待補/.test(pick.status))continue;
        const details=await orderStockAll(env,`/rest/v1/pick_items?organization_id=eq.${scope.context.organization.id}&pick_list_id=eq.${pick.id}&select=id,notion_page_id&order=id.asc`);
        mayHaveWritten=true;
        for(const pageId of [pick.notion_page_id,...details.map(d=>d.notion_page_id)].filter(Boolean)){
          await supabaseFetch(env,'/rest/v1/erp_mirror_jobs?on_conflict=organization_id,dedupe_key',{method:'POST',headers:{Prefer:'resolution=merge-duplicates'},body:JSON.stringify({organization_id:scope.context.organization.id,dedupe_key:`workflow_notion:${pageId}`,module:'workflow_notion',action:'retry',entity_id:pageId,payload:{action:'update',page_id:pageId,properties:{'狀態':{select:{name:'已沖銷'}}},label:'原單領料沖銷'},status:'pending',attempt_count:0,next_retry_at:new Date().toISOString()})});
        }
        await supabaseFetch(env,`/rest/v1/pick_items?organization_id=eq.${scope.context.organization.id}&pick_list_id=eq.${pick.id}`,{method:'PATCH',body:JSON.stringify({status:'已沖銷',updated_at:new Date().toISOString()})});
        await supabaseFetch(env,`/rest/v1/pick_lists?organization_id=eq.${scope.context.organization.id}&id=eq.${pick.id}&source_order_notion_page_id=eq.${scope.order_id}`,{method:'PATCH',body:JSON.stringify({status:'已沖銷',updated_at:new Date().toISOString()})});
      }
      const readback=await orderStockScope(env,token,scope.order_id);
      if(readback.outstanding.some(t=>action==='reverse_picking'?Number(t.quantity_delta)<0:Number(t.quantity_delta)>0))throw Error('回料結果未確認，請從原單重試');
      return respOK(cors,{ok:true,order_id:scope.order_id,action,mirror_pending:true});
    }
    if(scope.outstanding.length)throw Error('原訂單仍有未沖銷交易，已停止刪單／取消');
    mayHaveWritten=true;
    await supabaseFetch(env,'/rest/v1/rpc/close_order_stock_identity',{method:'POST',body:JSON.stringify({p_org:scope.context.organization.id,p_order:scope.order_id,p_order_number:scope.order_number,p_action:action})});
    if(action==='cancel')await corderRecoveryNotion(token,scope.order_id,{'狀態':{select:{name:'取消'}}});
    // Archive uses the same exact page; never resolve by display number.
    if(action==='archive'){
      const response=await fetch(`https://api.notion.com/v1/pages/${scope.order_id}`,{method:'PATCH',headers:{Authorization:`Bearer ${token}`,'Notion-Version':'2022-06-28','Content-Type':'application/json'},body:JSON.stringify({archived:true})});
      if(!response.ok)throw Error('刪單結果未確認，請原單重試');
    }
    const saved=await corderRecoveryNotion(token,scope.order_id);
    if(action==='archive'?!saved.archived:saved.properties?.['狀態']?.select?.name!=='取消')throw Error('原單狀態回讀未確認，請原單重試');
    return respOK(cors,{ok:true,order_id:scope.order_id,action});
  }catch(e){return new Response(JSON.stringify({ok:false,error:e.message,recoverable:true,
    code:mayHaveWritten?'order_result_unknown':'order_rejected_before_write'}),{status:409,headers:jh(cors)});}
}
function corderReversalRichText(text){
  const chunks=[''];for(const c of text){if(chunks[chunks.length-1].length+c.length>1800)chunks.push('');chunks[chunks.length-1]+=c;}
  if(chunks.length>100)throw Error('原訂單備註過長，請先整理備註後再回料');
  return chunks.filter(Boolean).map(content=>({text:{content}}));
}
function corderReversalSnapshot(page) {
  const text=k=>(page.properties?.[k]?.rich_text||page.properties?.[k]?.title||[]).map(x=>x.plain_text||x.text?.content||'').join('');
  if(canonicalNotionId(page.parent?.database_id)!==canonicalNotionId(BOARD_DB.corders))throw Error('不是 C端原訂單');
  const snap={no:text('訂單號碼'),sku:text('品名'),qty:page.properties?.['數量']?.number,refs:text('料件ID'),note:text('備註'),status:page.properties?.['狀態']?.select?.name||'',shopee:text('蝦皮訂單號碼'),buyer:text('買家帳號'),archived:!!page.archived};
  let returned=0;for(const m of snap.note.matchAll(/退貨\s+(\d+)\s*\/\s*(\d+)/g)){if(Number(m[2])!==snap.qty)throw Error('歷史退貨數量不一致，需人工核對');returned+=Number(m[1]);}
  if(snap.status==='已退貨')returned=snap.qty;
  if(!snap.no||!/^S-/i.test(snap.sku)||!Number.isSafeInteger(snap.qty)||snap.qty<=0||returned<0||returned>snap.qty)throw Error('原訂單識別或退貨數量無效');
  snap.returned=returned;
  snap.signature=JSON.stringify([snap.no,snap.sku,snap.qty,snap.refs,snap.status,returned,snap.shopee,snap.buyer,snap.archived]);
  return snap;
}
// Old pending receipts keep the original spelling. Compare only the SKU slot case-insensitively.
function sameReversalSignature(current,saved){
  if(current===saved)return true;
  try{
    const a=JSON.parse(current),b=JSON.parse(saved);
    if(!Array.isArray(a)||!Array.isArray(b)||a.length!==9||b.length!==9||
       typeof a[1]!=='string'||typeof b[1]!=='string'||a[1].toUpperCase()!==b[1].toUpperCase())return false;
    b[1]=a[1];
    return JSON.stringify(b)===current;
  }catch{return false;}
}
async function erpCorderReversal(request,env,cors) {
  let pending=null;
  try{
    if(!(await erpClientAuthorized(request)))return unauthorizedErpClient(cors);
    if(!['vic','manager','sales','warehouse','purchase'].includes(request.headers.get('X-ERP-Role')))throw Error('此職務不能執行 C端回料');
    const {organization,warehouse}=await getSupabaseInventoryContext(env),org=encodeURIComponent(organization.id);
    const ledgerBase=`/rest/v1/erp_corder_reversals?organization_id=eq.${org}`;
    if(request.method==='GET'){
      const rows=await supabaseAll(env,`${ledgerBase}&pending=not.is.null&select=page_id,pending`);
      return respOK(cors,{ok:true,pending:rows.map(r=>({page_id:r.page_id,action:r.pending.action,stock_mode:r.pending.stock_mode,qty:r.pending.qty}))});
    }
    const body=await request.json(),pageId=body.page_id;
    if(!isUuid(pageId)||!isUuid(body.operation_id))throw Error('缺少原單或回料作業識別');
    const token=erpBearerToken(request),path=`${ledgerBase}&page_id=eq.${encodeURIComponent(pageId)}`;
    let ledger=(await supabaseFetch(env,`${path}&select=*`))[0];
    let page=await corderRecoveryNotion(token,pageId),snap=corderReversalSnapshot(page);
    const already=(ledger?.completed||[]).find(x=>x.id===body.operation_id);
    if(already)return respOK(cors,{ok:true,duplicate:true,page_id:pageId,status:snap.status,note:snap.note,archived:snap.archived,returned_qty:snap.returned});
    pending=ledger?.pending||null;
    if(pending){
      if(!body.resume&&pending.id!==body.operation_id)throw Error('原單已有未完成回料，請按「續接原回料」；不可變更數量或改選報銷');
    }else{
      if(body.resume)throw Error('沒有待續接回料；請重新讀取原訂單確認結果');
      const identityResponse=await fetch(`https://api.notion.com/v1/databases/${BOARD_DB.corders}/query`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Notion-Version':'2022-06-28','Content-Type':'application/json'},body:JSON.stringify({page_size:100,filter:{property:'訂單號碼',title:{equals:snap.no}}})});
      const identity=await identityResponse.json();
      if(!identityResponse.ok||!Array.isArray(identity.results)||identity.has_more)throw Error('同單號身分查核不完整，已停止回料');
      const active=identity.results.filter(p=>!p.archived&&!p.in_trash);
      if(!active.some(p=>canonicalNotionId(p.id)===canonicalNotionId(pageId))||active.some(p=>{const x=corderReversalSnapshot(p);return x.shopee!==snap.shopee||x.buyer!==snap.buyer;}))throw Error('共用單號對應不同蝦皮單號或買家，需人工核對原單');
      if(!['cancel','return','delete'].includes(body.action)||!['return','scrap'].includes(body.stock_mode))throw Error('回料處理方式無效');
      if(snap.archived||!['出貨中','已完成','部分退貨','已退貨','已取消'].includes(snap.status))throw Error('原訂單狀態尚未確認，不能回料');
      if(body.action==='cancel'&&snap.status!=='出貨中')throw Error('只有出貨中訂單可取消；已完成請走退貨');
      if(body.action==='return'&&!['已完成','部分退貨'].includes(snap.status))throw Error('只有已完成或部分退貨可退貨');
      if(body.expected?.qty!==snap.qty||body.expected?.returned!==snap.returned||body.expected?.status!==snap.status||body.expected?.refs!==snap.refs)throw Error('原訂單已變更，請重新讀取後操作；未新增回料');
      const n=body.action==='return'?Number(body.qty):(['已取消','已退貨'].includes(snap.status)?0:snap.qty-snap.returned);
      if(!Number.isSafeInteger(n)||n<0||n>snap.qty-snap.returned||(body.action==='return'&&n===0))throw Error('退貨數量超過剩餘可退數量');
      const reason=cleanText(body.reason||'');if(body.action==='return'&&reason.length<2)throw Error('請填寫退貨原因');
      const refs=[],ids=new Set();
      for(const part of snap.refs.split(';').filter(Boolean)){
        const [id,amount,...extra]=part.split(':'),total=amount===undefined?snap.qty:Number(amount),delta=total*n/snap.qty;
        if(extra.length||!isUuid(id)||!Number.isSafeInteger(total)||total<=0||!Number.isSafeInteger(delta)||ids.has(canonicalNotionId(id)))throw Error('原扣料清單無法按組數回補，需人工核對');
        ids.add(canonicalNotionId(id));
        const mat=await supabaseSingle(env,`/rest/v1/materials?organization_id=eq.${org}&notion_page_id=eq.${encodeURIComponent(id)}&archived_at=is.null&select=id,sku,name,notion_page_id&limit=1`,true);
        if(!/^S-/i.test(mat?.sku||''))throw Error('原扣料清單包含不存在或非 S- 料號，已停止回料');
        if(delta>0)refs.push({...mat,delta});
      }
      if(n>0&&!refs.length)throw Error('缺少本筆原始扣料清單，不能按共用單號猜測回料');
      if(!ledger){
        // Legacy positive transactions cannot safely be attributed to a page by a shared order number.
        // Block ambiguous old half-finished returns instead of starting a fresh operation.
        if(refs.length){const old=await supabaseFetch(env,`/rest/v1/inventory_transactions?organization_id=eq.${org}&quantity_delta=gt.0&material_id=in.(${refs.map(x=>x.id).join(',')})&or=(source_number.eq.${encodeURIComponent(snap.no)},source_number.like.${encodeURIComponent(snap.no+'-RET-*')})&select=id&limit=1`);if(old.length)throw Error('查到舊回料交易但尚無原作業憑證，需人工核對；未新增回料');}
        await supabaseFetch(env,'/rest/v1/erp_corder_reversals?on_conflict=organization_id,page_id',{method:'POST',headers:{Prefer:'resolution=ignore-duplicates'},body:JSON.stringify({organization_id:organization.id,page_id:pageId,head_signature:snap.signature})});
        ledger=(await supabaseFetch(env,`${path}&select=*`))[0];
      }
      if(ledger.pending||!sameReversalSignature(snap.signature,ledger.head_signature))throw Error('原單正在另一個作業中或狀態已變更，請重新讀取後續接');
      const note=[snap.note,body.action==='return'?`退貨 ${n}/${snap.qty}：${reason}${body.stock_mode==='return'?'（回補庫存）':'（不回補庫存）'}`:`${body.action==='cancel'?'取消':'封存'} ${n}/${snap.qty}：${body.stock_mode==='return'?'依原扣料清單回庫':'報銷不回庫'}`].filter(Boolean).join(' / ');
      corderReversalRichText(note);
      const status=body.action==='return'?(snap.returned+n===snap.qty?'已退貨':'部分退貨'):body.action==='cancel'?'已取消':snap.status;
      pending={id:body.operation_id,action:body.action,stock_mode:body.stock_mode,qty:n,before:snap,refs:body.stock_mode==='return'?refs:[],note,status};
      pending.after_signature=JSON.stringify([snap.no,snap.sku,snap.qty,snap.refs,status,body.action==='return'?snap.returned+n:snap.returned,snap.shopee,snap.buyer,body.action==='delete']);
      const claimed=await supabaseFetch(env,`${path}&version=eq.${ledger.version}&pending=is.null`,{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({pending,version:ledger.version+1,updated_at:new Date().toISOString()})});
      if(!claimed.length){pending=null;throw Error('其他裝置已先開始回料，請重新讀取並續接原作業');}ledger=claimed[0];
    }
    const validBefore=sameReversalSignature(snap.signature,pending.before.signature)&&snap.note===pending.before.note;
    const validAfter=sameReversalSignature(snap.signature,pending.after_signature)&&snap.note===pending.note;
    if(!validBefore&&!validAfter)throw Error('原單資料在回料中途被變更；原憑證保留，需人工核對');
    if(pending.refs.length){
      const items=pending.refs.map(x=>({material_id:x.id,delta:x.delta})),key=`corder-reversal:${pending.id}`;
      // Canonical DB enum; C端退料 is the human-readable log/display label only.
      const receiptRaw=await supabaseFetch(env,'/rest/v1/rpc/apply_inventory_batch',{method:'POST',body:JSON.stringify({p_organization_id:organization.id,p_warehouse_id:warehouse.id,p_items:items,p_transaction_type:'取消回料',p_reason:'C端取消／退貨依原單回庫',p_idempotency_key:key,p_source_type:'corder_reversal',p_source_id:pageId,p_source_number:pending.before.no})});
      const receipt=Array.isArray(receiptRaw)?receiptRaw[0]:receiptRaw,rows=assertCorderRecoveryReceipt(items,receipt);
      for(const row of rows){
        const mat=pending.refs.find(x=>x.id===row.material_id),trace=`inventory-tx:${row.transaction_id}`;
        const tx=await supabaseSingle(env,`/rest/v1/inventory_transactions?organization_id=eq.${org}&id=eq.${row.transaction_id}&select=occurred_at&limit=1`);
        const logDay=taipeiDateFromTimestamp(tx.occurred_at);
        const exists=await supabaseFetch(env,`/rest/v1/erp_stock_logs?client_trace_id=eq.${trace}&select=id&limit=1`);
        if(!exists.length){try{await supabaseFetch(env,'/rest/v1/erp_stock_logs',{method:'POST',body:JSON.stringify({client_trace_id:trace,item_title:`C端退料 ${mat.sku}`,material_id:mat.notion_page_id,material_code:mat.sku,material_name:mat.name||mat.sku,change_type:'C端退料',original_action:'C端退料',quantity:row.delta,before_stock:row.before_stock,after_stock:row.after_stock,change_date:logDay,ref_no:pending.before.no,operator_role:request.headers.get('X-ERP-Role'),source:'inventory_reconcile',note:`原作業 ${pending.id}；正式交易 ${row.transaction_id}`})});}catch(e){if(!/duplicate|unique/i.test(e.message))throw e;}}
        const now=new Date().toISOString();await supabaseFetch(env,'/rest/v1/erp_mirror_jobs?on_conflict=organization_id,dedupe_key',{method:'POST',headers:{Prefer:'resolution=merge-duplicates'},body:JSON.stringify({organization_id:organization.id,dedupe_key:`inventory_notion:${mat.notion_page_id}`,module:'inventory_notion',action:'retry',entity_id:mat.notion_page_id,payload:{page_id:mat.notion_page_id,sku:mat.sku},status:'pending',attempt_count:0,next_retry_at:now,updated_at:now,completed_at:null})});
      }
    }
    page=await corderRecoveryNotion(token,pageId);snap=corderReversalSnapshot(page);
    if(!((sameReversalSignature(snap.signature,pending.before.signature)&&snap.note===pending.before.note)||(sameReversalSignature(snap.signature,pending.after_signature)&&snap.note===pending.note)))throw Error('原單已變更，回料憑證保留，需人工核對');
    if(!validAfter){
      if(pending.action==='delete'){
        const res=await fetch(`https://api.notion.com/v1/pages/${pageId}`,{method:'PATCH',headers:{Authorization:`Bearer ${token}`,'Notion-Version':'2022-06-28','Content-Type':'application/json'},body:JSON.stringify({archived:true,properties:{'備註':{rich_text:corderReversalRichText(pending.note)}}})});if(!res.ok)throw Error('回料已處理，原單封存未確認，請續接原回料');
      }else await corderRecoveryNotion(token,pageId,{'狀態':{select:{name:pending.status}},'備註':{rich_text:corderReversalRichText(pending.note)}});
    }
    const saved=corderReversalSnapshot(await corderRecoveryNotion(token,pageId));
    if(!sameReversalSignature(saved.signature,pending.after_signature)||saved.status!==pending.status||saved.note!==pending.note||saved.archived!==(pending.action==='delete'))throw Error('回料後原單狀態回讀未確認，請續接原回料');
    await supabaseFetch(env,`${path}&version=eq.${ledger.version}&pending->>id=eq.${pending.id}`,{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({head_signature:saved.signature,pending:null,completed:[...(ledger.completed||[]),{id:pending.id,action:pending.action,qty:pending.qty,stock_mode:pending.stock_mode}],version:ledger.version+1,updated_at:new Date().toISOString()})});
    return respOK(cors,{ok:true,page_id:pageId,status:saved.status,note:saved.note,archived:saved.archived,returned_qty:saved.returned,stock_mode:pending.stock_mode,qty:pending.qty});
  }catch(e){return new Response(JSON.stringify({ok:false,error:e.message,pending:!!pending,inventory_committed:null}),{status:409,headers:jh(cors)});}
}
async function erpCorderNumberState(request, env, cors) {
  try {
    const context = await getSupabaseInventoryContext(env);
    const data = await supabaseFetch(env, '/rest/v1/rpc/get_corder_number_state', {
      method: 'POST',
      body: JSON.stringify({ p_organization_id: context.organization.id }),
    });
    const state = Array.isArray(data) ? data[0] : data;
    if (!state) throw new Error('C端起始單號尚未設定');
    return respOK(cors, state);
  } catch (error) {
    return resp500(cors, error?.message || String(error));
  }
}

async function erpCorderNumberReserve(request, env, cors) {
  try {
    const payload = await request.json();
    const count = Number(payload?.count);
    if (!Number.isInteger(count) || count < 1 || count > 5000) {
      return resp400(cors, '保留筆數必須是 1 到 5000 的整數');
    }
    const context = await getSupabaseInventoryContext(env);
    const data = await supabaseFetch(env, '/rest/v1/rpc/reserve_corder_numbers', {
      method: 'POST',
      body: JSON.stringify({
        p_organization_id: context.organization.id,
        p_count: count,
      }),
    });
    const range = Array.isArray(data) ? data[0] : data;
    if (!range) throw new Error('無法保留 C端訂單號碼');
    return respOK(cors, range);
  } catch (error) {
    return resp500(cors, error?.message || String(error));
  }
}

async function erpCorderNumberSet(request, env, cors) {
  try {
    const payload = await request.json();
    const nextNumber = Number(payload?.next_number);
    const role = cleanText(payload?.role || '');
    if (!['vic', 'manager', 'sales'].includes(role)) {
      return resp400(cors, '只有 Vic、廠長或業務可調整下一張單號');
    }
    if (!Number.isInteger(nextNumber) || nextNumber < 16279 || nextNumber > 999999) {
      return resp400(cors, '下一張單號必須是 16279 到 999999 的整數');
    }
    const context = await getSupabaseInventoryContext(env);
    const data = await supabaseFetch(env, '/rest/v1/rpc/set_corder_next_number', {
      method: 'POST',
      body: JSON.stringify({
        p_organization_id: context.organization.id,
        p_next_number: nextNumber,
      }),
    });
    const state = Array.isArray(data) ? data[0] : data;
    if (!state) throw new Error('無法更新 C端起始單號');
    return respOK(cors, state);
  } catch (error) {
    return resp500(cors, error?.message || String(error));
  }
}

async function getSupabaseInventoryContext(env) {
  const envOrganizationId = cleanText(env.SUPABASE_ORGANIZATION_ID || env.SUPABASE_ORG_ID || '');
  const envWarehouseId = cleanText(env.SUPABASE_WAREHOUSE_ID || '');
  if (envOrganizationId && envWarehouseId) {
    return { organization: { id: envOrganizationId }, warehouse: { id: envWarehouseId } };
  }

  let warehouse = null;
  if (envWarehouseId) {
    warehouse = await supabaseSingle(env, `/rest/v1/warehouses?id=eq.${encodeURIComponent(envWarehouseId)}&select=id,organization_id,code&limit=1`, true);
  }
  if (!warehouse && envOrganizationId) {
    warehouse = await supabaseSingle(env, `/rest/v1/warehouses?organization_id=eq.${encodeURIComponent(envOrganizationId)}&code=eq.MAIN&select=id,organization_id,code&limit=1`, true);
  }
  if (!warehouse) {
    warehouse = await supabaseSingle(env, '/rest/v1/warehouses?code=eq.MAIN&select=id,organization_id,code&limit=1', true);
  }

  let organizationId = cleanText(envOrganizationId || warehouse?.organization_id || '');
  if (!organizationId) {
    const sampleMaterial = await supabaseSingle(env, '/rest/v1/materials?select=organization_id&limit=1', true);
    organizationId = cleanText(sampleMaterial?.organization_id || '');
  }
  if (!organizationId) {
    const organization = await supabaseSingle(env, '/rest/v1/organizations?slug=eq.lematec&select=id&limit=1', true);
    organizationId = cleanText(organization?.id || '');
  }
  if (!organizationId) throw new Error('Supabase organization id not found. Set SUPABASE_ORGANIZATION_ID on Worker.');
  if (!warehouse?.id) throw new Error('Supabase MAIN warehouse not found. Set SUPABASE_WAREHOUSE_ID on Worker.');
  const organization = { id: organizationId };
  return { organization, warehouse };
}

async function resolveSupabaseMaterial(env, organizationId, payload, sku, createIfMissing = true) {
  let material = null;
  if (payload.notion_page_id) {
    material = await supabaseSingle(env, `/rest/v1/materials?notion_page_id=eq.${encodeURIComponent(payload.notion_page_id)}&select=id,sku,name,material_type,notion_page_id,organization_id,archived_at&limit=1`, true);
    if(material&&(material.archived_at||(organizationId&&material.organization_id&&material.organization_id!==organizationId)||
       (sku&&cleanSku(material.sku)!==cleanSku(sku))))throw Error('原料件已封存或料號與 ID 不符，已停止異動。');
  }
  if (!material) {
    const filter = organizationId ? 'organization_id=eq.'+encodeURIComponent(organizationId) : '';
    material=await uniqueSkuRow(env,sku,'id,sku,name,material_type,notion_page_id,organization_id,archived_at',filter,'sku',true);
    if(material?.archived_at)throw Error('料件已封存，請核對原料件。');
    if(material&&payload.notion_page_id&&material.notion_page_id&&canonicalNotionId(material.notion_page_id)!==canonicalNotionId(payload.notion_page_id))
      throw Error('料號與原料件 ID 不符，已停止異動。');
  }
  if (!material && createIfMissing) {
    material = await upsertSupabaseMaterial(env, organizationId, null, {...payload, sku});
  }
  return material;
}

async function getSupabaseBalance(env, organizationId, warehouseId, materialId) {
  return supabaseSingle(
    env,
    `/rest/v1/inventory_balances?organization_id=eq.${organizationId}&warehouse_id=eq.${warehouseId}&material_id=eq.${materialId}&select=id,quantity&limit=1`,
    true
  );
}

async function upsertSupabaseMaterial(env, organizationId, existing, payload) {
  const requested = cleanSku(payload.sku || payload.code || payload.name || '');
  const sku = existing?.sku&&cleanSku(existing.sku)===requested?existing.sku:requested;
  const row = {
    organization_id: organizationId,
    sku,
    name: cleanText(payload.name || sku),
    material_type: normalizeMaterialType(payload.type || payload.material_type),
    unit: cleanText(payload.unit || '個'),
    safety_stock: Number(payload.safe ?? payload.safety_stock ?? 0) || 0,
    status: '啟用',
    notes: cleanText(payload.note || payload.notes || ''),
    archived_at: null,
  };
  if (payload.notion_page_id) row.notion_page_id = cleanText(payload.notion_page_id);

  if (existing?.id) {
    const data = await supabaseFetch(env, `/rest/v1/materials?id=eq.${existing.id}&select=id,sku,name,material_type,notion_page_id`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(row),
    });
    return Array.isArray(data) ? data[0] : data;
  }

  const data = await supabaseFetch(env, '/rest/v1/materials?select=id,sku,name,material_type,notion_page_id', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(row),
  });
  return Array.isArray(data) ? data[0] : data;
}

async function insertSupabaseBalanceIfMissing(env, organizationId, warehouseId, materialId, quantity) {
  return supabaseFetch(env, '/rest/v1/inventory_balances?on_conflict=organization_id,warehouse_id,material_id&select=id,quantity', {
    method: 'POST',
    headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
    body: JSON.stringify({
      organization_id: organizationId,
      warehouse_id: warehouseId,
      material_id: materialId,
      quantity,
    }),
  });
}


function cleanText(value) {
  return String(value ?? '').trim();
}
function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(cleanText(value));
}
function inventoryTransactionType(sourceType, delta) {
  const type = cleanText(sourceType).toLowerCase();
  if (type.includes('corder_ship')) return 'C端出貨';
  if (type.includes('order_pick') || type.includes('manual_pick') || type.includes('bom_deduct')) return '領料扣除';
  if (type.includes('shopee_order_complete') || type.includes('sfg_qc_pass') || type.includes('sfg_inspection')) return '生產完成';
  if (type.includes('inbound') || type.includes('qc_stock_in')) return Number(delta) >= 0 ? '入料入庫' : '取消回料';
  if (type.includes('return') || type.includes('compensation') || type.includes('rollback')) return '取消回料';
  if (type.includes('merge')) return '合併料號';
  if (type.includes('manual')) return '手動調整';
  return '其他';
}

function cleanDate(value) {
  const text = cleanText(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : taipeiISOString().slice(0, 10);
}

function cleanSku(value) {
  return cleanText(value).replace(/\s+/g, '').toUpperCase();
}

function normalizeMaterialType(value) {
  const text = cleanText(value);
  if (text.includes('蝦皮') || /^S-/i.test(text)) return '蝦皮用';
  if (text.includes('半')) return '半成品';
  if (text.includes('成')) return '成品';
  if (text.includes('零') || text.includes('料')) return '零件';
  return '零件';
}

function u8b64(u8){ let s=''; for(let i=0;i<u8.length;i++) s+=String.fromCharCode(u8[i]); return btoa(s); }
function r32(b,o){ return (b[o]|b[o+1]<<8|b[o+2]<<16|b[o+3]<<24)>>>0; }
function r16(b,o){ return b[o]|b[o+1]<<8; }

// ── AES-JS (embedded, ECB support) ──
const aesjs = (function() {

    "use strict";

    function checkInt(value) {
        return (parseInt(value) === value);
    }

    function checkInts(arrayish) {
        if (!checkInt(arrayish.length)) { return false; }

        for (var i = 0; i < arrayish.length; i++) {
            if (!checkInt(arrayish[i]) || arrayish[i] < 0 || arrayish[i] > 255) {
                return false;
            }
        }

        return true;
    }

    function coerceArray(arg, copy) {

        // ArrayBuffer view
        if (arg.buffer && arg.name === 'Uint8Array') {

            if (copy) {
                if (arg.slice) {
                    arg = arg.slice();
                } else {
                    arg = Array.prototype.slice.call(arg);
                }
            }

            return arg;
        }

        // It's an array; check it is a valid representation of a byte
        if (Array.isArray(arg)) {
            if (!checkInts(arg)) {
                throw new Error('Array contains invalid value: ' + arg);
            }

            return new Uint8Array(arg);
        }

        // Something else, but behaves like an array (maybe a Buffer? Arguments?)
        if (checkInt(arg.length) && checkInts(arg)) {
            return new Uint8Array(arg);
        }

        throw new Error('unsupported array-like object');
    }

    function createArray(length) {
        return new Uint8Array(length);
    }

    function copyArray(sourceArray, targetArray, targetStart, sourceStart, sourceEnd) {
        if (sourceStart != null || sourceEnd != null) {
            if (sourceArray.slice) {
                sourceArray = sourceArray.slice(sourceStart, sourceEnd);
            } else {
                sourceArray = Array.prototype.slice.call(sourceArray, sourceStart, sourceEnd);
            }
        }
        targetArray.set(sourceArray, targetStart);
    }



    var convertUtf8 = (function() {
        function toBytes(text) {
            var result = [], i = 0;
            text = encodeURI(text);
            while (i < text.length) {
                var c = text.charCodeAt(i++);

                // if it is a % sign, encode the following 2 bytes as a hex value
                if (c === 37) {
                    result.push(parseInt(text.substr(i, 2), 16))
                    i += 2;

                // otherwise, just the actual byte
                } else {
                    result.push(c)
                }
            }

            return coerceArray(result);
        }

        function fromBytes(bytes) {
            var result = [], i = 0;

            while (i < bytes.length) {
                var c = bytes[i];

                if (c < 128) {
                    result.push(String.fromCharCode(c));
                    i++;
                } else if (c > 191 && c < 224) {
                    result.push(String.fromCharCode(((c & 0x1f) << 6) | (bytes[i + 1] & 0x3f)));
                    i += 2;
                } else {
                    result.push(String.fromCharCode(((c & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f)));
                    i += 3;
                }
            }

            return result.join('');
        }

        return {
            toBytes: toBytes,
            fromBytes: fromBytes,
        }
    })();

    var convertHex = (function() {
        function toBytes(text) {
            var result = [];
            for (var i = 0; i < text.length; i += 2) {
                result.push(parseInt(text.substr(i, 2), 16));
            }

            return result;
        }

        // http://ixti.net/development/javascript/2011/11/11/base64-encodedecode-of-utf8-in-browser-with-js.html
        var Hex = '0123456789abcdef';

        function fromBytes(bytes) {
                var result = [];
                for (var i = 0; i < bytes.length; i++) {
                    var v = bytes[i];
                    result.push(Hex[(v & 0xf0) >> 4] + Hex[v & 0x0f]);
                }
                return result.join('');
        }

        return {
            toBytes: toBytes,
            fromBytes: fromBytes,
        }
    })();


    // Number of rounds by keysize
    var numberOfRounds = {16: 10, 24: 12, 32: 14}

    // Round constant words
    var rcon = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36, 0x6c, 0xd8, 0xab, 0x4d, 0x9a, 0x2f, 0x5e, 0xbc, 0x63, 0xc6, 0x97, 0x35, 0x6a, 0xd4, 0xb3, 0x7d, 0xfa, 0xef, 0xc5, 0x91];

    // S-box and Inverse S-box (S is for Substitution)
    var S = [0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76, 0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0, 0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15, 0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75, 0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84, 0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf, 0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8, 0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2, 0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73, 0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb, 0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79, 0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08, 0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a, 0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e, 0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf, 0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16];
    var Si =[0x52, 0x09, 0x6a, 0xd5, 0x30, 0x36, 0xa5, 0x38, 0xbf, 0x40, 0xa3, 0x9e, 0x81, 0xf3, 0xd7, 0xfb, 0x7c, 0xe3, 0x39, 0x82, 0x9b, 0x2f, 0xff, 0x87, 0x34, 0x8e, 0x43, 0x44, 0xc4, 0xde, 0xe9, 0xcb, 0x54, 0x7b, 0x94, 0x32, 0xa6, 0xc2, 0x23, 0x3d, 0xee, 0x4c, 0x95, 0x0b, 0x42, 0xfa, 0xc3, 0x4e, 0x08, 0x2e, 0xa1, 0x66, 0x28, 0xd9, 0x24, 0xb2, 0x76, 0x5b, 0xa2, 0x49, 0x6d, 0x8b, 0xd1, 0x25, 0x72, 0xf8, 0xf6, 0x64, 0x86, 0x68, 0x98, 0x16, 0xd4, 0xa4, 0x5c, 0xcc, 0x5d, 0x65, 0xb6, 0x92, 0x6c, 0x70, 0x48, 0x50, 0xfd, 0xed, 0xb9, 0xda, 0x5e, 0x15, 0x46, 0x57, 0xa7, 0x8d, 0x9d, 0x84, 0x90, 0xd8, 0xab, 0x00, 0x8c, 0xbc, 0xd3, 0x0a, 0xf7, 0xe4, 0x58, 0x05, 0xb8, 0xb3, 0x45, 0x06, 0xd0, 0x2c, 0x1e, 0x8f, 0xca, 0x3f, 0x0f, 0x02, 0xc1, 0xaf, 0xbd, 0x03, 0x01, 0x13, 0x8a, 0x6b, 0x3a, 0x91, 0x11, 0x41, 0x4f, 0x67, 0xdc, 0xea, 0x97, 0xf2, 0xcf, 0xce, 0xf0, 0xb4, 0xe6, 0x73, 0x96, 0xac, 0x74, 0x22, 0xe7, 0xad, 0x35, 0x85, 0xe2, 0xf9, 0x37, 0xe8, 0x1c, 0x75, 0xdf, 0x6e, 0x47, 0xf1, 0x1a, 0x71, 0x1d, 0x29, 0xc5, 0x89, 0x6f, 0xb7, 0x62, 0x0e, 0xaa, 0x18, 0xbe, 0x1b, 0xfc, 0x56, 0x3e, 0x4b, 0xc6, 0xd2, 0x79, 0x20, 0x9a, 0xdb, 0xc0, 0xfe, 0x78, 0xcd, 0x5a, 0xf4, 0x1f, 0xdd, 0xa8, 0x33, 0x88, 0x07, 0xc7, 0x31, 0xb1, 0x12, 0x10, 0x59, 0x27, 0x80, 0xec, 0x5f, 0x60, 0x51, 0x7f, 0xa9, 0x19, 0xb5, 0x4a, 0x0d, 0x2d, 0xe5, 0x7a, 0x9f, 0x93, 0xc9, 0x9c, 0xef, 0xa0, 0xe0, 0x3b, 0x4d, 0xae, 0x2a, 0xf5, 0xb0, 0xc8, 0xeb, 0xbb, 0x3c, 0x83, 0x53, 0x99, 0x61, 0x17, 0x2b, 0x04, 0x7e, 0xba, 0x77, 0xd6, 0x26, 0xe1, 0x69, 0x14, 0x63, 0x55, 0x21, 0x0c, 0x7d];

    // Transformations for encryption
    var T1 = [0xc66363a5, 0xf87c7c84, 0xee777799, 0xf67b7b8d, 0xfff2f20d, 0xd66b6bbd, 0xde6f6fb1, 0x91c5c554, 0x60303050, 0x02010103, 0xce6767a9, 0x562b2b7d, 0xe7fefe19, 0xb5d7d762, 0x4dababe6, 0xec76769a, 0x8fcaca45, 0x1f82829d, 0x89c9c940, 0xfa7d7d87, 0xeffafa15, 0xb25959eb, 0x8e4747c9, 0xfbf0f00b, 0x41adadec, 0xb3d4d467, 0x5fa2a2fd, 0x45afafea, 0x239c9cbf, 0x53a4a4f7, 0xe4727296, 0x9bc0c05b, 0x75b7b7c2, 0xe1fdfd1c, 0x3d9393ae, 0x4c26266a, 0x6c36365a, 0x7e3f3f41, 0xf5f7f702, 0x83cccc4f, 0x6834345c, 0x51a5a5f4, 0xd1e5e534, 0xf9f1f108, 0xe2717193, 0xabd8d873, 0x62313153, 0x2a15153f, 0x0804040c, 0x95c7c752, 0x46232365, 0x9dc3c35e, 0x30181828, 0x379696a1, 0x0a05050f, 0x2f9a9ab5, 0x0e070709, 0x24121236, 0x1b80809b, 0xdfe2e23d, 0xcdebeb26, 0x4e272769, 0x7fb2b2cd, 0xea75759f, 0x1209091b, 0x1d83839e, 0x582c2c74, 0x341a1a2e, 0x361b1b2d, 0xdc6e6eb2, 0xb45a5aee, 0x5ba0a0fb, 0xa45252f6, 0x763b3b4d, 0xb7d6d661, 0x7db3b3ce, 0x5229297b, 0xdde3e33e, 0x5e2f2f71, 0x13848497, 0xa65353f5, 0xb9d1d168, 0x00000000, 0xc1eded2c, 0x40202060, 0xe3fcfc1f, 0x79b1b1c8, 0xb65b5bed, 0xd46a6abe, 0x8dcbcb46, 0x67bebed9, 0x7239394b, 0x944a4ade, 0x984c4cd4, 0xb05858e8, 0x85cfcf4a, 0xbbd0d06b, 0xc5efef2a, 0x4faaaae5, 0xedfbfb16, 0x864343c5, 0x9a4d4dd7, 0x66333355, 0x11858594, 0x8a4545cf, 0xe9f9f910, 0x04020206, 0xfe7f7f81, 0xa05050f0, 0x783c3c44, 0x259f9fba, 0x4ba8a8e3, 0xa25151f3, 0x5da3a3fe, 0x804040c0, 0x058f8f8a, 0x3f9292ad, 0x219d9dbc, 0x70383848, 0xf1f5f504, 0x63bcbcdf, 0x77b6b6c1, 0xafdada75, 0x42212163, 0x20101030, 0xe5ffff1a, 0xfdf3f30e, 0xbfd2d26d, 0x81cdcd4c, 0x180c0c14, 0x26131335, 0xc3ecec2f, 0xbe5f5fe1, 0x359797a2, 0x884444cc, 0x2e171739, 0x93c4c457, 0x55a7a7f2, 0xfc7e7e82, 0x7a3d3d47, 0xc86464ac, 0xba5d5de7, 0x3219192b, 0xe6737395, 0xc06060a0, 0x19818198, 0x9e4f4fd1, 0xa3dcdc7f, 0x44222266, 0x542a2a7e, 0x3b9090ab, 0x0b888883, 0x8c4646ca, 0xc7eeee29, 0x6bb8b8d3, 0x2814143c, 0xa7dede79, 0xbc5e5ee2, 0x160b0b1d, 0xaddbdb76, 0xdbe0e03b, 0x64323256, 0x743a3a4e, 0x140a0a1e, 0x924949db, 0x0c06060a, 0x4824246c, 0xb85c5ce4, 0x9fc2c25d, 0xbdd3d36e, 0x43acacef, 0xc46262a6, 0x399191a8, 0x319595a4, 0xd3e4e437, 0xf279798b, 0xd5e7e732, 0x8bc8c843, 0x6e373759, 0xda6d6db7, 0x018d8d8c, 0xb1d5d564, 0x9c4e4ed2, 0x49a9a9e0, 0xd86c6cb4, 0xac5656fa, 0xf3f4f407, 0xcfeaea25, 0xca6565af, 0xf47a7a8e, 0x47aeaee9, 0x10080818, 0x6fbabad5, 0xf0787888, 0x4a25256f, 0x5c2e2e72, 0x381c1c24, 0x57a6a6f1, 0x73b4b4c7, 0x97c6c651, 0xcbe8e823, 0xa1dddd7c, 0xe874749c, 0x3e1f1f21, 0x964b4bdd, 0x61bdbddc, 0x0d8b8b86, 0x0f8a8a85, 0xe0707090, 0x7c3e3e42, 0x71b5b5c4, 0xcc6666aa, 0x904848d8, 0x06030305, 0xf7f6f601, 0x1c0e0e12, 0xc26161a3, 0x6a35355f, 0xae5757f9, 0x69b9b9d0, 0x17868691, 0x99c1c158, 0x3a1d1d27, 0x279e9eb9, 0xd9e1e138, 0xebf8f813, 0x2b9898b3, 0x22111133, 0xd26969bb, 0xa9d9d970, 0x078e8e89, 0x339494a7, 0x2d9b9bb6, 0x3c1e1e22, 0x15878792, 0xc9e9e920, 0x87cece49, 0xaa5555ff, 0x50282878, 0xa5dfdf7a, 0x038c8c8f, 0x59a1a1f8, 0x09898980, 0x1a0d0d17, 0x65bfbfda, 0xd7e6e631, 0x844242c6, 0xd06868b8, 0x824141c3, 0x299999b0, 0x5a2d2d77, 0x1e0f0f11, 0x7bb0b0cb, 0xa85454fc, 0x6dbbbbd6, 0x2c16163a];
    var T2 = [0xa5c66363, 0x84f87c7c, 0x99ee7777, 0x8df67b7b, 0x0dfff2f2, 0xbdd66b6b, 0xb1de6f6f, 0x5491c5c5, 0x50603030, 0x03020101, 0xa9ce6767, 0x7d562b2b, 0x19e7fefe, 0x62b5d7d7, 0xe64dabab, 0x9aec7676, 0x458fcaca, 0x9d1f8282, 0x4089c9c9, 0x87fa7d7d, 0x15effafa, 0xebb25959, 0xc98e4747, 0x0bfbf0f0, 0xec41adad, 0x67b3d4d4, 0xfd5fa2a2, 0xea45afaf, 0xbf239c9c, 0xf753a4a4, 0x96e47272, 0x5b9bc0c0, 0xc275b7b7, 0x1ce1fdfd, 0xae3d9393, 0x6a4c2626, 0x5a6c3636, 0x417e3f3f, 0x02f5f7f7, 0x4f83cccc, 0x5c683434, 0xf451a5a5, 0x34d1e5e5, 0x08f9f1f1, 0x93e27171, 0x73abd8d8, 0x53623131, 0x3f2a1515, 0x0c080404, 0x5295c7c7, 0x65462323, 0x5e9dc3c3, 0x28301818, 0xa1379696, 0x0f0a0505, 0xb52f9a9a, 0x090e0707, 0x36241212, 0x9b1b8080, 0x3ddfe2e2, 0x26cdebeb, 0x694e2727, 0xcd7fb2b2, 0x9fea7575, 0x1b120909, 0x9e1d8383, 0x74582c2c, 0x2e341a1a, 0x2d361b1b, 0xb2dc6e6e, 0xeeb45a5a, 0xfb5ba0a0, 0xf6a45252, 0x4d763b3b, 0x61b7d6d6, 0xce7db3b3, 0x7b522929, 0x3edde3e3, 0x715e2f2f, 0x97138484, 0xf5a65353, 0x68b9d1d1, 0x00000000, 0x2cc1eded, 0x60402020, 0x1fe3fcfc, 0xc879b1b1, 0xedb65b5b, 0xbed46a6a, 0x468dcbcb, 0xd967bebe, 0x4b723939, 0xde944a4a, 0xd4984c4c, 0xe8b05858, 0x4a85cfcf, 0x6bbbd0d0, 0x2ac5efef, 0xe54faaaa, 0x16edfbfb, 0xc5864343, 0xd79a4d4d, 0x55663333, 0x94118585, 0xcf8a4545, 0x10e9f9f9, 0x06040202, 0x81fe7f7f, 0xf0a05050, 0x44783c3c, 0xba259f9f, 0xe34ba8a8, 0xf3a25151, 0xfe5da3a3, 0xc0804040, 0x8a058f8f, 0xad3f9292, 0xbc219d9d, 0x48703838, 0x04f1f5f5, 0xdf63bcbc, 0xc177b6b6, 0x75afdada, 0x63422121, 0x30201010, 0x1ae5ffff, 0x0efdf3f3, 0x6dbfd2d2, 0x4c81cdcd, 0x14180c0c, 0x35261313, 0x2fc3ecec, 0xe1be5f5f, 0xa2359797, 0xcc884444, 0x392e1717, 0x5793c4c4, 0xf255a7a7, 0x82fc7e7e, 0x477a3d3d, 0xacc86464, 0xe7ba5d5d, 0x2b321919, 0x95e67373, 0xa0c06060, 0x98198181, 0xd19e4f4f, 0x7fa3dcdc, 0x66442222, 0x7e542a2a, 0xab3b9090, 0x830b8888, 0xca8c4646, 0x29c7eeee, 0xd36bb8b8, 0x3c281414, 0x79a7dede, 0xe2bc5e5e, 0x1d160b0b, 0x76addbdb, 0x3bdbe0e0, 0x56643232, 0x4e743a3a, 0x1e140a0a, 0xdb924949, 0x0a0c0606, 0x6c482424, 0xe4b85c5c, 0x5d9fc2c2, 0x6ebdd3d3, 0xef43acac, 0xa6c46262, 0xa8399191, 0xa4319595, 0x37d3e4e4, 0x8bf27979, 0x32d5e7e7, 0x438bc8c8, 0x596e3737, 0xb7da6d6d, 0x8c018d8d, 0x64b1d5d5, 0xd29c4e4e, 0xe049a9a9, 0xb4d86c6c, 0xfaac5656, 0x07f3f4f4, 0x25cfeaea, 0xafca6565, 0x8ef47a7a, 0xe947aeae, 0x18100808, 0xd56fbaba, 0x88f07878, 0x6f4a2525, 0x725c2e2e, 0x24381c1c, 0xf157a6a6, 0xc773b4b4, 0x5197c6c6, 0x23cbe8e8, 0x7ca1dddd, 0x9ce87474, 0x213e1f1f, 0xdd964b4b, 0xdc61bdbd, 0x860d8b8b, 0x850f8a8a, 0x90e07070, 0x427c3e3e, 0xc471b5b5, 0xaacc6666, 0xd8904848, 0x05060303, 0x01f7f6f6, 0x121c0e0e, 0xa3c26161, 0x5f6a3535, 0xf9ae5757, 0xd069b9b9, 0x91178686, 0x5899c1c1, 0x273a1d1d, 0xb9279e9e, 0x38d9e1e1, 0x13ebf8f8, 0xb32b9898, 0x33221111, 0xbbd26969, 0x70a9d9d9, 0x89078e8e, 0xa7339494, 0xb62d9b9b, 0x223c1e1e, 0x92158787, 0x20c9e9e9, 0x4987cece, 0xffaa5555, 0x78502828, 0x7aa5dfdf, 0x8f038c8c, 0xf859a1a1, 0x80098989, 0x171a0d0d, 0xda65bfbf, 0x31d7e6e6, 0xc6844242, 0xb8d06868, 0xc3824141, 0xb0299999, 0x775a2d2d, 0x111e0f0f, 0xcb7bb0b0, 0xfca85454, 0xd66dbbbb, 0x3a2c1616];
    var T3 = [0x63a5c663, 0x7c84f87c, 0x7799ee77, 0x7b8df67b, 0xf20dfff2, 0x6bbdd66b, 0x6fb1de6f, 0xc55491c5, 0x30506030, 0x01030201, 0x67a9ce67, 0x2b7d562b, 0xfe19e7fe, 0xd762b5d7, 0xabe64dab, 0x769aec76, 0xca458fca, 0x829d1f82, 0xc94089c9, 0x7d87fa7d, 0xfa15effa, 0x59ebb259, 0x47c98e47, 0xf00bfbf0, 0xadec41ad, 0xd467b3d4, 0xa2fd5fa2, 0xafea45af, 0x9cbf239c, 0xa4f753a4, 0x7296e472, 0xc05b9bc0, 0xb7c275b7, 0xfd1ce1fd, 0x93ae3d93, 0x266a4c26, 0x365a6c36, 0x3f417e3f, 0xf702f5f7, 0xcc4f83cc, 0x345c6834, 0xa5f451a5, 0xe534d1e5, 0xf108f9f1, 0x7193e271, 0xd873abd8, 0x31536231, 0x153f2a15, 0x040c0804, 0xc75295c7, 0x23654623, 0xc35e9dc3, 0x18283018, 0x96a13796, 0x050f0a05, 0x9ab52f9a, 0x07090e07, 0x12362412, 0x809b1b80, 0xe23ddfe2, 0xeb26cdeb, 0x27694e27, 0xb2cd7fb2, 0x759fea75, 0x091b1209, 0x839e1d83, 0x2c74582c, 0x1a2e341a, 0x1b2d361b, 0x6eb2dc6e, 0x5aeeb45a, 0xa0fb5ba0, 0x52f6a452, 0x3b4d763b, 0xd661b7d6, 0xb3ce7db3, 0x297b5229, 0xe33edde3, 0x2f715e2f, 0x84971384, 0x53f5a653, 0xd168b9d1, 0x00000000, 0xed2cc1ed, 0x20604020, 0xfc1fe3fc, 0xb1c879b1, 0x5bedb65b, 0x6abed46a, 0xcb468dcb, 0xbed967be, 0x394b7239, 0x4ade944a, 0x4cd4984c, 0x58e8b058, 0xcf4a85cf, 0xd06bbbd0, 0xef2ac5ef, 0xaae54faa, 0xfb16edfb, 0x43c58643, 0x4dd79a4d, 0x33556633, 0x85941185, 0x45cf8a45, 0xf910e9f9, 0x02060402, 0x7f81fe7f, 0x50f0a050, 0x3c44783c, 0x9fba259f, 0xa8e34ba8, 0x51f3a251, 0xa3fe5da3, 0x40c08040, 0x8f8a058f, 0x92ad3f92, 0x9dbc219d, 0x38487038, 0xf504f1f5, 0xbcdf63bc, 0xb6c177b6, 0xda75afda, 0x21634221, 0x10302010, 0xff1ae5ff, 0xf30efdf3, 0xd26dbfd2, 0xcd4c81cd, 0x0c14180c, 0x13352613, 0xec2fc3ec, 0x5fe1be5f, 0x97a23597, 0x44cc8844, 0x17392e17, 0xc45793c4, 0xa7f255a7, 0x7e82fc7e, 0x3d477a3d, 0x64acc864, 0x5de7ba5d, 0x192b3219, 0x7395e673, 0x60a0c060, 0x81981981, 0x4fd19e4f, 0xdc7fa3dc, 0x22664422, 0x2a7e542a, 0x90ab3b90, 0x88830b88, 0x46ca8c46, 0xee29c7ee, 0xb8d36bb8, 0x143c2814, 0xde79a7de, 0x5ee2bc5e, 0x0b1d160b, 0xdb76addb, 0xe03bdbe0, 0x32566432, 0x3a4e743a, 0x0a1e140a, 0x49db9249, 0x060a0c06, 0x246c4824, 0x5ce4b85c, 0xc25d9fc2, 0xd36ebdd3, 0xacef43ac, 0x62a6c462, 0x91a83991, 0x95a43195, 0xe437d3e4, 0x798bf279, 0xe732d5e7, 0xc8438bc8, 0x37596e37, 0x6db7da6d, 0x8d8c018d, 0xd564b1d5, 0x4ed29c4e, 0xa9e049a9, 0x6cb4d86c, 0x56faac56, 0xf407f3f4, 0xea25cfea, 0x65afca65, 0x7a8ef47a, 0xaee947ae, 0x08181008, 0xbad56fba, 0x7888f078, 0x256f4a25, 0x2e725c2e, 0x1c24381c, 0xa6f157a6, 0xb4c773b4, 0xc65197c6, 0xe823cbe8, 0xdd7ca1dd, 0x749ce874, 0x1f213e1f, 0x4bdd964b, 0xbddc61bd, 0x8b860d8b, 0x8a850f8a, 0x7090e070, 0x3e427c3e, 0xb5c471b5, 0x66aacc66, 0x48d89048, 0x03050603, 0xf601f7f6, 0x0e121c0e, 0x61a3c261, 0x355f6a35, 0x57f9ae57, 0xb9d069b9, 0x86911786, 0xc15899c1, 0x1d273a1d, 0x9eb9279e, 0xe138d9e1, 0xf813ebf8, 0x98b32b98, 0x11332211, 0x69bbd269, 0xd970a9d9, 0x8e89078e, 0x94a73394, 0x9bb62d9b, 0x1e223c1e, 0x87921587, 0xe920c9e9, 0xce4987ce, 0x55ffaa55, 0x28785028, 0xdf7aa5df, 0x8c8f038c, 0xa1f859a1, 0x89800989, 0x0d171a0d, 0xbfda65bf, 0xe631d7e6, 0x42c68442, 0x68b8d068, 0x41c38241, 0x99b02999, 0x2d775a2d, 0x0f111e0f, 0xb0cb7bb0, 0x54fca854, 0xbbd66dbb, 0x163a2c16];
    var T4 = [0x6363a5c6, 0x7c7c84f8, 0x777799ee, 0x7b7b8df6, 0xf2f20dff, 0x6b6bbdd6, 0x6f6fb1de, 0xc5c55491, 0x30305060, 0x01010302, 0x6767a9ce, 0x2b2b7d56, 0xfefe19e7, 0xd7d762b5, 0xababe64d, 0x76769aec, 0xcaca458f, 0x82829d1f, 0xc9c94089, 0x7d7d87fa, 0xfafa15ef, 0x5959ebb2, 0x4747c98e, 0xf0f00bfb, 0xadadec41, 0xd4d467b3, 0xa2a2fd5f, 0xafafea45, 0x9c9cbf23, 0xa4a4f753, 0x727296e4, 0xc0c05b9b, 0xb7b7c275, 0xfdfd1ce1, 0x9393ae3d, 0x26266a4c, 0x36365a6c, 0x3f3f417e, 0xf7f702f5, 0xcccc4f83, 0x34345c68, 0xa5a5f451, 0xe5e534d1, 0xf1f108f9, 0x717193e2, 0xd8d873ab, 0x31315362, 0x15153f2a, 0x04040c08, 0xc7c75295, 0x23236546, 0xc3c35e9d, 0x18182830, 0x9696a137, 0x05050f0a, 0x9a9ab52f, 0x0707090e, 0x12123624, 0x80809b1b, 0xe2e23ddf, 0xebeb26cd, 0x2727694e, 0xb2b2cd7f, 0x75759fea, 0x09091b12, 0x83839e1d, 0x2c2c7458, 0x1a1a2e34, 0x1b1b2d36, 0x6e6eb2dc, 0x5a5aeeb4, 0xa0a0fb5b, 0x5252f6a4, 0x3b3b4d76, 0xd6d661b7, 0xb3b3ce7d, 0x29297b52, 0xe3e33edd, 0x2f2f715e, 0x84849713, 0x5353f5a6, 0xd1d168b9, 0x00000000, 0xeded2cc1, 0x20206040, 0xfcfc1fe3, 0xb1b1c879, 0x5b5bedb6, 0x6a6abed4, 0xcbcb468d, 0xbebed967, 0x39394b72, 0x4a4ade94, 0x4c4cd498, 0x5858e8b0, 0xcfcf4a85, 0xd0d06bbb, 0xefef2ac5, 0xaaaae54f, 0xfbfb16ed, 0x4343c586, 0x4d4dd79a, 0x33335566, 0x85859411, 0x4545cf8a, 0xf9f910e9, 0x02020604, 0x7f7f81fe, 0x5050f0a0, 0x3c3c4478, 0x9f9fba25, 0xa8a8e34b, 0x5151f3a2, 0xa3a3fe5d, 0x4040c080, 0x8f8f8a05, 0x9292ad3f, 0x9d9dbc21, 0x38384870, 0xf5f504f1, 0xbcbcdf63, 0xb6b6c177, 0xdada75af, 0x21216342, 0x10103020, 0xffff1ae5, 0xf3f30efd, 0xd2d26dbf, 0xcdcd4c81, 0x0c0c1418, 0x13133526, 0xecec2fc3, 0x5f5fe1be, 0x9797a235, 0x4444cc88, 0x1717392e, 0xc4c45793, 0xa7a7f255, 0x7e7e82fc, 0x3d3d477a, 0x6464acc8, 0x5d5de7ba, 0x19192b32, 0x737395e6, 0x6060a0c0, 0x81819819, 0x4f4fd19e, 0xdcdc7fa3, 0x22226644, 0x2a2a7e54, 0x9090ab3b, 0x8888830b, 0x4646ca8c, 0xeeee29c7, 0xb8b8d36b, 0x14143c28, 0xdede79a7, 0x5e5ee2bc, 0x0b0b1d16, 0xdbdb76ad, 0xe0e03bdb, 0x32325664, 0x3a3a4e74, 0x0a0a1e14, 0x4949db92, 0x06060a0c, 0x24246c48, 0x5c5ce4b8, 0xc2c25d9f, 0xd3d36ebd, 0xacacef43, 0x6262a6c4, 0x9191a839, 0x9595a431, 0xe4e437d3, 0x79798bf2, 0xe7e732d5, 0xc8c8438b, 0x3737596e, 0x6d6db7da, 0x8d8d8c01, 0xd5d564b1, 0x4e4ed29c, 0xa9a9e049, 0x6c6cb4d8, 0x5656faac, 0xf4f407f3, 0xeaea25cf, 0x6565afca, 0x7a7a8ef4, 0xaeaee947, 0x08081810, 0xbabad56f, 0x787888f0, 0x25256f4a, 0x2e2e725c, 0x1c1c2438, 0xa6a6f157, 0xb4b4c773, 0xc6c65197, 0xe8e823cb, 0xdddd7ca1, 0x74749ce8, 0x1f1f213e, 0x4b4bdd96, 0xbdbddc61, 0x8b8b860d, 0x8a8a850f, 0x707090e0, 0x3e3e427c, 0xb5b5c471, 0x6666aacc, 0x4848d890, 0x03030506, 0xf6f601f7, 0x0e0e121c, 0x6161a3c2, 0x35355f6a, 0x5757f9ae, 0xb9b9d069, 0x86869117, 0xc1c15899, 0x1d1d273a, 0x9e9eb927, 0xe1e138d9, 0xf8f813eb, 0x9898b32b, 0x11113322, 0x6969bbd2, 0xd9d970a9, 0x8e8e8907, 0x9494a733, 0x9b9bb62d, 0x1e1e223c, 0x87879215, 0xe9e920c9, 0xcece4987, 0x5555ffaa, 0x28287850, 0xdfdf7aa5, 0x8c8c8f03, 0xa1a1f859, 0x89898009, 0x0d0d171a, 0xbfbfda65, 0xe6e631d7, 0x4242c684, 0x6868b8d0, 0x4141c382, 0x9999b029, 0x2d2d775a, 0x0f0f111e, 0xb0b0cb7b, 0x5454fca8, 0xbbbbd66d, 0x16163a2c];

    // Transformations for decryption
    var T5 = [0x51f4a750, 0x7e416553, 0x1a17a4c3, 0x3a275e96, 0x3bab6bcb, 0x1f9d45f1, 0xacfa58ab, 0x4be30393, 0x2030fa55, 0xad766df6, 0x88cc7691, 0xf5024c25, 0x4fe5d7fc, 0xc52acbd7, 0x26354480, 0xb562a38f, 0xdeb15a49, 0x25ba1b67, 0x45ea0e98, 0x5dfec0e1, 0xc32f7502, 0x814cf012, 0x8d4697a3, 0x6bd3f9c6, 0x038f5fe7, 0x15929c95, 0xbf6d7aeb, 0x955259da, 0xd4be832d, 0x587421d3, 0x49e06929, 0x8ec9c844, 0x75c2896a, 0xf48e7978, 0x99583e6b, 0x27b971dd, 0xbee14fb6, 0xf088ad17, 0xc920ac66, 0x7dce3ab4, 0x63df4a18, 0xe51a3182, 0x97513360, 0x62537f45, 0xb16477e0, 0xbb6bae84, 0xfe81a01c, 0xf9082b94, 0x70486858, 0x8f45fd19, 0x94de6c87, 0x527bf8b7, 0xab73d323, 0x724b02e2, 0xe31f8f57, 0x6655ab2a, 0xb2eb2807, 0x2fb5c203, 0x86c57b9a, 0xd33708a5, 0x302887f2, 0x23bfa5b2, 0x02036aba, 0xed16825c, 0x8acf1c2b, 0xa779b492, 0xf307f2f0, 0x4e69e2a1, 0x65daf4cd, 0x0605bed5, 0xd134621f, 0xc4a6fe8a, 0x342e539d, 0xa2f355a0, 0x058ae132, 0xa4f6eb75, 0x0b83ec39, 0x4060efaa, 0x5e719f06, 0xbd6e1051, 0x3e218af9, 0x96dd063d, 0xdd3e05ae, 0x4de6bd46, 0x91548db5, 0x71c45d05, 0x0406d46f, 0x605015ff, 0x1998fb24, 0xd6bde997, 0x894043cc, 0x67d99e77, 0xb0e842bd, 0x07898b88, 0xe7195b38, 0x79c8eedb, 0xa17c0a47, 0x7c420fe9, 0xf8841ec9, 0x00000000, 0x09808683, 0x322bed48, 0x1e1170ac, 0x6c5a724e, 0xfd0efffb, 0x0f853856, 0x3daed51e, 0x362d3927, 0x0a0fd964, 0x685ca621, 0x9b5b54d1, 0x24362e3a, 0x0c0a67b1, 0x9357e70f, 0xb4ee96d2, 0x1b9b919e, 0x80c0c54f, 0x61dc20a2, 0x5a774b69, 0x1c121a16, 0xe293ba0a, 0xc0a02ae5, 0x3c22e043, 0x121b171d, 0x0e090d0b, 0xf28bc7ad, 0x2db6a8b9, 0x141ea9c8, 0x57f11985, 0xaf75074c, 0xee99ddbb, 0xa37f60fd, 0xf701269f, 0x5c72f5bc, 0x44663bc5, 0x5bfb7e34, 0x8b432976, 0xcb23c6dc, 0xb6edfc68, 0xb8e4f163, 0xd731dcca, 0x42638510, 0x13972240, 0x84c61120, 0x854a247d, 0xd2bb3df8, 0xaef93211, 0xc729a16d, 0x1d9e2f4b, 0xdcb230f3, 0x0d8652ec, 0x77c1e3d0, 0x2bb3166c, 0xa970b999, 0x119448fa, 0x47e96422, 0xa8fc8cc4, 0xa0f03f1a, 0x567d2cd8, 0x223390ef, 0x87494ec7, 0xd938d1c1, 0x8ccaa2fe, 0x98d40b36, 0xa6f581cf, 0xa57ade28, 0xdab78e26, 0x3fadbfa4, 0x2c3a9de4, 0x5078920d, 0x6a5fcc9b, 0x547e4662, 0xf68d13c2, 0x90d8b8e8, 0x2e39f75e, 0x82c3aff5, 0x9f5d80be, 0x69d0937c, 0x6fd52da9, 0xcf2512b3, 0xc8ac993b, 0x10187da7, 0xe89c636e, 0xdb3bbb7b, 0xcd267809, 0x6e5918f4, 0xec9ab701, 0x834f9aa8, 0xe6956e65, 0xaaffe67e, 0x21bccf08, 0xef15e8e6, 0xbae79bd9, 0x4a6f36ce, 0xea9f09d4, 0x29b07cd6, 0x31a4b2af, 0x2a3f2331, 0xc6a59430, 0x35a266c0, 0x744ebc37, 0xfc82caa6, 0xe090d0b0, 0x33a7d815, 0xf104984a, 0x41ecdaf7, 0x7fcd500e, 0x1791f62f, 0x764dd68d, 0x43efb04d, 0xccaa4d54, 0xe49604df, 0x9ed1b5e3, 0x4c6a881b, 0xc12c1fb8, 0x4665517f, 0x9d5eea04, 0x018c355d, 0xfa877473, 0xfb0b412e, 0xb3671d5a, 0x92dbd252, 0xe9105633, 0x6dd64713, 0x9ad7618c, 0x37a10c7a, 0x59f8148e, 0xeb133c89, 0xcea927ee, 0xb761c935, 0xe11ce5ed, 0x7a47b13c, 0x9cd2df59, 0x55f2733f, 0x1814ce79, 0x73c737bf, 0x53f7cdea, 0x5ffdaa5b, 0xdf3d6f14, 0x7844db86, 0xcaaff381, 0xb968c43e, 0x3824342c, 0xc2a3405f, 0x161dc372, 0xbce2250c, 0x283c498b, 0xff0d9541, 0x39a80171, 0x080cb3de, 0xd8b4e49c, 0x6456c190, 0x7bcb8461, 0xd532b670, 0x486c5c74, 0xd0b85742];
    var T6 = [0x5051f4a7, 0x537e4165, 0xc31a17a4, 0x963a275e, 0xcb3bab6b, 0xf11f9d45, 0xabacfa58, 0x934be303, 0x552030fa, 0xf6ad766d, 0x9188cc76, 0x25f5024c, 0xfc4fe5d7, 0xd7c52acb, 0x80263544, 0x8fb562a3, 0x49deb15a, 0x6725ba1b, 0x9845ea0e, 0xe15dfec0, 0x02c32f75, 0x12814cf0, 0xa38d4697, 0xc66bd3f9, 0xe7038f5f, 0x9515929c, 0xebbf6d7a, 0xda955259, 0x2dd4be83, 0xd3587421, 0x2949e069, 0x448ec9c8, 0x6a75c289, 0x78f48e79, 0x6b99583e, 0xdd27b971, 0xb6bee14f, 0x17f088ad, 0x66c920ac, 0xb47dce3a, 0x1863df4a, 0x82e51a31, 0x60975133, 0x4562537f, 0xe0b16477, 0x84bb6bae, 0x1cfe81a0, 0x94f9082b, 0x58704868, 0x198f45fd, 0x8794de6c, 0xb7527bf8, 0x23ab73d3, 0xe2724b02, 0x57e31f8f, 0x2a6655ab, 0x07b2eb28, 0x032fb5c2, 0x9a86c57b, 0xa5d33708, 0xf2302887, 0xb223bfa5, 0xba02036a, 0x5ced1682, 0x2b8acf1c, 0x92a779b4, 0xf0f307f2, 0xa14e69e2, 0xcd65daf4, 0xd50605be, 0x1fd13462, 0x8ac4a6fe, 0x9d342e53, 0xa0a2f355, 0x32058ae1, 0x75a4f6eb, 0x390b83ec, 0xaa4060ef, 0x065e719f, 0x51bd6e10, 0xf93e218a, 0x3d96dd06, 0xaedd3e05, 0x464de6bd, 0xb591548d, 0x0571c45d, 0x6f0406d4, 0xff605015, 0x241998fb, 0x97d6bde9, 0xcc894043, 0x7767d99e, 0xbdb0e842, 0x8807898b, 0x38e7195b, 0xdb79c8ee, 0x47a17c0a, 0xe97c420f, 0xc9f8841e, 0x00000000, 0x83098086, 0x48322bed, 0xac1e1170, 0x4e6c5a72, 0xfbfd0eff, 0x560f8538, 0x1e3daed5, 0x27362d39, 0x640a0fd9, 0x21685ca6, 0xd19b5b54, 0x3a24362e, 0xb10c0a67, 0x0f9357e7, 0xd2b4ee96, 0x9e1b9b91, 0x4f80c0c5, 0xa261dc20, 0x695a774b, 0x161c121a, 0x0ae293ba, 0xe5c0a02a, 0x433c22e0, 0x1d121b17, 0x0b0e090d, 0xadf28bc7, 0xb92db6a8, 0xc8141ea9, 0x8557f119, 0x4caf7507, 0xbbee99dd, 0xfda37f60, 0x9ff70126, 0xbc5c72f5, 0xc544663b, 0x345bfb7e, 0x768b4329, 0xdccb23c6, 0x68b6edfc, 0x63b8e4f1, 0xcad731dc, 0x10426385, 0x40139722, 0x2084c611, 0x7d854a24, 0xf8d2bb3d, 0x11aef932, 0x6dc729a1, 0x4b1d9e2f, 0xf3dcb230, 0xec0d8652, 0xd077c1e3, 0x6c2bb316, 0x99a970b9, 0xfa119448, 0x2247e964, 0xc4a8fc8c, 0x1aa0f03f, 0xd8567d2c, 0xef223390, 0xc787494e, 0xc1d938d1, 0xfe8ccaa2, 0x3698d40b, 0xcfa6f581, 0x28a57ade, 0x26dab78e, 0xa43fadbf, 0xe42c3a9d, 0x0d507892, 0x9b6a5fcc, 0x62547e46, 0xc2f68d13, 0xe890d8b8, 0x5e2e39f7, 0xf582c3af, 0xbe9f5d80, 0x7c69d093, 0xa96fd52d, 0xb3cf2512, 0x3bc8ac99, 0xa710187d, 0x6ee89c63, 0x7bdb3bbb, 0x09cd2678, 0xf46e5918, 0x01ec9ab7, 0xa8834f9a, 0x65e6956e, 0x7eaaffe6, 0x0821bccf, 0xe6ef15e8, 0xd9bae79b, 0xce4a6f36, 0xd4ea9f09, 0xd629b07c, 0xaf31a4b2, 0x312a3f23, 0x30c6a594, 0xc035a266, 0x37744ebc, 0xa6fc82ca, 0xb0e090d0, 0x1533a7d8, 0x4af10498, 0xf741ecda, 0x0e7fcd50, 0x2f1791f6, 0x8d764dd6, 0x4d43efb0, 0x54ccaa4d, 0xdfe49604, 0xe39ed1b5, 0x1b4c6a88, 0xb8c12c1f, 0x7f466551, 0x049d5eea, 0x5d018c35, 0x73fa8774, 0x2efb0b41, 0x5ab3671d, 0x5292dbd2, 0x33e91056, 0x136dd647, 0x8c9ad761, 0x7a37a10c, 0x8e59f814, 0x89eb133c, 0xeecea927, 0x35b761c9, 0xede11ce5, 0x3c7a47b1, 0x599cd2df, 0x3f55f273, 0x791814ce, 0xbf73c737, 0xea53f7cd, 0x5b5ffdaa, 0x14df3d6f, 0x867844db, 0x81caaff3, 0x3eb968c4, 0x2c382434, 0x5fc2a340, 0x72161dc3, 0x0cbce225, 0x8b283c49, 0x41ff0d95, 0x7139a801, 0xde080cb3, 0x9cd8b4e4, 0x906456c1, 0x617bcb84, 0x70d532b6, 0x74486c5c, 0x42d0b857];
    var T7 = [0xa75051f4, 0x65537e41, 0xa4c31a17, 0x5e963a27, 0x6bcb3bab, 0x45f11f9d, 0x58abacfa, 0x03934be3, 0xfa552030, 0x6df6ad76, 0x769188cc, 0x4c25f502, 0xd7fc4fe5, 0xcbd7c52a, 0x44802635, 0xa38fb562, 0x5a49deb1, 0x1b6725ba, 0x0e9845ea, 0xc0e15dfe, 0x7502c32f, 0xf012814c, 0x97a38d46, 0xf9c66bd3, 0x5fe7038f, 0x9c951592, 0x7aebbf6d, 0x59da9552, 0x832dd4be, 0x21d35874, 0x692949e0, 0xc8448ec9, 0x896a75c2, 0x7978f48e, 0x3e6b9958, 0x71dd27b9, 0x4fb6bee1, 0xad17f088, 0xac66c920, 0x3ab47dce, 0x4a1863df, 0x3182e51a, 0x33609751, 0x7f456253, 0x77e0b164, 0xae84bb6b, 0xa01cfe81, 0x2b94f908, 0x68587048, 0xfd198f45, 0x6c8794de, 0xf8b7527b, 0xd323ab73, 0x02e2724b, 0x8f57e31f, 0xab2a6655, 0x2807b2eb, 0xc2032fb5, 0x7b9a86c5, 0x08a5d337, 0x87f23028, 0xa5b223bf, 0x6aba0203, 0x825ced16, 0x1c2b8acf, 0xb492a779, 0xf2f0f307, 0xe2a14e69, 0xf4cd65da, 0xbed50605, 0x621fd134, 0xfe8ac4a6, 0x539d342e, 0x55a0a2f3, 0xe132058a, 0xeb75a4f6, 0xec390b83, 0xefaa4060, 0x9f065e71, 0x1051bd6e, 0x8af93e21, 0x063d96dd, 0x05aedd3e, 0xbd464de6, 0x8db59154, 0x5d0571c4, 0xd46f0406, 0x15ff6050, 0xfb241998, 0xe997d6bd, 0x43cc8940, 0x9e7767d9, 0x42bdb0e8, 0x8b880789, 0x5b38e719, 0xeedb79c8, 0x0a47a17c, 0x0fe97c42, 0x1ec9f884, 0x00000000, 0x86830980, 0xed48322b, 0x70ac1e11, 0x724e6c5a, 0xfffbfd0e, 0x38560f85, 0xd51e3dae, 0x3927362d, 0xd9640a0f, 0xa621685c, 0x54d19b5b, 0x2e3a2436, 0x67b10c0a, 0xe70f9357, 0x96d2b4ee, 0x919e1b9b, 0xc54f80c0, 0x20a261dc, 0x4b695a77, 0x1a161c12, 0xba0ae293, 0x2ae5c0a0, 0xe0433c22, 0x171d121b, 0x0d0b0e09, 0xc7adf28b, 0xa8b92db6, 0xa9c8141e, 0x198557f1, 0x074caf75, 0xddbbee99, 0x60fda37f, 0x269ff701, 0xf5bc5c72, 0x3bc54466, 0x7e345bfb, 0x29768b43, 0xc6dccb23, 0xfc68b6ed, 0xf163b8e4, 0xdccad731, 0x85104263, 0x22401397, 0x112084c6, 0x247d854a, 0x3df8d2bb, 0x3211aef9, 0xa16dc729, 0x2f4b1d9e, 0x30f3dcb2, 0x52ec0d86, 0xe3d077c1, 0x166c2bb3, 0xb999a970, 0x48fa1194, 0x642247e9, 0x8cc4a8fc, 0x3f1aa0f0, 0x2cd8567d, 0x90ef2233, 0x4ec78749, 0xd1c1d938, 0xa2fe8cca, 0x0b3698d4, 0x81cfa6f5, 0xde28a57a, 0x8e26dab7, 0xbfa43fad, 0x9de42c3a, 0x920d5078, 0xcc9b6a5f, 0x4662547e, 0x13c2f68d, 0xb8e890d8, 0xf75e2e39, 0xaff582c3, 0x80be9f5d, 0x937c69d0, 0x2da96fd5, 0x12b3cf25, 0x993bc8ac, 0x7da71018, 0x636ee89c, 0xbb7bdb3b, 0x7809cd26, 0x18f46e59, 0xb701ec9a, 0x9aa8834f, 0x6e65e695, 0xe67eaaff, 0xcf0821bc, 0xe8e6ef15, 0x9bd9bae7, 0x36ce4a6f, 0x09d4ea9f, 0x7cd629b0, 0xb2af31a4, 0x23312a3f, 0x9430c6a5, 0x66c035a2, 0xbc37744e, 0xcaa6fc82, 0xd0b0e090, 0xd81533a7, 0x984af104, 0xdaf741ec, 0x500e7fcd, 0xf62f1791, 0xd68d764d, 0xb04d43ef, 0x4d54ccaa, 0x04dfe496, 0xb5e39ed1, 0x881b4c6a, 0x1fb8c12c, 0x517f4665, 0xea049d5e, 0x355d018c, 0x7473fa87, 0x412efb0b, 0x1d5ab367, 0xd25292db, 0x5633e910, 0x47136dd6, 0x618c9ad7, 0x0c7a37a1, 0x148e59f8, 0x3c89eb13, 0x27eecea9, 0xc935b761, 0xe5ede11c, 0xb13c7a47, 0xdf599cd2, 0x733f55f2, 0xce791814, 0x37bf73c7, 0xcdea53f7, 0xaa5b5ffd, 0x6f14df3d, 0xdb867844, 0xf381caaf, 0xc43eb968, 0x342c3824, 0x405fc2a3, 0xc372161d, 0x250cbce2, 0x498b283c, 0x9541ff0d, 0x017139a8, 0xb3de080c, 0xe49cd8b4, 0xc1906456, 0x84617bcb, 0xb670d532, 0x5c74486c, 0x5742d0b8];
    var T8 = [0xf4a75051, 0x4165537e, 0x17a4c31a, 0x275e963a, 0xab6bcb3b, 0x9d45f11f, 0xfa58abac, 0xe303934b, 0x30fa5520, 0x766df6ad, 0xcc769188, 0x024c25f5, 0xe5d7fc4f, 0x2acbd7c5, 0x35448026, 0x62a38fb5, 0xb15a49de, 0xba1b6725, 0xea0e9845, 0xfec0e15d, 0x2f7502c3, 0x4cf01281, 0x4697a38d, 0xd3f9c66b, 0x8f5fe703, 0x929c9515, 0x6d7aebbf, 0x5259da95, 0xbe832dd4, 0x7421d358, 0xe0692949, 0xc9c8448e, 0xc2896a75, 0x8e7978f4, 0x583e6b99, 0xb971dd27, 0xe14fb6be, 0x88ad17f0, 0x20ac66c9, 0xce3ab47d, 0xdf4a1863, 0x1a3182e5, 0x51336097, 0x537f4562, 0x6477e0b1, 0x6bae84bb, 0x81a01cfe, 0x082b94f9, 0x48685870, 0x45fd198f, 0xde6c8794, 0x7bf8b752, 0x73d323ab, 0x4b02e272, 0x1f8f57e3, 0x55ab2a66, 0xeb2807b2, 0xb5c2032f, 0xc57b9a86, 0x3708a5d3, 0x2887f230, 0xbfa5b223, 0x036aba02, 0x16825ced, 0xcf1c2b8a, 0x79b492a7, 0x07f2f0f3, 0x69e2a14e, 0xdaf4cd65, 0x05bed506, 0x34621fd1, 0xa6fe8ac4, 0x2e539d34, 0xf355a0a2, 0x8ae13205, 0xf6eb75a4, 0x83ec390b, 0x60efaa40, 0x719f065e, 0x6e1051bd, 0x218af93e, 0xdd063d96, 0x3e05aedd, 0xe6bd464d, 0x548db591, 0xc45d0571, 0x06d46f04, 0x5015ff60, 0x98fb2419, 0xbde997d6, 0x4043cc89, 0xd99e7767, 0xe842bdb0, 0x898b8807, 0x195b38e7, 0xc8eedb79, 0x7c0a47a1, 0x420fe97c, 0x841ec9f8, 0x00000000, 0x80868309, 0x2bed4832, 0x1170ac1e, 0x5a724e6c, 0x0efffbfd, 0x8538560f, 0xaed51e3d, 0x2d392736, 0x0fd9640a, 0x5ca62168, 0x5b54d19b, 0x362e3a24, 0x0a67b10c, 0x57e70f93, 0xee96d2b4, 0x9b919e1b, 0xc0c54f80, 0xdc20a261, 0x774b695a, 0x121a161c, 0x93ba0ae2, 0xa02ae5c0, 0x22e0433c, 0x1b171d12, 0x090d0b0e, 0x8bc7adf2, 0xb6a8b92d, 0x1ea9c814, 0xf1198557, 0x75074caf, 0x99ddbbee, 0x7f60fda3, 0x01269ff7, 0x72f5bc5c, 0x663bc544, 0xfb7e345b, 0x4329768b, 0x23c6dccb, 0xedfc68b6, 0xe4f163b8, 0x31dccad7, 0x63851042, 0x97224013, 0xc6112084, 0x4a247d85, 0xbb3df8d2, 0xf93211ae, 0x29a16dc7, 0x9e2f4b1d, 0xb230f3dc, 0x8652ec0d, 0xc1e3d077, 0xb3166c2b, 0x70b999a9, 0x9448fa11, 0xe9642247, 0xfc8cc4a8, 0xf03f1aa0, 0x7d2cd856, 0x3390ef22, 0x494ec787, 0x38d1c1d9, 0xcaa2fe8c, 0xd40b3698, 0xf581cfa6, 0x7ade28a5, 0xb78e26da, 0xadbfa43f, 0x3a9de42c, 0x78920d50, 0x5fcc9b6a, 0x7e466254, 0x8d13c2f6, 0xd8b8e890, 0x39f75e2e, 0xc3aff582, 0x5d80be9f, 0xd0937c69, 0xd52da96f, 0x2512b3cf, 0xac993bc8, 0x187da710, 0x9c636ee8, 0x3bbb7bdb, 0x267809cd, 0x5918f46e, 0x9ab701ec, 0x4f9aa883, 0x956e65e6, 0xffe67eaa, 0xbccf0821, 0x15e8e6ef, 0xe79bd9ba, 0x6f36ce4a, 0x9f09d4ea, 0xb07cd629, 0xa4b2af31, 0x3f23312a, 0xa59430c6, 0xa266c035, 0x4ebc3774, 0x82caa6fc, 0x90d0b0e0, 0xa7d81533, 0x04984af1, 0xecdaf741, 0xcd500e7f, 0x91f62f17, 0x4dd68d76, 0xefb04d43, 0xaa4d54cc, 0x9604dfe4, 0xd1b5e39e, 0x6a881b4c, 0x2c1fb8c1, 0x65517f46, 0x5eea049d, 0x8c355d01, 0x877473fa, 0x0b412efb, 0x671d5ab3, 0xdbd25292, 0x105633e9, 0xd647136d, 0xd7618c9a, 0xa10c7a37, 0xf8148e59, 0x133c89eb, 0xa927eece, 0x61c935b7, 0x1ce5ede1, 0x47b13c7a, 0xd2df599c, 0xf2733f55, 0x14ce7918, 0xc737bf73, 0xf7cdea53, 0xfdaa5b5f, 0x3d6f14df, 0x44db8678, 0xaff381ca, 0x68c43eb9, 0x24342c38, 0xa3405fc2, 0x1dc37216, 0xe2250cbc, 0x3c498b28, 0x0d9541ff, 0xa8017139, 0x0cb3de08, 0xb4e49cd8, 0x56c19064, 0xcb84617b, 0x32b670d5, 0x6c5c7448, 0xb85742d0];

    // Transformations for decryption key expansion
    var U1 = [0x00000000, 0x0e090d0b, 0x1c121a16, 0x121b171d, 0x3824342c, 0x362d3927, 0x24362e3a, 0x2a3f2331, 0x70486858, 0x7e416553, 0x6c5a724e, 0x62537f45, 0x486c5c74, 0x4665517f, 0x547e4662, 0x5a774b69, 0xe090d0b0, 0xee99ddbb, 0xfc82caa6, 0xf28bc7ad, 0xd8b4e49c, 0xd6bde997, 0xc4a6fe8a, 0xcaaff381, 0x90d8b8e8, 0x9ed1b5e3, 0x8ccaa2fe, 0x82c3aff5, 0xa8fc8cc4, 0xa6f581cf, 0xb4ee96d2, 0xbae79bd9, 0xdb3bbb7b, 0xd532b670, 0xc729a16d, 0xc920ac66, 0xe31f8f57, 0xed16825c, 0xff0d9541, 0xf104984a, 0xab73d323, 0xa57ade28, 0xb761c935, 0xb968c43e, 0x9357e70f, 0x9d5eea04, 0x8f45fd19, 0x814cf012, 0x3bab6bcb, 0x35a266c0, 0x27b971dd, 0x29b07cd6, 0x038f5fe7, 0x0d8652ec, 0x1f9d45f1, 0x119448fa, 0x4be30393, 0x45ea0e98, 0x57f11985, 0x59f8148e, 0x73c737bf, 0x7dce3ab4, 0x6fd52da9, 0x61dc20a2, 0xad766df6, 0xa37f60fd, 0xb16477e0, 0xbf6d7aeb, 0x955259da, 0x9b5b54d1, 0x894043cc, 0x87494ec7, 0xdd3e05ae, 0xd33708a5, 0xc12c1fb8, 0xcf2512b3, 0xe51a3182, 0xeb133c89, 0xf9082b94, 0xf701269f, 0x4de6bd46, 0x43efb04d, 0x51f4a750, 0x5ffdaa5b, 0x75c2896a, 0x7bcb8461, 0x69d0937c, 0x67d99e77, 0x3daed51e, 0x33a7d815, 0x21bccf08, 0x2fb5c203, 0x058ae132, 0x0b83ec39, 0x1998fb24, 0x1791f62f, 0x764dd68d, 0x7844db86, 0x6a5fcc9b, 0x6456c190, 0x4e69e2a1, 0x4060efaa, 0x527bf8b7, 0x5c72f5bc, 0x0605bed5, 0x080cb3de, 0x1a17a4c3, 0x141ea9c8, 0x3e218af9, 0x302887f2, 0x223390ef, 0x2c3a9de4, 0x96dd063d, 0x98d40b36, 0x8acf1c2b, 0x84c61120, 0xaef93211, 0xa0f03f1a, 0xb2eb2807, 0xbce2250c, 0xe6956e65, 0xe89c636e, 0xfa877473, 0xf48e7978, 0xdeb15a49, 0xd0b85742, 0xc2a3405f, 0xccaa4d54, 0x41ecdaf7, 0x4fe5d7fc, 0x5dfec0e1, 0x53f7cdea, 0x79c8eedb, 0x77c1e3d0, 0x65daf4cd, 0x6bd3f9c6, 0x31a4b2af, 0x3fadbfa4, 0x2db6a8b9, 0x23bfa5b2, 0x09808683, 0x07898b88, 0x15929c95, 0x1b9b919e, 0xa17c0a47, 0xaf75074c, 0xbd6e1051, 0xb3671d5a, 0x99583e6b, 0x97513360, 0x854a247d, 0x8b432976, 0xd134621f, 0xdf3d6f14, 0xcd267809, 0xc32f7502, 0xe9105633, 0xe7195b38, 0xf5024c25, 0xfb0b412e, 0x9ad7618c, 0x94de6c87, 0x86c57b9a, 0x88cc7691, 0xa2f355a0, 0xacfa58ab, 0xbee14fb6, 0xb0e842bd, 0xea9f09d4, 0xe49604df, 0xf68d13c2, 0xf8841ec9, 0xd2bb3df8, 0xdcb230f3, 0xcea927ee, 0xc0a02ae5, 0x7a47b13c, 0x744ebc37, 0x6655ab2a, 0x685ca621, 0x42638510, 0x4c6a881b, 0x5e719f06, 0x5078920d, 0x0a0fd964, 0x0406d46f, 0x161dc372, 0x1814ce79, 0x322bed48, 0x3c22e043, 0x2e39f75e, 0x2030fa55, 0xec9ab701, 0xe293ba0a, 0xf088ad17, 0xfe81a01c, 0xd4be832d, 0xdab78e26, 0xc8ac993b, 0xc6a59430, 0x9cd2df59, 0x92dbd252, 0x80c0c54f, 0x8ec9c844, 0xa4f6eb75, 0xaaffe67e, 0xb8e4f163, 0xb6edfc68, 0x0c0a67b1, 0x02036aba, 0x10187da7, 0x1e1170ac, 0x342e539d, 0x3a275e96, 0x283c498b, 0x26354480, 0x7c420fe9, 0x724b02e2, 0x605015ff, 0x6e5918f4, 0x44663bc5, 0x4a6f36ce, 0x587421d3, 0x567d2cd8, 0x37a10c7a, 0x39a80171, 0x2bb3166c, 0x25ba1b67, 0x0f853856, 0x018c355d, 0x13972240, 0x1d9e2f4b, 0x47e96422, 0x49e06929, 0x5bfb7e34, 0x55f2733f, 0x7fcd500e, 0x71c45d05, 0x63df4a18, 0x6dd64713, 0xd731dcca, 0xd938d1c1, 0xcb23c6dc, 0xc52acbd7, 0xef15e8e6, 0xe11ce5ed, 0xf307f2f0, 0xfd0efffb, 0xa779b492, 0xa970b999, 0xbb6bae84, 0xb562a38f, 0x9f5d80be, 0x91548db5, 0x834f9aa8, 0x8d4697a3];
    var U2 = [0x00000000, 0x0b0e090d, 0x161c121a, 0x1d121b17, 0x2c382434, 0x27362d39, 0x3a24362e, 0x312a3f23, 0x58704868, 0x537e4165, 0x4e6c5a72, 0x4562537f, 0x74486c5c, 0x7f466551, 0x62547e46, 0x695a774b, 0xb0e090d0, 0xbbee99dd, 0xa6fc82ca, 0xadf28bc7, 0x9cd8b4e4, 0x97d6bde9, 0x8ac4a6fe, 0x81caaff3, 0xe890d8b8, 0xe39ed1b5, 0xfe8ccaa2, 0xf582c3af, 0xc4a8fc8c, 0xcfa6f581, 0xd2b4ee96, 0xd9bae79b, 0x7bdb3bbb, 0x70d532b6, 0x6dc729a1, 0x66c920ac, 0x57e31f8f, 0x5ced1682, 0x41ff0d95, 0x4af10498, 0x23ab73d3, 0x28a57ade, 0x35b761c9, 0x3eb968c4, 0x0f9357e7, 0x049d5eea, 0x198f45fd, 0x12814cf0, 0xcb3bab6b, 0xc035a266, 0xdd27b971, 0xd629b07c, 0xe7038f5f, 0xec0d8652, 0xf11f9d45, 0xfa119448, 0x934be303, 0x9845ea0e, 0x8557f119, 0x8e59f814, 0xbf73c737, 0xb47dce3a, 0xa96fd52d, 0xa261dc20, 0xf6ad766d, 0xfda37f60, 0xe0b16477, 0xebbf6d7a, 0xda955259, 0xd19b5b54, 0xcc894043, 0xc787494e, 0xaedd3e05, 0xa5d33708, 0xb8c12c1f, 0xb3cf2512, 0x82e51a31, 0x89eb133c, 0x94f9082b, 0x9ff70126, 0x464de6bd, 0x4d43efb0, 0x5051f4a7, 0x5b5ffdaa, 0x6a75c289, 0x617bcb84, 0x7c69d093, 0x7767d99e, 0x1e3daed5, 0x1533a7d8, 0x0821bccf, 0x032fb5c2, 0x32058ae1, 0x390b83ec, 0x241998fb, 0x2f1791f6, 0x8d764dd6, 0x867844db, 0x9b6a5fcc, 0x906456c1, 0xa14e69e2, 0xaa4060ef, 0xb7527bf8, 0xbc5c72f5, 0xd50605be, 0xde080cb3, 0xc31a17a4, 0xc8141ea9, 0xf93e218a, 0xf2302887, 0xef223390, 0xe42c3a9d, 0x3d96dd06, 0x3698d40b, 0x2b8acf1c, 0x2084c611, 0x11aef932, 0x1aa0f03f, 0x07b2eb28, 0x0cbce225, 0x65e6956e, 0x6ee89c63, 0x73fa8774, 0x78f48e79, 0x49deb15a, 0x42d0b857, 0x5fc2a340, 0x54ccaa4d, 0xf741ecda, 0xfc4fe5d7, 0xe15dfec0, 0xea53f7cd, 0xdb79c8ee, 0xd077c1e3, 0xcd65daf4, 0xc66bd3f9, 0xaf31a4b2, 0xa43fadbf, 0xb92db6a8, 0xb223bfa5, 0x83098086, 0x8807898b, 0x9515929c, 0x9e1b9b91, 0x47a17c0a, 0x4caf7507, 0x51bd6e10, 0x5ab3671d, 0x6b99583e, 0x60975133, 0x7d854a24, 0x768b4329, 0x1fd13462, 0x14df3d6f, 0x09cd2678, 0x02c32f75, 0x33e91056, 0x38e7195b, 0x25f5024c, 0x2efb0b41, 0x8c9ad761, 0x8794de6c, 0x9a86c57b, 0x9188cc76, 0xa0a2f355, 0xabacfa58, 0xb6bee14f, 0xbdb0e842, 0xd4ea9f09, 0xdfe49604, 0xc2f68d13, 0xc9f8841e, 0xf8d2bb3d, 0xf3dcb230, 0xeecea927, 0xe5c0a02a, 0x3c7a47b1, 0x37744ebc, 0x2a6655ab, 0x21685ca6, 0x10426385, 0x1b4c6a88, 0x065e719f, 0x0d507892, 0x640a0fd9, 0x6f0406d4, 0x72161dc3, 0x791814ce, 0x48322bed, 0x433c22e0, 0x5e2e39f7, 0x552030fa, 0x01ec9ab7, 0x0ae293ba, 0x17f088ad, 0x1cfe81a0, 0x2dd4be83, 0x26dab78e, 0x3bc8ac99, 0x30c6a594, 0x599cd2df, 0x5292dbd2, 0x4f80c0c5, 0x448ec9c8, 0x75a4f6eb, 0x7eaaffe6, 0x63b8e4f1, 0x68b6edfc, 0xb10c0a67, 0xba02036a, 0xa710187d, 0xac1e1170, 0x9d342e53, 0x963a275e, 0x8b283c49, 0x80263544, 0xe97c420f, 0xe2724b02, 0xff605015, 0xf46e5918, 0xc544663b, 0xce4a6f36, 0xd3587421, 0xd8567d2c, 0x7a37a10c, 0x7139a801, 0x6c2bb316, 0x6725ba1b, 0x560f8538, 0x5d018c35, 0x40139722, 0x4b1d9e2f, 0x2247e964, 0x2949e069, 0x345bfb7e, 0x3f55f273, 0x0e7fcd50, 0x0571c45d, 0x1863df4a, 0x136dd647, 0xcad731dc, 0xc1d938d1, 0xdccb23c6, 0xd7c52acb, 0xe6ef15e8, 0xede11ce5, 0xf0f307f2, 0xfbfd0eff, 0x92a779b4, 0x99a970b9, 0x84bb6bae, 0x8fb562a3, 0xbe9f5d80, 0xb591548d, 0xa8834f9a, 0xa38d4697];
    var U3 = [0x00000000, 0x0d0b0e09, 0x1a161c12, 0x171d121b, 0x342c3824, 0x3927362d, 0x2e3a2436, 0x23312a3f, 0x68587048, 0x65537e41, 0x724e6c5a, 0x7f456253, 0x5c74486c, 0x517f4665, 0x4662547e, 0x4b695a77, 0xd0b0e090, 0xddbbee99, 0xcaa6fc82, 0xc7adf28b, 0xe49cd8b4, 0xe997d6bd, 0xfe8ac4a6, 0xf381caaf, 0xb8e890d8, 0xb5e39ed1, 0xa2fe8cca, 0xaff582c3, 0x8cc4a8fc, 0x81cfa6f5, 0x96d2b4ee, 0x9bd9bae7, 0xbb7bdb3b, 0xb670d532, 0xa16dc729, 0xac66c920, 0x8f57e31f, 0x825ced16, 0x9541ff0d, 0x984af104, 0xd323ab73, 0xde28a57a, 0xc935b761, 0xc43eb968, 0xe70f9357, 0xea049d5e, 0xfd198f45, 0xf012814c, 0x6bcb3bab, 0x66c035a2, 0x71dd27b9, 0x7cd629b0, 0x5fe7038f, 0x52ec0d86, 0x45f11f9d, 0x48fa1194, 0x03934be3, 0x0e9845ea, 0x198557f1, 0x148e59f8, 0x37bf73c7, 0x3ab47dce, 0x2da96fd5, 0x20a261dc, 0x6df6ad76, 0x60fda37f, 0x77e0b164, 0x7aebbf6d, 0x59da9552, 0x54d19b5b, 0x43cc8940, 0x4ec78749, 0x05aedd3e, 0x08a5d337, 0x1fb8c12c, 0x12b3cf25, 0x3182e51a, 0x3c89eb13, 0x2b94f908, 0x269ff701, 0xbd464de6, 0xb04d43ef, 0xa75051f4, 0xaa5b5ffd, 0x896a75c2, 0x84617bcb, 0x937c69d0, 0x9e7767d9, 0xd51e3dae, 0xd81533a7, 0xcf0821bc, 0xc2032fb5, 0xe132058a, 0xec390b83, 0xfb241998, 0xf62f1791, 0xd68d764d, 0xdb867844, 0xcc9b6a5f, 0xc1906456, 0xe2a14e69, 0xefaa4060, 0xf8b7527b, 0xf5bc5c72, 0xbed50605, 0xb3de080c, 0xa4c31a17, 0xa9c8141e, 0x8af93e21, 0x87f23028, 0x90ef2233, 0x9de42c3a, 0x063d96dd, 0x0b3698d4, 0x1c2b8acf, 0x112084c6, 0x3211aef9, 0x3f1aa0f0, 0x2807b2eb, 0x250cbce2, 0x6e65e695, 0x636ee89c, 0x7473fa87, 0x7978f48e, 0x5a49deb1, 0x5742d0b8, 0x405fc2a3, 0x4d54ccaa, 0xdaf741ec, 0xd7fc4fe5, 0xc0e15dfe, 0xcdea53f7, 0xeedb79c8, 0xe3d077c1, 0xf4cd65da, 0xf9c66bd3, 0xb2af31a4, 0xbfa43fad, 0xa8b92db6, 0xa5b223bf, 0x86830980, 0x8b880789, 0x9c951592, 0x919e1b9b, 0x0a47a17c, 0x074caf75, 0x1051bd6e, 0x1d5ab367, 0x3e6b9958, 0x33609751, 0x247d854a, 0x29768b43, 0x621fd134, 0x6f14df3d, 0x7809cd26, 0x7502c32f, 0x5633e910, 0x5b38e719, 0x4c25f502, 0x412efb0b, 0x618c9ad7, 0x6c8794de, 0x7b9a86c5, 0x769188cc, 0x55a0a2f3, 0x58abacfa, 0x4fb6bee1, 0x42bdb0e8, 0x09d4ea9f, 0x04dfe496, 0x13c2f68d, 0x1ec9f884, 0x3df8d2bb, 0x30f3dcb2, 0x27eecea9, 0x2ae5c0a0, 0xb13c7a47, 0xbc37744e, 0xab2a6655, 0xa621685c, 0x85104263, 0x881b4c6a, 0x9f065e71, 0x920d5078, 0xd9640a0f, 0xd46f0406, 0xc372161d, 0xce791814, 0xed48322b, 0xe0433c22, 0xf75e2e39, 0xfa552030, 0xb701ec9a, 0xba0ae293, 0xad17f088, 0xa01cfe81, 0x832dd4be, 0x8e26dab7, 0x993bc8ac, 0x9430c6a5, 0xdf599cd2, 0xd25292db, 0xc54f80c0, 0xc8448ec9, 0xeb75a4f6, 0xe67eaaff, 0xf163b8e4, 0xfc68b6ed, 0x67b10c0a, 0x6aba0203, 0x7da71018, 0x70ac1e11, 0x539d342e, 0x5e963a27, 0x498b283c, 0x44802635, 0x0fe97c42, 0x02e2724b, 0x15ff6050, 0x18f46e59, 0x3bc54466, 0x36ce4a6f, 0x21d35874, 0x2cd8567d, 0x0c7a37a1, 0x017139a8, 0x166c2bb3, 0x1b6725ba, 0x38560f85, 0x355d018c, 0x22401397, 0x2f4b1d9e, 0x642247e9, 0x692949e0, 0x7e345bfb, 0x733f55f2, 0x500e7fcd, 0x5d0571c4, 0x4a1863df, 0x47136dd6, 0xdccad731, 0xd1c1d938, 0xc6dccb23, 0xcbd7c52a, 0xe8e6ef15, 0xe5ede11c, 0xf2f0f307, 0xfffbfd0e, 0xb492a779, 0xb999a970, 0xae84bb6b, 0xa38fb562, 0x80be9f5d, 0x8db59154, 0x9aa8834f, 0x97a38d46];
    var U4 = [0x00000000, 0x090d0b0e, 0x121a161c, 0x1b171d12, 0x24342c38, 0x2d392736, 0x362e3a24, 0x3f23312a, 0x48685870, 0x4165537e, 0x5a724e6c, 0x537f4562, 0x6c5c7448, 0x65517f46, 0x7e466254, 0x774b695a, 0x90d0b0e0, 0x99ddbbee, 0x82caa6fc, 0x8bc7adf2, 0xb4e49cd8, 0xbde997d6, 0xa6fe8ac4, 0xaff381ca, 0xd8b8e890, 0xd1b5e39e, 0xcaa2fe8c, 0xc3aff582, 0xfc8cc4a8, 0xf581cfa6, 0xee96d2b4, 0xe79bd9ba, 0x3bbb7bdb, 0x32b670d5, 0x29a16dc7, 0x20ac66c9, 0x1f8f57e3, 0x16825ced, 0x0d9541ff, 0x04984af1, 0x73d323ab, 0x7ade28a5, 0x61c935b7, 0x68c43eb9, 0x57e70f93, 0x5eea049d, 0x45fd198f, 0x4cf01281, 0xab6bcb3b, 0xa266c035, 0xb971dd27, 0xb07cd629, 0x8f5fe703, 0x8652ec0d, 0x9d45f11f, 0x9448fa11, 0xe303934b, 0xea0e9845, 0xf1198557, 0xf8148e59, 0xc737bf73, 0xce3ab47d, 0xd52da96f, 0xdc20a261, 0x766df6ad, 0x7f60fda3, 0x6477e0b1, 0x6d7aebbf, 0x5259da95, 0x5b54d19b, 0x4043cc89, 0x494ec787, 0x3e05aedd, 0x3708a5d3, 0x2c1fb8c1, 0x2512b3cf, 0x1a3182e5, 0x133c89eb, 0x082b94f9, 0x01269ff7, 0xe6bd464d, 0xefb04d43, 0xf4a75051, 0xfdaa5b5f, 0xc2896a75, 0xcb84617b, 0xd0937c69, 0xd99e7767, 0xaed51e3d, 0xa7d81533, 0xbccf0821, 0xb5c2032f, 0x8ae13205, 0x83ec390b, 0x98fb2419, 0x91f62f17, 0x4dd68d76, 0x44db8678, 0x5fcc9b6a, 0x56c19064, 0x69e2a14e, 0x60efaa40, 0x7bf8b752, 0x72f5bc5c, 0x05bed506, 0x0cb3de08, 0x17a4c31a, 0x1ea9c814, 0x218af93e, 0x2887f230, 0x3390ef22, 0x3a9de42c, 0xdd063d96, 0xd40b3698, 0xcf1c2b8a, 0xc6112084, 0xf93211ae, 0xf03f1aa0, 0xeb2807b2, 0xe2250cbc, 0x956e65e6, 0x9c636ee8, 0x877473fa, 0x8e7978f4, 0xb15a49de, 0xb85742d0, 0xa3405fc2, 0xaa4d54cc, 0xecdaf741, 0xe5d7fc4f, 0xfec0e15d, 0xf7cdea53, 0xc8eedb79, 0xc1e3d077, 0xdaf4cd65, 0xd3f9c66b, 0xa4b2af31, 0xadbfa43f, 0xb6a8b92d, 0xbfa5b223, 0x80868309, 0x898b8807, 0x929c9515, 0x9b919e1b, 0x7c0a47a1, 0x75074caf, 0x6e1051bd, 0x671d5ab3, 0x583e6b99, 0x51336097, 0x4a247d85, 0x4329768b, 0x34621fd1, 0x3d6f14df, 0x267809cd, 0x2f7502c3, 0x105633e9, 0x195b38e7, 0x024c25f5, 0x0b412efb, 0xd7618c9a, 0xde6c8794, 0xc57b9a86, 0xcc769188, 0xf355a0a2, 0xfa58abac, 0xe14fb6be, 0xe842bdb0, 0x9f09d4ea, 0x9604dfe4, 0x8d13c2f6, 0x841ec9f8, 0xbb3df8d2, 0xb230f3dc, 0xa927eece, 0xa02ae5c0, 0x47b13c7a, 0x4ebc3774, 0x55ab2a66, 0x5ca62168, 0x63851042, 0x6a881b4c, 0x719f065e, 0x78920d50, 0x0fd9640a, 0x06d46f04, 0x1dc37216, 0x14ce7918, 0x2bed4832, 0x22e0433c, 0x39f75e2e, 0x30fa5520, 0x9ab701ec, 0x93ba0ae2, 0x88ad17f0, 0x81a01cfe, 0xbe832dd4, 0xb78e26da, 0xac993bc8, 0xa59430c6, 0xd2df599c, 0xdbd25292, 0xc0c54f80, 0xc9c8448e, 0xf6eb75a4, 0xffe67eaa, 0xe4f163b8, 0xedfc68b6, 0x0a67b10c, 0x036aba02, 0x187da710, 0x1170ac1e, 0x2e539d34, 0x275e963a, 0x3c498b28, 0x35448026, 0x420fe97c, 0x4b02e272, 0x5015ff60, 0x5918f46e, 0x663bc544, 0x6f36ce4a, 0x7421d358, 0x7d2cd856, 0xa10c7a37, 0xa8017139, 0xb3166c2b, 0xba1b6725, 0x8538560f, 0x8c355d01, 0x97224013, 0x9e2f4b1d, 0xe9642247, 0xe0692949, 0xfb7e345b, 0xf2733f55, 0xcd500e7f, 0xc45d0571, 0xdf4a1863, 0xd647136d, 0x31dccad7, 0x38d1c1d9, 0x23c6dccb, 0x2acbd7c5, 0x15e8e6ef, 0x1ce5ede1, 0x07f2f0f3, 0x0efffbfd, 0x79b492a7, 0x70b999a9, 0x6bae84bb, 0x62a38fb5, 0x5d80be9f, 0x548db591, 0x4f9aa883, 0x4697a38d];

    function convertToInt32(bytes) {
        var result = [];
        for (var i = 0; i < bytes.length; i += 4) {
            result.push(
                (bytes[i    ] << 24) |
                (bytes[i + 1] << 16) |
                (bytes[i + 2] <<  8) |
                 bytes[i + 3]
            );
        }
        return result;
    }

    var AES = function(key) {
        if (!(this instanceof AES)) {
            throw Error('AES must be instanitated with `new`');
        }

        Object.defineProperty(this, 'key', {
            value: coerceArray(key, true)
        });

        this._prepare();
    }


    AES.prototype._prepare = function() {

        var rounds = numberOfRounds[this.key.length];
        if (rounds == null) {
            throw new Error('invalid key size (must be 16, 24 or 32 bytes)');
        }

        // encryption round keys
        this._Ke = [];

        // decryption round keys
        this._Kd = [];

        for (var i = 0; i <= rounds; i++) {
            this._Ke.push([0, 0, 0, 0]);
            this._Kd.push([0, 0, 0, 0]);
        }

        var roundKeyCount = (rounds + 1) * 4;
        var KC = this.key.length / 4;

        // convert the key into ints
        var tk = convertToInt32(this.key);

        // copy values into round key arrays
        var index;
        for (var i = 0; i < KC; i++) {
            index = i >> 2;
            this._Ke[index][i % 4] = tk[i];
            this._Kd[rounds - index][i % 4] = tk[i];
        }

        // key expansion (fips-197 section 5.2)
        var rconpointer = 0;
        var t = KC, tt;
        while (t < roundKeyCount) {
            tt = tk[KC - 1];
            tk[0] ^= ((S[(tt >> 16) & 0xFF] << 24) ^
                      (S[(tt >>  8) & 0xFF] << 16) ^
                      (S[ tt        & 0xFF] <<  8) ^
                       S[(tt >> 24) & 0xFF]        ^
                      (rcon[rconpointer] << 24));
            rconpointer += 1;

            // key expansion (for non-256 bit)
            if (KC != 8) {
                for (var i = 1; i < KC; i++) {
                    tk[i] ^= tk[i - 1];
                }

            // key expansion for 256-bit keys is "slightly different" (fips-197)
            } else {
                for (var i = 1; i < (KC / 2); i++) {
                    tk[i] ^= tk[i - 1];
                }
                tt = tk[(KC / 2) - 1];

                tk[KC / 2] ^= (S[ tt        & 0xFF]        ^
                              (S[(tt >>  8) & 0xFF] <<  8) ^
                              (S[(tt >> 16) & 0xFF] << 16) ^
                              (S[(tt >> 24) & 0xFF] << 24));

                for (var i = (KC / 2) + 1; i < KC; i++) {
                    tk[i] ^= tk[i - 1];
                }
            }

            // copy values into round key arrays
            var i = 0, r, c;
            while (i < KC && t < roundKeyCount) {
                r = t >> 2;
                c = t % 4;
                this._Ke[r][c] = tk[i];
                this._Kd[rounds - r][c] = tk[i++];
                t++;
            }
        }

        // inverse-cipher-ify the decryption round key (fips-197 section 5.3)
        for (var r = 1; r < rounds; r++) {
            for (var c = 0; c < 4; c++) {
                tt = this._Kd[r][c];
                this._Kd[r][c] = (U1[(tt >> 24) & 0xFF] ^
                                  U2[(tt >> 16) & 0xFF] ^
                                  U3[(tt >>  8) & 0xFF] ^
                                  U4[ tt        & 0xFF]);
            }
        }
    }

    AES.prototype.encrypt = function(plaintext) {
        if (plaintext.length != 16) {
            throw new Error('invalid plaintext size (must be 16 bytes)');
        }

        var rounds = this._Ke.length - 1;
        var a = [0, 0, 0, 0];

        // convert plaintext to (ints ^ key)
        var t = convertToInt32(plaintext);
        for (var i = 0; i < 4; i++) {
            t[i] ^= this._Ke[0][i];
        }

        // apply round transforms
        for (var r = 1; r < rounds; r++) {
            for (var i = 0; i < 4; i++) {
                a[i] = (T1[(t[ i         ] >> 24) & 0xff] ^
                        T2[(t[(i + 1) % 4] >> 16) & 0xff] ^
                        T3[(t[(i + 2) % 4] >>  8) & 0xff] ^
                        T4[ t[(i + 3) % 4]        & 0xff] ^
                        this._Ke[r][i]);
            }
            t = a.slice();
        }

        // the last round is special
        var result = createArray(16), tt;
        for (var i = 0; i < 4; i++) {
            tt = this._Ke[rounds][i];
            result[4 * i    ] = (S[(t[ i         ] >> 24) & 0xff] ^ (tt >> 24)) & 0xff;
            result[4 * i + 1] = (S[(t[(i + 1) % 4] >> 16) & 0xff] ^ (tt >> 16)) & 0xff;
            result[4 * i + 2] = (S[(t[(i + 2) % 4] >>  8) & 0xff] ^ (tt >>  8)) & 0xff;
            result[4 * i + 3] = (S[ t[(i + 3) % 4]        & 0xff] ^  tt       ) & 0xff;
        }

        return result;
    }

    AES.prototype.decrypt = function(ciphertext) {
        if (ciphertext.length != 16) {
            throw new Error('invalid ciphertext size (must be 16 bytes)');
        }

        var rounds = this._Kd.length - 1;
        var a = [0, 0, 0, 0];

        // convert plaintext to (ints ^ key)
        var t = convertToInt32(ciphertext);
        for (var i = 0; i < 4; i++) {
            t[i] ^= this._Kd[0][i];
        }

        // apply round transforms
        for (var r = 1; r < rounds; r++) {
            for (var i = 0; i < 4; i++) {
                a[i] = (T5[(t[ i          ] >> 24) & 0xff] ^
                        T6[(t[(i + 3) % 4] >> 16) & 0xff] ^
                        T7[(t[(i + 2) % 4] >>  8) & 0xff] ^
                        T8[ t[(i + 1) % 4]        & 0xff] ^
                        this._Kd[r][i]);
            }
            t = a.slice();
        }

        // the last round is special
        var result = createArray(16), tt;
        for (var i = 0; i < 4; i++) {
            tt = this._Kd[rounds][i];
            result[4 * i    ] = (Si[(t[ i         ] >> 24) & 0xff] ^ (tt >> 24)) & 0xff;
            result[4 * i + 1] = (Si[(t[(i + 3) % 4] >> 16) & 0xff] ^ (tt >> 16)) & 0xff;
            result[4 * i + 2] = (Si[(t[(i + 2) % 4] >>  8) & 0xff] ^ (tt >>  8)) & 0xff;
            result[4 * i + 3] = (Si[ t[(i + 1) % 4]        & 0xff] ^  tt       ) & 0xff;
        }

        return result;
    }


    /**
     *  Mode Of Operation - Electonic Codebook (ECB)
     */
    var ModeOfOperationECB = function(key) {
        if (!(this instanceof ModeOfOperationECB)) {
            throw Error('AES must be instanitated with `new`');
        }

        this.description = "Electronic Code Block";
        this.name = "ecb";

        this._aes = new AES(key);
    }

    ModeOfOperationECB.prototype.encrypt = function(plaintext) {
        plaintext = coerceArray(plaintext);

        if ((plaintext.length % 16) !== 0) {
            throw new Error('invalid plaintext size (must be multiple of 16 bytes)');
        }

        var ciphertext = createArray(plaintext.length);
        var block = createArray(16);

        for (var i = 0; i < plaintext.length; i += 16) {
            copyArray(plaintext, block, 0, i, i + 16);
            block = this._aes.encrypt(block);
            copyArray(block, ciphertext, i);
        }

        return ciphertext;
    }

    ModeOfOperationECB.prototype.decrypt = function(ciphertext) {
        ciphertext = coerceArray(ciphertext);

        if ((ciphertext.length % 16) !== 0) {
            throw new Error('invalid ciphertext size (must be multiple of 16 bytes)');
        }

        var plaintext = createArray(ciphertext.length);
        var block = createArray(16);

        for (var i = 0; i < ciphertext.length; i += 16) {
            copyArray(ciphertext, block, 0, i, i + 16);
            block = this._aes.decrypt(block);
            copyArray(block, plaintext, i);
        }

        return plaintext;
    }


    /**
     *  Mode Of Operation - Cipher Block Chaining (CBC)
     */
    var ModeOfOperationCBC = function(key, iv) {
        if (!(this instanceof ModeOfOperationCBC)) {
            throw Error('AES must be instanitated with `new`');
        }

        this.description = "Cipher Block Chaining";
        this.name = "cbc";

        if (!iv) {
            iv = createArray(16);

        } else if (iv.length != 16) {
            throw new Error('invalid initialation vector size (must be 16 bytes)');
        }

        this._lastCipherblock = coerceArray(iv, true);

        this._aes = new AES(key);
    }

    ModeOfOperationCBC.prototype.encrypt = function(plaintext) {
        plaintext = coerceArray(plaintext);

        if ((plaintext.length % 16) !== 0) {
            throw new Error('invalid plaintext size (must be multiple of 16 bytes)');
        }

        var ciphertext = createArray(plaintext.length);
        var block = createArray(16);

        for (var i = 0; i < plaintext.length; i += 16) {
            copyArray(plaintext, block, 0, i, i + 16);

            for (var j = 0; j < 16; j++) {
                block[j] ^= this._lastCipherblock[j];
            }

            this._lastCipherblock = this._aes.encrypt(block);
            copyArray(this._lastCipherblock, ciphertext, i);
        }

        return ciphertext;
    }

    ModeOfOperationCBC.prototype.decrypt = function(ciphertext) {
        ciphertext = coerceArray(ciphertext);

        if ((ciphertext.length % 16) !== 0) {
            throw new Error('invalid ciphertext size (must be multiple of 16 bytes)');
        }

        var plaintext = createArray(ciphertext.length);
        var block = createArray(16);

        for (var i = 0; i < ciphertext.length; i += 16) {
            copyArray(ciphertext, block, 0, i, i + 16);
            block = this._aes.decrypt(block);

            for (var j = 0; j < 16; j++) {
                plaintext[i + j] = block[j] ^ this._lastCipherblock[j];
            }

            copyArray(ciphertext, this._lastCipherblock, 0, i, i + 16);
        }

        return plaintext;
    }


    /**
     *  Mode Of Operation - Cipher Feedback (CFB)
     */
    var ModeOfOperationCFB = function(key, iv, segmentSize) {
        if (!(this instanceof ModeOfOperationCFB)) {
            throw Error('AES must be instanitated with `new`');
        }

        this.description = "Cipher Feedback";
        this.name = "cfb";

        if (!iv) {
            iv = createArray(16);

        } else if (iv.length != 16) {
            throw new Error('invalid initialation vector size (must be 16 size)');
        }

        if (!segmentSize) { segmentSize = 1; }

        this.segmentSize = segmentSize;

        this._shiftRegister = coerceArray(iv, true);

        this._aes = new AES(key);
    }

    ModeOfOperationCFB.prototype.encrypt = function(plaintext) {
        if ((plaintext.length % this.segmentSize) != 0) {
            throw new Error('invalid plaintext size (must be segmentSize bytes)');
        }

        var encrypted = coerceArray(plaintext, true);

        var xorSegment;
        for (var i = 0; i < encrypted.length; i += this.segmentSize) {
            xorSegment = this._aes.encrypt(this._shiftRegister);
            for (var j = 0; j < this.segmentSize; j++) {
                encrypted[i + j] ^= xorSegment[j];
            }

            // Shift the register
            copyArray(this._shiftRegister, this._shiftRegister, 0, this.segmentSize);
            copyArray(encrypted, this._shiftRegister, 16 - this.segmentSize, i, i + this.segmentSize);
        }

        return encrypted;
    }

    ModeOfOperationCFB.prototype.decrypt = function(ciphertext) {
        if ((ciphertext.length % this.segmentSize) != 0) {
            throw new Error('invalid ciphertext size (must be segmentSize bytes)');
        }

        var plaintext = coerceArray(ciphertext, true);

        var xorSegment;
        for (var i = 0; i < plaintext.length; i += this.segmentSize) {
            xorSegment = this._aes.encrypt(this._shiftRegister);

            for (var j = 0; j < this.segmentSize; j++) {
                plaintext[i + j] ^= xorSegment[j];
            }

            // Shift the register
            copyArray(this._shiftRegister, this._shiftRegister, 0, this.segmentSize);
            copyArray(ciphertext, this._shiftRegister, 16 - this.segmentSize, i, i + this.segmentSize);
        }

        return plaintext;
    }

    /**
     *  Mode Of Operation - Output Feedback (OFB)
     */
    var ModeOfOperationOFB = function(key, iv) {
        if (!(this instanceof ModeOfOperationOFB)) {
            throw Error('AES must be instanitated with `new`');
        }

        this.description = "Output Feedback";
        this.name = "ofb";

        if (!iv) {
            iv = createArray(16);

        } else if (iv.length != 16) {
            throw new Error('invalid initialation vector size (must be 16 bytes)');
        }

        this._lastPrecipher = coerceArray(iv, true);
        this._lastPrecipherIndex = 16;

        this._aes = new AES(key);
    }

    ModeOfOperationOFB.prototype.encrypt = function(plaintext) {
        var encrypted = coerceArray(plaintext, true);

        for (var i = 0; i < encrypted.length; i++) {
            if (this._lastPrecipherIndex === 16) {
                this._lastPrecipher = this._aes.encrypt(this._lastPrecipher);
                this._lastPrecipherIndex = 0;
            }
            encrypted[i] ^= this._lastPrecipher[this._lastPrecipherIndex++];
        }

        return encrypted;
    }

    // Decryption is symetric
    ModeOfOperationOFB.prototype.decrypt = ModeOfOperationOFB.prototype.encrypt;


    /**
     *  Counter object for CTR common mode of operation
     */
    var Counter = function(initialValue) {
        if (!(this instanceof Counter)) {
            throw Error('Counter must be instanitated with `new`');
        }

        // We allow 0, but anything false-ish uses the default 1
        if (initialValue !== 0 && !initialValue) { initialValue = 1; }

        if (typeof(initialValue) === 'number') {
            this._counter = createArray(16);
            this.setValue(initialValue);

        } else {
            this.setBytes(initialValue);
        }
    }

    Counter.prototype.setValue = function(value) {
        if (typeof(value) !== 'number' || parseInt(value) != value) {
            throw new Error('invalid counter value (must be an integer)');
        }

        // We cannot safely handle numbers beyond the safe range for integers
        if (value > Number.MAX_SAFE_INTEGER) {
            throw new Error('integer value out of safe range');
        }

        for (var index = 15; index >= 0; --index) {
            this._counter[index] = value % 256;
            value = parseInt(value / 256);
        }
    }

    Counter.prototype.setBytes = function(bytes) {
        bytes = coerceArray(bytes, true);

        if (bytes.length != 16) {
            throw new Error('invalid counter bytes size (must be 16 bytes)');
        }

        this._counter = bytes;
    };

    Counter.prototype.increment = function() {
        for (var i = 15; i >= 0; i--) {
            if (this._counter[i] === 255) {
                this._counter[i] = 0;
            } else {
                this._counter[i]++;
                break;
            }
        }
    }


    /**
     *  Mode Of Operation - Counter (CTR)
     */
    var ModeOfOperationCTR = function(key, counter) {
        if (!(this instanceof ModeOfOperationCTR)) {
            throw Error('AES must be instanitated with `new`');
        }

        this.description = "Counter";
        this.name = "ctr";

        if (!(counter instanceof Counter)) {
            counter = new Counter(counter)
        }

        this._counter = counter;

        this._remainingCounter = null;
        this._remainingCounterIndex = 16;

        this._aes = new AES(key);
    }

    ModeOfOperationCTR.prototype.encrypt = function(plaintext) {
        var encrypted = coerceArray(plaintext, true);

        for (var i = 0; i < encrypted.length; i++) {
            if (this._remainingCounterIndex === 16) {
                this._remainingCounter = this._aes.encrypt(this._counter._counter);
                this._remainingCounterIndex = 0;
                this._counter.increment();
            }
            encrypted[i] ^= this._remainingCounter[this._remainingCounterIndex++];
        }

        return encrypted;
    }

    // Decryption is symetric
    ModeOfOperationCTR.prototype.decrypt = ModeOfOperationCTR.prototype.encrypt;


    ///////////////////////
    // Padding

    // See:https://tools.ietf.org/html/rfc2315
    function pkcs7pad(data) {
        data = coerceArray(data, true);
        var padder = 16 - (data.length % 16);
        var result = createArray(data.length + padder);
        copyArray(data, result);
        for (var i = data.length; i < result.length; i++) {
            result[i] = padder;
        }
        return result;
    }

    function pkcs7strip(data) {
        data = coerceArray(data, true);
        if (data.length < 16) { throw new Error('PKCS#7 invalid length'); }

        var padder = data[data.length - 1];
        if (padder > 16) { throw new Error('PKCS#7 padding byte out of range'); }

        var length = data.length - padder;
        for (var i = 0; i < padder; i++) {
            if (data[length + i] !== padder) {
                throw new Error('PKCS#7 invalid padding byte');
            }
        }

        var result = createArray(length);
        copyArray(data, result, 0, 0, length);
        return result;
    }

    ///////////////////////
    // Exporting


    // The block cipher
    var aesjs = {
        AES: AES,
        Counter: Counter,

        ModeOfOperation: {
            ecb: ModeOfOperationECB,
            cbc: ModeOfOperationCBC,
            cfb: ModeOfOperationCFB,
            ofb: ModeOfOperationOFB,
            ctr: ModeOfOperationCTR
        },

        utils: {
            hex: convertHex,
            utf8: convertUtf8
        },

        padding: {
            pkcs7: {
                pad: pkcs7pad,
                strip: pkcs7strip
            }
        },

        _arrayTest: {
            coerceArray: coerceArray,
            createArray: createArray,
            copyArray: copyArray,
        }
    };


    // node.js
    return aesjs;



})();

// ── OLE2 Parser ──
function parseOLE2(bytes){
  const SS=1<<r16(bytes,30);
  const fatL=[];
  for(let i=0;i<Math.min(r32(bytes,44),109);i++){const s=r32(bytes,76+i*4);if(s<0xFFFFFFFC)fatL.push(s);}
  const fat=new Uint32Array(fatL.length*SS/4);
  for(let i=0;i<fatL.length;i++){const o=(fatL[i]+1)*SS;for(let j=0;j<SS/4;j++)fat[i*SS/4+j]=r32(bytes,o+j*4);}
  function chain(s){
    const p=[];while(s<0xFFFFFFFC){p.push(bytes.slice((s+1)*SS,(s+1)*SS+SS));s=fat[s];}
    const o=new Uint8Array(p.reduce((a,c)=>a+c.length,0));let x=0;for(const c of p){o.set(c,x);x+=c.length;}return o;
  }
  let mf=null,ms=null;
  const nMF=r32(bytes,64),mfS=r32(bytes,60),miniCut=r32(bytes,56);
  if(nMF>0&&mfS<0xFFFFFFFC){const d=chain(mfS);mf=new Uint32Array(d.buffer,d.byteOffset,d.length/4);}
  const dir=chain(r32(bytes,48)),streams={};
  function ent(i){
    const b=i*128;if(b+128>dir.length)return null;
    const nl=r16(dir,b+64);if(!nl)return null;
    let nm='';for(let j=0;j<nl-2;j+=2)nm+=String.fromCharCode(dir[b+j]|dir[b+j+1]<<8);
    return{nm,type:dir[b+66],start:r32(dir,b+116),size:r32(dir,b+120),child:r32(dir,b+76),left:r32(dir,b+68),right:r32(dir,b+72)};
  }
  function scan(i){
    if(i>=0xFFFFFFFC)return;const e=ent(i);if(!e)return;
    if(e.type===5&&e.start<0xFFFFFFFC)ms=chain(e.start);
    if(e.type===2&&e.nm&&e.start<0xFFFFFFFC){
      if(e.size<miniCut&&mf&&ms){
        const MZ=64,p=[];let s=e.start;
        while(s<0xFFFFFFFC){p.push(ms.slice(s*MZ,(s+1)*MZ));s=mf[s];}
        const o=new Uint8Array(p.reduce((a,c)=>a+c.length,0));let x=0;for(const c of p){o.set(c,x);x+=c.length;}
        streams[e.nm]=o.slice(0,e.size);
      }else streams[e.nm]=chain(e.start).slice(0,e.size);
    }
    scan(e.child);scan(e.left);scan(e.right);
  }
  scan(0);return streams;
}

// ── ECMA-376 Standard Encryption: AES-ECB + SHA-1 ──
async function decryptECMA376Standard(bytes, password) {
  const st = parseOLE2(bytes);
  const ei = st['EncryptionInfo'], ep = st['EncryptedPackage'];
  if (!ei || !ep) return null;

  const hSize   = r32(ei, 8);
  const hBase   = 12;
  const keySize = r32(ei, hBase+16);
  const keyLen  = keySize / 8;
  const vBase   = hBase + hSize;
  const saltSize= r32(ei, vBase);
  const salt    = ei.slice(vBase+4, vBase+4+saltSize);

  const key = await deriveKey(password, salt, keyLen);
  if (!key) return null;

  const totalSize = r32(ep, 0) + r32(ep, 4) * 4294967296;
  const encData   = ep.slice(8);

  // AES-ECB decrypt using aesjs
  const ecbCipher = new aesjs.ModeOfOperation.ecb(key);
  const padLen = Math.ceil(encData.length / 16) * 16;
  const padded = new Uint8Array(padLen);
  padded.set(encData);
  const decrypted = ecbCipher.decrypt(padded);
  const result = new Uint8Array(decrypted).slice(0, totalSize);

  if (result[0] !== 0x50 || result[1] !== 0x4B) return null;
  return result.buffer;
}

// ── Key Derivation (ECMA-376 Standard §6.3.2.1, XOR method) ──
async function deriveKey(password, salt, keyLen) {
  const pw = new Uint8Array(password.length * 2);
  for (let i = 0; i < password.length; i++) {
    pw[i*2]   = password.charCodeAt(i) & 0xFF;
    pw[i*2+1] = (password.charCodeAt(i) >> 8) & 0xFF;
  }
  const h0 = new Uint8Array(salt.length + pw.length);
  h0.set(salt); h0.set(pw, salt.length);
  let h = new Uint8Array(await crypto.subtle.digest('SHA-1', h0));
  for (let i = 0; i < 50000; i++) {
    const it = new Uint8Array(4 + h.length);
    it[0]=i&0xFF;it[1]=(i>>8)&0xFF;it[2]=(i>>16)&0xFF;it[3]=(i>>24)&0xFF;
    it.set(h, 4);
    h = new Uint8Array(await crypto.subtle.digest('SHA-1', it));
  }
  const fin = new Uint8Array(h.length + 4); fin.set(h);
  const hf  = new Uint8Array(await crypto.subtle.digest('SHA-1', fin));
  const buf1 = new Uint8Array(64); buf1.fill(0x36); for(let i=0;i<20;i++) buf1[i]^=hf[i];
  const buf2 = new Uint8Array(64); buf2.fill(0x5C); for(let i=0;i<20;i++) buf2[i]^=hf[i];
  const x1 = new Uint8Array(await crypto.subtle.digest('SHA-1', buf1));
  const x2 = new Uint8Array(await crypto.subtle.digest('SHA-1', buf2));
  const x3 = new Uint8Array(x1.length + x2.length);
  x3.set(x1); x3.set(x2, x1.length);
  return x3.slice(0, keyLen);
}
