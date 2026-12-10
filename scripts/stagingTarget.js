export const STAGING_SUPABASE_URL = 'https://irsmmxgwzvoxlsmolhjk.supabase.co';

export function assertStagingTarget(env) {
  const url = env.VITE_SUPABASE_URL;
  const key = env.VITE_SUPABASE_ANON_KEY;
  if (typeof url !== 'string' || !url.trim() || typeof key !== 'string' || !key.trim()) {
    throw new Error('Staging build requires VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.');
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('VITE_SUPABASE_URL must be a valid HTTPS URL.');
  }
  if (parsed.protocol !== 'https:' || parsed.origin !== STAGING_SUPABASE_URL || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('VITE_SUPABASE_URL must target the approved staging Supabase project.');
  }
  if (!key.trim()) throw new Error('VITE_SUPABASE_ANON_KEY must be non-empty.');
  return true;
}
