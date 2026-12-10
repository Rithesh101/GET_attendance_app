import { assertStagingTarget } from './stagingTarget.js';

try {
  assertStagingTarget(process.env);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
