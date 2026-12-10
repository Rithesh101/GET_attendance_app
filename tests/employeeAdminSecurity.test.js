import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const edgePath = new URL('../supabase/functions/employee-admin/index.ts', import.meta.url);
const migrationPath = new URL('../supabase/migrations/20261209060000_employee_admin_scoped_profile_api.sql', import.meta.url);

test('employee-admin routes profile access through the scoped server API', async () => {
  const source = await readFile(edgePath, 'utf8');
  assert.match(source, /employee_admin_profile_api/);
  assert.doesNotMatch(source, /\.from\(['"]profiles['"]\)/);
  assert.match(source, /getUser\(token\)/);
  assert.match(source, /profileApi\('accept_invitation'/);
  assert.match(source, /profileApi\('reconcile_invitation'/);
  assert.match(source, /admin\.auth\.admin\.updateUserById\(targetId/);
  assert.match(source, /ban_duration: active \? 'none' : '876000h'/);
  assert.match(source, /action === 'set-active'/);
});

test('employee deactivation is invoked through the authenticated Edge Function, not a browser admin RPC', async () => {
  const app = await readFile(new URL('../src/main.jsx', import.meta.url), 'utf8');
  assert.match(app, /action: 'set-active', employee_id: person\.id, active, reason/);
  assert.doesNotMatch(app, /supabase\.rpc\('admin_set_employee_active'/);
});

test('employee-admin acquisition timeout cleans up without a ReferenceError or leaking details', async () => {
  const source = await readFile(edgePath, 'utf8');
  const timeoutPath = source.match(/const pendingConnection = profilePool\.connect\(\);[\s\S]*?catch \{([\s\S]*?)\n    \} finally/);
  assert.ok(timeoutPath, 'connection timeout handler exists');
  assert.match(timeoutPath[1], /leaseTransferred = true/);
  assert.match(timeoutPath[1], /pendingConnection\.then/);
  assert.match(timeoutPath[1], /throw new Error\('Profile database acquisition failed'\)/);
  assert.doesNotMatch(timeoutPath[1], /throw error/);
});

test('profile API is restricted to its dedicated Edge identity and checks invitation invariants', async () => {
  const sql = await readFile(migrationPath, 'utf8');
  assert.match(sql, /revoke all on function public\.employee_admin_profile_api[\s\S]*?from public,anon,authenticated,service_role/);
  assert.match(sql, /grant execute on function public\.employee_admin_profile_api[\s\S]*?to employee_admin_executor/);
  assert.match(sql, /session_user<>'employee_admin_executor'/);
  assert.match(sql, /v_actor_role is distinct from 'admin'/);
  assert.match(sql, /v_confirmed is null/);
  assert.match(sql, /v_meta_invite<>v_invite\.id::text/);
  assert.match(sql, /values\(p_target_id,v_invite\.email,v_invite\.full_name,v_invite\.department,'employee',false\)/);
});
