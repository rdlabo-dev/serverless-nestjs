// Install the candidate tarballs into the standalone app until the first npm release.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dest = mkdtempSync(join(tmpdir(), 'nest-example-'));
try {
  const packs = JSON.parse(
    execFileSync('npm', ['pack', '--workspaces', '--ignore-scripts', '--json', '--pack-destination', dest], {
      encoding: 'utf8',
    }),
  );
  execFileSync(
    'npm',
    [
      'install',
      '--no-save',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      'ai@6.0.220',
      'zod@4.6.7',
      ...packs
        .filter((p) => p.name === '@agent-inside/core' || p.name === '@agent-inside/mcp')
        .map((p) => join(dest, p.filename)),
    ],
    { cwd: 'examples/typescript/serverless-nestjs', stdio: 'inherit' },
  );
} finally {
  rmSync(dest, { recursive: true, force: true });
}
