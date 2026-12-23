import { assertRehearsalTarget } from './rehearsalTarget.js';

try {
  assertRehearsalTarget(process.env);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
