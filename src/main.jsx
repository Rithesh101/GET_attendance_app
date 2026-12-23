import React, { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, ArrowDownToLine, Building2, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, Clock3, Eye, EyeOff, LogIn, LogOut, MapPin, RefreshCw, ShieldCheck, Users, XCircle } from 'lucide-react';
import { supabase, isConfigured } from "./supabase";
import { getFreshPosition } from './geo';
import { projectAttendanceRow } from './attendanceRows';
import { buildAttendanceCsv, createCoalescedRefreshQueue, fetchAttendanceMonth, fetchAttendanceRange, getAttendanceDateRange, getAttendanceRecordStatus, getMonthInTimeZone, getMonthRange, REPORTING_TIME_ZONE, shiftReportMonth } from './attendanceReports';
import { authProfileReducer, getAuthScreenState, hasActiveAdminProfile, initialAuthProfileState } from './authProfile';
import { validateNewPassword } from './passwordPolicy';
import { getDeviceSecurityMode, getEmployeeDeviceView, registerDevice, verifyPunch } from './deviceSecurity';
import { getScopedFeedback } from './uiFeedback';
import AttendanceAnalytics from './AttendanceAnalytics';
const demoPreviewEnabled = import.meta.env.DEV || import.meta.env.MODE === 'staging';
const DemoWorkspace = demoPreviewEnabled ? lazy(() => import('./DemoWorkspace')) : null;
const BoundaryMap = lazy(() => import('./BoundaryMap'));
import './style.css';

function App() {
  const [authProfileState, dispatchAuthProfile] = useReducer(authProfileReducer, initialAuthProfileState);
  const { session, profile } = authProfileState;
  const isAuthorizedAdmin = hasActiveAdminProfile(profile, session);
  const [attendanceReadyFor, setAttendanceReadyFor] = useState(null);
  const activeUserId = useRef(null);
  const profileRequestVersion = useRef(0);
  const profileRequestInFlight = useRef(null);
  const authEventRevision = useRef(0);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [authPage, setAuthPage] = useState(() => window.location.pathname === '/reset-password' ? 'reset-password' : 'sign-in');
  const [resetPassword, setResetPassword] = useState('');
  const [resetConfirmation, setResetConfirmation] = useState('');
  const [resetPasswordVisible, setResetPasswordVisible] = useState(false);
  const [resetConfirmationVisible, setResetConfirmationVisible] = useState(false);
  const [resetSessionValid, setResetSessionValid] = useState(false);
  const [busy, setBusy] = useState(false);
  const punchInFlight = useRef(false);
  const [message, setMessageRaw] = useState({ type: '', text: '' });
  const [sessions, setSessions] = useState([]);
  const [employees, setEmployees] = useState([]);
  const [directoryInvitations, setDirectoryInvitations] = useState([]);
  const [directoryDevices, setDirectoryDevices] = useState([]);
  const [directoryLoading, setDirectoryLoading] = useState(false);
  const [directoryError, setDirectoryError] = useState('');
  const [designatedAdminId, setDesignatedAdminId] = useState(null);
  const todayInputDate = new Intl.DateTimeFormat('en-CA',{timeZone:REPORTING_TIME_ZONE,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const [dashboardPeriod,setDashboardPeriod]=useState('week');
  const [dashboardStartDate,setDashboardStartDate]=useState(todayInputDate);
  const [dashboardEndDate,setDashboardEndDate]=useState(todayInputDate);
  const [dashboardRows,setDashboardRows]=useState([]);
  const [dashboardLoading,setDashboardLoading]=useState(false);
  const [dashboardError,setDashboardError]=useState('');
  const [dashboardEmployeeFilter,setDashboardEmployeeFilter]=useState('all');
  const [dashboardDepartmentFilter,setDashboardDepartmentFilter]=useState('all');
  const [openSessions,setOpenSessions]=useState([]);
  const [fence, setFence] = useState(null);
  const [view, setView] = useState('home');
  const setMessage = (value) => setMessageRaw(current => {
    const next = typeof value === 'function' ? value(current) : value;
    return next?.text ? { ...next, scope: view, createdAt: Date.now() } : next;
  });
  useEffect(() => {
    if (!message?.text) return undefined;
    const timer = window.setTimeout(() => setMessageRaw(current => current === message ? { type: '', text: '' } : current), 7000);
    return () => window.clearTimeout(timer);
  }, [message]);
  useEffect(() => { setMessageRaw({ type: '', text: '' }); }, [view]);
  const [draftPoints, setDraftPoints] = useState([]);
  const [mapResetSignal, setMapResetSignal] = useState(0);
  const [officeName, setOfficeName] = useState('Main Office');
  const [accuracy, setAccuracy] = useState(15);
  const [reportMonth, setReportMonth] = useState(() => getMonthInTimeZone());
  const [selectedEmployeeId, setSelectedEmployeeId] = useState('all');
  const [reportRows, setReportRows] = useState([]);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState('');
  const [profileDraft, setProfileDraft] = useState({ full_name: '', department: '' });
  const [emailDraft, setEmailDraft] = useState('');
  const [emailChangeOpen, setEmailChangeOpen] = useState(false);
  const [emailSyncNotice, setEmailSyncNotice] = useState('');
  const emailSyncInFlight = useRef(false);
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const [changePasswordValue, setChangePasswordValue] = useState('');
  const [changePasswordConfirmation, setChangePasswordConfirmation] = useState('');
  const reportContextRef = useRef(null);
  const reportRevisionRef = useRef(0);
  const reportRefreshQueueRef = useRef(null);
  if (!reportRefreshQueueRef.current) {
    reportRefreshQueueRef.current = createCoalescedRefreshQueue(async () => {
      const context = reportContextRef.current;
      if (!context) return;
      const revision = reportRevisionRef.current;
      try {
        const rows = await fetchAttendanceMonth(supabase, context.month, { role: context.role, employeeId: context.employeeId });
        if (reportContextRef.current?.key === context.key && reportRevisionRef.current === revision) {
          setReportRows(rows);
          setReportError('');
        }
      } catch (error) {
        if (reportContextRef.current?.key === context.key && reportRevisionRef.current === revision) {
          setReportRows([]);
          setReportError(error?.message || 'The selected attendance range could not be loaded.');
        }
      } finally {
        if (reportContextRef.current?.key === context.key && reportRevisionRef.current === revision) {
          setReportLoading(false);
        }
      }
    });
  }
  const attendanceScope = `${session?.user?.id || ''}:${profile?.id || ''}:${profile?.role || ''}:${profile?.is_active === true}`;
  const attendanceScopeRef = useRef(attendanceScope);
  attendanceScopeRef.current = attendanceScope;
  const reportContext = supabase && session?.user?.id && profile?.id === session.user.id && profile?.is_active
    && ((isAuthorizedAdmin && view === 'admin') || (profile?.role === 'employee' && view === 'employee-report'))
    ? { key: `${session.user.id}:${profile.id}:${profile.role}:${reportMonth}`, userId: session.user.id, employeeId: profile.id, month: reportMonth, role: profile.role }
    : null;
  useLayoutEffect(() => {
    reportContextRef.current = reportContext;
  }, [reportContext?.key]);

  useEffect(() => {
    if (!supabase) return;
    let active = true;
    let authEventSeen = false;
    supabase.auth.getSession().then(({ data, error }) => {
      if (!active || authEventSeen) return;
      if (error) {
        activeUserId.current = null;
        dispatchAuthProfile({ type: 'AUTH_FAILED', error: 'We could not check your sign-in session. Please try again.' });
        return;
      }
      const nextSession = data?.session || null;
      activeUserId.current = nextSession?.user?.id || null;
      dispatchAuthProfile({ type: 'AUTH_SESSION', session: nextSession });
    }).catch(() => {
      if (!active || authEventSeen) return;
      activeUserId.current = null;
      dispatchAuthProfile({ type: 'AUTH_FAILED', error: 'We could not check your sign-in session. Please try again.' });
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, next) => {
      if (_event === 'PASSWORD_RECOVERY') {
        setAuthPage('reset-password');
        setResetSessionValid(Boolean(next));
      }
      authEventSeen = true;
      authEventRevision.current += 1;
      const nextUserId = next?.user?.id || null;
      if (activeUserId.current !== nextUserId) {
        profileRequestVersion.current += 1;
        profileRequestInFlight.current = null;
        setSessions([]);
        setEmployees([]);
        setFence(null);
        setAttendanceReadyFor(null);
        setView('home');
      }
      activeUserId.current = nextUserId;
      dispatchAuthProfile({ type: 'AUTH_SESSION', session: next });
    });
    return () => {
      active = false;
      profileRequestVersion.current += 1;
      profileRequestInFlight.current = null;
      listener.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    const userId = session?.user?.id;
    setAttendanceReadyFor(null);
    setSessions([]);
    setEmployees([]);
    setFence(null);
    setView('home');
    // Invitation metadata can remain in an already-issued JWT after the server clears it.
    // Only the explicit /welcome route may render onboarding; normal app URLs load the profile.
    if (userId && window.location.pathname !== '/welcome') void loadData(userId);
  }, [session?.user?.id]);

  useEffect(() => { setSelectedEmployeeId('all'); }, [session?.user?.id]);

  async function refreshEmployeeDirectory() {
    if (!isAuthorizedAdmin) return;
    setDirectoryLoading(true); setDirectoryError('');
    const [{ data, error }, { data: designated, error: designatedError }] = await Promise.all([
      supabase.functions.invoke('employee-admin', { body: { action: 'list' } }),
      supabase.rpc('get_designated_admin_profile_id'),
    ]);
    if (error || !data?.employees) {
      setDirectoryError('Employee directory could not be loaded. Check the Edge Function and migration setup.');
    } else {
      setEmployees(data.employees);
      setDirectoryInvitations(data.invitations || []);
      setDirectoryDevices(data.devices || []);
    }
    if (!designatedError) setDesignatedAdminId(designated || null);
    setDirectoryLoading(false);
  }

  useEffect(() => {
    if (view !== 'employees' || !isAuthorizedAdmin) return undefined;
    void refreshEmployeeDirectory();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshEmployeeDirectory();
    }, 15000);
    return () => window.clearInterval(timer);
  }, [view, isAuthorizedAdmin]);

  useEffect(() => {
    if (!supabase || !session?.user?.id || window.location.pathname !== '/email-updated' || emailSyncInFlight.current) return;
    emailSyncInFlight.current = true;
    void supabase.functions.invoke('employee-admin', { body: { action: 'sync-email' } }).then(async ({ error }) => {
      if (error) setEmailSyncNotice('Your Auth email changed, but profile/report-recipient synchronization needs administrator help.');
      else { setEmailSyncNotice('Your verified email address was updated.'); await loadData(session.user.id); }
      window.history.replaceState({}, '', '/');
      setView('profile');
    }).catch(() => setEmailSyncNotice('Your Auth email changed, but profile/report-recipient synchronization needs administrator help.'))
      .finally(() => { emailSyncInFlight.current = false; });
  }, [session?.user?.id, session?.user?.email]);

  useEffect(() => {
    if (!reportContext) {
      reportRevisionRef.current += 1;
      reportRefreshQueueRef.current.cancelPending();
      setReportRows([]);
      setReportLoading(false);
      setReportError('');
      return undefined;
    }
    setReportRows([]);
    setReportLoading(true);
    setReportError('');
    reportRevisionRef.current += 1;
    void reportRefreshQueueRef.current.refresh();
    return () => {
      reportRevisionRef.current += 1;
      reportRefreshQueueRef.current.cancelPending();
    };
  }, [reportContext?.key]);

  useEffect(()=>{
    const allowed=profile?.id===session?.user?.id&&profile?.is_active===true
      &&((isAuthorizedAdmin&&view==='admin')||(profile?.role==='employee'&&view==='home'));
    if(!allowed){setDashboardRows([]);setDashboardLoading(false);setDashboardError('');return undefined;}
    let active=true;setDashboardLoading(true);setDashboardError('');
    let range;
    try{range=getAttendanceDateRange(dashboardPeriod,{startDate:dashboardStartDate,endDate:dashboardEndDate});}
    catch(error){setDashboardRows([]);setDashboardLoading(false);setDashboardError(error.message);return undefined;}
    void fetchAttendanceRange(supabase,{...range,role:profile.role,employeeId:profile.role==='employee'?profile.id:undefined})
      .then(rows=>{if(active)setDashboardRows(rows);})
      .catch(error=>{if(active){setDashboardRows([]);setDashboardError(error?.message||'Dashboard attendance could not be loaded.');}})
      .finally(()=>{if(active)setDashboardLoading(false);});
    return()=>{active=false;};
  },[session?.user?.id,profile?.id,profile?.role,profile?.is_active,view,isAuthorizedAdmin,dashboardPeriod,dashboardStartDate,dashboardEndDate]);

  useEffect(()=>{
    if(!session?.user?.id||profile?.id!==session.user.id||!profile?.is_active){setOpenSessions([]);return;}
    let active=true;
    let query=supabase.from('attendance_sessions').select('id,employee_id,punch_in_at,punch_out_at').is('punch_out_at',null).order('punch_in_at',{ascending:false});
    if(profile.role==='employee')query=query.eq('employee_id',profile.id);
    void query.then(({data,error})=>{if(!active)return;if(error)setOpenSessions([]);else setOpenSessions(data||[]);});
    return()=>{active=false;};
  },[session?.user?.id,profile?.id,profile?.role,profile?.is_active,sessions]);

  function requestReportRefresh() {
    if (!reportContextRef.current) return;
    reportRevisionRef.current += 1;
    setReportLoading(true);
    setReportError('');
    void reportRefreshQueueRef.current.refresh();
  }

  function invalidateReportForRow(row, role) {
    const context = reportContextRef.current;
    if (!context || role !== context.role || (role === 'employee' && row?.employee_id !== context.employeeId) || !row?.punch_in_at) return;
    let range;
    try { range = getMonthRange(context.month); } catch { return; }
    const { startInclusive, endExclusive } = range;
    const punchIn = Date.parse(row.punch_in_at);
    if (punchIn >= Date.parse(startInclusive) && punchIn < Date.parse(endExclusive)) {
      reportRevisionRef.current += 1;
      setReportLoading(true);
      reportRefreshQueueRef.current.invalidate();
    }
  }

  function loadData(userId = session?.user?.id) {
    if (!userId) return;
    const existing = profileRequestInFlight.current;
    if (existing?.userId === userId) return existing.promise;
    const requestId = ++profileRequestVersion.current;
    const promise = fetchUserData(userId, requestId).finally(() => {
      if (profileRequestInFlight.current?.requestId === requestId) profileRequestInFlight.current = null;
    });
    profileRequestInFlight.current = { userId, requestId, promise };
    return promise;
  }

  async function fetchUserData(userId, requestId) {
    const requestIsCurrent = () => profileRequestVersion.current === requestId && activeUserId.current === userId;
    dispatchAuthProfile({ type: 'PROFILE_LOADING', userId });
    setMessage({ type: '', text: '' });
    let me;
    try {
      const { data, error } = await supabase.from('profiles')
        .select('id, full_name, email, department, role, is_active, created_at').eq('id', userId).maybeSingle();
      if (!requestIsCurrent()) return;
      if (error) {
        dispatchAuthProfile({ type: 'PROFILE_FAILED', userId, error: 'Your profile could not be retrieved. Check your connection and try again.' });
        return;
      }
      if (!data) {
        // Active-only profile RLS intentionally hides inactive accounts.
        // A missing profile after successful authentication is therefore a
        // hard access denial: terminate the Supabase session immediately.
        await supabase.auth.signOut();
        dispatchAuthProfile({ type: 'PROFILE_MISSING', userId });
        setMessage({ type: 'error', text: 'This account is inactive or is not configured. Contact your administrator.' });
        return;
      }
      if (data.id !== userId || !['admin', 'employee'].includes(data.role)) {
        dispatchAuthProfile({ type: 'PROFILE_FAILED', userId, error: 'Your account profile is incomplete. Contact your administrator for help.' });
        return;
      }
      me = data;
      setProfileDraft({ full_name: data.full_name || '', department: data.department || '' });
      setEmailDraft(data.email || '');
      dispatchAuthProfile({ type: 'PROFILE_LOADED', userId, profile: me });
      setView(current => current === 'home' ? (me.role === 'admin' ? 'admin-overview' : 'employee-dashboard') : current);
      if (me.is_active !== true) {
        setSessions([]);
        setEmployees([]);
        setFence(null);
        await supabase.auth.signOut();
        setMessage({ type: 'error', text: 'This account is inactive. Contact your administrator.' });
        return;
      }
    } catch {
      if (requestIsCurrent()) dispatchAuthProfile({ type: 'PROFILE_FAILED', userId, error: 'Your profile could not be retrieved. Check your connection and try again.' });
      return;
    }

    let activeFence;
    let fenceError;
    let attendance;
    let attendanceError;
    try {
      const results = await Promise.all([
        // Use an RPC that explicitly converts PostGIS geometry to GeoJSON.
        supabase.rpc('get_active_office_geofence'),
        supabase.from('attendance_sessions').select('id,employee_id,punch_in_at,punch_out_at').order('punch_in_at', { ascending: false }).limit(me.role === 'admin' ? 500 : 60),
      ]);
      if (!requestIsCurrent()) return;
      ({ data: activeFence, error: fenceError } = results[0]);
      ({ data: attendance, error: attendanceError } = results[1]);
    } catch {
      if (requestIsCurrent()) setMessage({ type: 'error', text: 'Attendance data could not be loaded. Please refresh the dashboard.' });
      return;
    }

    if (activeFence) {
      setFence(activeFence);
      setOfficeName(activeFence.office_name || 'Main Office');
      setAccuracy(activeFence.max_accuracy_m || 15);
    } else {
      setFence(null);
    }
    if (fenceError) setMessage({ type: 'error', text: fenceError.message });
    if (attendanceError) setMessage({ type: 'error', text: attendanceError.message });
    setSessions((current) => mergeAttendanceRows(current, attendance || [], me.role === 'admin' ? 500 : 60));
    if (me.role === 'admin') {
      try {
        const { data: people, error: peopleError } = await supabase.from('profiles').select('id,full_name,email,department,role,is_active').order('full_name');
        if (!requestIsCurrent()) return;
        if (peopleError) setMessage({ type: 'error', text: peopleError.message });
        setEmployees(people || []);
      } catch {
        if (!requestIsCurrent()) return;
        setEmployees([]);
        setMessage({ type: 'error', text: 'Team profiles could not be loaded. Please refresh the dashboard.' });
      }
    } else setEmployees([]);
    setAttendanceReadyFor(`${userId}:${me.role}`);
  }

  function refreshDashboard() {
    void loadData();
    requestReportRefresh();
  }

  async function retryAuthInitialization() {
    if (!supabase) return;
    const revision = authEventRevision.current;
    dispatchAuthProfile({ type: 'AUTH_RETRY' });
    try {
      const { data, error } = await supabase.auth.getSession();
      if (authEventRevision.current !== revision) return;
      if (error) throw error;
      const nextSession = data?.session || null;
      activeUserId.current = nextSession?.user?.id || null;
      dispatchAuthProfile({ type: 'AUTH_SESSION', session: nextSession });
    } catch {
      if (authEventRevision.current !== revision) return;
      dispatchAuthProfile({ type: 'AUTH_FAILED', error: 'We could not check your sign-in session. Please try again.' });
    }
  }

  useEffect(() => {
    const userId = session?.user?.id;
    const role = profile?.role;
    if (!supabase || !userId || profile?.id !== userId || !profile?.is_active || !role || attendanceReadyFor !== `${userId}:${role}`) return;
    const subscriptionScope = `${userId}:${profile.id}:${role}:${profile.is_active === true}`;

    let active = true;
    let hasSubscribed = false;
    let needsRecovery = false;
    let snapshotInFlight = false;
    let refreshQueued = false;
    let bufferedEvents = [];
    let retryTimer = null;
    let replacementTimer = null;
    let channel = null;
    let retryDelay = 2000;
    const rowLimit = role === 'admin' ? 500 : 60;

    const reportSyncFailure = (detail) => {
      if (active) setMessage({ type: 'error', text: `Live attendance sync is temporarily unavailable. Showing the last loaded records. ${detail || ''}`.trim() });
    };
    const scheduleRetry = () => {
      if (!active || retryTimer !== null) return;
      const delay = retryDelay;
      retryDelay = Math.min(retryDelay * 2, 30000);
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        refreshAttendance();
      }, delay);
    };
    const reconcileEvent = (event) => {
      const row = projectAttendanceRow(event?.new);
      if (!row?.id || !row.employee_id || (role !== 'admin' && row.employee_id !== userId)) return;
      setSessions((current) => mergeAttendanceRows(current, [row], rowLimit));
    };
    async function refreshAttendance() {
      if (!active || activeUserId.current !== userId) return;
      if (snapshotInFlight) { refreshQueued = true; return; }
      snapshotInFlight = true;
      if (retryTimer !== null) { window.clearTimeout(retryTimer); retryTimer = null; }
      try {
        do {
          refreshQueued = false;
          bufferedEvents = [];
          const { data, error } = await supabase.from('attendance_sessions').select('id,employee_id,punch_in_at,punch_out_at')
            .order('punch_in_at', { ascending: false }).limit(rowLimit);
          const eventsDuringSnapshot = bufferedEvents;
          bufferedEvents = [];
          if (!active || activeUserId.current !== userId) return;
          if (error) throw error;
          setSessions((current) => {
            let merged = mergeAttendanceRows(current, data || [], rowLimit);
            for (const event of eventsDuringSnapshot) {
              const row = projectAttendanceRow(event?.new);
              if (row?.id && row.employee_id && (role === 'admin' || row.employee_id === userId)) {
                merged = mergeAttendanceRows(merged, [row], rowLimit);
              }
            }
            return merged;
          });
          retryDelay = 2000;
          needsRecovery = false;
          setMessage((current) => current.text.startsWith('Live attendance sync is temporarily unavailable.') ? { type: '', text: '' } : current);
        } while (refreshQueued && active && activeUserId.current === userId);
      } catch (error) {
        reportSyncFailure(error?.message || 'Attendance could not be refreshed.');
        needsRecovery = true;
        scheduleRetry();
      } finally {
        snapshotInFlight = false;
      }
    }
    const receiveChange = (payload) => {
      if (!active || activeUserId.current !== userId) return;
      if (snapshotInFlight) bufferedEvents.push(payload);
      else reconcileEvent(payload);
      invalidateReportForRow(payload?.new, role);
    };

    function createAttendanceChannel() {
      if (!active || activeUserId.current !== userId || attendanceScopeRef.current !== subscriptionScope || channel) return;
      const nextChannel = supabase.channel(`attendance:${userId}`)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'attendance_sessions', ...(role === 'admin' ? {} : { filter: `employee_id=eq.${userId}` }) }, receiveChange)
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'attendance_sessions', ...(role === 'admin' ? {} : { filter: `employee_id=eq.${userId}` }) }, receiveChange);
      channel = nextChannel;
      nextChannel.subscribe((status, error) => {
        if (!active || activeUserId.current !== userId || attendanceScopeRef.current !== subscriptionScope || channel !== nextChannel) return;
        if (status === 'SUBSCRIBED') {
          const shouldRefresh = !hasSubscribed || needsRecovery;
          const recovered = needsRecovery;
          hasSubscribed = true;
          if (shouldRefresh) {
            needsRecovery = false;
            refreshAttendance();
            if (recovered) requestReportRefresh();
          }
        } else if (status === 'CLOSED') {
          needsRecovery = true;
          reportSyncFailure('The attendance channel closed. Reconnecting…');
          channel = null;
          if (replacementTimer === null) {
            replacementTimer = window.setTimeout(() => {
              replacementTimer = null;
              createAttendanceChannel();
            }, 250);
          }
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          needsRecovery = true;
          reportSyncFailure(error?.message || 'The Realtime channel disconnected.');
        }
      });
    }
    createAttendanceChannel();

    return () => {
      active = false;
      bufferedEvents = [];
      reportRefreshQueueRef.current.cancelDebounced();
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      if (replacementTimer !== null) window.clearTimeout(replacementTimer);
      if (channel) supabase.removeChannel(channel);
      channel = null;
    };
  }, [session?.user?.id, profile?.id, profile?.role, profile?.is_active, attendanceReadyFor]);

  async function signIn(event) {
    event.preventDefault(); setBusy(true); setMessage({ type: '', text: '' });
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    setBusy(false);
    if (error) setMessage({ type: 'error', text: 'Sign-in failed. Check your email and password and try again.' });
  }

  async function requestPasswordReset(event) {
    event.preventDefault(); setBusy(true); setMessage({ type: '', text: '' });
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: `${window.location.origin}/reset-password` });
    setBusy(false);
    if (error) setMessage({ type: 'error', text: 'We could not send the recovery email right now. Check the address and try again later.' });
    else setMessage({ type: 'success', text: 'If an account matches that email, password recovery instructions will arrive shortly.' });
  }

  async function saveNewPassword(event) {
    event.preventDefault(); setMessage({ type: '', text: '' });
    if (!resetSessionValid || !session?.user?.id) { setMessage({ type: 'error', text: 'This recovery link is invalid or expired. Request a new one.' }); return; }
    const validationError = validateNewPassword(resetPassword, resetConfirmation);
    if (validationError) { setMessage({ type: 'error', text: validationError }); return; }
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password: resetPassword });
    setBusy(false);
    if (error) { setMessage({ type: 'error', text: 'The password could not be updated. The link may have expired; request a new one.' }); return; }
    setResetPassword(''); setResetConfirmation(''); setResetSessionValid(false);
    await supabase.auth.signOut();
    setAuthPage('sign-in');
    window.history.replaceState({}, '', '/');
    setMessage({ type: 'success', text: 'Password updated. Sign in with your new password.' });
  }

  async function saveProfile(event) {
    event.preventDefault();
    const full_name = profileDraft.full_name.trim();
    const department = profileDraft.department.trim();
    if (!full_name || full_name.length > 120 || department.length > 120) {
      setMessage({ type: 'error', text: 'Enter a name (up to 120 characters) and a department of up to 120 characters.' }); return;
    }
    setBusy(true); setMessage({ type: '', text: '' });
    const { data, error } = await supabase.from('profiles').update({ full_name, department }).eq('id', session.user.id).select('id,full_name,department').maybeSingle();
    setBusy(false);
    if (error || !data) { setMessage({ type: 'error', text: 'Profile changes could not be saved. Please try again.' }); return; }
    dispatchAuthProfile({ type: 'PROFILE_LOADED', userId: session.user.id, profile: { ...profile, ...data } });
    setMessage({ type: 'success', text: 'Profile updated.' });
  }

  async function changePassword(event) {
    event.preventDefault();
    const validationError = validateNewPassword(changePasswordValue, changePasswordConfirmation);
    if (validationError) { setMessage({ type: 'error', text: validationError }); return; }
    setBusy(true); setMessage({ type: '', text: '' });
    const { error } = await supabase.auth.updateUser({ password: changePasswordValue });
    setBusy(false);
    if (error) { setMessage({ type: 'error', text: 'Password could not be changed. Sign in again and retry.' }); return; }
    setChangePasswordOpen(false); setChangePasswordValue(''); setChangePasswordConfirmation('');
    setMessage({ type: 'success', text: 'Password changed.' });
  }

  async function requestEmailChange(event) {
    event.preventDefault();
    const requested = emailDraft.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(requested) || requested === (session.user.email || '').toLowerCase()) {
      setMessage({ type: 'error', text: 'Enter a different, valid email address.' }); return;
    }
    setBusy(true); setMessage({ type: '', text: '' });
    const { error } = await supabase.auth.updateUser({ email: requested }, { emailRedirectTo: `${window.location.origin}/email-updated` });
    setBusy(false);
    if (error) setMessage({ type: 'error', text: 'Supabase Auth could not start email verification. Sign in again and retry.' });
    else { setEmailChangeOpen(false); setMessage({ type: 'success', text: 'Check your current and new inboxes to confirm the email change. Your profile updates after Auth verification.' }); }
  }

  async function adminFunction(action, values = {}) {
    const { data, error } = await supabase.functions.invoke('employee-admin', { body: { action, ...values } });
    if (error) {
      // FunctionsHttpError keeps the Edge Function Response in error.context.
      // Read its JSON body so administrators see the actual safe server message
      // (for example, an attendance-history safeguard or a DB configuration error)
      // instead of the unhelpful generic "Administrator request failed".
      let serverMessage = '';
      try {
        const context = error.context;
        if (context && typeof context.clone === 'function') {
          const payload = await context.clone().json();
          if (typeof payload?.error === 'string') serverMessage = payload.error;
        }
      } catch {
        // Fall back to the status-aware message below when no JSON body exists.
      }
      const status = Number(error.context?.status);
      const fallback = status
        ? `Administrator request failed (HTTP ${status}). Check the Supabase employee-admin function logs.`
        : 'Administrator request failed. Check your connection and sign in again.';
      throw new Error(serverMessage || data?.error || fallback);
    }
    if (data?.error) throw new Error(data.error);
    return data;
  }

  async function inviteEmployee(values) {
    setBusy(true); setMessage({ type: '', text: '' });
    try { const result=await adminFunction('invite', values); setMessage({ type: 'success', text: `Invitation email sent. The account stays inactive until the employee accepts and completes setup.${result.notified===false?' Administrator notification email was not delivered.':''}` }); await refreshEmployeeDirectory(); }
    catch (error) { setMessage({ type: 'error', text: error.message }); }
    finally { setBusy(false); }
  }
  async function resendEmployeeInvite(invite) {
    setBusy(true); setMessage({ type: '', text: '' });
    try { const result = await adminFunction('resend', { email: invite.email, full_name: invite.full_name, department: invite.department }); setMessage({ type: 'success', text: `${result.message}${result.notified===false?' Administrator notification email was not delivered.':''}` }); await refreshEmployeeDirectory(); }
    catch (error) { setMessage({ type: 'error', text: error.message }); }
    finally { setBusy(false); }
  }
  async function deleteEmployee(person, reason) {
    setBusy(true); setMessage({ type: '', text: '' });
    try {
      const result = await adminFunction('delete', { employee_id: person.id, reason });
      setMessage({ type: 'success', text: result.message || 'Employee account deleted.' });
      await refreshEmployeeDirectory();
      await loadData();
    } catch (error) { setMessage({ type: 'error', text: error.message }); }
    finally { setBusy(false); }
  }

  async function editEmployee(person, values) {
    setBusy(true); setMessage({ type: '', text: '' });
    try { await adminFunction('update-profile', { employee_id: person.id, ...values }); setMessage({ type: 'success', text: 'Employee profile updated.' }); await refreshEmployeeDirectory(); }
    catch (error) { setMessage({ type: 'error', text: error.message }); }
    finally { setBusy(false); }
  }
  async function changeEmployeeRole(person, role, reason, replacementId) {
    setBusy(true); setMessage({ type: '', text: '' });
    try {
      const { error } = await supabase.rpc('admin_change_employee_role', { p_target_profile_id: person.id, p_new_role: role, p_reason: reason, p_replacement_admin_id: replacementId || null });
      if (error) throw error;
      const notice = await supabase.functions.invoke('employee-admin', { body: { action: 'notify-admins', event_type: 'role_changed', employee_id: person.id } });
      setMessage({ type: 'success', text: notice.data?.notified === false ? 'Role changed and audited; notification email was not delivered.' : 'Role changed and audited.' });
      await loadData(); await refreshEmployeeDirectory();
    } catch (error) { setMessage({ type: 'error', text: error.message || 'Role change failed.' }); }
    finally { setBusy(false); }
  }
  async function setEmployeeActive(person, active, reason, replacementId) {
    setBusy(true); setMessage({ type: '', text: '' });
    try {
      const { data: statusChange, error } = await supabase.functions.invoke('employee-admin', { body: {
        action: 'set-active', employee_id: person.id, active, reason, replacement_admin_id: replacementId || null,
      } });
      if (error || !statusChange?.success) throw error || new Error('Account status change failed.');
      const eventType = active ? 'employee_reactivated' : 'employee_deactivated';
      const notice = await supabase.functions.invoke('employee-admin', { body: { action: 'notify-admins', event_type: eventType, employee_id: person.id } });
      const statusLabel = active ? 'reactivated' : 'deactivated';
      const authWarning = statusChange.auth_state_warning ? ' Supabase Auth session protection could not be updated; profile access remains blocked by the database.' : '';
      setMessage({ type: statusChange.auth_state_warning ? 'error' : 'success', text: `${notice.data?.notified === false ? `Employee ${statusLabel}; notification email was not delivered.` : `Employee ${statusLabel}.`}${authWarning}` });
      await loadData(); await refreshEmployeeDirectory();
    } catch (error) { setMessage({ type: 'error', text: error.message || 'Account status change failed.' }); }
    finally { setBusy(false); }
  }

  async function punch(action) {
    if (punchInFlight.current) return;
    punchInFlight.current = true;
    setBusy(true); setMessage({ type: 'info', text: 'Getting a fresh high-accuracy location…' });
    try {
      const position = await getFreshPosition({ targetAccuracy: Number(fence?.max_accuracy_m ?? 15), timeoutMs: 30000 });
      setMessage({ type: 'info', text: 'Checking attendance authorization…' });
      const data = await verifyPunch(supabase, action, { lat: position.lat, lng: position.lng, accuracy: position.accuracy, capturedAt: position.capturedAt });
      const recordedAt = new Date(data?.recorded_at);
      if (data?.success !== true || data.action !== action || !data.record_id || !Number.isFinite(recordedAt.getTime())) {
        throw new Error('The server returned an incomplete attendance confirmation. Please refresh before trying again.');
      }

      if (action === 'punch_in') {
        const confirmedSession = {
          id: data.record_id,
          employee_id: session.user.id,
          punch_in_at: recordedAt.toISOString(),
          punch_out_at: null,
        };
        setSessions((current) => mergeAttendanceRows(current, [confirmedSession], profile?.role === 'admin' ? 500 : 60));
      } else {
        let openSession = sessions.find((row) => row.id === data.record_id);
        if (!openSession) {
          const { data: confirmedRow, error: rowError } = await supabase
            .from('attendance_sessions').select('id,employee_id,punch_in_at,punch_out_at').eq('id', data.record_id).single();
          if (rowError || !confirmedRow) throw new Error('Punch out was recorded, but its session could not be synchronized. Refresh the dashboard to update it.');
          openSession = confirmedRow;
        }
        setSessions((current) => mergeAttendanceRows(current, [
          { ...openSession, ...current.find((row) => row.id === data.record_id), punch_out_at: recordedAt.toISOString() },
        ], profile?.role === 'admin' ? 500 : 60));
      }
      setMessage({ type: 'success', text: `${action === 'punch_in' ? 'Punch in' : 'Punch out'} recorded at ${new Intl.DateTimeFormat('en-IN', { timeZone: REPORTING_TIME_ZONE, hour: '2-digit', minute: '2-digit', hour12: true }).format(new Date(data.recorded_at))} IST. GPS accuracy: ±${Math.round(position.accuracy)} m.` });
    } catch (error) { setMessage({ type: 'error', text: error.message || 'Attendance could not be recorded.' }); }
    finally { punchInFlight.current = false; setBusy(false); }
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

  const myOpen = openSessions.find((row) => row.employee_id === session?.user?.id);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: REPORTING_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const todaySessions = sessions.filter((row) => new Intl.DateTimeFormat('en-CA', { timeZone: REPORTING_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(row.punch_in_at)) === today);
  const ownSessions = sessions.filter((row) => row.employee_id === profile?.id);
  const dashboardVisibleRows=dashboardRows.filter(row=>profile?.role!=='admin'
    ||((dashboardEmployeeFilter==='all'||row.employee_id===dashboardEmployeeFilter)
      &&(dashboardDepartmentFilter==='all'||employees.find(person=>person.id===row.employee_id)?.department===dashboardDepartmentFilter)));
  const dashboardRange=useMemo(()=>{try{return getAttendanceDateRange(dashboardPeriod,{startDate:dashboardStartDate,endDate:dashboardEndDate});}catch{return null;}},[dashboardPeriod,dashboardStartDate,dashboardEndDate]);
  const dashboardOpenCount=profile?.role==='admin'?openSessions.length:openSessions.filter(row=>row.employee_id===profile?.id).length;
  const latestPunchOut = dashboardVisibleRows.filter(row => row.punch_out_at).reduce((latest, row) => !latest || row.punch_out_at > latest ? row.punch_out_at : latest, null);
  const isAdminReport = isAuthorizedAdmin;
  const visibleReportRows = isAdminReport && selectedEmployeeId !== 'all'
    ? reportRows.filter((row) => row.employee_id === selectedEmployeeId)
    : reportRows;

  function exportCsv() {
    if (reportLoading || reportError) return;
    const csv = buildAttendanceCsv(visibleReportRows, employees, { includeEmployee: isAdminReport });
    const suffix = isAdminReport && selectedEmployeeId !== 'all' ? `-employee-${selectedEmployeeId}` : '';
    const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); link.download = `attendance-${reportMonth}${suffix}.csv`; link.click(); URL.revokeObjectURL(link.href);
  }

  if (window.location.pathname === '/welcome') return <InvitationLinkScreen supabase={supabase}/>;
  const authScreen = getAuthScreenState(authProfileState, isConfigured);
  if (authScreen === 'setup') return <SetupNotice />;
  if (authScreen === 'auth-loading') return <main className="center-page" aria-live="polite" aria-busy="true"><div className="spinner"/><p>Checking your secure sign-in session…</p></main>;
  if (authScreen === 'auth-error') return <main className="center-page"><div className="login-card"><div className="brand-mark"><Building2 /></div><h1>Sign-in check failed</h1><p className="muted">{authProfileState.authError}</p><button className="primary" onClick={retryAuthInitialization}>Try again</button></div></main>;
  if (session?.user?.id && window.location.pathname === '/welcome') return <InvitationAcceptanceScreen supabase={supabase} session={session}/>;
  if (authPage === 'reset-password') return <PasswordRecoveryScreen valid={resetSessionValid && Boolean(session?.user?.id)} busy={busy} password={resetPassword} confirmation={resetConfirmation} setPassword={setResetPassword} setConfirmation={setResetConfirmation} passwordVisible={resetPasswordVisible} setPasswordVisible={setResetPasswordVisible} confirmationVisible={resetConfirmationVisible} setConfirmationVisible={setResetConfirmationVisible} onSubmit={saveNewPassword} onRequestAgain={() => {setAuthPage('forgot-password'); setResetSessionValid(false); setMessage({type:'',text:''});}} message={message}/>;
  if (authScreen === 'sign-in') return <main className="login-wrap"><div className="login-card"><div className="brand-mark"><Building2 /></div><p className="eyebrow">PRIVATE TEAM PORTAL</p><h1>{authPage === 'forgot-password' ? 'Reset your password' : authPage === 'reset-password' ? 'Choose a new password' : 'Office Attendance'}</h1><p className="muted">{authPage === 'forgot-password' ? 'Enter your company email to receive recovery instructions.' : authPage === 'reset-password' ? 'Set a new password for your company account.' : 'Sign in with your company account to record attendance.'}</p>{authPage === 'sign-in' && <form onSubmit={signIn} className="form"><label>Email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required /></label><label>Password<span className="password-control"><input type={passwordVisible ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required /><button type="button" className="password-toggle" aria-label={passwordVisible ? 'Hide password' : 'Show password'} onClick={() => setPasswordVisible(v => !v)}>{passwordVisible ? <EyeOff size={17}/> : <Eye size={17}/>}</button></span></label><button className="primary full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button><button type="button" className="text-button" onClick={() => { setAuthPage('forgot-password'); setMessage({type:'',text:''}); }}>Forgot password?</button></form>}{authPage === 'forgot-password' && <form onSubmit={requestPasswordReset} className="form"><label>Company email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required /></label><button className="primary full" disabled={busy}>{busy ? 'Sending…' : 'Send recovery email'}</button><button type="button" className="text-button" onClick={() => {setAuthPage('sign-in'); setMessage({type:'',text:''});}}>Back to sign in</button></form>}{authPage === 'reset-password' && <form onSubmit={saveNewPassword} className="form">{!resetSessionValid ? <p className="message error" role="alert">Recovery session unavailable or expired. Request a fresh recovery email.</p> : <><label>New password<input type="password" value={resetPassword} onChange={(e) => setResetPassword(e.target.value)} autoComplete="new-password" minLength={8} required /></label><label>Confirm new password<input type="password" value={resetConfirmation} onChange={(e) => setResetConfirmation(e.target.value)} autoComplete="new-password" minLength={8} required /></label><p className="tiny muted">Use at least 8 characters. Both entries must match.</p><button className="primary full" disabled={busy}>{busy ? 'Updating…' : 'Update password'}</button></>}<button type="button" className="text-button" onClick={() => {setAuthPage('forgot-password'); setResetSessionValid(false); setMessage({type:'',text:''});}}>Request a new recovery link</button></form>}<Message message={message} /></div></main>;
  if (authScreen === 'profile-loading') return <main className="center-page" aria-live="polite" aria-busy="true"><div className="spinner"/><p>Loading your attendance profile…</p></main>;
  if (authScreen === 'profile-missing') return <main className="center-page"><div className="login-card"><div className="brand-mark"><Building2 /></div><h1>Account setup required</h1><p className="muted">Your company sign-in is valid, but no attendance profile is configured for this account. Contact your office administrator. Access is unavailable until your profile is set up.</p><button className="secondary" onClick={() => supabase.auth.signOut()}>Sign out</button></div></main>;
  if (authScreen === 'profile-inactive') return <main className="center-page"><div className="login-card"><div className="brand-mark"><ShieldCheck /></div><h1>Account inactive</h1><p className="muted">This attendance account is inactive. Contact your office administrator if you believe this is an error.</p><button className="secondary" onClick={() => supabase.auth.signOut()}>Sign out</button></div></main>;
  if (authScreen === 'profile-error') return <main className="center-page"><div className="login-card"><div className="brand-mark"><XCircle /></div><h1>Profile unavailable</h1><p className="muted">{authProfileState.profileError || 'Your profile could not be loaded. No attendance or administration access is available.'}</p><div className="form-actions"><button className="primary" onClick={() => void loadData(session?.user?.id)}>Try again</button><button className="secondary" onClick={() => supabase.auth.signOut()}>Sign out</button></div></div></main>;

  return <div className="app-shell">
    <header className="topbar"><div className="brand"><div className="brand-mark small"><Building2 /></div><div><strong>Office Attendance</strong><span>Internal team workspace</span></div></div><div className="top-actions"><span className="user-chip">{profile.full_name} <b>{profile.role}</b></span><button className="ghost" onClick={refreshDashboard} title="Refresh"><RefreshCw size={16}/></button><button className="ghost" onClick={() => supabase.auth.signOut()}>Sign out</button></div></header>
    <div className="layout"><aside className="sidebar"><div className="side-label">{isAuthorizedAdmin ? 'ADMIN WORKSPACE' : 'EMPLOYEE WORKSPACE'}</div>{isAuthorizedAdmin ? <><button className={view === 'admin-overview' ? 'nav active' : 'nav'} onClick={() => setView('admin-overview')}><Activity size={17}/> Overview</button><button className={view === 'weekly-hours' ? 'nav active' : 'nav'} onClick={() => setView('weekly-hours')}><Clock3 size={17}/> Weekly Hours</button><button className={view === 'monthly-hours' ? 'nav active' : 'nav'} onClick={() => setView('monthly-hours')}><CalendarDays size={17}/> Monthly Hours</button><button className={view === 'attendance-log' ? 'nav active' : 'nav'} onClick={() => setView('attendance-log')}><Users size={17}/> Attendance Log</button><button className={view === 'admin-attendance' ? 'nav active' : 'nav'} onClick={() => setView('admin-attendance')}><LogIn size={17}/> My Attendance</button><div className="side-label analytics-side-spacer">ADMIN TOOLS</div><button className={view === 'employees' ? 'nav active' : 'nav'} onClick={() => setView('employees')}><Users size={17}/> Employee management</button><button className={view === 'devices' ? 'nav active' : 'nav'} onClick={() => setView('devices')}><ShieldCheck size={17}/> Device registration</button><button className={view === 'boundary' ? 'nav active' : 'nav'} onClick={() => { setDraftPoints([]); setView('boundary'); }}><MapPin size={17}/> Office boundary</button></> : <><button className={view === 'employee-dashboard' ? 'nav active' : 'nav'} onClick={() => setView('employee-dashboard')}><Activity size={17}/> My Dashboard</button><button className={view === 'my-log' ? 'nav active' : 'nav'} onClick={() => setView('my-log')}><CalendarDays size={17}/> My Log</button></>}<button className={view === 'profile' ? 'nav active' : 'nav'} onClick={() => {setMessage({type:'',text:''}); setView('profile');}}><Users size={17}/> My profile</button><div className="sidebar-note"><ShieldCheck size={17}/><span>GPS verification is required for every punch.</span></div></aside>
    <main className="content">
      {view === 'admin-attendance' && isAuthorizedAdmin && <>
        <div className="page-heading"><div><p className="eyebrow">ADMIN WORKSPACE / PERSONAL ATTENDANCE</p><h1>My Attendance</h1><p className="muted">Record and review your own attendance without changing your administrator permissions.</p></div></div>
        <Message message={getScopedFeedback(message, view)}/>
        {!fence && <div className="notice warning"><MapPin size={18}/><div><strong>Office boundary not configured</strong><p>An administrator must configure the office polygon before attendance can be recorded.</p></div></div>}
        <section className="punch-card"><div><p className="eyebrow">YOUR ATTENDANCE ACTION</p><h2>{myOpen ? 'You are currently checked in' : 'Ready to start your day?'}</h2><p className="muted">Your location is checked against the saved office boundary before the server records a punch.</p><div className="security-line"><ShieldCheck size={16}/> Fresh GPS reading · Accuracy threshold ±{fence?.max_accuracy_m ?? 15} m · No background tracking</div></div><div className="punch-actions"><button type="button" className="primary" disabled={busy || !fence || !!myOpen} onClick={() => punch('punch_in')}><LogIn size={18}/>{busy ? 'Please wait…' : 'Punch in'}</button><button type="button" className="secondary" disabled={busy || !fence || !myOpen} onClick={() => punch('punch_out')}><LogOut size={18}/>Punch out</button></div></section>
        <section className="panel"><div className="panel-heading"><div><h2>My recent attendance</h2><p className="muted">Only sessions belonging to your signed-in account are shown here.</p></div></div><AttendanceTable rows={sessions.filter(row => row.employee_id === profile.id).slice(0, 10)} employees={[profile]} admin={false}/></section>
      </>}
      {['admin-overview','weekly-hours','monthly-hours','attendance-log','employee-dashboard','my-log'].includes(view) && <AttendanceAnalytics supabase={supabase} profile={profile} employees={employees} page={view} onRefresh={refreshDashboard} onPunch={punch} busy={busy} openSession={myOpen} fence={fence} devicePanel={view === 'employee-dashboard' ? <DeviceSecurityPanel supabase={supabase} admin={false} userId={profile.id}/> : null}/>}
      {view === 'home' && <>
        <div className="page-heading"><div><p className="eyebrow">EMPLOYEE DASHBOARD</p><h1>Good {Number(new Intl.DateTimeFormat('en-IN', { timeZone: REPORTING_TIME_ZONE, hour: '2-digit', hourCycle: 'h23' }).format(new Date())) < 12 ? 'morning' : 'afternoon'}, {profile.full_name.split(' ')[0]}</h1><p className="muted">Your attendance for {new Intl.DateTimeFormat('en-IN', { timeZone: REPORTING_TIME_ZONE, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date())}.</p></div><span className="date-pill"><CalendarDays size={15}/>{new Intl.DateTimeFormat('en-IN', { timeZone: REPORTING_TIME_ZONE, dateStyle: 'medium' }).format(new Date())}</span></div>
        <Message message={message}/>
        <DeviceSecurityPanel supabase={supabase} admin={false} userId={profile.id}/>
        {!fence && <div className="notice warning"><MapPin size={18}/><div><strong>Office boundary not configured</strong><p>The administrator must draw and save the office polygon before attendance can be recorded.</p></div></div>}
        <section className="stats-grid"><Stat icon={<CalendarDays/>} label="Sessions in selected period" value={dashboardVisibleRows.length}/><Stat icon={<Activity/>} label="Open session" value={myOpen ? 'Open' : 'None'} good={!!myOpen}/><Stat icon={<LogIn/>} label="Punch-in events" value={dashboardVisibleRows.length}/><Stat icon={<LogOut/>} label="Punch-out events" value={dashboardVisibleRows.filter(row=>row.punch_out_at).length}/><Stat icon={<Clock3/>} label="Latest punch in" value={dashboardVisibleRows[0]?.punch_in_at ? new Intl.DateTimeFormat('en-IN',{timeZone:REPORTING_TIME_ZONE,hour:'2-digit',minute:'2-digit'}).format(new Date(dashboardVisibleRows[0].punch_in_at)) : '—'}/><Stat icon={<Clock3/>} label="Latest punch out" value={latestPunchOut ? new Intl.DateTimeFormat('en-IN',{timeZone:REPORTING_TIME_ZONE,hour:'2-digit',minute:'2-digit'}).format(new Date(latestPunchOut)) : '—'}/></section>
        <ActivityChart sessions={dashboardVisibleRows} range={dashboardRange} title="My recorded sessions in the selected period"/>
        <DashboardAttendancePanel admin={false} employees={employees} rows={dashboardVisibleRows} loading={dashboardLoading} error={dashboardError} period={dashboardPeriod} setPeriod={setDashboardPeriod} startDate={dashboardStartDate} setStartDate={setDashboardStartDate} endDate={dashboardEndDate} setEndDate={setDashboardEndDate} employeeFilter={dashboardEmployeeFilter} setEmployeeFilter={setDashboardEmployeeFilter} departmentFilter={dashboardDepartmentFilter} setDepartmentFilter={setDashboardDepartmentFilter}/>
        <section className="punch-card"><div><p className="eyebrow">ATTENDANCE ACTION</p><h2>{myOpen ? 'You are currently checked in' : 'Ready to start your day?'}</h2><p className="muted">Your location is checked against the office boundary before the server records a punch.</p><div className="security-line"><ShieldCheck size={16}/> Fresh GPS reading · Accuracy threshold ±{fence?.max_accuracy_m ?? 15} m · No background tracking</div></div><div className="punch-actions"><button type="button" className="primary" disabled={busy || !fence || !!myOpen} onClick={() => punch('punch_in')}><LogIn size={18}/>{busy ? 'Please wait…' : 'Punch in'}</button><button type="button" className="secondary" disabled={busy || !fence || !myOpen} onClick={() => punch('punch_out')}><LogOut size={18}/>Punch out</button></div></section>
        <section className="panel"><div className="panel-heading"><div><h2>Recent attendance</h2><p className="muted">Your latest recorded sessions</p></div></div><AttendanceTable rows={sessions.filter((r) => r.employee_id === profile.id).slice(0, 10)} employees={employees} admin={false}/></section>
      </>}
        {view === 'boundary' && isAuthorizedAdmin && <><div className="page-heading"><div><p className="eyebrow">ADMIN SETTINGS</p><h1>Office boundary</h1><p className="muted">Click the map to add polygon corners around the office building.</p></div></div><Message message={getScopedFeedback(message, view)}/>{fence && <div className="notice info"><MapPin size={18}/><div><strong>Saved boundary: {fence.office_name}</strong><p>Last saved {fence.updated_at ? new Date(fence.updated_at).toLocaleString() : 'previously'} · GPS accuracy limit ±{fence.max_accuracy_m} m. The dashed green outline on the map is the currently saved boundary.</p></div></div>}<section className="panel boundary-panel"><div className="form-grid"><label>Office name<input value={officeName} onChange={(e) => setOfficeName(e.target.value)}/></label><label>Maximum GPS accuracy (metres)<select value={accuracy} onChange={e => setAccuracy(e.target.value)}><option value="10">10 metres (strict)</option><option value="15">15 metres (recommended start)</option><option value="20">20 metres</option><option value="30">30 metres</option></select></label></div><div className="map-instructions"><MapPin size={17}/><span>Click at least 3 corners in order to draw a new blue draft. The dashed green outline shows the saved boundary. The app closes the new polygon automatically. Avoid drawing across public areas.</span></div><Suspense fallback={<div className="map" aria-busy="true" />}><BoundaryMap editable geojson={fence?.boundary_geojson || null} onChange={setDraftPoints} resetSignal={mapResetSignal}/></Suspense><div className="map-footer"><span>{draftPoints.length} boundary points selected</span><div><button className="secondary" onClick={() => { setDraftPoints([]); setMapResetSignal(v => v + 1); }}>Clear points</button><button className="primary" disabled={busy || draftPoints.length < 3} onClick={saveBoundary}>Save office boundary</button></div></div><p className="tiny muted">Map imagery © Esri and its imagery providers; street-map data © OpenStreetMap contributors. Use Satellite mode and Locate me to find the building, then draw its permitted perimeter.</p></section></>}
      {view === 'profile' && <><div className="page-heading"><div><p className="eyebrow">ACCOUNT</p><h1>My profile</h1><p className="muted">Review your company identity and update permitted profile details.</p></div></div><Message message={getScopedFeedback(message, view)}/>{emailSyncNotice&&<Message message={{type:'info',text:emailSyncNotice}}/>}<section className="panel"><form className="form profile-form" onSubmit={saveProfile}><label>Full name<input value={profileDraft.full_name} maxLength={120} onChange={e=>setProfileDraft(v=>({...v,full_name:e.target.value}))} required/></label><label>Verified email<input value={profile.email || session.user.email || ''} readOnly aria-describedby="email-help"/></label><p id="email-help" className="tiny muted">A requested change takes effect only after Supabase Auth verifies the address; reporting approvals are reconciled afterward.</p><label>Department<input value={profileDraft.department} maxLength={120} onChange={e=>setProfileDraft(v=>({...v,department:e.target.value}))}/></label><label>Role<input value={profile.role} readOnly/></label><label>Account status<input value={profile.is_active?'Active':'Inactive'} readOnly/></label><div className="form-actions"><button className="primary" disabled={busy}>{busy?'Saving…':'Save changes'}</button><button type="button" className="secondary" onClick={()=>setProfileDraft({full_name:profile.full_name||'',department:profile.department||''})}>Cancel</button><button type="button" className="secondary" onClick={()=>setChangePasswordOpen(v=>!v)}>Change password</button><button type="button" className="secondary" onClick={()=>{setEmailDraft(profile.email||session.user.email||'');setEmailChangeOpen(v=>!v);}}>Change email</button></div></form>{emailChangeOpen&&<form className="form profile-form password-change-form" onSubmit={requestEmailChange}><h2>Verify a new email</h2><label>New company email<input type="email" autoComplete="email" value={emailDraft} onChange={e=>setEmailDraft(e.target.value)} required/></label><p className="tiny muted">Supabase Auth sends verification to the current and new addresses. The profile and report recipient update only after Auth confirms the change.</p><button className="primary" disabled={busy}>{busy?'Requesting…':'Send verification emails'}</button></form>}{changePasswordOpen&&<form className="form profile-form password-change-form" onSubmit={changePassword}><h2>Change password</h2><label>New password<input type="password" autoComplete="new-password" minLength={8} value={changePasswordValue} onChange={e=>setChangePasswordValue(e.target.value)} required/></label><label>Confirm new password<input type="password" autoComplete="new-password" minLength={8} value={changePasswordConfirmation} onChange={e=>setChangePasswordConfirmation(e.target.value)} required/></label><p className="tiny muted">At least 8 characters, including uppercase, lowercase, and a number.</p><button className="primary" disabled={busy}>{busy?'Updating…':'Update password'}</button></form>}</section>{profile.role==='employee'&&<DeviceSecurityPanel supabase={supabase} admin={false} userId={profile.id}/>}</>}
      {view === 'employee-report' && profile.role === 'employee' && <>
        <div className="page-heading"><div><p className="eyebrow">EMPLOYEE REPORTING</p><h1>My monthly attendance</h1><p className="muted">Your recorded attendance history in Asia/Kolkata time.</p></div></div>
        <Message message={getScopedFeedback(message, view)}/>
        <MonthlyReportPanel month={reportMonth} onMonthChange={setReportMonth} rows={visibleReportRows} totalRows={reportRows.length} employees={employees} admin={false} employeeFilter={selectedEmployeeId} onEmployeeFilterChange={setSelectedEmployeeId} loading={reportLoading} error={reportError} onRefresh={requestReportRefresh} onExport={exportCsv}/>
      </>}
      {view === 'admin' && isAuthorizedAdmin && <>
        <div className="page-heading"><div><p className="eyebrow">ADMINISTRATION</p><h1>Team attendance</h1><p className="muted">Review monthly punch records in Asia/Kolkata time.</p></div></div>
        <Message message={getScopedFeedback(message, view)}/>
        <DeviceSecurityPanel supabase={supabase} admin/>
        <section className="stats-grid"><Stat icon={<Users/>} label="Active employees" value={employees.filter(e => e.role==='employee'&&e.is_active).length}/><Stat icon={<Users/>} label="Inactive employees" value={employees.filter(e => e.role==='employee'&&!e.is_active).length}/><Stat icon={<ShieldCheck/>} label="Active administrators" value={employees.filter(e => e.role==='admin'&&e.is_active).length}/><Stat icon={<CheckCircle2/>} label="Open sessions" value={dashboardOpenCount}/><Stat icon={<CalendarDays/>} label="Sessions in selected period" value={dashboardVisibleRows.length}/></section>
        <ActivityChart sessions={dashboardVisibleRows} range={dashboardRange} title="Team recorded sessions in the selected period"/>
        <DashboardAttendancePanel admin employees={employees} rows={dashboardVisibleRows} loading={dashboardLoading} error={dashboardError} period={dashboardPeriod} setPeriod={setDashboardPeriod} startDate={dashboardStartDate} setStartDate={setDashboardStartDate} endDate={dashboardEndDate} setEndDate={setDashboardEndDate} employeeFilter={dashboardEmployeeFilter} setEmployeeFilter={setDashboardEmployeeFilter} departmentFilter={dashboardDepartmentFilter} setDepartmentFilter={setDashboardDepartmentFilter}/>
        <MonthlyReportPanel month={reportMonth} onMonthChange={setReportMonth} rows={visibleReportRows} totalRows={reportRows.length} employees={employees} admin employeeFilter={selectedEmployeeId} onEmployeeFilterChange={setSelectedEmployeeId} loading={reportLoading} error={reportError} onRefresh={requestReportRefresh} onExport={exportCsv}/>
        <section className="panel"><div className="panel-heading"><div><h2>Team members</h2><p className="muted">Employee accounts and access status</p></div><button className="primary" onClick={()=>setView('employees')}>Manage employees</button></div><div className="people-list">{employees.map(person => <div className="person-row" key={person.id}><div className="avatar">{person.full_name.slice(0,1).toUpperCase()}</div><div className="person-info"><strong>{person.full_name}</strong><span>{person.email}{person.department ? ` · ${person.department}` : ''}</span></div><span className={person.is_active ? 'status active-status' : 'status'}>{person.is_active ? 'Active' : 'Inactive'}</span></div>)}</div></section>
      </>}
      {view === 'devices' && isAuthorizedAdmin && <><div className="page-heading"><div><p className="eyebrow">ADMIN TOOLS</p><h1>Device registration & management</h1><p className="muted">Register your administrator device and approve or revoke employee devices.</p></div></div><Message message={getScopedFeedback(message, view)}/><DeviceSecurityPanel supabase={supabase} admin userId={profile.id}/></>}
      {view === 'employees' && isAuthorizedAdmin && <><div className="page-heading"><div><p className="eyebrow">ADMINISTRATION</p><h1>Employee management</h1><p className="muted">Invite employees, review onboarding, manage access and preserve attendance history.</p></div><button className="secondary" onClick={() => void refreshEmployeeDirectory()} disabled={directoryLoading}><RefreshCw size={15}/>Refresh</button></div><Message message={getScopedFeedback(message, view)}/>{directoryError&&<Message message={{type:'error',text:directoryError}}/>}{directoryLoading&&!employees.length?<div className="empty" aria-busy="true"><div className="spinner"/><strong>Loading employee directory</strong></div>:<EmployeeManagementPanel employees={employees} invitations={directoryInvitations} devices={directoryDevices} designatedAdminId={designatedAdminId} busy={busy} onInvite={inviteEmployee} onResend={resendEmployeeInvite} onEdit={editEmployee} onRoleChange={changeEmployeeRole} onSetActive={setEmployeeActive} onDelete={deleteEmployee} onViewAttendance={(person)=>{setSelectedEmployeeId(person.id);setReportMonth(getMonthInTimeZone());setView('admin');}}/>}</>}
    </main></div>
  </div>;
}

function SetupNotice() { return <main className="center-page"><div className="login-card"><div className="brand-mark"><Building2/></div><p className="eyebrow">ONE-TIME SETUP</p><h1>Connect your Supabase project</h1><p className="muted">Copy <code>.env.example</code> to <code>.env</code> and add your Supabase project URL and publishable/anon key. Then restart the development server.</p><div className="notice info">The browser key is intended to be public. Never put a Supabase secret/service-role key in this app.</div></div></main>; }
function PasswordRecoveryScreen({valid,busy,password,confirmation,setPassword,setConfirmation,passwordVisible,setPasswordVisible,confirmationVisible,setConfirmationVisible,onSubmit,onRequestAgain,message}) { return <main className="login-wrap"><div className="login-card"><div className="brand-mark"><Building2/></div><p className="eyebrow">ACCOUNT RECOVERY</p><h1>Choose a new password</h1><p className="muted">Set a new password for your company account.</p>{!valid ? <><p className="message error" role="alert">Recovery session unavailable or expired. Request a fresh recovery email.</p><button className="secondary full" onClick={onRequestAgain}>Request a new recovery link</button></> : <form onSubmit={onSubmit} className="form"><label>New password<span className="password-control"><input type={passwordVisible?'text':'password'} value={password} onChange={e=>setPassword(e.target.value)} autoComplete="new-password" minLength={8} required/><button type="button" className="password-toggle" aria-label={passwordVisible?'Hide password':'Show password'} onClick={()=>setPasswordVisible(v=>!v)}>{passwordVisible?<EyeOff size={17}/>:<Eye size={17}/>}</button></span></label><label>Confirm new password<span className="password-control"><input type={confirmationVisible?'text':'password'} value={confirmation} onChange={e=>setConfirmation(e.target.value)} autoComplete="new-password" minLength={8} required/><button type="button" className="password-toggle" aria-label={confirmationVisible?'Hide confirmation':'Show confirmation'} onClick={()=>setConfirmationVisible(v=>!v)}>{confirmationVisible?<EyeOff size={17}/>:<Eye size={17}/>}</button></span></label><p className="tiny muted">At least 8 characters, including uppercase, lowercase, and a number. Both entries must match.</p><button className="primary full" disabled={busy}>{busy?'Updating…':'Update password'}</button></form>}<Message message={message}/></div></main>; }
function InvitationLinkScreen({supabase}) {
  const params = new URLSearchParams(window.location.search);
  const tokenHash = params.get('invite_token') || '';
  const tokenType = params.get('invite_type') || '';
  const [session,setSession] = useState(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  async function verifyInvitation() {
    if (!tokenHash || !['invite','magiclink'].includes(tokenType)) {
      setError('This invitation link is incomplete. Ask your administrator to send a new invitation.');
      return;
    }
    setBusy(true); setError('');
    const {data,error:verifyError} = await supabase.auth.verifyOtp({token_hash:tokenHash,type:tokenType});
    setBusy(false);
    if (verifyError || !data?.session?.user) {
      setError('This invitation link is invalid or has expired. Ask your administrator for a fresh invitation.');
      return;
    }
    window.history.replaceState({},'', '/welcome');
    setSession(data.session);
  }
  if (session) return <InvitationAcceptanceScreen supabase={supabase} session={session}/>;
  return <main className="login-wrap"><div className="login-card"><div className="brand-mark"><Building2/></div><p className="eyebrow">EMPLOYEE INVITATION</p><h1>Welcome to Office Attendance</h1><p className="muted">Select the button below to verify your company email and continue setting up your account.</p><button className="primary full" disabled={busy} onClick={verifyInvitation}>{busy?'Verifying…':'Verify invitation and continue'}</button><Message message={{type:'error',text:error}}/></div></main>;
}
function InvitationAcceptanceScreen({supabase,session}) {
  const [fullName,setFullName]=useState(session.user.user_metadata?.full_name||'');
  const department = 'Technology Solutions';
  const [password,setPassword]=useState('');
  const [confirmation,setConfirmation]=useState('');
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState({type:'',text:''});
  const [visible,setVisible]=useState(false);
  const [completed,setCompleted]=useState(false);
  async function accept(event){
    event.preventDefault();
    const passwordError=validateNewPassword(password,confirmation);
    if(passwordError){setMessage({type:'error',text:passwordError});return;}
    if(!fullName.trim()||fullName.trim().length>120){setMessage({type:'error',text:'Enter your name (maximum 120 characters).'});return;}
    setBusy(true);setMessage({type:'',text:''});
    const {error:authError}=await supabase.auth.updateUser({password});
    if(authError){
      setBusy(false);
      setMessage({type:'error',text:'Your invitation session is no longer valid or the password could not be updated. If this invitation was already accepted, return to sign in. Otherwise ask your administrator for a fresh invitation.'});
      return;
    }
    const {data,error}=await supabase.functions.invoke('employee-admin',{body:{action:'accept',full_name:fullName.trim(),department}});
    setBusy(false);
    if(error||data?.error){
      setMessage({type:'error',text:data?.error||'Invitation could not be accepted. If your account is already active, return to sign in; otherwise contact your administrator.'});
      return;
    }
    setPassword('');setConfirmation('');setCompleted(true);
  }
  async function continueToSignIn(){
    setBusy(true);
    await supabase.auth.signOut({scope:'local'});
    window.location.replace('/');
  }
  if(completed) return <main className="center-page"><div className="login-card"><div className="brand-mark"><CheckCircle2/></div><p className="eyebrow">INVITATION ACCEPTED</p><h1>Your account is ready</h1><p className="muted">Your employee profile has been created and your password has been set. Sign in with your company email and the password you just created.</p><button className="primary full" disabled={busy} onClick={continueToSignIn}>{busy?'Signing out…':'Continue to sign in'}</button></div></main>;
  return <main className="login-wrap"><div className="login-card"><div className="brand-mark"><Building2/></div><p className="eyebrow">EMPLOYEE ONBOARDING</p><h1>Welcome to Office Attendance</h1><p className="muted">Verify your company email, complete your profile, and set your own password. Device enrollment follows after sign-in.</p><form className="form" onSubmit={accept}><label>Company email<input type="email" value={session.user.email||''} readOnly/></label><label>Full name<input value={fullName} maxLength={120} onChange={event=>setFullName(event.target.value)} required/></label><label>Department<input value={department} maxLength={120} onChange={event=>setDepartment(event.target.value)}/></label><label>New password<span className="password-control"><input type={visible?'text':'password'} autoComplete="new-password" minLength={8} value={password} onChange={event=>setPassword(event.target.value)} required/><button type="button" className="password-toggle" aria-label={visible?'Hide password':'Show password'} onClick={()=>setVisible(v=>!v)}>{visible?<EyeOff size={17}/>:<Eye size={17}/>}</button></span></label><label>Confirm password<input type="password" autoComplete="new-password" minLength={8} value={confirmation} onChange={event=>setConfirmation(event.target.value)} required/></label><p className="tiny muted">At least 8 characters, including uppercase, lowercase, and a number.</p><button className="primary full" disabled={busy}>{busy?'Setting up account…':'Accept invitation'}</button></form><Message message={message}/></div></main>;
}
function mergeAttendanceRows(current, incoming, limit) {
  const byId = new Map(current.map((row) => [row.id, row]));
  for (const row of incoming) {
    const previous = byId.get(row.id);
    const merged = previous ? { ...previous, ...row } : row;
    if (previous?.punch_out_at && (!row.punch_out_at || new Date(row.punch_out_at) < new Date(previous.punch_out_at))) {
      merged.punch_out_at = previous.punch_out_at;
    }
    byId.set(row.id, merged);
  }
  return [...byId.values()].sort((a, b) => new Date(b.punch_in_at) - new Date(a.punch_in_at)).slice(0, limit);
}
function DeviceSecurityPanel({ supabase, admin, userId }) {
  const [devices, setDevices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const refreshInFlight = useRef(false);
  const refresh = async ({ silent = false } = {}) => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    if (!silent) setLoading(true);
    try {
      const { data, error } = await supabase.rpc('device_security_status');
      if (error) setNotice(error.message || 'Device security status is unavailable.');
      else { setDevices(data || []); setNotice(''); }
    } catch {
      setNotice('Device security status is temporarily unavailable.');
    } finally {
      refreshInFlight.current = false;
      if (!silent) setLoading(false);
    }
  };
  useEffect(() => {
    let active = true;
    void refresh();
    const timer = window.setInterval(() => {
      if (active && document.visibilityState === 'visible') void refresh({ silent: true });
    }, 10000);
    return () => { active = false; window.clearInterval(timer); };
  }, [userId, admin]);
  const act = async (device, action) => {
    let reason = '';
    if (action !== 'approve') { reason = window.prompt(action === 'reject' ? 'Reason for rejecting this request:' : 'Reason for revoking this device:') || ''; if (!reason.trim()) return; }
    setBusy(true); setNotice('');
    const { error } = await supabase.rpc('manage_employee_device', { p_device_id: device.id, p_action: action, p_reason: reason });
    if (error) setNotice(error.message || 'The device action could not be completed.');
    else {
      const eventType=action==='approve'?'device_approved':action==='reject'?'device_rejected':'device_revoked';
      const {data:notification,error:notificationError}=await supabase.functions.invoke('employee-admin',{body:{action:'notify-admins',event_type:eventType,employee_id:device.employee_id}});
      setNotice(notificationError||notification?.notified===false?`Device ${action}d; notification email was not delivered.`:`Device ${action}d.`);
    }
    setBusy(false); await refresh();
  };
  const ownDeviceView = getEmployeeDeviceView(devices.filter(device => device.employee_id === userId));
  const rolloutMode = getDeviceSecurityMode();
  if (admin) return <section className="panel device-panel"><div className="panel-heading"><div><h2>Device management</h2><p className="muted">{rolloutMode === 'enrollment' ? 'During enrollment, employees without an approved device can continue using GPS/geofence attendance until enforcement begins.' : 'Only approved, device-bound credentials can authorize attendance.'}</p><span className="tiny muted">Your admin device: {ownDeviceView.status}</span></div><div className="device-actions"><button className="primary" disabled={busy || loading || !!ownDeviceView.pending} onClick={async () => { setBusy(true); setNotice('Follow your phone verification prompt…'); try { await registerDevice(supabase, 'Administrator smartphone'); const {data:notification,error:notificationError}=await supabase.functions.invoke('employee-admin',{body:{action:'notify-admins',event_type:'device_enrollment_pending'}}); setNotice(notificationError||notification?.notified===false?'Admin device registration submitted; notification email was not delivered.':'Admin device registration submitted. Attendance remains locked until approval.'); await refresh(); } catch(e) { setNotice(e.message || 'Admin device registration failed.'); } finally { setBusy(false); } }}>{busy?'Waiting for phone…':ownDeviceView.pending?'Registration pending approval':ownDeviceView.active?'Request device replacement':'Register admin device'}</button><button className="secondary" onClick={() => void refresh()} disabled={loading}>Refresh</button></div></div>
    {notice && <p className="tiny muted">{notice}</p>}{loading ? <p className="muted">Loading device requests…</p> : !devices.length ? <div className="empty"><ShieldCheck/><strong>No registered devices</strong><span>Employee enrollment requests will appear here.</span></div> : <div className="device-list">{devices.map(d => <article className="device-row" key={d.id}><div><strong>{d.employee_name} · {d.device_label}</strong><span>{d.status.replaceAll('_',' ')} · Requested {new Date(d.created_at).toLocaleString()}</span>{d.approved_at && <span>Approved {new Date(d.approved_at).toLocaleString()} by {d.approver_name || 'administrator'}</span>}{d.rejected_at && <span>Rejected {new Date(d.rejected_at).toLocaleString()} by {d.rejector_name || 'administrator'}</span>}{d.revoked_at && <span>Revoked {new Date(d.revoked_at).toLocaleString()} by {d.revoker_name || 'administrator'}</span>}{d.rejection_reason && <span>Rejection: {d.rejection_reason}</span>}{d.revocation_reason && <span>Revocation: {d.revocation_reason}</span>}</div><div className="device-actions">{d.status === 'PENDING_APPROVAL' && <><button className="primary" disabled={busy} onClick={() => void act(d,'approve')}>Approve</button><button className="secondary" disabled={busy} onClick={() => void act(d,'reject')}>Reject</button></>}{d.status === 'ACTIVE' && <button className="secondary" disabled={busy} onClick={() => void act(d,'revoke')}>Emergency revoke</button>}</div></article>)}</div>}
  </section>;
  const deviceView = getEmployeeDeviceView(devices);
  const { active, pending, latest: own, status } = deviceView;
  const enrollmentMode = rolloutMode === 'enrollment';
  const hasRejectedOrRevoked = devices.some(device => device.status === 'REJECTED' || device.status === 'REVOKED');
  const enrollmentFallbackAllowed = enrollmentMode && !active && !hasRejectedOrRevoked && (!own || pending);
  const enrollmentBlocked = enrollmentMode && !active && (hasRejectedOrRevoked || (own && !pending));
  const deviceDescription = enrollmentFallbackAllowed
    ? 'Enrollment is in progress. You can continue punching with GPS/geofence verification while your first device is registered and awaiting approval. Once approved, punches require that device.'
    : enrollmentBlocked
      ? 'Your device is rejected or revoked. Attendance is blocked until an administrator resolves your device access.'
      : 'A verified smartphone is required for every punch. Local biometrics or screen-lock verification is handled by your phone; biometric data is never sent to the app.';
  return <section className="panel device-panel"><div className="panel-heading"><div><h2>Device security</h2><p className="muted">{deviceDescription}</p></div><ShieldCheck size={21}/></div>
    <div className="device-status"><strong>{status}</strong>{deviceView.detail && <span>{deviceView.detail}</span>}</div>
    {notice && <p className="tiny muted">{notice}</p>}
    {typeof window !== 'undefined' && (!window.isSecureContext || !window.PublicKeyCredential) && <div className="notice warning">This browser or connection does not support secure device verification. Use a supported smartphone browser over HTTPS.</div>}
    <button className="primary" disabled={busy || loading || !!pending} onClick={async () => { setBusy(true); setNotice('Follow your phone verification prompt…'); try { await registerDevice(supabase, 'Personal smartphone'); const {data:notification,error:notificationError}=await supabase.functions.invoke('employee-admin',{body:{action:'notify-admins',event_type:'device_enrollment_pending'}}); setNotice(notificationError||notification?.notified===false?'Registration submitted; administrator email notification was not delivered. Attendance is locked until admin approval.':'Registration submitted. Attendance is locked until admin approval.'); await refresh(); } catch (e) { setNotice(e.message || 'Device registration failed.'); } finally { setBusy(false); } }}>{busy ? 'Waiting for phone…' : pending ? (active ? 'Replacement pending approval' : 'Registration pending approval') : active ? 'Request device replacement' : 'Register this smartphone'}</button>
  </section>;
}
function Message({ message }) { return message?.text ? <div role={message.type === 'error' ? 'alert' : 'status'} aria-live={message.type === 'error' ? 'assertive' : 'polite'} className={`message ${message.type}`}><span>{message.type === 'success' ? <CheckCircle2 size={17}/> : message.type === 'error' ? <XCircle size={17}/> : <Activity size={17}/>}</span>{message.text}</div> : null; }
function Stat({ icon, label, value, good }) { return <div className="stat-card"><div className="stat-icon">{icon}</div><span>{label}</span><strong className={good ? 'green' : ''}>{value}</strong></div>; }
function ActivityChart({sessions,title,range}) {
  const fmt = new Intl.DateTimeFormat('en-CA',{timeZone:REPORTING_TIME_ZONE,year:'numeric',month:'2-digit',day:'2-digit'});
  const first=range?.startInclusive.slice(0,10);const endExclusive=range?.endExclusive.slice(0,10);
  const days=first&&endExclusive?Array.from({length:Math.max(1,Math.ceil((Date.parse(`${endExclusive}T00:00:00Z`)-Date.parse(`${first}T00:00:00Z`))/86400000))},(_,i)=>{const date=new Date(`${first}T00:00:00Z`);date.setUTCDate(date.getUTCDate()+i);return date.toISOString().slice(0,10);}):[];
  const bucketSize=Math.max(1,Math.ceil(days.length/7));
  const buckets=Array.from({length:Math.ceil(days.length/bucketSize)},(_,index)=>{const start=days[index*bucketSize];const end=days[Math.min(days.length-1,(index+1)*bucketSize-1)];const count=sessions.filter(row=>{const date=fmt.format(new Date(row.punch_in_at));return date>=start&&date<=end;}).length;return{label:start===end?start.slice(5):`${start.slice(5)}–${end.slice(5)}`,count};});
  const counts=buckets.map(bucket=>bucket.count);
  const max = Math.max(1,...counts);
  return <section className="panel activity-chart"><div className="panel-heading"><div><h2>{title}</h2><p className="muted">Counts from recorded punch-in sessions. No attendance targets are inferred.</p></div></div><div className="chart-bars" role="img" aria-label={`${title}: ${buckets.map(bucket=>`${bucket.label}, ${bucket.count} sessions`).join('; ')}`}>{buckets.map((bucket,i)=><div className="chart-column" key={bucket.label}><span>{bucket.count}</span><div className="chart-track"><i style={{height:`${Math.max(bucket.count ? 8 : 0,bucket.count/max*100)}%`}}/></div><small>{bucket.label}</small></div>)}</div></section>;
}
function DashboardAttendancePanel({admin,employees,rows,loading,error,period,setPeriod,startDate,setStartDate,endDate,setEndDate,employeeFilter,setEmployeeFilter,departmentFilter,setDepartmentFilter}) {
  const [page,setPage]=useState(0);const pageSize=20;
  useEffect(()=>setPage(0),[period,startDate,endDate,employeeFilter,departmentFilter]);
  const departmentOptions=[...new Set(employees.map(person=>person.department).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
  const visible=rows.slice(page*pageSize,(page+1)*pageSize);const pageCount=Math.max(1,Math.ceil(rows.length/pageSize));
  function exportCsv(){const csv=buildAttendanceCsv(rows,employees,{includeEmployee:admin});const link=document.createElement('a');link.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));link.download=`attendance-${period}-${startDate}-${endDate}.csv`;link.click();URL.revokeObjectURL(link.href);}
  return <section className="panel"><div className="panel-heading"><div><h2>{admin?'Team attendance activity':'Attendance history'}</h2><p className="muted">{error?'Attendance could not be loaded.':loading?'Loading authorized attendance records…':`${rows.length} recorded sessions · dates attributed to punch-in (IST)`}</p></div><button className="primary" onClick={exportCsv} disabled={loading||!!error||!rows.length}><ArrowDownToLine size={15}/>Export CSV</button></div>
    <div className="dashboard-filters"><label>Period<select value={period} onChange={event=>setPeriod(event.target.value)}><option value="day">Day</option><option value="week">Week to date</option><option value="month">Month</option><option value="custom">Custom range</option></select></label>{period==='custom'&&<><label>Start date<input type="date" value={startDate} max={endDate} onChange={event=>setStartDate(event.target.value)}/></label><label>End date<input type="date" value={endDate} min={startDate} onChange={event=>setEndDate(event.target.value)}/></label></>}{admin&&<><label>Employee<select value={employeeFilter} onChange={event=>setEmployeeFilter(event.target.value)}><option value="all">All employees</option>{employees.map(person=><option value={person.id} key={person.id}>{person.full_name}{person.is_active?'':' (inactive)'}</option>)}</select></label><label>Department<select value={departmentFilter} onChange={event=>setDepartmentFilter(event.target.value)}><option value="all">All departments</option>{departmentOptions.map(value=><option key={value}>{value}</option>)}</select></label></>}</div>
    {error&&<Message message={{type:'error',text:error}}/>}
    {admin&&!loading&&!error&&<EmployeeComparisonChart rows={rows} employees={employees}/>}
    {loading&&rows.length===0?<div className="empty" aria-busy="true"><div className="spinner"/><strong>Loading attendance</strong></div>:!error&&<AttendanceTable rows={visible} employees={employees} admin={admin} emptyMessage="No attendance in this range."/>}
    {rows.length>pageSize&&<div className="pagination"><button className="secondary" disabled={page===0} onClick={()=>setPage(p=>p-1)}>Previous</button><span>Page {page+1} of {pageCount}</span><button className="secondary" disabled={page+1>=pageCount} onClick={()=>setPage(p=>p+1)}>Next</button></div>}
  </section>;
}
function EmployeeComparisonChart({rows,employees}) {
  const items=employees.filter(person=>person.role==='employee').map(person=>({person,count:rows.filter(row=>row.employee_id===person.id).length})).sort((a,b)=>b.count-a.count).slice(0,10);
  const max=Math.max(1,...items.map(item=>item.count));
  return <div className="employee-comparison" aria-label="Recorded sessions by employee"><h3>Employee comparison</h3>{items.length?items.map(({person,count})=><div className="comparison-row" key={person.id}><span title={person.full_name}>{person.full_name}</span><div><i style={{width:`${count/max*100}%`}}/></div><b>{count}</b></div>):<p className="muted">No employee session rows in this period.</p>}</div>;
}
function EmployeeManagementPanel({employees,invitations,devices,designatedAdminId,busy,onInvite,onResend,onEdit,onRoleChange,onSetActive,onDelete,onViewAttendance}) {
  const [search,setSearch]=useState('');
  const [department,setDepartment]=useState('all');
  const [role,setRole]=useState('all');
  const [active,setActive]=useState('all');
  const [sort,setSort]=useState('full_name');
  const [ascending,setAscending]=useState(true);
  const [page,setPage]=useState(0);
  const [inviteOpen,setInviteOpen]=useState(false);
  const [inviteDraft,setInviteDraft]=useState({full_name:'',email:'',department:''});
  const [dialog,setDialog]=useState(null);
  const [reason,setReason]=useState('');
  const [replacement,setReplacement]=useState('');
  const [details,setDetails]=useState(null);
  const departments=[...new Set(employees.map(person=>person.department).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
  const filtered=employees.filter(person=>{
    const query=search.trim().toLowerCase();
    return (!query||[person.full_name,person.email,person.department].some(value=>String(value||'').toLowerCase().includes(query)))
      &&(department==='all'||person.department===department)&&(role==='all'||person.role===role)
      &&(active==='all'||(active==='active'?person.is_active:!person.is_active));
  }).sort((a,b)=>String(a[sort]||'').localeCompare(String(b[sort]||''),undefined,{numeric:true,sensitivity:'base'})*(ascending?1:-1));
  const pageSize=10;
  const pageCount=Math.max(1,Math.ceil(filtered.length/pageSize));
  const visible=filtered.slice(page*pageSize,(page+1)*pageSize);
  function chooseSort(key){if(sort===key)setAscending(value=>!value);else{setSort(key);setAscending(true);}setPage(0);}
  function openDialog(kind,person){setDialog({kind,person});setReason('');setReplacement('');}
  function closeDialog(){setDialog(null);setReason('');setReplacement('');}
  function submitDialog(event){
    event.preventDefault();
    if(!reason.trim())return;
    const {kind,person}=dialog;
    const actionLabel = kind === 'role' ? 'Change role for' : kind === 'active' ? 'Change account status for' : 'Permanently delete the account for';
    if(!window.confirm(`${actionLabel} ${person.full_name}? This action is audited.`))return;
    if(kind==='role') onRoleChange(person,person.role==='admin'?'employee':'admin',reason.trim(),replacement);
    else if(kind==='active') onSetActive(person,!person.is_active,reason.trim(),replacement);
    else if(kind==='delete') onDelete(person,reason.trim());
    closeDialog();
  }
  function edit(person){
    const name=window.prompt('Employee full name:',person.full_name||'');if(name===null)return;
    const dept=window.prompt('Department:',person.department||'');if(dept===null)return;
    onEdit(person,{full_name:name,department:dept});
  }
  function invitationFor(person){return invitations.find(item=>item.auth_user_id===person.id)||null;}
  function latestDeviceFor(person){return devices.filter(device=>device.employee_id===person.id).sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at))[0]||null;}
  const activeAdmins=employees.filter(person=>person.role==='admin'&&person.is_active);
  const replacementCandidates=employees.filter(person=>person.is_active&&person.id!==dialog?.person?.id);
  const needsReplacement=Boolean(dialog?.person?.id===designatedAdminId&&((dialog.kind==='active'&&dialog.person.is_active)||(dialog.kind==='role'&&dialog.person.role==='admin')));
  return <>
    <section className="stats-grid"><Stat icon={<Users/>} label="Active employees" value={employees.filter(p=>p.is_active&&p.role==='employee').length}/><Stat icon={<ShieldCheck/>} label="Active administrators" value={activeAdmins.length}/><Stat icon={<Clock3/>} label="Pending invitations" value={invitations.filter(i=>i.invitation_status==='pending').length}/></section>
    <section className="panel"><div className="panel-heading"><div><h2>Invite employee</h2><p className="muted">Employees set their own password after verifying the invitation email.</p></div><button className="secondary" onClick={()=>setInviteOpen(value=>!value)}>{inviteOpen?'Close':'New invitation'}</button></div>
      {inviteOpen&&<form className="form-grid employee-invite-form" onSubmit={event=>{event.preventDefault();onInvite(inviteDraft);setInviteDraft({full_name:'',email:'',department:''});}}><label>Full name<input required maxLength={120} value={inviteDraft.full_name} onChange={event=>setInviteDraft(v=>({...v,full_name:event.target.value}))}/></label><label>Official company email<input required type="email" value={inviteDraft.email} onChange={event=>setInviteDraft(v=>({...v,email:event.target.value}))}/></label><label>Department<input value="Technology Solutions" readOnly/></label><div className="form-submit"><button className="primary" disabled={busy}>{busy?'Sending…':'Send invitation'}</button></div></form>}
      <p className="tiny muted">The current profiles schema has no employee ID or designation columns. Additional approved fields can be added after the business profile specification is confirmed.</p>
    </section>
    <section className="panel"><div className="panel-heading"><div><h2>Employee directory</h2><p className="muted">{filtered.length} of {employees.length} accounts</p></div></div>
      <div className="directory-filters"><label>Search<input value={search} onChange={event=>{setSearch(event.target.value);setPage(0);}} placeholder="Name, email, department"/></label><label>Department<select value={department} onChange={event=>{setDepartment(event.target.value);setPage(0);}}><option value="all">All departments</option>{departments.map(value=><option key={value}>{value}</option>)}</select></label><label>Role<select value={role} onChange={event=>{setRole(event.target.value);setPage(0);}}><option value="all">All roles</option><option value="employee">Employee</option><option value="admin">Administrator</option></select></label><label>Account<select value={active} onChange={event=>{setActive(event.target.value);setPage(0);}}><option value="all">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option></select></label></div>
      {visible.length===0?<div className="empty"><Users size={24}/><strong>No matching employees</strong><span>Change the filters or send a new invitation.</span></div>:<div className="table-wrap employee-directory-table"><table><thead><tr><th><button className="table-sort" onClick={()=>chooseSort('full_name')}>Employee</button></th><th><button className="table-sort" onClick={()=>chooseSort('email')}>Official email</button></th><th>Department</th><th><button className="table-sort" onClick={()=>chooseSort('role')}>Role</button></th><th>Account</th><th>Device</th><th>Invitation</th><th>Actions</th></tr></thead><tbody>{visible.map(person=>{
        const invitation=invitationFor(person);const device=latestDeviceFor(person);
        return <tr key={person.id}><td>{person.full_name}</td><td>{person.email}</td><td>{person.department||'—'}</td><td>{person.role==='admin'?'Administrator':'Employee'}</td><td><span className={person.is_active?'status active-status':'status'}>{person.is_active?'Active':'Inactive'}</span></td><td>{device?.status?.replaceAll('_',' ')||'Not enrolled'}</td><td>{invitation?.invitation_status||'Existing account'}</td><td><div className="directory-actions"><button className="secondary" onClick={()=>setDetails(person)}>Details</button><button className="secondary" onClick={()=>edit(person)}>Edit</button><button className="secondary" onClick={()=>onViewAttendance(person)}>Attendance</button>{invitation&&['pending','expired','failed'].includes(invitation.invitation_status)&&<button className="secondary" disabled={busy} onClick={()=>onResend(invitation)}>Resend</button>}<button className="secondary" disabled={busy||person.id===designatedAdminId&&activeAdmins.length<=1} onClick={()=>openDialog('role',person)}>{person.role==='admin'?'Change role':'Promote'}</button><button className={person.is_active?'secondary':'primary'} disabled={busy||person.id===designatedAdminId&&activeAdmins.length<=1} onClick={()=>openDialog('active',person)}>{person.is_active?'Deactivate':'Reactivate'}</button><button className="danger-button" disabled={busy||person.role==='admin'} onClick={()=>openDialog('delete',person)}>Delete</button></div></td></tr>;
      })}</tbody></table></div>}
      <div className="pagination"><button className="secondary" disabled={page===0} onClick={()=>setPage(p=>p-1)}>Previous</button><span>Page {page+1} of {pageCount}</span><button className="secondary" disabled={page+1>=pageCount} onClick={()=>setPage(p=>p+1)}>Next</button></div>
    </section>
    {details&&<section className="panel"><div className="panel-heading"><div><h2>{details.full_name}</h2><p className="muted">{details.email} · {details.department||'No department'}</p></div><button className="secondary" onClick={()=>setDetails(null)}>Close</button></div><div className="employee-detail-grid"><div><strong>Role</strong><span>{details.role}</span></div><div><strong>Account status</strong><span>{details.is_active?'Active':'Inactive'}</span></div><div><strong>Invitation status</strong><span>{invitationFor(details)?.invitation_status||'Existing account'}</span></div><div><strong>Attendance sessions loaded</strong><span>{employees.length? 'See attendance report' : '—'}</span></div></div><h3>Registered devices</h3>{devices.filter(device=>device.employee_id===details.id).length===0?<p className="muted">No registered devices.</p>:<div className="device-list">{devices.filter(device=>device.employee_id===details.id).map(device=><article className="device-row" key={device.id}><div><strong>{device.device_label}</strong><span>{device.status.replaceAll('_',' ')} · {new Date(device.created_at).toLocaleString()}</span>{device.rejection_reason&&<span>Rejection: {device.rejection_reason}</span>}{device.revocation_reason&&<span>Revocation: {device.revocation_reason}</span>}</div></article>)}</div>}</section>}
    {dialog&&<div className="modal-backdrop"><form className="admin-dialog" role="dialog" aria-modal="true" aria-labelledby="admin-dialog-title" onSubmit={submitDialog}><h2 id="admin-dialog-title">{dialog.kind==='role'?(dialog.person.role==='admin'?'Revoke administrator role':'Promote to administrator'):dialog.kind==='delete'?'Delete employee account':(dialog.person.is_active?'Deactivate employee':'Reactivate employee')}</h2><p className="muted">{dialog.person.full_name} · {dialog.person.email}</p>{needsReplacement&&<label>Replacement designated administrator<select required value={replacement} onChange={event=>setReplacement(event.target.value)}><option value="">Choose an active account</option>{replacementCandidates.map(candidate=><option key={candidate.id} value={candidate.id}>{candidate.full_name} · {candidate.role}</option>)}</select><span className="tiny muted">An employee replacement is promoted in the same transaction before the designated recipient changes.</span></label>}<label>Reason<textarea required maxLength={500} value={reason} onChange={event=>setReason(event.target.value)}/></label><div className="dialog-actions"><button type="button" className="secondary" onClick={closeDialog}>Cancel</button><button className="primary" disabled={busy||!reason.trim()||needsReplacement&&!replacement}>{busy?'Saving…':'Confirm action'}</button></div></form></div>}
  </>;
}
function MonthlyReportPanel({ month, onMonthChange, rows, totalRows, employees, admin, employeeFilter, onEmployeeFilterChange, loading, error, onRefresh, onExport }) {
  const summary = loading
    ? 'Refreshing attendance records…'
    : error
      ? 'The selected month could not be loaded.'
      : admin && employeeFilter !== 'all'
        ? `${rows.length} of ${totalRows} sessions shown · filtered by employee`
        : `${totalRows} session${totalRows === 1 ? '' : 's'} · filtered by punch-in date`;
  const noRowsMessage = admin && employeeFilter !== 'all'
    ? 'No sessions match this employee for the selected month.'
    : 'No attendance records for the selected month.';

  return <section className="panel">
    <div className="panel-heading report-panel-heading">
      <div><h2>{admin ? 'Monthly team report' : 'Monthly attendance history'}</h2><p className="muted">{summary}</p></div>
      <ReportMonthNavigation month={month} onMonthChange={onMonthChange}/>
    </div>
    <div className="report-toolbar">
      {admin && <label className="employee-filter">Employee<select value={employeeFilter} onChange={(event) => onEmployeeFilterChange(event.target.value)}><option value="all">All employees</option>{employees.map((employee) => <option key={employee.id} value={employee.id}>{employee.full_name}{employee.is_active ? '' : ' (inactive)'}</option>)}</select></label>}
      <div className="report-actions"><button className="secondary" onClick={onRefresh} disabled={loading}><RefreshCw size={15}/>{loading ? 'Loading…' : 'Refresh'}</button><button className="primary" onClick={onExport} disabled={loading || !!error}><ArrowDownToLine size={16}/>Export CSV</button></div>
    </div>
    {error && <Message message={{ type: 'error', text: error }}/>}
    {loading && rows.length === 0 && !error
      ? <div className="empty" aria-live="polite"><div className="spinner"/><strong>Loading attendance</strong><span>Fetching all sessions for this month.</span></div>
      : !error && <AttendanceTable rows={rows} employees={employees} admin={admin} emptyMessage={noRowsMessage}/>}
  </section>;
}

function ReportMonthNavigation({ month, onMonthChange }) {
  const monthDate = new Date(`${month}-15T12:00:00+05:30`);
  const label = new Intl.DateTimeFormat('en-IN', { timeZone: REPORTING_TIME_ZONE, month: 'long', year: 'numeric' }).format(monthDate);
  const currentMonth = getMonthInTimeZone();
  return <div className="report-month-navigation" aria-label="Report month">
    <button className="secondary icon-button" aria-label="Previous month" onClick={() => onMonthChange(shiftReportMonth(month, -1))}><ChevronLeft size={16}/></button>
    <strong>{label}</strong>
    <button className="secondary icon-button" aria-label="Next month" onClick={() => onMonthChange(shiftReportMonth(month, 1))}><ChevronRight size={16}/></button>
    <button className="secondary current-month-button" onClick={() => onMonthChange(currentMonth)} disabled={month === currentMonth}>This month</button>
  </div>;
}

function AttendanceTable({ rows, employees, admin, emptyMessage = 'No attendance records yet.' }) {
  if (!rows.length) return <div className="empty"><CalendarDays size={24}/><strong>{emptyMessage}</strong><span>Recorded attendance will appear here.</span></div>;
  const dateFormat = new Intl.DateTimeFormat('en-IN', { timeZone: REPORTING_TIME_ZONE, day: '2-digit', month: 'short', year: 'numeric' });
  const timeFormat = new Intl.DateTimeFormat('en-IN', { timeZone: REPORTING_TIME_ZONE, hour: '2-digit', minute: '2-digit', hour12: true });
  return <div className="table-wrap"><table><thead><tr>{admin && <th>Employee</th>}<th>Date (IST)</th><th>Punch in (IST)</th><th>Punch out (IST)</th><th>Status</th></tr></thead><tbody>{rows.map(row => { const person = employees.find(e => e.id === row.employee_id); const status = getAttendanceRecordStatus(row); return <tr key={row.id}>{admin && <td>{person?.full_name || row.employee_id.slice(0,8)}</td>}<td>{dateFormat.format(new Date(row.punch_in_at))}</td><td>{timeFormat.format(new Date(row.punch_in_at))}</td><td>{row.punch_out_at ? timeFormat.format(new Date(row.punch_out_at)) : '—'}</td><td><span className={row.punch_out_at ? 'status' : 'status active-status'}>{status}</span></td></tr>; })}</tbody></table></div>;
}

if ('serviceWorker' in navigator && import.meta.env.PROD) window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(console.error));
const showDemo = demoPreviewEnabled && new URLSearchParams(window.location.search).get('demo') === '1';
createRoot(document.getElementById('root')).render(<React.StrictMode>{showDemo ? <DemoWorkspace/> : <App/>}</React.StrictMode>);
