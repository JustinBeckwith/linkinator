import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execa } from 'execa';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LinkResult } from '../src/index.js';

const binary = process.env.LINKINATOR_BINARY;
const cli = path.resolve('build/src/cli.js');
const broken = '[broken](missing.html)';

async function scan(cwd: string, pattern: string, exitCode: number) {
	const args = [pattern, '--markdown', '--format', 'json'];
	const result = await execa(
		binary || process.execPath,
		binary ? args : [cli, ...args],
		{
			cwd,
			reject: false,
		},
	);
	expect(result.exitCode, result.stderr).toBe(exitCode);
	const { links } = JSON.parse(result.stdout) as { links: LinkResult[] };
	return links.map(({ url, status }) => [url.replaceAll('\\', '/'), status]);
}

describe('CLI glob expansion', () => {
	let root: string;
	let site: string;

	beforeEach(async () => {
		root = await mkdtemp(path.join(tmpdir(), 'linkinator-glob-'));
		site = path.join(root, 'site');
		await mkdir(site);
	});

	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it('checks symlinked directories matched before a globstar', async () => {
		const shared = path.join(root, 'shared');
		await mkdir(shared);
		await writeFile(path.join(shared, 'linked.md'), broken);
		await symlink(shared, path.join(site, 'docs'), 'junction');
		await mkdir(path.join(site, 'public'));
		await writeFile(path.join(site, 'public', 'index.md'), '# Valid');

		const links = await scan(site, '*/**/*.md', 1);
		expect(links).toContainEqual(['public/index.md', 200]);
		expect(links).toContainEqual(['docs/linked.md', 200]);
		expect(links).toContainEqual(['docs/missing.html', 404]);
	});

	it('matches uppercase extensions according to platform glob defaults', async () => {
		await writeFile(path.join(site, 'guide.md'), '# Valid');
		await writeFile(path.join(site, 'README.MD'), broken);
		const ignoreCase =
			process.platform === 'darwin' || process.platform === 'win32';
		const links = await scan(site, '**/*.md', ignoreCase ? 1 : 0);
		expect(links).toContainEqual(['guide.md', 200]);
		if (ignoreCase) {
			expect(links).toContainEqual(['README.MD', 200]);
			expect(links).toContainEqual(['missing.html', 404]);
		} else {
			expect(links).toHaveLength(1);
		}
	});

	it('only includes hidden files when explicitly matched', async () => {
		await writeFile(path.join(site, 'guide.md'), '# Valid');
		await writeFile(path.join(site, '.draft.md'), broken);
		expect(await scan(site, '**/*.md', 0)).toEqual([['guide.md', 200]]);
		expect(await scan(site, '**/.*.md', 1)).toContainEqual([
			'missing.html',
			404,
		]);
	});

	it.each([
		'.',
		'./',
		'..',
	])('scans a directory passed as %s', async (pattern) => {
		const cwd = pattern === '..' ? site : root;
		await writeFile(
			path.join(root, 'index.html'),
			'<a href="missing.html">broken</a>',
		);
		expect(await scan(cwd, pattern, 1)).toContainEqual([
			path.posix.join(pattern, 'missing.html'),
			404,
		]);
	});
});
