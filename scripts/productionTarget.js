export const PRODUCTION_SUPABASE_URL = 'https://hvncsmosxmyrnrwrouao.supabase.co';
export const STAGING_SUPABASE_URL = 'https://irsmmxgwzvoxlsmolhjk.supabase.co';

export function assertProductionTarget(env) {
  const url = env.VITE_SUPABASE_URL;
  const key = env.VITE_SUPABASE_ANON_KEY;
  if (typeof url !== 'string' || !url.trim() || typeof key !== 'string' || !key.trim()) {
    throw new Error('Production build requires VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.');
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('VITE_SUPABASE_URL must be a valid HTTPS URL.');
  }
  if (parsed.protocol !== 'https:' || parsed.origin !== PRODUCTION_SUPABASE_URL || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('VITE_SUPABASE_URL must target the approved production Supabase project.');
  }
  if (parsed.origin === STAGING_SUPABASE_URL) {
    throw new Error('Production build cannot target the staging Supabase project.');
  }
  return true;
}
