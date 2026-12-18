import { build } from 'esbuild';
import { readFile, mkdir, copyFile } from 'node:fs/promises';

await mkdir('dist', { recursive: true });
for (const file of ['index.html', 'style.css']) await copyFile(file, 'dist/' + file);
await build({
  entryPoints: ['app.js'], bundle: true, minify: true, outfile: 'dist/app.js',
  define: { TABLE_SOURCE: JSON.stringify(await readFile('tables.js', 'utf8')) },
});
