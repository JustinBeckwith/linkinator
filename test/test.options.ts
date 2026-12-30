import path from 'node:path';
import { assert, describe, expect, it } from 'vitest';
import { findCommonPathRoot, processOptions } from '../src/options.js';

describe('options', () => {
	it('finds the common root when one absolute path is an ancestor', async () => {
		const directoryPath = path.resolve('test/fixtures/relative');
		assert.strictEqual(
			await findCommonPathRoot([
				path.join(directoryPath, 'nested/nested.html'),
				directoryPath,
			]),
			directoryPath,
		);
	});

	it('rejects absolute paths on different Windows filesystems', async () => {
		await expect(
			findCommonPathRoot(
				['C:\\workspace\\one.md', 'D:\\workspace\\two.md'],
				path.win32,
			),
		).rejects.toThrow(/same filesystem/);
	});

	it.each([
		'linksToSkip',
		'fragmentsToSkip',
	] as const)('rejects %s patterns that are not valid regular expressions', async (optionName) => {
		await expect(
			processOptions({
				path: 'test/fixtures/basic',
				[optionName]: ['^valid$', '*.pdf'],
			}),
		).rejects.toThrow(`Invalid pattern "*.pdf" in '${optionName}'`);
	});

	it('accepts valid skip patterns and skip functions', async () => {
		const skip = async () => false;
		await expect(
			processOptions({
				path: 'test/fixtures/basic',
				linksToSkip: ['\\.pdf$', '^(?!http://example.com)'],
				fragmentsToSkip: skip,
			}),
		).resolves.toMatchObject({ fragmentsToSkip: skip });
	});
});

describe('compiled skip patterns', () => {
	it('snapshots both lists before returning control to the caller', async () => {
		const linksToSkip = ['example'];
		const fragmentsToSkip = ['^top$'];
		const pending = processOptions({
			path: 'https://example.org',
			linksToSkip,
			fragmentsToSkip,
		});
		linksToSkip.push('[');
		fragmentsToSkip.length = 0;
		const options = await pending;
		expect(await options.linksToSkip?.('other')).toBe(false);
		expect(await options.fragmentsToSkip?.('top', 'url')).toBe(true);
	});
	it.each([
		{ input: '*.pdf' },
		{ input: [null] },
		{ input: [/foo/g] },
	])('rejects malformed skip rules from JavaScript callers ($input)', async ({
		input,
	}) => {
		await expect(
			// @ts-expect-error exercise untyped JS input
			processOptions({ path: 'https://example.org', linksToSkip: input }),
		).rejects.toThrow(/linksToSkip.*array/);
	});
	it('treats empty lists as absent', async () => {
		const options = await processOptions({
			path: 'https://example.org',
			linksToSkip: [],
		});
		expect(options.linksToSkip).toBeUndefined();
	});
});
