import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, CalendarDays, Check, ChevronLeft, ChevronRight, Clock3, Download, RefreshCw, Search, Settings2, ShieldAlert, Users } from 'lucide-react';
import Chart from 'chart.js/auto';
import { fetchAttendanceRange, REPORTING_TIME_ZONE } from './attendanceReports';

const IST = REPORTING_TIME_ZONE;
const dayFmt = new Intl.DateTimeFormat('en-IN', { timeZone: IST, weekday: 'short', day: '2-digit', month: 'short' });
const timeFmt = new Intl.DateTimeFormat('en-IN', { timeZone: IST, hour: '2-digit', minute: '2-digit', hour12: true });
const fullDateFmt = new Intl.DateTimeFormat('en-IN', { timeZone: IST, weekday: 'long', day: '2-digit', month: 'short', year: 'numeric' });
const monthFmt = new Intl.DateTimeFormat('en-IN', { timeZone: IST, month: 'long', year: 'numeric' });
const dateKey = value => new Intl.DateTimeFormat('en-CA', { timeZone: IST, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));
const addDays = (value, n) => { const d = new Date(value + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const mondayOf = value => { const d = new Date(value + 'T00:00:00Z'); return addDays(value, -((d.getUTCDay() + 6) % 7)); };
const dateRange = (start, end) => ({ startInclusive: start + 'T00:00:00+05:30', endExclusive: addDays(end, 1) + 'T00:00:00+05:30' });
const isoToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: IST, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const hours = row => row.punch_out_at ? Math.max(0, (Date.parse(row.punch_out_at) - Date.parse(row.punch_in_at)) / 3600000) : 0;
const fmtHours = value => Number.isFinite(value) ? value.toFixed(1) + ' h' : '—';
const fmtTime = value => value ? timeFmt.format(new Date(value)) : '—';
const fmtDate = value => value ? dayFmt.format(new Date(value + 'T12:00:00+05:30')) : '—';
const esc = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';

function workdays(start, end, today) {
  const result = [];
  for (let d = start; d <= end && d <= today; d = addDays(d, 1)) {
    const weekday = new Date(d + 'T00:00:00Z').getUTCDay();
    if (weekday >= 1 && weekday <= 5) result.push(d);
  }
  return result;
}
function makeDayRows(people, sessions, leave, dates, today) {
  const sessionMap = new Map();
  sessions.forEach(row => {
    const key = row.employee_id + ':' + dateKey(row.punch_in_at);
    if (!sessionMap.has(key)) sessionMap.set(key, []);
    sessionMap.get(key).push(row);
  });
  const leaveMap = new Map();
  leave.filter(row => row.status === 'approved').forEach(row => {
    for (let d = row.start_date; d <= row.end_date; d = addDays(d, 1)) leaveMap.set(row.employee_id + ':' + d, row);
  });
  const rows = [];
  for (const person of people) for (const date of dates) {
    const key = person.id + ':' + date;
    const daySessions = sessionMap.get(key) || [];
    if (daySessions.length) {
      daySessions.forEach(session => rows.push({ id: session.id, employee_id: person.id, name: person.full_name, department: person.department || 'Unassigned', date, session, status: session.punch_out_at ? 'Completed' : 'Incomplete', duration: hours(session) }));
    } else if (leaveMap.has(key)) {
      rows.push({ id: 'leave:' + key, employee_id: person.id, name: person.full_name, department: person.department || 'Unassigned', date, session: null, leave: leaveMap.get(key), status: 'Leave', duration: 0 });
    } else if (date < today && person.is_active !== false && (!person.created_at || date >= dateKey(person.created_at))) {
      rows.push({ id: 'absent:' + key, employee_id: person.id, name: person.full_name, department: person.department || 'Unassigned', date, session: null, status: 'Absent', duration: 0 });
    }
  }
  return rows;
}
function aggregateDays(dayRows) {
  const byPersonDay = new Map();
  dayRows.forEach(row => {
    const key = row.employee_id + ':' + row.date;
    const previous = byPersonDay.get(key);
    if (!previous || (row.status === 'Completed' && previous.status !== 'Completed') || (row.status === 'Incomplete' && previous.status === 'Absent')) byPersonDay.set(key, row);
  });
  const counts = { Completed: 0, Incomplete: 0, Leave: 0, Absent: 0 };
  byPersonDay.forEach(row => { counts[row.status] = (counts[row.status] || 0) + 1; });
  return { counts, days: [...byPersonDay.values()] };
}
function StatCard({ label, value, detail, icon: Icon, tone = 'neutral' }) {
  return <article className="analytics-stat"><div className={'analytics-stat-icon ' + tone}><Icon size={18}/></div><span>{label}</span><strong>{value}</strong>{detail && <small>{detail}</small>}</article>;
}
function Panel({ title, subtitle, action, children, className = '' }) {
  return <section className={'analytics-panel ' + className}><div className="analytics-panel-head"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{action}</div>{children}</section>;
}
function BarChart({ title, subtitle, data, valueKey = 'value', labelKey = 'label', suffix = '', target = null, compact = false }) {
  const canvasRef = useRef(null);
  const chartData = useMemo(() => data.map(item => ({ ...item, value: Number(item[valueKey]) || 0 })), [data, valueKey]);
  useEffect(() => {
    if (!canvasRef.current || !chartData.length) return undefined;
    const labels = chartData.map(item => item[labelKey]);
    const datasets = [{
      type: 'bar',
      label: title,
      data: chartData.map(item => item.value),
      backgroundColor: '#269b79',
      hoverBackgroundColor: '#167a5d',
      borderRadius: 5,
      maxBarThickness: 30
    }];
    if (target !== null) datasets.push({
      type: 'line', label: 'Target ' + target + suffix,
      data: labels.map(() => target), borderColor: '#e39a35',
      borderDash: [5, 4], borderWidth: 2, pointRadius: 0,
      pointHitRadius: 8, fill: false
    });
    const chart = new Chart(canvasRef.current, {
      data: { labels, datasets },
      options: {
        responsive: true, maintainAspectRatio: false, animation: { duration: 220 },
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: target !== null, labels: { boxWidth: 10, boxHeight: 8, font: { size: 10 } } },
          tooltip: { callbacks: { afterBody: items => { const item = chartData[items[0]?.dataIndex]; return item?.tooltip ? [item.tooltip] : []; } } }
        },
        scales: {
          x: { grid: { display: false }, ticks: { color: '#8793a5', maxRotation: 0, autoSkip: true, font: { size: 9 } }, border: { display: false } },
          y: { beginAtZero: true, suggestedMax: target || undefined, grid: { color: '#edf1f5' }, ticks: { color: '#8793a5', font: { size: 9 }, callback: value => value + suffix }, border: { display: false } }
        }
      }
    });
    return () => chart.destroy();
  }, [chartData, labelKey, suffix, target, title]);
  if (!chartData.length) return <div className="analytics-empty">No records for this period.</div>;
  return <div className={'analytics-chart-canvas ' + (compact ? 'compact' : '')} role="img" aria-label={title}><canvas ref={canvasRef} aria-label={title}/></div>;
}
function Donut({ counts }) {
  const canvasRef = useRef(null);
  const entries = useMemo(() => [
    { key: 'Completed', color: '#15966b' },
    { key: 'Incomplete', color: '#e6a23c' },
    { key: 'Leave', color: '#6486d8' },
    { key: 'Absent', color: '#dc6b75' }
  ], []);
  const total = entries.reduce((sum, item) => sum + (counts[item.key] || 0), 0);
  useEffect(() => {
    if (!canvasRef.current) return undefined;
    const centerLabel = {
      id: 'attendanceCenterLabel',
      afterDraw(chart) {
        const { ctx, chartArea } = chart;
        if (!chartArea) return;
        const x = (chartArea.left + chartArea.right) / 2;
        const y = (chartArea.top + chartArea.bottom) / 2;
        ctx.save();
        ctx.textAlign = 'center';
        ctx.fillStyle = '#26354d';
        ctx.font = '800 22px Manrope, sans-serif';
        ctx.fillText(String(total), x, y + 1);
        ctx.fillStyle = '#8a96a8';
        ctx.font = '10px "DM Sans", sans-serif';
        ctx.fillText('days', x, y + 17);
        ctx.restore();
      }
    };
    const chart = new Chart(canvasRef.current, {
      type: 'doughnut',
      data: { labels: entries.map(item => item.key), datasets: [{ data: entries.map(item => counts[item.key] || 0), backgroundColor: entries.map(item => item.color), borderWidth: 0, hoverOffset: 5 }] },
      plugins: [centerLabel],
      options: {
        responsive: true, maintainAspectRatio: true, cutout: '76%',
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: context => context.label + ': ' + context.formattedValue + ' employee-days' } } }
      }
    });
    return () => chart.destroy();
  }, [counts, entries, total]);
  return <div className="analytics-donut-wrap">
    <div className="analytics-donut-canvas"><canvas ref={canvasRef} role="img" aria-label={'Attendance status: ' + entries.map(item => item.key + ' ' + (counts[item.key] || 0)).join(', ')}/></div>
    <div className="analytics-legend">{entries.map(item => <div key={item.key}><i style={{ background: item.color }}/><span>{item.key}</span><strong>{counts[item.key] || 0}</strong></div>)}</div>
  </div>;
}
function WeekNavigation({ value, onChange }) {
  return <div className="analytics-period"><button aria-label="Previous week" onClick={() => onChange(addDays(value, -7))}><ChevronLeft size={16}/></button><input aria-label="Choose week starting date" type="date" value={value} onChange={e => onChange(mondayOf(e.target.value))}/><button aria-label="Next week" onClick={() => onChange(addDays(value, 7))}><ChevronRight size={16}/></button></div>;
}
function MonthNavigation({ value, onChange }) {
  const shift = delta => { const [y, m] = value.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + delta, 1)); onChange(d.toISOString().slice(0, 7)); };
  return <div className="analytics-period"><button aria-label="Previous month" onClick={() => shift(-1)}><ChevronLeft size={16}/></button><input aria-label="Choose month" type="month" value={value} onChange={e => onChange(e.target.value)}/><button aria-label="Next month" onClick={() => shift(1)}><ChevronRight size={16}/></button></div>;
}
function ToggleCustomize({ visible, setVisible }) {
  const [open, setOpen] = useState(false);
  const options = [['kpis', 'KPI cards'], ['weeklyRate', 'Weekly attendance rate'], ['dailyPresence', 'People present per day'], ['distribution', 'Attendance distribution'], ['performance', 'Employee performance'], ['attention', 'Needs attention']];
  return <div className="analytics-customize"><button className="analytics-outline-button" onClick={() => setOpen(v => !v)}><Settings2 size={15}/> Customize</button>{open && <div className="analytics-customize-menu"><strong>Show on overview</strong>{options.map(([key, label]) => <label key={key}><input type="checkbox" checked={visible[key] !== false} onChange={e => setVisible(v => ({ ...v, [key]: e.target.checked }))}/>{label}</label>)}</div>}</div>;
}
function downloadCsv(filename, headers, rows) {
  const content = [headers, ...rows].map(row => row.map(esc).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8;' }));
  const link = document.createElement('a'); link.href = url; link.download = filename; link.click(); URL.revokeObjectURL(url);
}

export default function AttendanceAnalytics({ supabase, profile, employees: initialEmployees = [], page, onRefresh, onPunch, busy, openSession, fence }) {
  const today = isoToday();
  const [overviewStart, setOverviewStart] = useState(addDays(today, -29));
  const [overviewEnd, setOverviewEnd] = useState(today);
  const [weekStart, setWeekStart] = useState(mondayOf(today));
  const [month, setMonth] = useState(today.slice(0, 7));
  const [logStart, setLogStart] = useState(addDays(today, -89));
  const [logEnd, setLogEnd] = useState(today);
  const [rows, setRows] = useState([]);
  const [leave, setLeave] = useState([]);
  const [people, setPeople] = useState(initialEmployees);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [employeeFilter, setEmployeeFilter] = useState('all');
  const [departmentFilter, setDepartmentFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [weekFilter, setWeekFilter] = useState('all');
  const [sort, setSort] = useState({ key: 'date', direction: 'desc' });
  const [pageIndex, setPageIndex] = useState(0);
  const [pageSize, setPageSize] = useState(20);
  const [visible, setVisible] = useState({ kpis: true, weeklyRate: true, dailyPresence: true, distribution: true, performance: true, attention: true });
  const [leaveBusy, setLeaveBusy] = useState('');
  const isAdmin = profile?.role === 'admin';
  const isEmployee = profile?.role === 'employee';
  const scopedPeople = useMemo(() => isAdmin ? people.filter(p => p.role === 'employee') : [profile], [isAdmin, people, profile]);
  const activePeople = useMemo(() => scopedPeople.filter(p => p.is_active !== false && (page !== 'admin-overview' || departmentFilter === 'all' || p.department === departmentFilter)), [scopedPeople, departmentFilter, page]);
  const range = useMemo(() => {
    if (page === 'weekly-hours') return <div className="attendance-analytics">{header('TEAM REPORTING', 'Weekly hours', 'Compare working hours against the 8-hour daily target.', <WeekNavigation value={weekStart} onChange={setWeekStart}/>)}<div className="analytics-kpis"><StatCard icon={Clock3} label="Total hours" value={fmtHours(totalHours)} detail="Completed sessions only"/><StatCard icon={Activity} label="Average per day" value={fmtHours(completedDays ? totalHours / completedDays : 0)} detail="Per completed employee-day"/><StatCard icon={Users} label="Employees present" value={employeeStats.filter(x => x.days > 0).length + ' of ' + activePeople.length} detail="At least one completed day"/><StatCard icon={ShieldAlert} label="Long days" value={completedSessions.filter(row => hours(row) > 9).length} detail="Over 9 hours"/></div><div className="analytics-two-col"><Panel title="Average hours by department" subtitle="Completed hours per completed day"><BarChart title="Average hours by department" data={departmentStats} suffix="h" target={8}/></Panel><Panel title="Team hours per day" subtitle="Total completed hours"><BarChart title="Team hours per day" data={teamHoursByDay} suffix="h"/></Panel></div><Panel title="Hours by employee" subtitle="Daily hours compared with attendance status"><div className="analytics-table-wrap"><table className="analytics-table analytics-heat-table"><thead><tr><th>Employee</th><th>Department</th>{['Mon','Tue','Wed','Thu','Fri'].map((d,i)=><th key={d}>{d} {Number(addDays(weekStart,i).slice(8))}</th>)}<th>Total</th></tr></thead><tbody>{activePeople.map(person=>{const own=completedSessions.filter(r=>r.employee_id===person.id);const total=own.reduce((sum,r)=>sum+hours(r),0);return <tr key={person.id}><td><strong>{person.full_name}</strong></td><td>{person.department||'—'}</td>{Array.from({length:5},(_,i)=>{const date=addDays(weekStart,i);const day=own.filter(r=>dateKey(r.punch_in_at)===date).reduce((sum,r)=>sum+hours(r),0);const status=day?fmtHours(day):daySummary.days.find(d=>d.employee_id===person.id&&d.date===date)?.status||'—';return <td key={date}><span className={day?'analytics-heat-pill':'analytics-heat-pill muted'} title={person.full_name+' · '+date+' · '+(day?fmtHours(day):status)} style={day?{background:'rgba(37,99,235,'+(0.10+Math.min(day/10,1)*0.28)+')'}:{}}>{day?fmtHours(day):status}</span></td>;})}<td><strong>{fmtHours(total)}</strong></td></tr>;})}</tbody></table></div></Panel><div className="analytics-footer">Reporting timezone: Asia/Kolkata · Monday–Friday · Completed sessions only.</div></div>;

    if (page === 'monthly-hours') return <div className="attendance-analytics">{header('TEAM REPORTING', 'Monthly hours', 'Completed hours, daily averages and variance from the 8-hour target.', <MonthNavigation value={month} onChange={setMonth}/>)}<div className="analytics-kpis"><StatCard icon={Clock3} label="Total hours" value={fmtHours(totalHours)} detail="Completed sessions only"/><StatCard icon={Activity} label="Average per day" value={fmtHours(completedDays ? totalHours / completedDays : 0)} detail="Per completed day"/><StatCard icon={Check} label="Attendance rate" value={attendanceRate.toFixed(1)+'%'} detail={month+' · scheduled employee-days'}/><StatCard icon={Users} label="Completed days" value={completedDays} detail="Employee-days"/></div><div className="analytics-two-col monthly-chart-row"><Panel title="Daily attendance rate" subtitle="Workdays in the selected month"><BarChart title="Daily attendance rate" data={monthlyAttendanceRate} suffix="%"/></Panel><Panel title={monthFmt.format(new Date(month+'-01T12:00:00+05:30'))+' by status'} subtitle={activePeople.length+' employees · employee-days'}><Donut counts={statusCounts}/></Panel></div><Panel title="Employee summary" subtitle="Difference = total hours − (8 × completed days)"><div className="analytics-table-wrap"><table className="analytics-table"><thead><tr><th>Employee</th><th>Department</th><th>Completed days</th><th>Total hours</th><th>Average</th><th>Vs 8 h target</th></tr></thead><tbody>{employeeStats.map(p=><tr key={p.id}><td><strong>{p.full_name}</strong></td><td>{p.department||'—'}</td><td>{p.days}</td><td>{fmtHours(p.total)}</td><td>{fmtHours(p.average)}</td><td className={p.difference<0?'negative':'positive'}>{p.difference>0?'+':''}{fmtHours(p.difference)}</td></tr>)}</tbody></table></div></Panel><div className="analytics-footer">Reporting timezone: Asia/Kolkata · Completed sessions only.</div></div>;

    if (page === 'employee-dashboard') return <div className="attendance-analytics">{header('MY WORKSPACE', 'Good '+(Number(new Intl.DateTimeFormat('en-IN',{timeZone:IST,hour:'2-digit',hourCycle:'h23'}).format(new Date()))<12?'morning':'afternoon')+', '+(profile.full_name||'').split(' ')[0], 'Your attendance and hours for the selected week.', <WeekNavigation value={weekStart} onChange={setWeekStart}/>)}<div className="analytics-two-col employee-top-grid"><Panel title="Punch status" subtitle="GPS verification is required for every punch."><div className="employee-punch-card"><div><small>Today · {fmtDate(today)}</small><strong>{openSession?'Punched in':'Not punched in'}</strong><span>{openSession?'Punched in at '+fmtTime(openSession.punch_in_at):'No open attendance session'}</span></div><div className="analytics-punch-actions"><button className="analytics-primary-button" disabled={busy||!fence||!!openSession} onClick={()=>void punchAndRefresh('punch_in')}>Punch in</button><button className="analytics-primary-button" disabled={busy||!fence||!openSession} onClick={()=>void punchAndRefresh('punch_out')}>Punch out</button></div><small className="employee-gps-state">{fence?'Office GPS and registered-device verification apply.':'Office boundary is not configured.'}</small></div></Panel><Panel title={monthFmt.format(new Date(today.slice(0,7)+'-01T12:00:00+05:30'))} subtitle="Employee-days by status"><Donut counts={employeeMonthStatus}/></Panel></div><div className="analytics-kpis"><StatCard icon={Clock3} label="This week" value={fmtHours(myWeekHours)} detail={myWeekDays+' completed days'}/><StatCard icon={Activity} label="Weekly average" value={fmtHours(myWeekDays?myWeekHours/myWeekDays:0)} detail="Per completed day"/><StatCard icon={CalendarDays} label="Monthly average" value={fmtHours(myMonthDays?myMonthHours/myMonthDays:0)} detail={fmtHours(myMonthHours)+' in '+monthFmt.format(new Date(today.slice(0,7)+'-01T12:00:00+05:30'))}/><StatCard icon={ShieldAlert} label="To fix" value={attentionRows.filter(r=>r.employee_id===profile.id).length} detail="Missing punch-outs and absences" tone="warning"/></div><div className="analytics-two-col employee-lower-grid"><Panel title="My hours this week" subtitle="Completed days · 8 h target"><BarChart title="My hours this week" data={dailyHours} suffix="h" target={8}/></Panel><Panel title="My log" subtitle="Latest five workdays"><div className="analytics-table-wrap"><table className="analytics-table"><thead><tr><th>Date</th><th>Punch in</th><th>Punch out</th><th>Duration</th><th>Status</th></tr></thead><tbody>{myRecentRows.map(row=><tr key={row.id}><td>{fmtDate(row.date)}</td><td>{row.session?.punch_in_at?fmtTime(row.session.punch_in_at):'—'}</td><td>{row.session?.punch_out_at?fmtTime(row.session.punch_out_at):'—'}</td><td>{row.duration?fmtHours(row.duration):'—'}</td><td><span className={'analytics-status '+row.status.toLowerCase()}>{row.status}</span></td></tr>)}{!myRecentRows.length&&<tr><td colSpan="5"><div className="analytics-empty">No attendance records yet.</div></td></tr>}</tbody></table></div><button className="analytics-outline-button employee-view-log" onClick={()=>onRefresh?.()}>Refresh my log</button></Panel></div><Panel title="Items to fix" subtitle="Incomplete sessions and missed workdays">{attentionRows.filter(r=>r.employee_id===profile.id).length?<div className="analytics-attention-list">{attentionRows.filter(r=>r.employee_id===profile.id).map(row=><div key={row.id}><span className={'analytics-status '+row.status.toLowerCase()}>{row.status}</span><strong>{fmtDate(row.date)}</strong><small>{row.status==='Incomplete'?'Please contact your administrator to correct a missing punch-out.':'No punch-in or approved leave recorded.'}</small></div>)}</div>:<div className="analytics-empty">No items need attention.</div>}</Panel><div className="analytics-footer">Reporting timezone: Asia/Kolkata · Your records only.</div></div>;

    if (page === 'my-log') return <div className="attendance-analytics">{header('EMPLOYEE WORKSPACE', 'My Log', 'Your attendance history. Only your records are visible.')}{logTable}</div>;

  const overviewControls = <><WeekNavigation value={weekStart} onChange={setWeekStart}/><label className="analytics-inline-filter">Department<select value={departmentFilter} onChange={e=>setDepartmentFilter(e.target.value)}><option value="all">All departments</option>{departments.map(d=><option key={d}>{d}</option>)}</select></label><button className="analytics-primary-button" onClick={exportLog}><Download size={15}/>Export</button><ToggleCustomize visible={visible} setVisible={setVisible}/></>;
  return <div className="attendance-analytics">
    {header('ADMIN WORKSPACE / OVERVIEW', 'Attendance overview', 'Company-wide attendance, exceptions and trends. '+fullDateFmt.format(new Date(weekStart+'T12:00:00+05:30'))+' – '+fullDateFmt.format(new Date(addDays(weekStart,4)+'T12:00:00+05:30'))+'.', overviewControls)}
    {error&&<p className="analytics-error">{error}</p>}
    {visible.kpis&&<div className="analytics-kpis analytics-overview-kpis"><StatCard icon={Activity} label="Attendance rate" value={attendanceRate.toFixed(1)+'%'} detail="Completed + incomplete ÷ scheduled" tone="good"/><StatCard icon={Clock3} label="Average hours per day" value={fmtHours(completedDays?totalHours/completedDays:0)} detail="Target 8 h"/><StatCard icon={Check} label="On-time arrivals" value={onTimeRate.toFixed(0)+'%'} detail="Punch-in by 9:30 am"/><StatCard icon={Users} label="Absences" value={absentCount} detail="Past workdays without leave" tone="danger"/><StatCard icon={ShieldAlert} label="Missing punch-outs" value={incompleteSessions.length} detail="Need review" tone="warning"/></div>}
    <div className="analytics-two-col overview-primary-grid">{visible.weeklyRate&&<Panel title="Weekly attendance rate" subtitle="Completed and incomplete days as a share of scheduled days"><BarChart title="Weekly attendance rate" data={weeklyChart} suffix="%"/></Panel>}{visible.distribution&&<Panel title="This week by status" subtitle={activePeople.length+' active employees'}><Donut counts={statusCounts}/></Panel>}</div>
    <div className="analytics-three-col">{visible.performance&&<Panel title="By department" subtitle="Average completed hours per day"><div className="analytics-department-list">{departmentStats.map(item=><div key={item.label}><span>{item.label}</span><strong>{fmtHours(item.value)}</strong><div className="analytics-department-track"><i style={{width:Math.min(100,item.value/8*100)+'%'}}/></div></div>)}</div></Panel>}{visible.dailyPresence&&<Panel title="Daily presence" subtitle="Unique people with a punch-in"><BarChart title="People present per day" data={dailyPresence} suffix=" people" compact/></Panel>}{visible.attention&&<Panel title="Needs attention" subtitle="Missing punch-outs and absences"><div className="analytics-attention-list">{attentionRows.length?attentionRows.slice(0,6).map(row=><div key={row.id}><strong>{row.name}</strong><small>{row.department||'—'} · {fmtDate(row.date)}</small><span className={'analytics-status '+row.status.toLowerCase()}>{row.status}</span></div>):<div className="analytics-empty">No attendance exceptions in this period.</div>}</div></Panel>}</div>
    {visible.performance&&<Panel title="Employee performance" subtitle="Completed hours and average hours per completed day"><div className="analytics-table-wrap"><table className="analytics-table"><thead><tr><th>Employee</th><th>Department</th><th>Completed days</th><th>Average</th><th>Total hours</th><th>Account</th></tr></thead><tbody>{employeeStats.map(p=><tr key={p.id}><td><strong>{p.full_name}</strong></td><td>{p.department||'—'}</td><td>{p.days}</td><td>{fmtHours(p.average)}</td><td>{fmtHours(p.total)}</td><td><span className={'analytics-status '+(p.is_active?'completed':'absent')}>{p.is_active?'Active':'Inactive'}</span></td></tr>)}</tbody></table></div></Panel>}
    <div className="analytics-footer">GPS verification is required for every punch · Reporting timezone: Asia/Kolkata · Monday–Friday · Live database data.</div>
  </div>;
}
