import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, ArrowDownToLine, Building2, CalendarDays, CheckCircle2, Clock3, LogIn, LogOut, MapPin, RefreshCw, ShieldCheck, Users, XCircle } from 'lucide-react';
import { supabase, isConfigured } from "./supabase";
import { getFreshPosition } from './geo';
import BoundaryMap from './BoundaryMap';
import './style.css';

function App() {
  const [session, setSession] = useState(null);
  const [profile, setProfile] = useState(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState({ type: '', text: '' });
  const [sessions, setSessions] = useState([]);
  const [employees, setEmployees] = useState([]);
  const [fence, setFence] = useState(null);
  const [view, setView] = useState('home');
  const [draftPoints, setDraftPoints] = useState([]);
  const [mapResetSignal, setMapResetSignal] = useState(0);
  const [officeName, setOfficeName] = useState('Main Office');
  const [accuracy, setAccuracy] = useState(15);
  const [reportMonth, setReportMonth] = useState(new Date().toISOString().slice(0, 7));

  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: listener } = supabase.auth.onAuthStateChange((_event, next) => setSession(next));
    return () => listener.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (session?.user) loadData();
    else { setProfile(null); setSessions([]); }
  }, [session?.user?.id]);

  async function loadData() {
    setMessage({ type: '', text: '' });
    const [{ data: me, error: meError }, { data: activeFence, error: fenceError }] = await Promise.all([
      supabase.from('profiles').select('*').eq('id', session.user.id).single(),
      // Use an RPC that explicitly converts PostGIS geometry to GeoJSON.
      supabase.rpc('get_active_office_geofence'),
    ]);
    if (meError) { setMessage({ type: 'error', text: 'Your account is not provisioned. Ask the administrator to add your profile.' }); return; }
    setProfile(me);
    if (activeFence) {
      setFence(activeFence);
      setOfficeName(activeFence.office_name || 'Main Office');
      setAccuracy(activeFence.max_accuracy_m || 15);
    } else {
      setFence(null);
    }
    if (fenceError) setMessage({ type: 'error', text: fenceError.message });
    const { data: attendance, error } = await supabase.from('attendance_sessions').select('*').order('punch_in_at', { ascending: false }).limit(me.role === 'admin' ? 500 : 60);
    if (error) setMessage({ type: 'error', text: error.message });
    setSessions(attendance || []);
    if (me.role === 'admin') {
      const { data: people } = await supabase.from('profiles').select('*').order('full_name');
      setEmployees(people || []);
    }
  }

  async function signIn(event) {
    event.preventDefault(); setBusy(true); setMessage({ type: '', text: '' });
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    setBusy(false);
    if (error) setMessage({ type: 'error', text: error.message });
  }

  async function punch(action) {
    setBusy(true); setMessage({ type: 'info', text: 'Getting a fresh high-accuracy location…' });
    try {
      const position = await getFreshPosition({ targetAccuracy: Number(fence?.max_accuracy_m ?? 15), timeoutMs: 30000 });
      const { data, error } = await supabase.rpc('record_attendance', {
        p_action: action, p_lat: position.lat, p_lng: position.lng,
        p_accuracy_m: position.accuracy, p_captured_at: position.capturedAt,
      });
      if (error) throw error;
      setMessage({ type: 'success', text: `${action === 'punch_in' ? 'Punch in' : 'Punch out'} recorded at ${new Date(data.recorded_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. GPS accuracy: ±${Math.round(position.accuracy)} m.` });
      await loadData();
    } catch (error) { setMessage({ type: 'error', text: error.message || 'Attendance could not be recorded.' }); }
    finally { setBusy(false); }
  }

  async function saveBoundary() {
    if (draftPoints.length < 3) {
      setMessage({ type: 'error', text: 'Add at least three points to draw the office boundary.' });
      return;
    }
    const ring = [...draftPoints, draftPoints[0]];
    const geojson = { type: 'Polygon', coordinates: [ring] };
    setBusy(true);
    setMessage({ type: 'info', text: 'Saving the office boundary…' });
    try {
      const { data: savedId, error: saveError } = await supabase.rpc('save_office_geofence', {
        p_office_name: officeName.trim() || 'Main Office',
        p_geojson: geojson,
        p_max_accuracy_m: Number(accuracy),
      });
      if (saveError) throw saveError;
      if (!savedId) throw new Error('The database did not return a saved boundary ID. Please check the office_geofences table.');

      const { data: savedFence, error: reloadError } = await supabase.rpc('get_active_office_geofence');
      if (reloadError) throw new Error(`Boundary was saved, but could not be reloaded: ${reloadError.message}`);
      if (!savedFence?.boundary_geojson?.coordinates?.[0]?.length) {
        throw new Error('The database accepted the save, but returned no polygon. Check the get_active_office_geofence database function.');
      }

      setFence(savedFence);
      setOfficeName(savedFence.office_name || 'Main Office');
      setAccuracy(savedFence.max_accuracy_m || 15);
      setDraftPoints([]);
      await loadData();
      setMessage({ type: 'success', text: `Office boundary saved and verified (${savedFence.office_name}).` });
      setView('home');
    } catch (error) {
      setMessage({ type: 'error', text: error.message || 'Could not save the office boundary.' });
    } finally {
      setBusy(false);
    }
  }

  const myOpen = sessions.find((row) => row.employee_id === session?.user?.id && !row.punch_out_at);
  const today = new Date().toDateString();
  const todaySessions = sessions.filter((row) => new Date(row.punch_in_at).toDateString() === today);
  const monthRows = useMemo(() => sessions.filter((row) => row.punch_in_at.slice(0, 7) === reportMonth), [sessions, reportMonth]);

  function exportCsv() {
    const rows = [['Employee ID', 'Punch In', 'Punch Out', 'Hours']];
    monthRows.forEach((row) => {
      const person = employees.find((e) => e.id === row.employee_id);
      const hours = row.punch_out_at ? ((new Date(row.punch_out_at) - new Date(row.punch_in_at)) / 3600000).toFixed(2) : '';
      rows.push([person?.full_name || row.employee_id, row.punch_in_at, row.punch_out_at || '', hours]);
    });
    const csv = rows.map((r) => r.map((v) => `"${String(v).replaceAll('"', '""')}"`).join(',')).join('\n');
    const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); link.download = `attendance-${reportMonth}.csv`; link.click(); URL.revokeObjectURL(link.href);
  }

  if (!isConfigured) return <SetupNotice />;
  if (!session) return <main className="login-wrap"><div className="login-card"><div className="brand-mark"><Building2 /></div><p className="eyebrow">PRIVATE TEAM PORTAL</p><h1>Office Attendance</h1><p className="muted">Sign in with your company account to record attendance.</p><form onSubmit={signIn} className="form"><label>Email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required /></label><label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required /></label><button className="primary full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button></form><Message message={message} /></div></main>;

  if (!profile) return <main className="center-page"><div className="spinner"/><p>Loading your employee profile…</p><Message message={message}/></main>;

  return <div className="app-shell">
    <header className="topbar"><div className="brand"><div className="brand-mark small"><Building2 /></div><div><strong>Office Attendance</strong><span>Internal team workspace</span></div></div><div className="top-actions"><span className="user-chip">{profile.full_name} <b>{profile.role}</b></span><button className="ghost" onClick={loadData} title="Refresh"><RefreshCw size={16}/></button><button className="ghost" onClick={() => supabase.auth.signOut()}>Sign out</button></div></header>
    <div className="layout"><aside className="sidebar"><div className="side-label">WORKSPACE</div><button className={view === 'home' ? 'nav active' : 'nav'} onClick={() => setView('home')}><Activity size={17}/> My attendance</button>{profile.role === 'admin' && <><button className={view === 'admin' ? 'nav active' : 'nav'} onClick={() => setView('admin')}><Users size={17}/> Team & reports</button><button className={view === 'boundary' ? 'nav active' : 'nav'} onClick={() => { setDraftPoints([]); setView('boundary'); }}><MapPin size={17}/> Office boundary</button></>}<div className="sidebar-note"><ShieldCheck size={17}/><span>GPS verification is required for every punch.</span></div></aside>
    <main className="content">
      {view === 'home' && <>
        <div className="page-heading"><div><p className="eyebrow">EMPLOYEE DASHBOARD</p><h1>Good {new Date().getHours() < 12 ? 'morning' : 'afternoon'}, {profile.full_name.split(' ')[0]}</h1><p className="muted">Your attendance for {new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}.</p></div><span className="date-pill"><CalendarDays size={15}/>{new Date().toLocaleDateString()}</span></div>
        <Message message={message}/>
        {!fence && <div className="notice warning"><MapPin size={18}/><div><strong>Office boundary not configured</strong><p>The administrator must draw and save the office polygon before attendance can be recorded.</p></div></div>}
        <section className="stats-grid"><Stat icon={<Clock3/>} label="Today's sessions" value={todaySessions.length}/><Stat icon={<Activity/>} label="Current status" value={myOpen ? 'Working' : 'Not checked in'} good={!!myOpen}/><Stat icon={<MapPin/>} label="Office verification" value={fence ? 'GPS enabled' : 'Not configured'} good={!!fence}/></section>
        <section className="punch-card"><div><p className="eyebrow">ATTENDANCE ACTION</p><h2>{myOpen ? 'You are currently checked in' : 'Ready to start your day?'}</h2><p className="muted">Your location is checked against the office boundary before the server records a punch.</p><div className="security-line"><ShieldCheck size={16}/> Fresh GPS reading · Accuracy threshold ±{fence?.max_accuracy_m ?? 15} m · No background tracking</div></div><div className="punch-actions"><button className="primary" disabled={busy || !fence || !!myOpen} onClick={() => punch('punch_in')}><LogIn size={18}/>{busy ? 'Please wait…' : 'Punch in'}</button><button className="secondary" disabled={busy || !fence || !myOpen} onClick={() => punch('punch_out')}><LogOut size={18}/>Punch out</button></div></section>
        <section className="panel"><div className="panel-heading"><div><h2>Recent attendance</h2><p className="muted">Your latest recorded sessions</p></div></div><AttendanceTable rows={sessions.filter((r) => r.employee_id === profile.id).slice(0, 10)} employees={employees} admin={false}/></section>
      </>}
      {view === 'boundary' && profile.role === 'admin' && <><div className="page-heading"><div><p className="eyebrow">ADMIN SETTINGS</p><h1>Office boundary</h1><p className="muted">Click the map to add polygon corners around the office building.</p></div></div><Message message={message}/>{fence && <div className="notice info"><MapPin size={18}/><div><strong>Saved boundary: {fence.office_name}</strong><p>Last saved {fence.updated_at ? new Date(fence.updated_at).toLocaleString() : 'previously'} · GPS accuracy limit ±{fence.max_accuracy_m} m. The dashed green outline on the map is the currently saved boundary.</p></div></div>}<section className="panel boundary-panel"><div className="form-grid"><label>Office name<input value={officeName} onChange={(e) => setOfficeName(e.target.value)}/></label><label>Maximum GPS accuracy (metres)<select value={accuracy} onChange={(e) => setAccuracy(e.target.value)}><option value="10">10 metres (strict)</option><option value="15">15 metres (recommended start)</option><option value="20">20 metres</option><option value="30">30 metres</option></select></label></div><div className="map-instructions"><MapPin size={17}/><span>Click at least 3 corners in order to draw a new blue draft. The dashed green outline shows the saved boundary. The app closes the new polygon automatically. Avoid drawing across public areas.</span></div><BoundaryMap editable geojson={fence?.boundary_geojson || null} onChange={setDraftPoints} resetSignal={mapResetSignal}/><div className="map-footer"><span>{draftPoints.length} boundary points selected</span><div><button className="secondary" onClick={() => { setDraftPoints([]); setMapResetSignal(v => v + 1); }}>Clear points</button><button className="primary" disabled={busy || draftPoints.length < 3} onClick={saveBoundary}>Save office boundary</button></div></div><p className="tiny muted">Map imagery © Esri and its imagery providers; street-map data © OpenStreetMap contributors. Use Satellite mode and Locate me to find the building, then draw its permitted perimeter.</p></section></>}
      {view === 'admin' && profile.role === 'admin' && <><div className="page-heading"><div><p className="eyebrow">ADMINISTRATION</p><h1>Team attendance</h1><p className="muted">Review attendance and export monthly records.</p></div><button className="primary" onClick={exportCsv}><ArrowDownToLine size={17}/>Export CSV</button></div><Message message={message}/><section className="stats-grid"><Stat icon={<Users/>} label="Team members" value={employees.filter(e => e.is_active).length}/><Stat icon={<CheckCircle2/>} label="Checked in now" value={sessions.filter(r => !r.punch_out_at).length}/><Stat icon={<CalendarDays/>} label="Today's punches" value={todaySessions.length}/></section><section className="panel"><div className="panel-heading"><div><h2>Monthly report</h2><p className="muted">Recorded punch-in and punch-out sessions</p></div><input className="month-input" type="month" value={reportMonth} onChange={e => setReportMonth(e.target.value)}/></div><AttendanceTable rows={monthRows} employees={employees} admin/></section><section className="panel"><div className="panel-heading"><div><h2>Team members</h2><p className="muted">Employee accounts provisioned in the database</p></div></div><div className="people-list">{employees.map(person => <div className="person-row" key={person.id}><div className="avatar">{person.full_name.slice(0,1).toUpperCase()}</div><div className="person-info"><strong>{person.full_name}</strong><span>{person.email}{person.department ? ` · ${person.department}` : ''}</span></div><span className={person.is_active ? 'status active-status' : 'status'}>{person.is_active ? 'Active' : 'Inactive'}</span></div>)}</div><p className="tiny muted">Create employee login accounts in Supabase Authentication, then add their matching profile rows. See README for the safe setup steps.</p></section></>}
    </main></div>
  </div>;
}

function SetupNotice() { return <main className="center-page"><div className="login-card"><div className="brand-mark"><Building2/></div><p className="eyebrow">ONE-TIME SETUP</p><h1>Connect your Supabase project</h1><p className="muted">Copy <code>.env.example</code> to <code>.env</code> and add your Supabase project URL and publishable/anon key. Then restart the development server.</p><div className="notice info">The browser key is intended to be public. Never put a Supabase secret/service-role key in this app.</div></div></main>; }
function Message({ message }) { return message?.text ? <div className={`message ${message.type}`}><span>{message.type === 'success' ? <CheckCircle2 size={17}/> : message.type === 'error' ? <XCircle size={17}/> : <Activity size={17}/>}</span>{message.text}</div> : null; }
function Stat({ icon, label, value, good }) { return <div className="stat-card"><div className="stat-icon">{icon}</div><span>{label}</span><strong className={good ? 'green' : ''}>{value}</strong></div>; }
function AttendanceTable({ rows, employees, admin }) {
  if (!rows.length) return <div className="empty"><CalendarDays size={24}/><strong>No attendance records yet</strong><span>Recorded attendance will appear here.</span></div>;
  return <div className="table-wrap"><table><thead><tr>{admin && <th>Employee</th>}<th>Date</th><th>Punch in</th><th>Punch out</th><th>Hours</th><th>Status</th></tr></thead><tbody>{rows.map(row => { const person = employees.find(e => e.id === row.employee_id); const hours = row.punch_out_at ? ((new Date(row.punch_out_at) - new Date(row.punch_in_at)) / 3600000).toFixed(2) : '—'; return <tr key={row.id}>{admin && <td>{person?.full_name || row.employee_id.slice(0,8)}</td>}<td>{new Date(row.punch_in_at).toLocaleDateString()}</td><td>{new Date(row.punch_in_at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}</td><td>{row.punch_out_at ? new Date(row.punch_out_at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}) : '—'}</td><td>{hours}</td><td><span className={row.punch_out_at ? 'status' : 'status active-status'}>{row.punch_out_at ? 'Completed' : 'Working'}</span></td></tr>; })}</tbody></table></div>;
}

if ('serviceWorker' in navigator && import.meta.env.PROD) window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(console.error));
createRoot(document.getElementById('root')).render(<React.StrictMode><App/></React.StrictMode>);
