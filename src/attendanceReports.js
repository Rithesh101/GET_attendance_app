export const REPORTING_TIME_ZONE = 'Asia/Kolkata';
const INDIA_OFFSET = '+05:30';
const DEFAULT_PAGE_SIZE = 500;

export function getAttendanceDateRange(period,{startDate='',endDate='',now=new Date()}={}) {
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:REPORTING_TIME_ZONE,year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  const normalize=(value)=>{
    if(!/^\d{4}-\d{2}-\d{2}$/.test(value||''))throw new TypeError('Choose valid attendance dates');
    const date=new Date(`${value}T00:00:00Z`);
    if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==value)throw new TypeError('Choose valid attendance dates');
    return value;
  };
  const addDays=(value,days)=>{const date=new Date(`${value}T00:00:00Z`);date.setUTCDate(date.getUTCDate()+days);return date.toISOString().slice(0,10);};
  let first,lastExclusive;
  if(period==='day'){first=today;lastExclusive=addDays(today,1);}
  else if(period==='week'){
    const date=new Date(`${today}T00:00:00Z`);const mondayOffset=(date.getUTCDay()+6)%7;
    first=addDays(today,-mondayOffset);lastExclusive=addDays(today,1);
  } else if(period==='month'){
    first=`${today.slice(0,7)}-01`;
    const [year,month]=today.slice(0,7).split('-').map(Number);
    lastExclusive=month===12?`${year+1}-01-01`:`${year}-${String(month+1).padStart(2,'0')}-01`;
  } else if(period==='custom'){
    first=normalize(startDate);const last=normalize(endDate);
    if(first>last)throw new TypeError('Start date must not follow end date');
    lastExclusive=addDays(last,1);
  } else throw new TypeError('Choose day, week, month, or custom attendance dates');
  return {startInclusive:`${first}T00:00:00${INDIA_OFFSET}`,endExclusive:`${lastExclusive}T00:00:00${INDIA_OFFSET}`};
}

export function getMonthInTimeZone(date = new Date(), timeZone = REPORTING_TIME_ZONE) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}`;
}

export function getMonthRange(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month || '')) {
    throw new TypeError('Month must be in YYYY-MM format');
  }
  const [year, monthNumber] = month.split('-').map(Number);
  const nextMonth = monthNumber === 12
    ? `${year + 1}-01`
    : `${year}-${String(monthNumber + 1).padStart(2, '0')}`;
  return {
    startInclusive: `${month}-01T00:00:00${INDIA_OFFSET}`,
    endExclusive: `${nextMonth}-01T00:00:00${INDIA_OFFSET}`,
  };
}

export function shiftReportMonth(month, delta) {
  if (!Number.isInteger(delta)) throw new TypeError('Month offset must be an integer');
  getMonthRange(month);
  const [year, monthNumber] = month.split('-').map(Number);
  const index = year * 12 + (monthNumber - 1) + delta;
  const nextYear = Math.floor(index / 12);
  const nextMonth = ((index % 12) + 12) % 12 + 1;
  if (nextYear < 1 || nextYear > 9999) throw new RangeError('Month is outside the supported year range');
  return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}`;
}

export function getAttendanceRecordStatus(row) {
  return row?.punch_out_at ? 'Completed' : 'Currently open';
}

export function formatReportTimestamp(value) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: REPORTING_TIME_ZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(value));
  const fields = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]));
  return `${fields.year}-${fields.month}-${fields.day}T${fields.hour}:${fields.minute}:${fields.second}+05:30`;
}

function escapeCsvCell(value) {
  const text = String(value ?? '');
  const safeText = /^[\u0000-\u0020\u007f]*[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safeText.replaceAll('"', '""')}"`;
}

export function buildAttendanceCsv(rows, employees = [], { includeEmployee = false } = {}) {
  const headers = includeEmployee
    ? ['Employee', 'Date (IST)', 'Punch In (IST)', 'Punch Out (IST)', 'Status']
    : ['Date (IST)', 'Punch In (IST)', 'Punch Out (IST)', 'Status'];
  const dateFormat = new Intl.DateTimeFormat('en-IN', {
    timeZone: REPORTING_TIME_ZONE, day: '2-digit', month: 'short', year: 'numeric',
  });
  const records = rows.map((row) => {
    const date = dateFormat.format(new Date(row.punch_in_at));
    const values = [
      formatReportTimestamp(row.punch_in_at),
      row.punch_out_at ? formatReportTimestamp(row.punch_out_at) : '',
      getAttendanceRecordStatus(row),
    ];
    if (includeEmployee) {
      const employee = employees.find((person) => person.id === row.employee_id);
      values.unshift(employee?.full_name || row.employee_id);
    }
    values.splice(includeEmployee ? 1 : 0, 0, date);
    return values;
  });
  return [headers, ...records]
    .map((row) => row.map(escapeCsvCell).join(','))
    .join('\n');
}

/**
 * Fetch every session whose punch-in falls in [startInclusive, endExclusive).
 * Employee queries are explicitly scoped and still rely on the table's RLS
 * policy for authorization. Admin queries are likewise RLS protected.
 */
export async function fetchAttendanceRange(client, {
  startInclusive,
  endExclusive,
  role,
  employeeId,
  pageSize = DEFAULT_PAGE_SIZE,
}) {
  if (!Number.isFinite(Date.parse(startInclusive)) || !Number.isFinite(Date.parse(endExclusive))
    || Date.parse(startInclusive) >= Date.parse(endExclusive)) {
    throw new TypeError('A valid, non-empty attendance date range is required');
  }
  if (role !== 'admin' && role !== 'employee') {
    throw new TypeError('A valid attendance access role is required');
  }
  if (role === 'employee' && !employeeId) {
    throw new TypeError('Employee reports require an employee ID');
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) {
    throw new TypeError('Page size must be an integer from 1 to 1000');
  }

  const rows = [];
  let cursor = null;
  while (true) {
    let query = client.from('attendance_sessions').select('id,employee_id,punch_in_at,punch_out_at')
      .gte('punch_in_at', startInclusive)
      .lt('punch_in_at', endExclusive);
    if (role === 'employee') query = query.eq('employee_id', employeeId);
    if (cursor) {
      query = query.or(`punch_in_at.lt.${cursor.punch_in_at},and(punch_in_at.eq.${cursor.punch_in_at},id.lt.${cursor.id})`);
    }
    const { data, error } = await query
      .order('punch_in_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(pageSize);
    if (error) throw error;
    const page = data || [];
    rows.push(...page);
    if (page.length < pageSize) break;
    const lastRow = page[page.length - 1];
    if (!lastRow?.punch_in_at || !lastRow?.id) {
      throw new Error('Attendance page is missing its pagination cursor');
    }
    cursor = { punch_in_at: lastRow.punch_in_at, id: lastRow.id };
  }
  return rows;
}

export async function fetchAttendanceMonth(client, month, access) {
  return fetchAttendanceRange(client, { ...getMonthRange(month), ...access });
}

export function createCoalescedRefreshQueue(task, debounceMs = 200) {
  let running = null;
  let pending = false;
  let debouncedPending = false;
  let timer = null;

  function runPending() {
    if (running) return running;
    if (!pending) return Promise.resolve();

    const current = (async () => {
      while (pending || debouncedPending) {
        pending = false;
        debouncedPending = false;
        await task();
      }
    })();
    running = current.finally(() => {
      running = null;
      if (pending || debouncedPending) void runPending();
    });
    return running;
  }

  function clearTimer() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  return {
    refresh() {
      clearTimer();
      debouncedPending = false;
      pending = true;
      return runPending();
    },
    invalidate() {
      clearTimer();
      debouncedPending = false;
      timer = setTimeout(() => {
        timer = null;
        debouncedPending = true;
        void runPending();
      }, debounceMs);
    },
    cancelPending() {
      clearTimer();
      pending = false;
      debouncedPending = false;
    },
    cancelDebounced() {
      clearTimer();
      debouncedPending = false;
    },
  };
}
