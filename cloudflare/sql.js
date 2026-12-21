// AxonASP stores ADO rows in a case-insensitive map. Make repeated labels
// unique before it materializes each row so Rs(0), Rs(1) and GetRows preserve
// distinct values. Leave the first label available for named lookups (§27).
function fieldNames(columns) {
  const used = new Set();
  return columns.map(name => {
    let candidate = name;
    for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = name + ':' + n;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

// Synchronous SQLite host for the AxonASP Server database/sql bridge.
// Capture the insert ID before handing control back to the forum.
export function leadSQL(sql, query, params) {
  try {
    const cursor = sql.exec(query, ...params);
    const columns = fieldNames(cursor.columnNames);
    // Preserve ordinal fields, even when joined tables repeat column names.
    const rows = Array.from(cursor.raw());
    const {changes, lastId} = /^(?:insert|replace|update|delete)\b/i.test(query.trimStart())
      ? sql.exec('SELECT changes() AS changes,last_insert_rowid() AS lastId').one()
      : {changes: 0, lastId: 0};
    return {columns, rows, changes, lastId};
  } catch (e) {
    console.error('ADO', e.message);
    return {error: e.message};
  }
}
