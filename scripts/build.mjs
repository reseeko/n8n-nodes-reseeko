// Build: clean dist, compile with tsc, then copy static assets (icons, __schema__ json) into dist —
// the three steps `n8n-node build` performed, without the CLI's dependency tree.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
rmSync('dist', { recursive: true, force: true });
const tsc = spawnSync(process.execPath, [require.resolve('typescript/bin/tsc')], { stdio: 'inherit' });
if (tsc.status !== 0) process.exit(tsc.status ?? 1);

const skip = new Set(['dist', 'node_modules', '.git']);
const isStatic = (p) => /\.(png|svg)$/.test(p) || /(^|\/)__schema__\/.+\.json$/.test(p);
let copied = 0;
function walk(dir) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (dir === '.' && skip.has(entry.name)) continue;
		const p = dir === '.' ? entry.name : join(dir, entry.name);
		if (entry.isDirectory()) walk(p);
		else if (isStatic(p)) {
			mkdirSync(join('dist', dirname(p)), { recursive: true });
			copyFileSync(p, join('dist', p));
			copied++;
		}
	}
}
walk('.');
console.log(`dist built; ${copied} static file(s) copied`);
