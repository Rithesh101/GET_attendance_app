import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAttendanceCsv, createCoalescedRefreshQueue, fetchAttendanceRange, getAttendanceDateRange, getAttendanceRecordStatus, getMonthInTimeZone, getMonthRange, shiftReportMonth } from '../src/attendanceReports.js';

class MockQuery {
  constructor(rows) {
    this.rows = rows;
    this.filters = {};
  }

  select() { return this; }
  gte(column, value) { this.filters.start = value; return this; }
  lt(column, value) { this.filters.end = value; return this; }
  eq(column, value) { this.filters.employeeId = value; return this; }
  or(value) { this.filters.cursor = value; return this; }
  order() { return this; }
  limit(value) { this.pageSize = value; return this; }

  then(resolve, reject) {
    try {
      let matches = this.rows.filter((row) => Date.parse(row.punch_in_at) >= Date.parse(this.filters.start) && Date.parse(row.punch_in_at) < Date.parse(this.filters.end));
      if (this.filters.employeeId) matches = matches.filter((row) => row.employee_id === this.filters.employeeId);
      if (this.filters.cursor) {
        const match = this.filters.cursor.match(/^punch_in_at\.lt\.(.*),and\(punch_in_at\.eq\.(.*),id\.lt\.(.*)\)$/);
        const cursorTimestamp = match?.[1];
        const cursorId = match?.[3];
        assert.ok(cursorTimestamp && cursorId);
        matches = matches.filter((row) => Date.parse(row.punch_in_at) < Date.parse(cursorTimestamp) || (row.punch_in_at === cursorTimestamp && row.id < cursorId));
      }
      matches.sort((a, b) => b.punch_in_at.localeCompare(a.punch_in_at) || b.id.localeCompare(a.id));
      return Promise.resolve({ data: matches.slice(0, this.pageSize), error: null }).then(resolve, reject);
    } catch (error) {
      return Promise.reject(error).then(resolve, reject);
    }
  }
}

function mockClient(rows) {
  return { from: () => ({ select: () => new MockQuery(rows) }) };
}

test('day, week, month and custom attendance filters use IST half-open ranges',()=>{
  const now=new Date('2026-12-08T20:00:00Z');
  assert.deepEqual(getAttendanceDateRange('day',{now}),{startInclusive:'2026-12-09T00:00:00+05:30',endExclusive:'2026-12-10T00:00:00+05:30'});
  assert.deepEqual(getAttendanceDateRange('week',{now}),{startInclusive:'2026-12-07T00:00:00+05:30',endExclusive:'2026-12-10T00:00:00+05:30'});
  assert.deepEqual(getAttendanceDateRange('month',{now}),{startInclusive:'2026-12-01T00:00:00+05:30',endExclusive:'2027-01-01T00:00:00+05:30'});
  assert.deepEqual(getAttendanceDateRange('custom',{startDate:'2026-11-30',endDate:'2026-12-02'}),{startInclusive:'2026-11-30T00:00:00+05:30',endExclusive:'2026-12-03T00:00:00+05:30'});
  assert.throws(()=>getAttendanceDateRange('custom',{startDate:'2026-12-03',endDate:'2026-12-02'}),/must not follow/);
});

test('month boundaries are explicit Asia/Kolkata half-open timestamps', () => {
  assert.deepEqual(getMonthRange('2026-02'), {
    startInclusive: '2026-02-01T00:00:00+05:30',
    endExclusive: '2026-03-01T00:00:00+05:30',
  });
  assert.deepEqual(getMonthRange('2026-12'), {
    startInclusive: '2026-12-01T00:00:00+05:30',
    endExclusive: '2027-01-01T00:00:00+05:30',
  });
});

test('current month is derived in Asia/Kolkata, including UTC month boundaries', () => {
  assert.equal(getMonthInTimeZone(new Date('2026-01-31T19:00:00Z')), '2026-02');
});

test('month navigation crosses year boundaries and handles leap-month navigation', () => {
  assert.equal(shiftReportMonth('2026-01', -1), '2025-12');
  assert.equal(shiftReportMonth('2026-12', 1), '2027-01');
  assert.equal(shiftReportMonth('2024-02', 1), '2024-03');
});

test('range retrieval pages beyond one page, applies employee scope, and includes start but excludes end', async () => {
  const rows = [
    { id: 'a', employee_id: 'employee-1', punch_in_at: '2026-02-28T18:29:59.000Z' },
    { id: 'b', employee_id: 'employee-1', punch_in_at: '2026-02-20T10:00:00.000Z' },
    { id: 'c', employee_id: 'employee-2', punch_in_at: '2026-02-19T10:00:00.000Z' },
    { id: 'd', employee_id: 'employee-1', punch_in_at: '2026-02-02T00:00:00.000Z' },
    { id: 'e', employee_id: 'employee-1', punch_in_at: '2026-02-01T18:30:00.000Z' },
  ];
  const result = await fetchAttendanceRange(mockClient(rows), {
    startInclusive: '2026-02-01T00:00:00+05:30',
    endExclusive: '2026-03-01T00:00:00+05:30',
    role: 'employee',
    employeeId: 'employee-1',
    pageSize: 2,
  });
  assert.deepEqual(result.map((row) => row.id), ['a', 'b', 'd', 'e']);
});

test('range retrieval rejects missing employee scope and malformed months', async () => {
  assert.throws(() => getMonthRange('2026-13'), TypeError);
  await assert.rejects(fetchAttendanceRange(mockClient([]), {
    startInclusive: '2026-02-01T00:00:00+05:30',
    endExclusive: '2026-03-01T00:00:00+05:30',
    role: 'employee',
  }), /Employee reports require an employee ID/);
});

test('manual refresh starts a report request immediately', async () => {
  let calls = 0;
  const queue = createCoalescedRefreshQueue(async () => { calls += 1; });
  await queue.refresh();
  assert.equal(calls, 1);
});

test('Realtime invalidations are debounced and concurrent refresh requests serialize', async () => {
  let calls = 0;
  let active = 0;
  let maxActive = 0;
  let releaseFirst;
  let announceFirst;
  const firstStarted = new Promise((resolve) => { announceFirst = resolve; });
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  const queue = createCoalescedRefreshQueue(async () => {
    calls += 1;
    active += 1;
    maxActive = Math.max(maxActive, active);
    if (calls === 1) announceFirst();
    if (calls === 1) await firstGate;
    active -= 1;
  }, 15);

  const firstRun = queue.refresh();
  await firstStarted;
  queue.invalidate();
  queue.invalidate();
  queue.invalidate();
  await new Promise((resolve) => setTimeout(resolve, 25));
  releaseFirst();
  await firstRun;

  assert.equal(calls, 2);
  assert.equal(maxActive, 1);
});

test('CSV exports exactly the filtered rows and uses the same open/completed status labels', () => {
  const allRows = [
    { id: '1', employee_id: 'employee-1', punch_in_at: '2026-02-05T03:30:00.000Z', punch_out_at: '2026-02-05T12:00:00.000Z' },
    { id: '2', employee_id: 'employee-2', punch_in_at: '2026-02-06T03:30:00.000Z', punch_out_at: null },
  ];
  const employees = [
    { id: 'employee-1', full_name: 'Asha Rao' },
    { id: 'employee-2', full_name: 'Dev Patel' },
  ];
  const visibleRows = allRows.filter((row) => row.employee_id === 'employee-2');
  const csv = buildAttendanceCsv(visibleRows, employees, { includeEmployee: true });
  const lines = csv.split('\n');
  assert.equal(lines.length, visibleRows.length + 1);
  assert.match(lines[0], /Employee.*Date \(IST\).*Punch In.*Punch Out.*Status/);
  assert.match(lines[1], /Dev Patel/);
  assert.doesNotMatch(csv, /Asha Rao/);
  assert.equal(getAttendanceRecordStatus(allRows[0]), 'Completed');
  assert.equal(getAttendanceRecordStatus(allRows[1]), 'Currently open');
  assert.equal(allRows.length, 2, 'filtering the displayed rows leaves the full report dataset intact');
  const employeeCsv = buildAttendanceCsv([allRows[0]]);
  assert.match(employeeCsv.split('\n')[0], /^"Date \(IST\)"/);
  assert.match(employeeCsv, /"Completed"/);
});

test('CSV export neutralizes formula-like employee names after whitespace and control characters', () => {
  const rows = [
    { id: '1', employee_id: 'employee-1', punch_in_at: '2026-02-05T03:30:00.000Z', punch_out_at: null },
    { id: '2', employee_id: 'employee-2', punch_in_at: '2026-02-06T03:30:00.000Z', punch_out_at: null },
    { id: '3', employee_id: 'employee-3', punch_in_at: '2026-02-07T03:30:00.000Z', punch_out_at: null },
  ];
  const employees = [
    { id: 'employee-1', full_name: '=1+1' },
    { id: 'employee-2', full_name: '  +HYPERLINK("https://example.invalid")' },
    { id: 'employee-3', full_name: '\t@SUM(1,1)' },
  ];
  const csv = buildAttendanceCsv(rows, employees, { includeEmployee: true });
  assert.match(csv, /"'=1\+1"/);
  assert.match(csv, /"'  \+HYPERLINK/);
  assert.match(csv, /"'\t@SUM/);
});
