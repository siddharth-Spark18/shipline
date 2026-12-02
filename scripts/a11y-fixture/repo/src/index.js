import { formatRow } from './format.js';

export function exportRows(rows) {
  return rows.map(formatRow).join('\n');
}
