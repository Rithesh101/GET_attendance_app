export function projectAttendanceRow(row) {
  if (!row?.id || !row.employee_id) return null;
  return { id: row.id, employee_id: row.employee_id, punch_in_at: row.punch_in_at, punch_out_at: row.punch_out_at };
}
