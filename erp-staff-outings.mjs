export const outingWriters = ['vic', 'manager', 'sales', 'warehouse', 'qc', 'purchase', 'production'];
export const outingReaders = [...outingWriters, 'viewer'];

export function outingEmployeeNames(pages) {
  const names = pages.filter(page => !page.archived && !page.in_trash).map(({properties = {}}) => {
    const title = properties['員工姓名']?.title || properties.Name?.title || [];
    return title.map(part => part.plain_text || part.text?.content || '').join('').trim();
  }).filter(name => name && name.length <= 120);
  return [...new Set(names)].sort((a, b) => a.localeCompare(b, 'zh-Hant'));
}

export function outingDayBounds(day) {
  const start = Date.parse(day + 'T00:00:00+08:00');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(start) ||
      new Date(start + 8 * 3600000).toISOString().slice(0, 10) !== day) return null;
  return [start, start + 86400000];
}

export function outingMonthBounds(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const [start] = outingDayBounds(month + '-01');
  const end = new Date(start + 8 * 3600000);
  end.setUTCMonth(end.getUTCMonth() + 1);
  return [start, end.getTime() - 8 * 3600000];
}

export async function staffOutingsStorage(request, storage) {
  const command = await request.json();
  const sql = storage.sql;
  sql.exec(`CREATE TABLE IF NOT EXISTS staff_outings (
    id TEXT PRIMARY KEY,
    employee TEXT NOT NULL,
    destination TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    returned_at INTEGER,
    started_role TEXT NOT NULL,
    returned_role TEXT
  )`);
  sql.exec('CREATE UNIQUE INDEX IF NOT EXISTS staff_outings_open ON staff_outings(employee) WHERE returned_at IS NULL');
  sql.exec('CREATE INDEX IF NOT EXISTS staff_outings_returned ON staff_outings(returned_at)');

  const now = Date.now();
  if (command.type === 'month') {
    const [start, end] = outingMonthBounds(command.month);
    const days = sql.exec(`SELECT strftime('%Y-%m-%d', returned_at / 1000.0, 'unixepoch', '+8 hours') AS day,
        COUNT(*) AS count
      FROM staff_outings WHERE returned_at >= ? AND returned_at < ? GROUP BY day ORDER BY day`, start, end).toArray();
    const employees = sql.exec(`SELECT employee, COUNT(*) AS count, SUM(returned_at - started_at) AS duration_ms
      FROM staff_outings WHERE returned_at >= ? AND returned_at < ?
      GROUP BY employee ORDER BY count DESC, employee`, start, end).toArray();
    return Response.json({month: command.month, days, employees});
  }
  if (command.type === 'read') {
    const [start, end] = outingDayBounds(command.day);
    const active = sql.exec('SELECT id, employee, destination, started_at FROM staff_outings WHERE returned_at IS NULL ORDER BY started_at, id').toArray();
    const returned = sql.exec(`SELECT id, employee, destination, started_at, returned_at
      FROM staff_outings WHERE returned_at >= ? AND returned_at < ? ORDER BY returned_at DESC, id`, start, end).toArray();
    return Response.json({active, returned, serverNow: now});
  }

  return storage.transactionSync(() => {
    const read = () => sql.exec(`SELECT id, employee, destination, started_at, returned_at
      FROM staff_outings WHERE id = ?`, command.id).toArray()[0];
    const existing = read();
    if (command.type === 'start') {
      if (existing) {
        if (existing.employee === command.employee && existing.destination === command.destination) {
          return Response.json({record: existing});
        }
        return Response.json({error: '操作已對應到另一筆紀錄，請核對後重試。'}, {status: 409});
      }
      if (sql.exec('SELECT id FROM staff_outings WHERE employee = ? AND returned_at IS NULL', command.employee).toArray().length) {
        return Response.json({error: '這位同事已登記外出，請先查看看板。'}, {status: 409});
      }
      sql.exec('INSERT INTO staff_outings (id, employee, destination, started_at, started_role) VALUES (?, ?, ?, ?, ?)',
        command.id, command.employee, command.destination, now, command.role);
    } else {
      if (!existing) return Response.json({error: '找不到這筆外出紀錄，請重新整理。'}, {status: 404});
      if (existing.returned_at == null) {
        sql.exec('UPDATE staff_outings SET returned_at = ?, returned_role = ? WHERE id = ?',
          Math.max(now, existing.started_at), command.role, command.id);
      }
    }
    return Response.json({record: read()});
  });
}
