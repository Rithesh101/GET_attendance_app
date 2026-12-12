import React, { useMemo, useState } from 'react';
import { buildDemoCsv, createDemoDataset, demoFilters, getDemoDate, summarizeDemo } from './demoAnalytics';

const initial = createDemoDataset();
const palette = ['#3478f6', '#17a879', '#f3a43b', '#e36b75'];
const minutes = s => (Date.parse(s.punch_out_at) - Date.parse(s.punch_in_at)) / 60000;
const dateShift = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const shortDate = d => new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));
const initials = name => name.split(' ').map(x => x[0]).slice(0, 2).join('').toUpperCase();

function Donut({ items, total }) {
  let cursor = 0;
  const stops = items.map((item, i) => {
    const start = cursor; cursor += total ? item.value / total * 100 : 0;
    return `${palette[i]} ${start}% ${cursor}%`;
  }).join(', ');
  return <div className="premium-donut-wrap"><div className="premium-donut" style={{ background: `conic-gradient(${stops || '#e9eef5 0 100%'})` }}><div><strong>{total}</strong><span>records</span></div></div><div className="premium-legend">{items.map((item, i) => <div key={item.label}><i style={{ background: palette[i] }}/><span>{item.label}</span><b>{item.value}</b></div>)}</div></div>;
}

function Trend({ rows }) {
  const values = rows.map(x => x.present);
  const max = Math.max(1, ...values);
  const points = values.map((v, i) => `${values.length < 2 ? 50 : 12 + i * 76 / (values.length - 1)},${90 - v / max * 68}`).join(' ');
  return <div className="premium-trend"><svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Daily completed attendance trend"><defs><linearGradient id="demoTrendFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#3478f6" stopOpacity=".22"/><stop offset="100%" stopColor="#3478f6" stopOpacity="0"/></linearGradient></defs><path d={`M ${points.replaceAll(' ', ' L ')} L 88,100 L 12,100 Z`} fill="url(#demoTrendFill)"/><polyline points={points} fill="none" stroke="#3478f6" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"/>{values.map((v,i)=><circle key={i} cx={values.length < 2 ? 50 : 12+i*76/(values.length-1)} cy={90-v/max*68} r="1.8" fill="#fff" stroke="#3478f6" strokeWidth="1.5"/>)}</svg><div className="premium-trend-labels"><span>{rows[0]?.date ? shortDate(rows[0].date) : ''}</span><span>{rows[Math.floor(rows.length/2)]?.date ? shortDate(rows[Math.floor(rows.length/2)].date) : ''}</span><span>{rows.at(-1)?.date ? shortDate(rows.at(-1).date) : ''}</span></div></div>;
}

export default function DemoWorkspace() {
  const [dataset, setDataset] = useState(initial);
  const [range, setRange] = useState('30');
  const [department, setDepartment] = useState('all');
  const [accountStatus, setAccountStatus] = useState('all');
  const [employeeIds, setEmployeeIds] = useState([]);
  const [selectedDate, setSelectedDate] = useState('');
  const today = dataset.days.at(-1);
  const startDate = dateShift(today, -(Number(range) - 1));
  const filtered = useMemo(() => demoFilters(dataset, { startDate, endDate: today, employeeIds, department, accountStatus }), [dataset, startDate, today, employeeIds, department, accountStatus]);
  const metrics = useMemo(() => summarizeDemo(dataset, filtered, { today }), [dataset, filtered, today]);
  const daily = useMemo(() => Array.from({ length: Number(range) }, (_, i) => {
    const date = dateShift(startDate, i);
    const sessions = filtered.sessions.filter(s => getDemoDate(s.punch_in_at) === date);
    return { date, present: sessions.filter(s => s.punch_out_at).length, incomplete: sessions.filter(s => !s.punch_out_at).length };
  }), [filtered, startDate, range]);
  const statusItems = [
    { label: 'Present', value: metrics.completed },
    { label: 'Absent', value: metrics.absences },
    { label: 'On leave', value: metrics.leave },
    { label: 'Incomplete', value: metrics.incomplete }
  ];
  const statusTotal = statusItems.reduce((n, x) => n + x.value, 0);
  const employeeRows = filtered.employees.map(person => {
    const sessions = filtered.sessions.filter(s => s.employee_id === person.id);
    const completed = sessions.filter(s => s.punch_out_at);
    const avg = completed.length ? completed.reduce((n, s) => n + minutes(s), 0) / completed.length : 0;
    return { person, sessions: sessions.length, completed: completed.length, avg, rate: sessions.length ? completed.length / sessions.length * 100 : 0 };
  });
  const exportCsv = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([buildDemoCsv(dataset, filtered)], { type: 'text/csv' }));
    a.download = `DEMO-attendance-${startDate}-${today}.csv`; a.click(); URL.revokeObjectURL(a.href);
  };
  const reset = () => { setDataset(createDemoDataset()); setRange('30'); setDepartment('all'); setAccountStatus('all'); setEmployeeIds([]); setSelectedDate(''); };
  return <main className="premium-demo">
    <header className="premium-top"><div><div className="premium-kicker"><span/> MANAGEMENT ANALYTICS <b>DEMO</b></div><h1>Attendance overview</h1><p>Workforce attendance, exceptions and employee trends at a glance.</p></div><div className="premium-top-actions"><span className="premium-demo-tag">SYNTHETIC DATA</span><button className="premium-export" onClick={exportCsv}>↓ Export CSV</button></div></header>
    <div className="premium-safety"><span>ⓘ</span><div><b>Demonstration workspace</b><small>All four employee profiles and attendance records are fictional. This preview runs locally in your browser and does not write to Supabase.</small></div></div>
    <section className="premium-filterbar"><div className="premium-filter-title"><b>Report filters</b><span>Refine the reporting view</span></div><label>Date range<select value={range} onChange={e=>{setRange(e.target.value);setSelectedDate('');}}><option value="7">Last 7 days</option><option value="14">Last 14 days</option><option value="30">Last 30 days</option></select></label><label>Department<select value={department} onChange={e=>setDepartment(e.target.value)}><option value="all">All departments</option>{[...new Set(dataset.employees.map(x=>x.department))].map(x=><option key={x}>{x}</option>)}</select></label><label>Account status<select value={accountStatus} onChange={e=>setAccountStatus(e.target.value)}><option value="all">All accounts</option><option value="active">Active</option><option value="inactive">Inactive</option></select></label><button className="premium-reset" onClick={reset}>Reset filters</button></section>
    <section className="premium-kpis">
      <article><span className="premium-kpi-icon blue">♙</span><small>Employees</small><strong>{metrics.employees}</strong><em>In selected view</em></article>
      <article><span className="premium-kpi-icon green">✓</span><small>Completed sessions</small><strong>{metrics.completed}</strong><em>Successfully punched out</em></article>
      <article><span className="premium-kpi-icon amber">◷</span><small>Incomplete sessions</small><strong>{metrics.incomplete}</strong><em>Require review</em></article>
      <article><span className="premium-kpi-icon violet">◉</span><small>Average duration</small><strong>{metrics.averageMinutes === null ? '—' : `${(metrics.averageMinutes / 60).toFixed(1)}h`}</strong><em>Completed sessions only</em></article>
    </section>
    <section className="premium-main-grid">
      <article className="premium-card"><div className="premium-card-head"><div><h2>Attendance distribution</h2><p>Record status across the selected period</p></div><span className="premium-card-menu">•••</span></div><Donut items={statusItems} total={statusTotal}/><div className="premium-card-foot">Based on synthetic attendance and leave records.</div></article>
      <article className="premium-card premium-trend-card"><div className="premium-card-head"><div><h2>Attendance trend</h2><p>Daily completed punch-out sessions</p></div><span className="premium-trend-total">{metrics.completed}<small> completed</small></span></div><Trend rows={daily}/><div className="premium-trend-summary"><span><i/> Completed sessions</span><span>{shortDate(startDate)} – {shortDate(today)}</span></div></article>
    </section>
    <section className="premium-card premium-table-card"><div className="premium-card-head"><div><h2>Employee performance</h2><p>Attendance completion and average session duration</p></div><span className="premium-table-count">{employeeRows.length} employees</span></div><div className="premium-table-wrap"><table className="premium-table"><thead><tr><th>EMPLOYEE</th><th>DEPARTMENT</th><th>SESSIONS</th><th>COMPLETED</th><th>COMPLETION RATE</th><th>AVG. DURATION</th><th>ACCOUNT</th></tr></thead><tbody>{employeeRows.map(row=><tr key={row.person.id}><td><div className="premium-person"><span>{initials(row.person.full_name)}</span><b>{row.person.full_name}</b></div></td><td>{row.person.department}</td><td>{row.sessions}</td><td>{row.completed}</td><td><div className="premium-rate"><div><i style={{width:`${row.rate}%`}}/></div><b>{row.rate.toFixed(0)}%</b></div></td><td>{row.avg ? `${(row.avg/60).toFixed(1)} hrs` : '—'}</td><td><span className={row.person.is_active?'premium-status active':'premium-status inactive'}>{row.person.is_active?'Active':'Inactive'}</span></td></tr>)}</tbody></table></div></section>
    <section className="premium-card premium-exceptions"><div className="premium-card-head"><div><h2>Attendance exceptions</h2><p>Incomplete sessions for follow-up</p></div><span className="premium-exception-count">{metrics.incomplete} open</span></div>{filtered.sessions.filter(s=>!s.punch_out_at).length ? <div className="premium-exception-list">{filtered.sessions.filter(s=>!s.punch_out_at).slice(0,6).map(s=>{const p=dataset.employees.find(x=>x.id===s.employee_id);return <div key={s.id}><span className="premium-exception-dot"/><b>{p?.full_name}</b><small>{shortDate(getDemoDate(s.punch_in_at))}</small><em>Missing punch-out</em></div>;})}</div> : <p className="premium-empty">No incomplete sessions in this filtered period.</p>}</section>
    <footer className="premium-footer">DEMO ENVIRONMENT · {startDate} TO {today} · All data is fictional. Session duration is not a measure of productivity.</footer>
  </main>;
}
