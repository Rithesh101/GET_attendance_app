const EXECUTOR = 'attendance_executor';
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1']);
const LOCAL_DATABASE_HOSTS = new Set([...LOOPBACK, 'db']);

function fail() {
  // Keep malformed URLs, usernames and passwords out of logs and responses.
  throw new Error('Attendance database configuration is invalid.');
}

export function createAttendanceDatabaseUrl({ databaseUrl, databaseUser, databasePassword, supabaseUrl }) {
  if (databaseUser !== EXECUTOR || !databasePassword || !databaseUrl || !supabaseUrl) fail();

  let db;
  let api;
  try {
    db = new URL(databaseUrl);
    api = new URL(supabaseUrl);
  } catch {
    fail();
  }

  if (!['postgres:', 'postgresql:'].includes(db.protocol) || db.pathname !== '/postgres' || db.hash) fail();
  if (api.username || api.password || api.search || api.hash || api.pathname !== '/') fail();

  const host = db.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const port = Number(db.port || '5432');
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail();

  // The Supabase local Edge runtime reaches Postgres through the Docker
  // network alias `db`; this alias is accepted only with a local API origin.
  const local = LOCAL_DATABASE_HOSTS.has(host);
  if (local) {
    const apiHost = api.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const localApi = LOOPBACK.has(apiHost) || apiHost === 'kong' || /^supabase_kong_[a-z0-9_-]+$/.test(apiHost);
    if (!localApi
      || !['http:', 'https:'].includes(api.protocol)
      || ![5432, 54322].includes(port)) fail();
    db.search = '';
    db.searchParams.set('sslmode', 'disable');
  } else {
    if (api.protocol !== 'https:' || !/^[a-z0-9-]+\.supabase\.co$/i.test(api.hostname)
      || host !== `db.${api.hostname.toLowerCase()}` || port !== 5432) fail();
    // Supabase's built-in SUPABASE_DB_URL may specify sslmode=prefer.
    // Do not trust that weaker preference: normalize the connection to
    // certificate- and hostname-verified TLS instead of rejecting the URL.
    db.search = '';
    db.searchParams.set('sslmode', 'verify-full');
  }

  db.searchParams.set('options', '-c statement_timeout=8000 -c lock_timeout=3000');
  db.username = EXECUTOR;
  db.password = databasePassword;
  return db.href;
}

export function assertAttendanceExecutorSession(sessionUser) {
  if (sessionUser !== EXECUTOR) throw new Error('Attendance database identity check failed.');
}

export async function connectWithTimeout(pool, timeoutMs = 4000) {
  let timer;
  let timedOut = false;
  const pending = pool.connect();
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(new Error('Attendance database connection timed out.'));
    }, timeoutMs);
  });
  try {
    return await Promise.race([pending, timeout]);
  } catch (error) {
    if (timedOut) void pending.then((connection) => connection.release(), () => undefined);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function withAttendanceExecutor(pool, operation, timeoutMs = 4000) {
  const connection = await connectWithTimeout(pool, timeoutMs);
  try {
    const identity = await connection.queryObject`select session_user::text as session_user`;
    assertAttendanceExecutorSession(identity.rows[0]?.session_user);
    return await operation(connection);
  } finally {
    connection.release();
  }
}
