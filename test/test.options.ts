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
