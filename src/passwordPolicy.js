export const MIN_PASSWORD_LENGTH = 8;

export function validateNewPassword(password, confirmation) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return 'Use at least 8 characters for your password.';
  }
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/[0-9]/.test(password)) {
    return 'Include at least one uppercase letter, one lowercase letter, and one number.';
  }
  if (password !== confirmation) return 'The passwords do not match.';
  return '';
}
