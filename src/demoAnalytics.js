export const DEMO_SEED = 409;
export const DEMO_TIME_ZONE = 'Asia/Kolkata';
const PEOPLE = [
  ['demo-01', 'Alex Example', 'Operations'],
  ['demo-02', 'Jordan Sample', 'Finance'],
  ['demo-03', 'Casey Test', 'People'],
  ['demo-04', 'Taylor Fiction', 'Operations'],
];

function random(seed) {
  let state = seed >>> 0;
  return () => { state = (1664525 * state + 1013904223) >>> 0; return state / 4294967296; };
}
const dateAdd = (value, amount) => { const d = new Date(`${value}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + amount); return d.toISOString().slice(0, 10); };
const dateParts = value => value.split('-').map(Number);

export function createDemoDataset({ endDate = '2026-12-08', seed = DEMO_SEED } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(endDate) || !Number.isFinite(Date.parse(`${endDate}T00:00:00Z`))) throw new TypeError('Demo end date must be YYYY-MM-DD');
  const employees = PEOPLE.map(([id, full_name, department], index) => ({ id, full_name, department, email: `demo-${index + 1}@example.invalid`, role: 'employee', is_active: index !== 3 }));
  const randomValue = random(seed);
  const days = Array.from({ length: 30 }, (_, i) => dateAdd(endDate, i - 29));
  const sessions = []; const leave = []; const holidays = [];
  for (const [employeeIndex, employee] of employees.entries()) for (const [dayIndex, day] of days.entries()) {
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    if (weekday === 0 || weekday === 6) { holidays.push({ employee_id: employee.id, date: day, status: 'Holiday/non-working day', type: 'Illustrative weekend' }); continue; }
    const draw = randomValue();
    if (draw < 0.045) { leave.push({ id: `leave-${employeeIndex}-${dayIndex}`, employee_id: employee.id, date: day, status: 'Approved leave', leave_type: 'Demo personal leave', reason: 'Synthetic scenario' }); continue; }
    if (draw < 0.115) continue; // Scheduled day with no attendance record (illustrative absence).
    const inMinute = 8 * 60 + 35 + Math.floor(randomValue() * 100) + (employeeIndex % 2) * 5;
    const inAt = new Date(`${day}T00:00:00+05:30`); inAt.setUTCMinutes(inAt.getUTCMinutes() + inMinute);
    const id = `session-${employeeIndex}-${dayIndex}`;
    const incomplete = draw > 0.91;
    const outMinute = inMinute + 7 * 60 + Math.floor(randomValue() * 120);
    const outAt = new Date(`${day}T00:00:00+05:30`); outAt.setUTCMinutes(outAt.getUTCMinutes() + outMinute);
    sessions.push({ id, employee_id: employee.id, punch_in_at: inAt.toISOString(), punch_out_at: incomplete ? null : outAt.toISOString() });
  }
  return { label: 'DEMO DATA', seed, timeZone: DEMO_TIME_ZONE, employees, days, sessions, leave, holidays, calendar: { description: 'Illustrative Monday-Friday demo calendar only; not a company policy.' } };
}

export function getDemoDate(value) { return new Intl.DateTimeFormat('en-CA', { timeZone: DEMO_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value)); }
export function demoFilters(dataset, { startDate, endDate, employeeIds = [], department = 'all', accountStatus = 'all' } = {}) {
  const employees = dataset.employees.filter(p => (!employeeIds.length || employeeIds.includes(p.id)) && (department === 'all' || p.department === department) && (accountStatus === 'all' || (accountStatus === 'active') === p.is_active));
  const ids = new Set(employees.map(p => p.id));
  return { startDate, endDate, employees, sessions: dataset.sessions.filter(s => ids.has(s.employee_id) && getDemoDate(s.punch_in_at) >= startDate && getDemoDate(s.punch_in_at) <= endDate), leave: dataset.leave.filter(x => ids.has(x.employee_id) && x.date >= startDate && x.date <= endDate), holidays: dataset.holidays.filter(x => ids.has(x.employee_id) && x.date >= startDate && x.date <= endDate) };
}
export function summarizeDemo(dataset, filtered, { today = dataset.days.at(-1) } = {}) {
  const dates = dataset.days.filter(d => d >= filtered.startDate && d <= filtered.endDate);
  const sessionKeys = new Set(filtered.sessions.map(s => `${s.employee_id}:${getDemoDate(s.punch_in_at)}`));
  const leaveKeys = new Set(filtered.leave.map(x => `${x.employee_id}:${x.date}`));
  let absences = 0;
  for (const person of filtered.employees) for (const day of dates) {
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    if (day <= today && weekday > 0 && weekday < 6 && !sessionKeys.has(`${person.id}:${day}`) && !leaveKeys.has(`${person.id}:${day}`)) absences++;
  }
  const completed = filtered.sessions.filter(s => s.punch_out_at);
  const duration = s => (Date.parse(s.punch_out_at) - Date.parse(s.punch_in_at)) / 60000;
  return { employees: filtered.employees.length, recorded: filtered.sessions.length, completed: completed.length, incomplete: filtered.sessions.length - completed.length, leave: filtered.leave.length, absences, pending: 0, averageMinutes: completed.length ? Math.round(completed.reduce((n, s) => n + duration(s), 0) / completed.length) : null };
}
export function buildDemoCsv(dataset, filtered) {
  const esc = x => `"${String(x ?? '').replaceAll('"', '""')}"`;
  const lines = [['DEMO DATA','Employee','Date (IST)','Punch in (IST)','Punch out (IST)','Status']];
  for (const s of filtered.sessions) lines.push(['DEMO DATA', dataset.employees.find(p => p.id === s.employee_id)?.full_name, getDemoDate(s.punch_in_at), s.punch_in_at, s.punch_out_at || '', s.punch_out_at ? 'Completed' : 'Incomplete']);
  for (const l of filtered.leave) lines.push(['DEMO DATA', dataset.employees.find(p => p.id === l.employee_id)?.full_name, l.date, '', '', 'Approved leave']);
  return lines.map(row => row.map(esc).join(',')).join('\n');
}
