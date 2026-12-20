import { assertProductionTarget } from './productionTarget.js';

try {
  assertProductionTarget(process.env);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
