// Node.js, one writer. Use a private directory and JSON-compatible conversation data.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';

export async function fileThreads(directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const pathFor = (key) => join(directory, createHash('sha256').update(key).digest('hex') + '.json');
  return {
    async load(key) {
      try {
        return JSON.parse(await readFile(pathFor(key), 'utf8'));
      } catch (error) {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      }
    },
    async save(key, state) {
      const target = pathFor(key);
      const pending = target + '.' + randomUUID();
      await writeFile(pending, JSON.stringify(state), { flag: 'wx', mode: 0o600 });
      try {
        await rename(pending, target);
      } catch (error) {
        await unlink(pending).catch(() => {});
        throw error;
      }
    },
  };
}
