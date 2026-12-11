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

export function buildOrderReadiness(orders, {materials, balances, headers, components, picks, pickItems}) {
  const materialByPage = groupBy(materials, row => canonical(row.notion_page_id));
  const materialById = new Map(materials.map(row => [row.id, row]));
  const balancesById = groupBy(balances, row => row.material_id);
  const headersByParent = groupBy(headers, row => row.parent_material_id);
  const partsByHeader = groupBy(components, row => row.bom_header_id);
  const picksByOrder = groupBy(picks.filter(pick => !inactive.has(String(pick.status || '').trim())), row => canonical(row.source_order_notion_page_id));
  const itemsByPick = groupBy(pickItems, row => row.pick_list_id);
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
    if (pick && completed.has(pick.status)) {
      const full = Number(pick.production_quantity) === order.planned && issued.length &&
        issued.every(item => Number(item.required_quantity) > 0 && Number(item.required_quantity) === Number(item.picked_quantity));
      if (!full) return result('review','領料單數量或明細待核對');
      return order.erpStatus === '待排程' ? result('scheduled') : result('issued_pending_sync','已領料，原單待同步');
    }
    if (order.erpStatus === '待排程') return result('review','待排程尚缺完整領料證據');
    if (pick?.status === '待回料確認' || issued.some(item => Number(item.picked_quantity) > 0)) {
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
    const lines = [];
    for (const [id, amount] of required) {
      const stored = balancesById.get(id) || [];
      const units = Math.round(Number(stored[0]?.quantity ?? 0) * 10000);
      if (stored.length > 1 || !Number.isSafeInteger(units)) return result('review','正式庫存資料待核對');
      if (amount > units) lines.push({code:materialById.get(id).sku,needed:amount/10000,stock:units/10000,missing:(amount-units)/10000});
    }
    return result(lines.length?'shortage':'pending','',lines);
  });
  return rows;
}
