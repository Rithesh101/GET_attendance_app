export const REHEARSAL_SUPABASE_URL = 'https://fntvrfaqxmangctugzhi.supabase.co';

export function assertRehearsalTarget(env) {
  const url = env.VITE_SUPABASE_URL;
  const key = env.VITE_SUPABASE_ANON_KEY;
  const mode = env.VITE_DEVICE_SECURITY_MODE;

  if (typeof url !== 'string' || !url.trim() || typeof key !== 'string' || !key.trim()) {
    throw new Error('Rehearsal build requires VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.');
  }

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('VITE_SUPABASE_URL must be a valid HTTPS URL.');
  }

  if (
    parsed.protocol !== 'https:' ||
    parsed.origin !== REHEARSAL_SUPABASE_URL ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error('VITE_SUPABASE_URL must target the isolated rehearsal Supabase project.');
  }

  if (key.startsWith('sb_secret_')) {
    throw new Error('The rehearsal frontend must use a publishable/anon key, never a Supabase secret/service-role key.');
  }

  if (mode !== 'enrollment') {
    throw new Error('Rehearsal build requires VITE_DEVICE_SECURITY_MODE=enrollment.');
  }

  return true;
}
