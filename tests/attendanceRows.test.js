import test from 'node:test';
import assert from 'node:assert/strict';
import { projectAttendanceRow } from '../src/attendanceRows.js';

test('attendance dashboard projection excludes all location and accuracy values', () => {
  const row = projectAttendanceRow({
    id: 'session', employee_id: 'employee', punch_in_at: 'in', punch_out_at: 'out',
    punch_in_lat: 10, punch_in_lng: 11, punch_in_accuracy_m: 2,
    punch_out_lat: 12, punch_out_lng: 13, punch_out_accuracy_m: 3,
  });
  assert.deepEqual(row, { id: 'session', employee_id: 'employee', punch_in_at: 'in', punch_out_at: 'out' });
});

test('attendance realtime projection rejects incomplete records', () => {
  assert.equal(projectAttendanceRow({ id: 'session' }), null);
});

test('dashboard source uses an explicit profile projection without broad row selection', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../src/main.jsx', import.meta.url), 'utf8');
  assert.match(source, /from\('profiles'\)\.select\('id,full_name,email,department,role,is_active'\)/);
  assert.doesNotMatch(source, /from\('attendance_sessions'\)\.select\('\*'\)/);
});
