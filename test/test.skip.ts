import { expect, it, vi } from 'vitest';
import { check, LinkChecker } from '../src/index.js';

it('rejects with the original skip error and cancels queued checks', async () => {
	const failure = new Error('skip failed');
	let calls = 0;
	await expect(
		check({
			path: ['https://example.invalid/a', 'https://example.invalid/b'],
			concurrency: 1,
			linksToSkip: async () => {
				calls++;
				throw failure;
			},
		}),
	).rejects.toBe(failure);
	expect(calls).toBe(1);
});

it('rejects when a fragment callback fails after fetching a local page', async () => {
	const failure = new Error('fragment failed');
	await expect(
		check({
			path: 'test/fixtures/fragments-client-state',
			checkFragments: true,
			fragmentsToSkip: async () => {
				throw failure;
			},
		}),
	).rejects.toBe(failure);
});

it('passes complete link and fragment patterns from the CLI to the checker', async () => {
	const exitCode = process.exitCode;
	vi.useFakeTimers();
	vi.doMock('meow', () => ({
		default: () => ({
			input: ['test/fixtures/basic'],
			flags: { silent: true, skip: ['a{2,4},b'], skipFragment: '[x,y]' },
		}),
	}));
	const checkOptions = vi
		.spyOn(LinkChecker.prototype, 'check')
		.mockResolvedValue({ passed: true, links: [] });
	try {
		await import('../src/cli.js');
		expect(checkOptions).toHaveBeenCalledWith(
			expect.objectContaining({
				linksToSkip: ['a{2,4}', 'b'],
				fragmentsToSkip: ['[x,y]'],
			}),
		);
	} finally {
		process.exitCode = exitCode;
		vi.useRealTimers();
		checkOptions.mockRestore();
		vi.doUnmock('meow');
	}
});
