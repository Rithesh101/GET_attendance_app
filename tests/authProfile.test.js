import test from 'node:test';
import assert from 'node:assert/strict';
import { authProfileReducer, getAuthScreenState, hasActiveAdminProfile, initialAuthProfileState } from '../src/authProfile.js';

const session = (id) => ({ user: { id } });
const profile = (id, role = 'employee', is_active = true) => ({ id, role, is_active, full_name: 'Test User', email: 'test@example.invalid' });
const authenticatedState = (id = 'user-1') => authProfileReducer(initialAuthProfileState, { type: 'AUTH_SESSION', session: session(id) });

test('initial auth initialization with null profile renders a loading state', () => {
  assert.equal(getAuthScreenState(initialAuthProfileState), 'auth-loading');
  const state = authenticatedState();
  assert.equal(state.profile, null);
  assert.equal(state.profileStatus, 'loading');
  assert.equal(getAuthScreenState(state), 'profile-loading');
});

test('resolved unauthenticated state renders sign in', () => {
  const state = authProfileReducer(initialAuthProfileState, { type: 'AUTH_SESSION', session: null });
  assert.equal(state.authStatus, 'anonymous');
  assert.equal(getAuthScreenState(state), 'sign-in');
});

test('authenticated employee profile is accepted only when loaded for the current user', () => {
  const state = authProfileReducer(authenticatedState(), { type: 'PROFILE_LOADED', userId: 'user-1', profile: profile('user-1') });
  assert.equal(state.profileStatus, 'loaded');
  assert.equal(getAuthScreenState(state), 'app');
  assert.equal(state.profile.role, 'employee');
});

test('authenticated admin profile is accepted only when loaded for the current user', () => {
  const state = authProfileReducer(authenticatedState(), { type: 'PROFILE_LOADED', userId: 'user-1', profile: profile('user-1', 'admin') });
  assert.equal(state.profileStatus, 'loaded');
  assert.equal(getAuthScreenState(state), 'app');
  assert.equal(state.profile.role, 'admin');
});

test('admin view authorization requires the active admin profile to match the authenticated session', () => {
  assert.equal(hasActiveAdminProfile(profile('user-1', 'admin'), session('user-1')), true);
  assert.equal(hasActiveAdminProfile(profile('user-1', 'employee'), session('user-1')), false);
  assert.equal(hasActiveAdminProfile(profile('user-1', 'admin', false), session('user-1')), false);
  assert.equal(hasActiveAdminProfile(profile('another-user', 'admin'), session('user-1')), false);
  assert.equal(hasActiveAdminProfile(null, session('user-1')), false);
});

test('missing profile has an explicit account setup state, not an employee default', () => {
  const state = authProfileReducer(authenticatedState(), { type: 'PROFILE_MISSING', userId: 'user-1' });
  assert.equal(state.profile, null);
  assert.equal(state.profileStatus, 'missing');
  assert.equal(getAuthScreenState(state), 'profile-missing');
});

test('inactive profile is rejected from the application', () => {
  const state = authProfileReducer(authenticatedState(), { type: 'PROFILE_LOADED', userId: 'user-1', profile: profile('user-1', 'admin', false) });
  assert.equal(state.profileStatus, 'inactive');
  assert.equal(getAuthScreenState(state), 'profile-inactive');
});

test('profile retrieval failure has an explicit error state', () => {
  const state = authProfileReducer(authenticatedState(), { type: 'PROFILE_FAILED', userId: 'user-1', error: 'Temporary database error' });
  assert.equal(state.profile, null);
  assert.equal(state.profileStatus, 'error');
  assert.equal(getAuthScreenState(state), 'profile-error');
  assert.equal(state.profileError, 'Temporary database error');
});

test('late profile results from a previous user are ignored', () => {
  const first = authenticatedState('user-1');
  const switched = authProfileReducer(first, { type: 'AUTH_SESSION', session: session('user-2') });
  const stale = authProfileReducer(switched, { type: 'PROFILE_LOADED', userId: 'user-1', profile: profile('user-1', 'admin') });
  assert.equal(stale.profile, null);
  assert.equal(stale.profileStatus, 'loading');
  assert.equal(getAuthScreenState(stale), 'profile-loading');
});

test('profile identity and role are validated instead of defaulted', () => {
  const wrongUser = authProfileReducer(authenticatedState(), { type: 'PROFILE_LOADED', userId: 'user-1', profile: profile('someone-else', 'admin') });
  const badRole = authProfileReducer(authenticatedState(), { type: 'PROFILE_LOADED', userId: 'user-1', profile: profile('user-1', 'owner') });
  assert.equal(getAuthScreenState(wrongUser), 'profile-error');
  assert.equal(getAuthScreenState(badRole), 'profile-error');
});
