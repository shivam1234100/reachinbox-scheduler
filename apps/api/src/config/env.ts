import { fileURLToPath } from 'node:url';
import { EnvError, parseEnv, type Env } from './env.schema.js';

// One .env at the repository root, shared by the API and the worker. The same relative path
// works from src/config (tsx) and dist/config (compiled). Variables already present in the
// process environment win over the file, which is what we want in tests and in production.
const rootEnvFile = fileURLToPath(new URL('../../../../.env', import.meta.url));

try {
  process.loadEnvFile(rootEnvFile);
} catch (err) {
  if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
    console.error(`Could not read the root .env file: ${(err as Error).message}`);
    process.exit(1);
  }
}

function load(): Readonly<Env> {
  try {
    return Object.freeze(parseEnv(process.env));
  } catch (err) {
    if (err instanceof EnvError) {
      console.error(`${err.message}\n\nCopy .env.example to .env and fill in the values above.`);
      process.exit(1);
    }
    throw err;
  }
}

export const env: Readonly<Env> = load();
