import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execa } from 'execa';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CrawlResult } from '../src/index.js';

const binary = process.env.LINKINATOR_BINARY;
const cli = path.resolve('build/src/cli.js');
const broken = '[broken](missing.html)';

async function expectScan(
	cwd: string,
	pattern: string,
	expected: Record<string, 200 | 404>,
) {
	const args = [pattern, '--markdown', '--format', 'json'];
	const result = await execa(
		binary || process.execPath,
		binary ? args : [cli, ...args],
		{
			cwd,
			reject: false,
		},
	);
	const passed = !Object.values(expected).includes(404);
	expect(result.exitCode, result.stderr).toBe(passed ? 0 : 1);
	const report: CrawlResult = JSON.parse(result.stdout);
	expect(report.passed).toBe(passed);
	const links = report.links.map(({ url, status }) => [
		url.replaceAll('\\', '/'),
		status,
	]);
	expect(links).toHaveLength(Object.keys(expected).length);
	expect(links).toEqual(expect.arrayContaining(Object.entries(expected)));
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

	it.each([
		'http-guide.md',
		'./http-guide.md',
	])('checks local files whose name starts with http (%s)', async (input) => {
		await writeFile(path.join(site, 'http-guide.md'), broken);
		await expectScan(site, input, {
			'http-guide.md': 200,
			'missing.html': 404,
		});
	});

	it('checks symlinked directories matched before a globstar', async () => {
		const shared = path.join(root, 'shared');
		await mkdir(shared);
		await writeFile(path.join(shared, 'linked.md'), broken);
		await symlink(shared, path.join(site, 'docs'), 'junction');
		await mkdir(path.join(site, 'public'));
		await writeFile(path.join(site, 'public', 'index.md'), '# Valid');

		// A single star can match the symlink, but a globstar should not follow it.
		await expectScan(site, '*/**/*.md', {
			'public/index.md': 200,
			'docs/linked.md': 200,
			'docs/missing.html': 404,
		});
		await expectScan(site, '**/*.md', { 'public/index.md': 200 });
	});

	it('matches uppercase extensions according to platform glob defaults', async () => {
		await writeFile(path.join(site, 'guide.md'), '# Valid');
		await writeFile(path.join(site, 'README.MD'), broken);
		const ignoreCase =
			process.platform === 'darwin' || process.platform === 'win32';
		await expectScan(site, '**/*.md', {
			'guide.md': 200,
			...(ignoreCase && { 'README.MD': 200, 'missing.html': 404 }),
		});
	});

	it('only includes hidden files and directories when explicitly matched', async () => {
		await mkdir(path.join(site, 'nested'));
		await mkdir(path.join(site, '.hidden'));
		await writeFile(path.join(site, 'guide.md'), '# Valid');
		await writeFile(path.join(site, '.draft.md'), '# Draft');
		await writeFile(path.join(site, 'nested', '.notes.md'), broken);
		await writeFile(path.join(site, '.hidden', 'page.md'), broken);
		await expectScan(site, '**/*.md', { 'guide.md': 200 });
		await expectScan(site, '**/.*.md', {
			'.draft.md': 200,
			'nested/.notes.md': 200,
			'nested/missing.html': 404,
		});
		await expectScan(site, '**/.hidden/*.md', {
			'.hidden/page.md': 200,
			'.hidden/missing.html': 404,
		});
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
		await expectScan(cwd, pattern, {
			[pattern === '..' ? '..' : '.']: 200,
			[path.posix.join(pattern, 'missing.html')]: 404,
		});
	});
});
