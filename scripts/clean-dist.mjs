import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// tsc leaves obsolete outputs and source maps behind when a module moves.
const workspace = process.cwd();
if (dirname(workspace) !== fileURLToPath(new URL('../sdk/typescript', import.meta.url)))
  throw new Error('Run this from a TypeScript SDK workspace');
rmSync(join(workspace, 'dist'), { recursive: true, force: true });
