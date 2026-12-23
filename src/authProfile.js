export const initialAuthProfileState = {
  authStatus: 'initializing',
  authError: null,
  session: null,
  profile: null,
  profileStatus: 'idle',
  profileError: null,
};

const userIdFor = (session) => session?.user?.id || null;

export function hasActiveAdminProfile(profile, session) {
  const userId = userIdFor(session);
  return Boolean(userId && profile?.id === userId && profile?.role === 'admin' && profile?.is_active === true);
}

export function authProfileReducer(state, action) {
  switch (action.type) {
    case 'AUTH_SESSION': {
      const session = action.session || null;
      const sameUser = userIdFor(session) && userIdFor(session) === userIdFor(state.session);
      return {
        authStatus: session ? 'authenticated' : 'anonymous',
        authError: null,
        session,
        profile: sameUser ? state.profile : null,
        profileStatus: session ? (sameUser ? state.profileStatus : 'loading') : 'idle',
        profileError: sameUser ? state.profileError : null,
      };
    }
    case 'AUTH_FAILED':
      return { ...initialAuthProfileState, authStatus: 'error', authError: action.error || 'Authentication could not be initialized.' };
    case 'AUTH_RETRY':
      return { ...initialAuthProfileState };
    case 'PROFILE_LOADING':
      if (userIdFor(state.session) !== action.userId) return state;
      return { ...state, profile: null, profileStatus: 'loading', profileError: null };
    case 'PROFILE_LOADED':
      if (userIdFor(state.session) !== action.userId) return state;
      if (!action.profile || action.profile.id !== action.userId || !['admin', 'employee'].includes(action.profile.role)) {
        return { ...state, profile: null, profileStatus: 'error', profileError: 'The account profile is incomplete or has an unsupported role.' };
      }
      return {
        ...state,
        profile: action.profile,
        profileStatus: action.profile.is_active === true ? 'loaded' : 'inactive',
        profileError: null,
      };
    case 'PROFILE_MISSING':
      if (userIdFor(state.session) !== action.userId) return state;
      return { ...state, profile: null, profileStatus: 'missing', profileError: null };
    case 'PROFILE_FAILED':
      if (userIdFor(state.session) !== action.userId) return state;
      return { ...state, profile: null, profileStatus: 'error', profileError: action.error || 'Your profile could not be retrieved.' };
    default:
      return state;
  }
}

export function getAuthScreenState(state, isConfigured = true) {
  if (!isConfigured) return 'setup';
  if (state.authStatus === 'initializing') return 'auth-loading';
  if (state.authStatus === 'error') return 'auth-error';
  if (state.authStatus === 'anonymous' || !state.session?.user?.id) return 'sign-in';
  if (state.profileStatus === 'loading' || state.profileStatus === 'idle') return 'profile-loading';
  if (state.profileStatus === 'missing') return 'profile-missing';
  if (state.profileStatus === 'inactive') return 'profile-inactive';
  if (state.profileStatus === 'error') return 'profile-error';
  if (state.profileStatus === 'loaded'
    && state.profile?.id === state.session.user.id
    && state.profile.is_active === true
    && ['admin', 'employee'].includes(state.profile.role)) return 'app';
  return 'profile-error';
}
