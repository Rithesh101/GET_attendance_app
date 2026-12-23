import React, { useMemo, useState } from 'react';
import { buildDemoCsv, createDemoDataset, demoFilters, getDemoDate, summarizeDemo } from './demoAnalytics';

const initial = createDemoDataset();
const palette = ['#3478f6', '#17a879', '#f3a43b', '#e36b75'];
const dateShift = (d,n) => { const x=new Date(`${d}T12:00:00Z`);x.setUTCDate(x.getUTCDate()+n);return x.toISOString().slice(0,10); };
const mondayOf = d => dateShift(d,-((new Date(`${d}T00:00:00Z`).getUTCDay()+6)%7));
const fmtDate = d => new Intl.DateTimeFormat('en-IN',{day:'2-digit',month:'short',timeZone:'UTC'}).format(new Date(`${d}T00:00:00Z`));
const fmtTime = d => d ? new Intl.DateTimeFormat('en-IN',{hour:'2-digit',minute:'2-digit',hour12:true,timeZone:'Asia/Kolkata'}).format(new Date(d)) : '—';
const hours = s => s.punch_out_at ? (Date.parse(s.punch_out_at)-Date.parse(s.punch_in_at))/3600000 : 0;
const initials = name => name.split(' ').map(x=>x[0]).slice(0,2).join('').toUpperCase();

function Donut({items,total}) {
  let cursor=0;
  const stops=items.map((item,i)=>{const start=cursor;cursor+=total?item.value/total*100:0;return `${palette[i]} ${start}% ${cursor}%`;}).join(', ');
  return <div className="premium-donut-wrap"><div className="premium-donut" style={{background:`conic-gradient(${stops||'#e9eef5 0 100%'})`}}><div><strong>{total}</strong><span>workdays</span></div></div><div className="premium-legend">{items.map((item,i)=><div key={item.label}><i style={{background:palette[i]}}/><span>{item.label}</span><b>{item.value}</b></div>)}</div></div>;
}

function TrendSummary({weeks}) {
  return <div className="trend-week-grid">{weeks.map(w=>{
    const total=w.present+w.absent+w.leave;
    const pct=value=>total?value/total*100:0;
    return <article className="trend-week" key={w.start}>
      <div className="trend-week-heading"><div><b>{w.label}</b><small>{total} scheduled employee-days</small></div><strong>{w.rate}%<small> attendance</small></strong></div>
      <div className="trend-stacked-track" role="img" aria-label={`${w.label}: ${w.present} present, ${w.absent} absent, ${w.leave} on leave`}>
        <i className="trend-segment present" style={{width:`${pct(w.present)}%`}}/>
        <i className="trend-segment absent" style={{width:`${pct(w.absent)}%`}}/>
        <i className="trend-segment leave" style={{width:`${pct(w.leave)}%`}}/>
      </div>
      <div className="trend-week-legend"><span><i className="present"/>Present <b>{w.present}</b></span><span><i className="absent"/>Absent <b>{w.absent}</b></span><span><i className="leave"/>Leave <b>{w.leave}</b></span></div>
    </article>;
  })}</div>;
}

export default function DemoWorkspace() {
  const [dataset,setDataset]=useState(initial);
  const [range,setRange]=useState('30');
  const [department,setDepartment]=useState('all');
  const [accountStatus,setAccountStatus]=useState('all');
  const [weekStart,setWeekStart]=useState(mondayOf(initial.days.at(-1)));
  const [month,setMonth]=useState(initial.days.at(-1).slice(0,7));
  const [overrides,setOverrides]=useState({});
  const [visible,setVisible]=useState({weekly:true,weeklyAverage:true,monthlyAverage:true,trend:true,employee:true,attendance:true});
  const [columns,setColumns]=useState({employee:true,date:true,entry:true,exit:true,status:true,duration:true});
  const today=dataset.days.at(-1);
  const startDate=dateShift(today,-(Number(range)-1));
  const filtered=useMemo(()=>demoFilters(dataset,{startDate,endDate:today,department,accountStatus}),[dataset,startDate,today,department,accountStatus]);
  const metrics=useMemo(()=>summarizeDemo(dataset,filtered,{today}),[dataset,filtered,today]);
  const statusFor=(person,day)=>{
    const key=`${person.id}:${day}`;
    if(overrides[key])return overrides[key];
    if(new Date(`${day}T00:00:00Z`).getUTCDay()%6===0)return 'Weekend';
    if(dataset.leave.some(x=>x.employee_id===person.id&&x.date===day))return 'Leave';
    const session=dataset.sessions.find(x=>x.employee_id===person.id&&getDemoDate(x.punch_in_at)===day);
    if(session)return session.punch_out_at?'Present':'Incomplete';
    return day<=today?'Absent':'—';
  };
  const sessionFor=(person,day)=>dataset.sessions.find(x=>x.employee_id===person.id&&getDemoDate(x.punch_in_at)===day);
  const employees=filtered.employees;
  const weekDays=Array.from({length:7},(_,i)=>dateShift(weekStart,i));
  const weeklyRows=employees.flatMap(person=>weekDays.map(day=>({person,day,session:sessionFor(person,day),status:statusFor(person,day)})).filter(row=>row.day>=dataset.days[0]&&row.day<=today&&row.status!=='Weekend'));
  const weekOptions=[...new Set(dataset.days.map(mondayOf))].sort();
  const monthDays=dataset.days.filter(d=>d.slice(0,7)===month);
  const monthOptions=[...new Set(dataset.days.map(d=>d.slice(0,7)))].sort();
  const weekMetrics=employees.map(person=>{
    const rows=weeklyRows.filter(r=>r.person.id===person.id);
    const completed=rows.filter(r=>r.session?.punch_out_at);
    const total=completed.reduce((n,r)=>n+hours(r.session),0);
    return {person,total,average:completed.length?total/completed.length:0,days:completed.length};
  });
  const monthMetrics=employees.map(person=>{
    const sessions=dataset.sessions.filter(s=>s.employee_id===person.id&&getDemoDate(s.punch_in_at).slice(0,7)===month&&s.punch_out_at);
    const total=sessions.reduce((n,s)=>n+hours(s),0);
    return {person,total,average:sessions.length?total/sessions.length:0,days:sessions.length};
  });
  const trendWeeks=[...new Set(dataset.days.map(mondayOf))].sort().slice(-4).map(start=>{
    const days=dataset.days.filter(d=>mondayOf(d)===start&&new Date(`${d}T00:00:00Z`).getUTCDay()%6!==0);
    let present=0,absent=0,leave=0;
    for(const person of employees)for(const day of days){const status=statusFor(person,day);if(status==='Present'||status==='Incomplete')present++;else if(status==='Absent')absent++;else if(status==='Leave')leave++;}
    const denominator=present+absent+leave;
    return {start,label:`${fmtDate(days[0])} – ${fmtDate(days.at(-1))}`,present,absent,leave,rate:denominator?Math.round(present/denominator*100):0};
  });
  const periodDays=dataset.days.filter(day=>day>=startDate&&day<=today&&new Date(`${day}T00:00:00Z`).getUTCDay()>0&&new Date(`${day}T00:00:00Z`).getUTCDay()<6);
  const statusCounts={Present:0,Absent:0,'On leave':0,Incomplete:0};
  for(const person of employees)for(const day of periodDays){
    const status=statusFor(person,day);
    if(status==='Present')statusCounts.Present++;
    else if(status==='Absent')statusCounts.Absent++;
    else if(status==='Leave')statusCounts['On leave']++;
    else if(status==='Incomplete')statusCounts.Incomplete++;
  }
  const statusItems=Object.entries(statusCounts).map(([label,value])=>({label,value}));
  const statusTotal=statusItems.reduce((n,x)=>n+x.value,0);
  const absentCount=statusCounts.Absent;
  const toggleOverride=(person,day)=>{
    const key=`${person.id}:${day}`;
    setOverrides(current=>({...current,[key]:current[key]==='Leave'?null:'Leave'}));
  };
  const exportCsv=()=>{
    const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([buildDemoCsv(dataset,filtered)],{type:'text/csv'}));a.download=`DEMO-attendance-${startDate}-${today}.csv`;a.click();URL.revokeObjectURL(a.href);
  };
  const reset=()=>{setDataset(createDemoDataset());setRange('30');setDepartment('all');setAccountStatus('all');setWeekStart(mondayOf(initial.days.at(-1)));setMonth(initial.days.at(-1).slice(0,7));setOverrides({});};
  const statusClass=s=>s==='Absent'?'absent':s==='Leave'?'leave':s==='Present'?'present':s==='Incomplete'?'incomplete':'neutral';
  return <main className="premium-demo">
    <header className="premium-top"><div><div className="premium-kicker"><span/> MANAGEMENT ANALYTICS <b>DEMO</b></div><h1>Attendance overview</h1><p>Weekly attendance, working-hour averages and exceptions.</p></div><div className="premium-top-actions"><span className="premium-demo-tag">SYNTHETIC DATA</span><button className="premium-export" onClick={exportCsv}>↓ Export CSV</button></div></header>
    <div className="premium-safety"><span>ⓘ</span><div><b>Demonstration workspace</b><small>Fictional employee and attendance data only. Admin leave overrides are local preview changes and are not saved to Supabase.</small></div></div>
    <section className="premium-filterbar"><div className="premium-filter-title"><b>Report filters</b><span>Change the reporting period and employee group</span></div><label>Overview range<select value={range} onChange={e=>setRange(e.target.value)}><option value="7">Last 7 days</option><option value="14">Last 14 days</option><option value="30">Last 30 days</option></select></label><label>Department<select value={department} onChange={e=>setDepartment(e.target.value)}><option value="all">All departments</option>{[...new Set(dataset.employees.map(x=>x.department))].map(x=><option key={x}>{x}</option>)}</select></label><label>Account status<select value={accountStatus} onChange={e=>setAccountStatus(e.target.value)}><option value="all">All accounts</option><option value="active">Active</option><option value="inactive">Inactive</option></select></label><button className="premium-reset" onClick={reset}>Reset</button></section>
    <section className="premium-kpis"><article><span className="premium-kpi-icon blue">♙</span><small>Employees</small><strong>{metrics.employees}</strong><em>In selected view</em></article><article><span className="premium-kpi-icon green">✓</span><small>Present sessions</small><strong>{metrics.completed}</strong><em>Completed punch-outs</em></article><article><span className="premium-kpi-icon amber">!</span><small>Absent days</small><strong>{absentCount}</strong><em>Red status requires review</em></article><article><span className="premium-kpi-icon violet">◷</span><small>Avg. session duration</small><strong>{metrics.averageMinutes===null?'—':`${(metrics.averageMinutes/60).toFixed(1)}h`}</strong><em>Completed sessions only</em></article></section>
    <section className="premium-customize"><div><b>Customize dashboard</b><small>Choose which reports and table columns are visible.</small></div><div className="premium-toggle-list">{[['weekly','Weekly log'],['weeklyAverage','Weekly average'],['monthlyAverage','Monthly average'],['trend','Weekly trend'],['employee','Employee summary'],['attendance','Status distribution']].map(([key,label])=><label key={key}><input type="checkbox" checked={visible[key]} onChange={e=>setVisible(v=>({...v,[key]:e.target.checked}))}/>{label}</label>)}</div></section>
    {visible.attendance&&<section className="premium-card premium-attendance-card"><div className="premium-card-head"><div><h2>Attendance distribution</h2><p>Present, absent, leave and incomplete records in the selected period</p></div></div><Donut items={statusItems} total={statusTotal}/></section>}
    {visible.trend&&<section className="premium-card premium-trend-card premium-trend-insight"><div className="premium-card-head"><div><h2>Weekly attendance trend</h2><p>Attendance rate by week. Absent and approved leave are separated so the team pattern is easy to interpret.</p></div></div><TrendSummary weeks={trendWeeks}/></section>}
    {visible.weekly&&<section className="premium-card premium-table-card"><div className="premium-card-head"><div><h2>Weekly attendance log</h2><p>Employee-level entry and exit times, shown in Indian Standard Time.</p></div><label className="premium-period-select">Week<select value={weekStart} onChange={e=>setWeekStart(e.target.value)}>{weekOptions.map(w=><option value={w} key={w}>{fmtDate(w)} – {fmtDate(dateShift(w,6))}</option>)}</select></label></div><div className="premium-column-toggles">{[['employee','Employee'],['date','Date'],['entry','Entry time'],['exit','Exit time'],['status','Status'],['duration','Duration']].map(([key,label])=><label key={key}><input type="checkbox" checked={columns[key]} onChange={e=>setColumns(v=>({...v,[key]:e.target.checked}))}/>{label}</label>)}</div><div className="premium-table-wrap"><table className="premium-table"><thead><tr>{columns.employee&&<th>EMPLOYEE</th>}{columns.date&&<th>DATE</th>}{columns.entry&&<th>ENTRY (IST)</th>}{columns.exit&&<th>EXIT (IST)</th>}{columns.status&&<th>STATUS</th>}{columns.duration&&<th>DURATION</th>}<th>ADMIN ACTION</th></tr></thead><tbody>{weeklyRows.map(row=><tr key={row.person.id+row.day}>{columns.employee&&<td><div className="premium-person"><span>{initials(row.person.full_name)}</span><b>{row.person.full_name}</b></div></td>}{columns.date&&<td>{fmtDate(row.day)}</td>}{columns.entry&&<td>{fmtTime(row.session?.punch_in_at)}</td>}{columns.exit&&<td>{fmtTime(row.session?.punch_out_at)}</td>}{columns.status&&<td><span className={`premium-attendance-status ${statusClass(row.status)}`}>{row.status}</span></td>}{columns.duration&&<td>{row.session?.punch_out_at?`${hours(row.session).toFixed(1)} h`:'—'}</td>}<td>{row.status==='Absent'||row.status==='Leave'?<button className={row.status==='Leave'?'premium-undo-leave':'premium-mark-leave'} onClick={()=>toggleOverride(row.person,row.day)}>{row.status==='Leave'?'Undo leave':'Mark as leave'}</button>:<span className="premium-no-action">—</span>}</td></tr>)}</tbody></table></div><p className="premium-note">Absent is highlighted red when no punch-in or approved leave exists on a scheduled workday. In this demo, “Mark as leave” changes only the local preview.</p></section>}
    {visible.weeklyAverage&&<section className="premium-card premium-average-card"><div className="premium-card-head"><div><h2>Average weekly working time</h2><p>Hours per attended day for the selected week, alongside total hours.</p></div></div><div className="premium-average-grid">{weekMetrics.map(x=><article key={x.person.id}><span>{initials(x.person.full_name)}</span><div><b>{x.person.full_name}</b><small>{x.days} attended days</small></div><strong>{x.average.toFixed(1)} h</strong><em>{x.total.toFixed(1)} h total</em></article>)}</div></section>}
    {visible.monthlyAverage&&<section className="premium-card premium-average-card"><div className="premium-card-head"><div><h2>Average monthly working time</h2><p>Hours per attended day and total hours for the selected month.</p></div><label className="premium-period-select">Month<select value={month} onChange={e=>setMonth(e.target.value)}>{monthOptions.map(m=><option key={m} value={m}>{new Intl.DateTimeFormat('en-IN',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(m+'-15T00:00:00Z'))}</option>)}</select></label></div><div className="premium-average-grid">{monthMetrics.map(x=><article key={x.person.id}><span>{initials(x.person.full_name)}</span><div><b>{x.person.full_name}</b><small>{x.days} attended days</small></div><strong>{x.average.toFixed(1)} h</strong><em>{x.total.toFixed(1)} h total</em></article>)}</div></section>}
    {visible.employee&&<section className="premium-card premium-table-card"><div className="premium-card-head"><div><h2>Employee overview</h2><p>Attendance completion and account status for the selected date range.</p></div><span className="premium-table-count">{employees.length} employees</span></div><div className="premium-table-wrap"><table className="premium-table"><thead><tr><th>EMPLOYEE</th><th>DEPARTMENT</th><th>SESSIONS</th><th>COMPLETED</th><th>ACCOUNT</th></tr></thead><tbody>{employees.map(person=>{const sessions=filtered.sessions.filter(s=>s.employee_id===person.id);return <tr key={person.id}><td><div className="premium-person"><span>{initials(person.full_name)}</span><b>{person.full_name}</b></div></td><td>{person.department}</td><td>{sessions.length}</td><td>{sessions.filter(s=>s.punch_out_at).length}</td><td><span className={person.is_active?'premium-status active':'premium-status inactive'}>{person.is_active?'Active':'Inactive'}</span></td></tr>;})}</tbody></table></div></section>}
    <footer className="premium-footer">DEMO ENVIRONMENT · {startDate} TO {today} · TIMES SHOWN IN IST · ALL DATA IS FICTIONAL</footer>
  </main>;
}
