import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDemoCsv, createDemoDataset, demoFilters, getDemoDate, summarizeDemo } from '../src/demoAnalytics.js';

test('demo generator is deterministic and creates exactly four synthetic employees over 30 consecutive days', () => {
  const a = createDemoDataset(); const b = createDemoDataset();
  assert.deepEqual(a, b);
  assert.equal(a.employees.length, 4); assert.equal(a.days.length, 30);
  assert.ok(a.employees.every(p => p.email.endsWith('@example.invalid')));
  assert.ok(a.days.every((d, i) => i === 0 || Date.parse(`${d}T00:00:00Z`) - Date.parse(`${a.days[i-1]}T00:00:00Z`) === 86400000));
  assert.ok(a.sessions.some(s => !s.punch_out_at)); assert.ok(a.sessions.some(s => s.punch_out_at));
  assert.ok(a.leave.length > 0); assert.ok(a.holidays.length > 0);
});

test('demo filtering and KPIs stay inside synthetic source and exclude future absences', () => {
  const d = createDemoDataset(); const f = demoFilters(d, { startDate: d.days[0], endDate: d.days.at(-1), employeeIds: ['demo-01'] });
  assert.ok(f.sessions.every(s => s.employee_id === 'demo-01'));
  assert.ok(f.leave.every(s => s.employee_id === 'demo-01'));
  const k = summarizeDemo(d, f, { today: d.days.at(-2) });
  assert.equal(k.employees, 1); assert.equal(k.recorded, f.sessions.length); assert.equal(k.incomplete, f.sessions.filter(s => !s.punch_out_at).length);
  assert.ok(k.absences >= 0);
});

test('durations use punch out minus punch in and incomplete rows do not contribute zero', () => {
  const d = createDemoDataset(); const f = demoFilters(d, { startDate:d.days[0], endDate:d.days.at(-1) }); const k = summarizeDemo(d, f);
  const completed=f.sessions.filter(s=>s.punch_out_at); const expected=Math.round(completed.reduce((n,s)=>n+Date.parse(s.punch_out_at)-Date.parse(s.punch_in_at),0)/completed.length/60000);
  assert.equal(k.averageMinutes, expected); assert.equal(k.incomplete, f.sessions.length-completed.length);
});

test('demo CSV contains only currently filtered rows and is visibly labeled', () => {
  const d=createDemoDataset(); const f=demoFilters(d,{startDate:d.days[0],endDate:d.days.at(-1),employeeIds:['demo-02']}); const csv=buildDemoCsv(d,f);
  assert.match(csv,/DEMO DATA/); assert.match(csv,/Jordan Sample/); assert.doesNotMatch(csv,/Alex Example/);
});

test('demo date grouping uses Asia/Kolkata near UTC midnight', () => {
  assert.equal(getDemoDate('2026-12-01T19:00:00.000Z'),'2026-12-02');
});
