const canonical = value => String(value || '').replace(/-/g, '').toLowerCase();
const sku = value => String(value || '').trim().toUpperCase();
const inactive = new Set(['取消','已取消','已沖銷','已退料','作廢','封存','已封存']);
const completed = new Set(['已領料','已確認扣料']);

function groupBy(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const id = key(row);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
  }
  return groups;
}

// Only use an unambiguous material linked to the original order's product page.
export function fillMissingOrderSkus(orders, materials) {
  const byPage = groupBy(materials.filter(row => row.notion_page_id), row => canonical(row.notion_page_id));
  return orders.map(order => {
    if (String(order.sku || '').trim() || !order.productId) return order;
    const matches = byPage.get(canonical(order.productId)) || [];
    return matches.length === 1 && String(matches[0].sku || '').trim()
      ? {...order, sku: String(matches[0].sku).trim()} : order;
  });
}

// Only a verified cumulative pick can unlock timekeeping. Never promote an old draft.
export function stagedCapacity(order,pick,items,parentId) {
  const meta=pick?.source_payload;
  if(order.kind!=='assembly'||pick?.status!=='缺料待補'||meta?.mode!=='staged608'||
    meta.parent!==parentId||Number(pick.production_quantity)!==order.planned||!items.length||
    new Set(items.map(i=>i.material_id)).size!==items.length)return null;
  let kits=order.planned,positive=false,open=false;
  for(const item of items){
    const need=Math.round(Number(item.required_quantity)*10000),got=Math.round(Number(item.picked_quantity)*10000);
    if(!item.material_id||!Number.isSafeInteger(need)||!Number.isSafeInteger(got*order.planned)||need<=0||got<0||got>need)return null;
    kits=Math.min(kits,Math.floor(got*order.planned/need));
    positive ||= got>0; open ||= got<need;
  }
  return positive&&open?kits:null;
}

export function buildOrderReadiness(orders, {materials, balances, headers, components, picks, pickItems, preview=false}) {
  const materialByPage = groupBy(materials, row => canonical(row.notion_page_id));
  const materialById = new Map(materials.map(row => [row.id, row]));
  const balancesById = groupBy(balances, row => row.material_id);
  const headersByParent = groupBy(headers, row => row.parent_material_id);
  const partsByHeader = groupBy(components, row => row.bom_header_id);
  const picksByOrder = groupBy(picks.filter(pick => !inactive.has(String(pick.status || '').trim())), row => canonical(row.source_order_notion_page_id));
  const itemsByPick = groupBy(pickItems, row => row.pick_list_id);
  // One MAIN balance per material. Collect only fully validated, unissued demand.
  // Preview and write paths never allocate stock or depend on the order of this list.
  const pools = new Map();
  const occurrences = groupBy(orders, order => canonical(order.id));
  const rows = orders.map(order => {
    const base = {id:order.id, number:order.number, kind:order.kind, erpStatus:order.erpStatus, due:order.due};
    const result = (state, reason = '', lines = []) => ({...base,state,reason,lines});
    const parents = materialByPage.get(canonical(order.productId)) || [];
    if (!order.productId || parents.length !== 1 || !sku(parents[0].sku) ||
        !Number.isSafeInteger(order.planned) || order.planned <= 0) return result('review','料件或訂購數量待核對');
    const parent = parents[0];
    const active = picksByOrder.get(canonical(order.id)) || [];
    if (active.length > 1) return result('review','有多張有效領料單');
    const pick = active[0];
    const issued = pick ? itemsByPick.get(pick.id) || [] : [];
    const capacity=stagedCapacity(order,pick,issued,parent.id);
    if (pick && completed.has(pick.status)) {
      const full = Number(pick.production_quantity) === order.planned && issued.length &&
        issued.every(item => Number(item.required_quantity) > 0 && Number(item.required_quantity) === Number(item.picked_quantity));
      if (!full) return result('review','領料單數量或明細待核對');
      return order.erpStatus !== '待領料' ? result('scheduled') : result('issued_pending_sync','已領料，原單待同步');
    }
    if (capacity===null && order.erpStatus !== '待領料') return result('review','待排程尚缺完整領料證據');
    if (capacity===null && (pick?.status === '待回料確認' || issued.some(item => Number(item.picked_quantity) > 0))) {
      return result('review','已有實領或回料紀錄');
    }
    const assembly = order.kind === 'assembly';
    const sSales = !assembly && sku(parent.sku).startsWith('S-');
    const bom = headersByParent.get(parent.id) || [];
    if (assembly && bom.length !== 1) return result('review','組立 BOM 待核對');
    const direct = (assembly || sSales) ? bom.flatMap(header => partsByHeader.get(header.id) || []) : [];
    if (assembly && !direct.length) return result('review','組立 BOM 缺少直接子件');
    const required = new Map();
    for (const part of direct.length ? direct : [{component_material_id:parent.id,quantity:1}]) {
      const item = materialById.get(part.component_material_id);
      const per = Number(part.quantity);
      const units = Math.round(per * 10000);
      const sum = (required.get(item?.id) || 0) + units * order.planned;
      if (!item || !sku(item.sku) || (assembly && item.id === parent.id) ||
          (sSales && (!sku(item.sku).startsWith('S-') || !Number.isSafeInteger(per))) ||
          units <= 0 || Math.abs(per - units / 10000) > 1e-10 || !Number.isSafeInteger(sum)) {
        return result('review','BOM 子件或用量待核對');
      }
      required.set(item.id,sum);
    }
    if(preview&&(!assembly||picks.length>(capacity===null?0:1)))return result('review','已有領料單，請從原領料單續辦');
    if(capacity!==null&&required.size!==issued.length)return result('review','原領料與現行 BOM 不符');
    const lines = [],componentsPreview=[],demand=[];
    for (const [id, amount] of required) {
      const stored = balancesById.get(id) || [];
      const units = Math.round(Number(stored[0]?.quantity ?? 0) * 10000);
      if (stored.length > 1 || !Number.isSafeInteger(units)) return result('review','正式庫存資料待核對');
      const actual=issued.find(i=>i.material_id===id);
      if(capacity!==null&&Math.round(Number(actual?.required_quantity)*10000)!==amount)return result('review','原領料與現行 BOM 不符');
      const got=capacity===null?0:Math.round(Number(actual.picked_quantity)*10000),left=amount-got;
      const code=materialById.get(id).sku;
      if(!preview && left>0 && orders.length>1 && canonical(order.id) && occurrences.get(canonical(order.id)).length===1){
        const held=Number(stored[0]?.reserved_quantity??0);
        const reserved=Math.round(held*10000);
        if(!Number.isSafeInteger(reserved)||held<0||Math.abs(held-reserved/10000)>1e-10)return result('review','保留庫存待核對');
        demand.push({id,code,left,available:Math.max(0,units-reserved)});
      }
      if(preview)componentsPreview.push({id,code,need:amount/10000,was:got/10000,stock:units/10000,take:Math.min(left,Math.max(0,units))/10000});
      if(left>0&&(capacity!==null||left>units))lines.push({code,needed:left/10000,stock:units/10000,missing:capacity!==null?Math.max(0,left-Math.max(0,units))/10000:(left-units)/10000});
    }
    const row=capacity===null?result(lines.length?'shortage':'pending','',lines):
      {...result('partial',lines.some(l=>l.missing>0)?'部分缺料':'待補領',lines),capacity};
    for(const need of demand){
      const pool=pools.get(need.id) || {total:0,items:[],available:need.available,code:need.code};
      pool.total+=need.left;
      pool.items.push({row,left:need.left});
      pools.set(need.id,pool);
    }
    return preview?{...row,parentId:parent.id,components:componentsPreview}:row;
  });
  for(const {total,items,available,code} of pools.values()){
    if(items.length<2 || total<=available)continue;
    if(!Number.isSafeInteger(total)){
      for(const {row} of items){row.state='review';row.reason='合計需求超出可核對範圍';}
      continue;
    }
    // The gap belongs to the group, never add it to a per-order shortage or receipt.
    const group={code,count:items.length,total:total/10000,available:available/10000,gap:(total-available)/10000};
    for(const {row,left} of items)(row.stockConflict??=[]).push({...group,own:left/10000});
  }
  return rows;
}
