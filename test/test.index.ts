import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { getGlobalDispatcher, MockAgent, setGlobalDispatcher } from 'undici';
import {
	afterEach,
	assert,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from 'vitest';
import {
	type CheckOptions,
	check,
	LinkChecker,
	type LinkResult,
	LinkState,
} from '../src/index.js';
import { DEFAULT_USER_AGENT } from '../src/options.js';

describe('linkinator', () => {
	let mockAgent: MockAgent;
	let originalDispatcher: ReturnType<typeof getGlobalDispatcher>;

	beforeEach(() => {
		// Save original dispatcher and create mock agent
		originalDispatcher = getGlobalDispatcher();
		mockAgent = new MockAgent();
		mockAgent.disableNetConnect();
		// Allow ALL localhost connections for local server tests
		mockAgent.enableNetConnect((host) => {
			return host.includes('localhost') || host.includes('127.0.0.1');
		});
		setGlobalDispatcher(mockAgent);
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
		// Assert all mocked requests were called (equivalent to nock's scope.done())
		mockAgent.assertNoPendingInterceptors();
		// Close mock agent and restore original dispatcher
		await mockAgent.close();
		setGlobalDispatcher(originalDispatcher);
	});

	it('accepts an uppercase HTTP scheme in the starting URL', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool.intercept({ path: '/', method: 'GET' }).reply(200, '');
		const results = await check({ path: 'HTTP://example.invalid/' });
		expect(results.passed).toBe(true);
		expect(results.links[0].url).toBe('http://example.invalid/');
	});

	it('should perform a basic shallow scan', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool.intercept({ path: '/', method: 'HEAD' }).reply(200, '');
		const results = await check({ path: 'test/fixtures/basic' });
		assert.ok(results.passed);
	});

	it.each([
		false,
		true,
	])('crawls issue #922 without false broken links (checkFragments: %s)', async (checkFragments) => {
		const results = await check({
			path: 'test/fixtures/extraction-922',
			recurse: true,
			checkCss: true,
			checkFragments,
		});
		expect(results.passed).toBe(true);
		expect(results.links.every((link) => link.state === LinkState.OK)).toBe(
			true,
		);
		for (const suffix of ['s.css', 'img(1).svg', 'p.html?x=1', '?x=1']) {
			expect(results.links.some((link) => link.url.endsWith(suffix))).toBe(
				true,
			);
		}
	});

	it('should include normalized anchor display text in API results', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		for (const target of [
			'non-anchor',
			'plain',
			'nested',
			'empty',
			'preferred',
		]) {
			mockPool.intercept({ path: `/${target}`, method: 'HEAD' }).reply(200, '');
		}

		const results = await check({ path: 'test/fixtures/display-text' });
		assert.ok(results.passed);

		const findResult = (path: string) =>
			results.links.find((link) => link.url.endsWith(`/${path}`));
		expect(findResult('plain')?.displayText).toBe('More information...');
		expect(findResult('nested')?.displayText).toBe(
			'Read the documentation & examples',
		);
		expect(findResult('empty')?.displayText).toBe('');
		expect(findResult('preferred')?.displayText).toBe('Preferred label');
		expect(findResult('non-anchor')?.displayText).toBeUndefined();
		expect(Object.hasOwn(findResult('non-anchor') ?? {}, 'displayText')).toBe(
			false,
		);
		const rootResult = results.links.find((link) => !link.parent);
		expect(rootResult?.displayText).toBeUndefined();
		expect(Object.hasOwn(rootResult ?? {}, 'displayText')).toBe(false);
	});

	it('should not take display text from a skipped occurrence', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool.intercept({ path: '/target', method: 'HEAD' }).reply(200, '');

		const results = await check({
			path: 'test/fixtures/display-text-skip',
			linksToSkip: ['#skip$'],
		});
		const checked = results.links.find(
			(result) =>
				result.url === 'http://example.invalid/target' &&
				result.state === LinkState.OK,
		);
		expect(checked?.displayText).toBe('Checked label');
	});

	it('should not take display text from a fragment-skipped occurrence', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool.intercept({ path: '/target', method: 'HEAD' }).reply(200, '');

		const results = await check({
			path: 'test/fixtures/display-text-skip',
			checkFragments: true,
			fragmentsToSkip: ['^skip$'],
		});
		const checked = results.links.find(
			(result) =>
				result.url === 'http://example.invalid/target' &&
				result.state === LinkState.OK,
		);
		expect(checked?.displayText).toBe('Checked label');
	});

	it('should use a fragment-skipped label when it is the only occurrence', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool
			.intercept({ path: '/source.html', method: 'GET' })
			.reply(200, '<a href="/target#skip">Only label</a>', {
				headers: { 'content-type': 'text/html' },
			});
		mockPool
			.intercept({ path: '/target', method: 'HEAD' })
			.reply(200, '', { headers: { 'content-type': 'text/html' } });

		const results = await check({
			path: 'http://example.invalid/source.html',
			checkFragments: true,
			fragmentsToSkip: ['^skip$'],
		});
		const target = results.links.find(
			(result) =>
				result.url === 'http://example.invalid/target' &&
				result.state === LinkState.OK,
		);
		const skippedFragment = results.links.find((result) =>
			result.url.endsWith('/target#skip'),
		);
		expect(target?.displayText).toBe('Only label');
		expect(skippedFragment?.displayText).toBe('Only label');
	});

	it('should not apply a fragment-skipped label to a non-anchor occurrence', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool
			.intercept({ path: '/source.html', method: 'GET' })
			.reply(
				200,
				[
					'<link rel="canonical" href="/target">',
					'<a href="/target#skip">Skipped label</a>',
				].join(''),
				{ headers: { 'content-type': 'text/html' } },
			);
		mockPool
			.intercept({ path: '/target', method: 'HEAD' })
			.reply(200, '', { headers: { 'content-type': 'text/html' } });

		const results = await check({
			path: 'http://example.invalid/source.html',
			checkFragments: true,
			fragmentsToSkip: ['^skip$'],
		});
		const target = results.links.find(
			(result) =>
				result.url === 'http://example.invalid/target' &&
				result.state === LinkState.OK,
		);
		const skippedFragment = results.links.find((result) =>
			result.url.endsWith('/target#skip'),
		);
		expect(target?.displayText).toBeUndefined();
		expect(Object.hasOwn(target ?? {}, 'displayText')).toBe(false);
		expect(skippedFragment?.displayText).toBe('Skipped label');
	});

	it('should not GET a non-fragment target for fragment checking', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool
			.intercept({ path: '/source.html', method: 'GET' })
			.reply(200, '<link rel="canonical" href="/target">', {
				headers: { 'content-type': 'text/html' },
			});
		mockPool
			.intercept({ path: '/target', method: 'HEAD' })
			.reply(200, '', { headers: { 'content-type': 'text/html' } });

		const results = await check({
			path: 'http://example.invalid/source.html',
			checkFragments: true,
		});

		expect(results.passed).toBe(true);
		expect(
			results.links.find(
				(result) => result.url === 'http://example.invalid/target',
			)?.state,
		).toBe(LinkState.OK);
	});

	it('should preserve first-source metadata for a cached result', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool
			.intercept({ path: '/first.html', method: 'GET' })
			.reply(200, '<link rel="canonical" href="/target">', {
				headers: { 'content-type': 'text/html' },
			});
		mockPool
			.intercept({ path: '/second.html', method: 'GET' })
			.reply(200, '<a href="/target">Later label</a>', {
				headers: { 'content-type': 'text/html' },
			})
			.delay(100);
		mockPool.intercept({ path: '/target', method: 'HEAD' }).reply(200, '');

		const checker = new LinkChecker();
		let emittedTarget: LinkResult | undefined;
		checker.on('link', (result) => {
			if (result.url === 'http://example.invalid/target') {
				emittedTarget = result;
			}
		});
		const results = await checker.check({
			path: [
				'http://example.invalid/first.html',
				'http://example.invalid/second.html',
			],
		});
		const targetResults = results.links.filter(
			(result) => result.url === 'http://example.invalid/target',
		);
		expect(targetResults).toHaveLength(1);
		expect(targetResults[0].displayText).toBeUndefined();
		expect(targetResults[0].parent).toBe('http://example.invalid/first.html');
		expect(emittedTarget).toBe(targetResults[0]);
	});

	it('should preserve first-source metadata for a cached skipped result', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool
			.intercept({ path: '/first.html', method: 'GET' })
			.reply(200, '<link rel="canonical" href="/target">', {
				headers: { 'content-type': 'text/html' },
			});
		mockPool
			.intercept({ path: '/second.html', method: 'GET' })
			.reply(200, '<a href="/target">Later label</a>', {
				headers: { 'content-type': 'text/html' },
			})
			.delay(100);
		mockPool.intercept({ path: '/target', method: 'HEAD' }).reply(999, '');
		mockPool.intercept({ path: '/target', method: 'GET' }).reply(999, '');

		const results = await check({
			path: [
				'http://example.invalid/first.html',
				'http://example.invalid/second.html',
			],
		});
		const targetResults = results.links.filter(
			(result) => result.url === 'http://example.invalid/target',
		);
		expect(targetResults).toHaveLength(1);
		expect(targetResults[0].state).toBe(LinkState.SKIPPED);
		expect(targetResults[0].displayText).toBeUndefined();
		expect(targetResults[0].parent).toBe('http://example.invalid/first.html');
	});

	it('should only try a link once', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool.intercept({ path: '/', method: 'HEAD' }).reply(200, '');
		const results = await check({ path: 'test/fixtures/twice' });
		assert.ok(results.passed);
		assert.strictEqual(results.links.length, 2);
	});

	it('should only queue a link once', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool.intercept({ path: '/', method: 'HEAD' }).reply(200, '');
		const checker = new LinkChecker();
		const checkerSpy = vi.spyOn(checker, 'crawl');
		const results = await checker.check({ path: 'test/fixtures/twice' });
		assert.ok(results.passed);
		assert.strictEqual(results.links.length, 2);
		assert.strictEqual(checkerSpy.mock.calls.length, 2);
	});

	it('should not start more crawls than the configured concurrency', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		for (let i = 1; i <= 5; i++) {
			mockPool.intercept({ path: `/${i}`, method: 'HEAD' }).reply(200, '');
		}

		const checker = new LinkChecker();
		const crawl = checker.crawl.bind(checker);
		let activeCrawls = 0;
		let maxActiveCrawls = 0;
		vi.spyOn(checker, 'crawl').mockImplementation(async (options) => {
			activeCrawls++;
			maxActiveCrawls = Math.max(maxActiveCrawls, activeCrawls);
			try {
				await new Promise((resolve) => setTimeout(resolve, 10));
				await crawl(options);
			} finally {
				activeCrawls--;
			}
		});

		const results = await checker.check({
			path: 'test/fixtures/concurrency',
			concurrency: 2,
		});

		assert.ok(results.passed);
		assert.strictEqual(results.links.length, 6);
		assert.ok(
			maxActiveCrawls <= 2,
			`observed ${maxActiveCrawls} active crawls`,
		);
	});

	it('should skip links if asked nicely', async () => {
		const results = await check({
			path: 'test/fixtures/skip',
			linksToSkip: ['http://very.bad'],
		});
		assert.ok(results.passed);
		assert.strictEqual(
			results.links.filter((x) => x.state === LinkState.SKIPPED).length,
			1,
		);
		expect(
			results.links.find((x) => x.state === LinkState.SKIPPED)?.displayText,
		).toBe('we should skip dis one');
	});

	it('should match linksToSkip against URL fragments', async () => {
		const mockPool = mockAgent.get('https://github.com');
		mockPool
			.intercept({ path: '/example/project', method: 'HEAD' })
			.reply(200, '');
		const results = await check({
			path: 'test/fixtures/skip-fragments',
			linksToSkip: ['.*#(?:readme|L\\d+(?:-L\\d+)?)$'],
		});

		expect(results.links).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					url: 'https://github.com/example/project#readme',
					state: LinkState.SKIPPED,
				}),
				expect.objectContaining({
					url: 'https://github.com/example/project#L12-L14',
					state: LinkState.SKIPPED,
				}),
				expect.objectContaining({
					url: 'https://github.com/example/project',
					state: LinkState.OK,
				}),
			]),
		);
		expect(
			results.links.filter((link) => link.state === LinkState.SKIPPED),
		).toHaveLength(2);
	});

	it('should skip an exact URL fragment without fragment validation', async () => {
		const results = await check({
			path: 'test/fixtures/skip-fragments',
			linksToSkip: [
				'https://github.com/example/project#readme',
				'https://github.com/example/project#L12-L14',
				'https://github.com/example/project#overview',
			],
			checkFragments: true,
		});

		expect(results.passed).toBe(true);
		expect(
			results.links.filter((link) => link.state === LinkState.SKIPPED),
		).toHaveLength(3);
	});

	it('should pass URL fragments to a linksToSkip function', async () => {
		const linksSeen: string[] = [];
		const results = await check({
			path: 'test/fixtures/skip-fragments',
			linksToSkip: async (link) => {
				linksSeen.push(link);
				return link.includes('#');
			},
		});

		expect(linksSeen).toEqual(
			expect.arrayContaining([
				'https://github.com/example/project#readme',
				'https://github.com/example/project#L12-L14',
				'https://github.com/example/project#overview',
			]),
		);
		expect(
			results.links.filter((link) => link.state === LinkState.SKIPPED),
		).toHaveLength(3);
	});

	it('should skip links if passed a linksToSkip function', async () => {
		const mockPool = mockAgent.get('https://good.com');
		mockPool.intercept({ path: '/', method: 'HEAD' }).reply(200, '');
		const results = await check({
			path: 'test/fixtures/filter',
			linksToSkip: async (link) => link.includes('filterme'),
		});
		assert.ok(results.passed);
		assert.strictEqual(
			results.links.filter((x) => x.state === LinkState.SKIPPED).length,
			2,
		);
	});

	it('should report broken links', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool.intercept({ path: '/', method: 'HEAD' }).reply(404, '');
		const results = await check({ path: 'test/fixtures/broke' });
		assert.ok(!results.passed);
		assert.strictEqual(
			results.links.filter((x) => x.state === LinkState.BROKEN).length,
			1,
		);
	});

	it('should skip links with 999 status (bot-protected)', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool.intercept({ path: '/', method: 'HEAD' }).reply(999, '');
		const results = await check({ path: 'test/fixtures/basic' });
		assert.ok(results.passed);
		assert.strictEqual(
			results.links.filter((x) => x.state === LinkState.SKIPPED).length,
			1,
		);
		const skippedLink = results.links.find(
			(x) => x.state === LinkState.SKIPPED,
		);
		assert.strictEqual(skippedLink?.status, 999);
	});

	it('should handle relative links', async () => {
		const results = await check({
			path: 'test/fixtures/relative',
			recurse: true,
		});
		assert.ok(results.passed);
		assert.strictEqual(results.links.length, 4);
	});

	it('should keep checking local links after a stray percent sign', async () => {
		const root = 'test/fixtures/malformed-path';
		const results = await check({ path: root, concurrency: 1 });
		assert.ok(!results.passed);
		const broken = results.links.filter((x) => x.state === LinkState.BROKEN);
		assert.strictEqual(broken.length, 1);
		assert.strictEqual(broken[0].url, path.join(root, '100%.html'));
		assert.strictEqual(broken[0].status, 400);
		const encoded = results.links.find(
			(link) => link.url === path.join(root, '100%25.html'),
		);
		expect(encoded).toMatchObject({ state: LinkState.OK, status: 200 });
	});

	it('should handle fetch exceptions', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool
			.intercept({ path: '/', method: 'HEAD' })
			.replyWithError(new Error('Fetch error'));
		mockPool
			.intercept({ path: '/', method: 'GET' })
			.replyWithError(new Error('Fetch error'));
		const results = await check({ path: 'test/fixtures/basic' });
		assert.ok(!results.passed);
		assert.strictEqual(
			results.links.filter((x) => x.state === LinkState.BROKEN).length,
			1,
		);
	});

	it('should report malformed links as broken', async () => {
		const results = await check({ path: 'test/fixtures/malformed' });
		assert.ok(!results.passed);
		assert.strictEqual(
			results.links.filter((x) => x.state === LinkState.BROKEN).length,
			1,
		);
		expect(
			results.links.find((x) => x.state === LinkState.BROKEN)?.displayText,
		).toBe('oh noes');
	});

	it('should detect relative urls with relative base', async () => {
		const cases = [
			{
				fixture: 'test/fixtures/basetag/relative-to-root.html',
				nonBrokenUrl: '/anotherBase/ok',
			},
			{
				fixture: 'test/fixtures/basetag/relative-folder.html',
				nonBrokenUrl: '/pageBase/anotherBase/ok',
			},
			{
				fixture: 'test/fixtures/basetag/relative-dot-folder.html',
				nonBrokenUrl: '/pageBase/anotherBase/ok',
			},
			{
				fixture: 'test/fixtures/basetag/relative-page.html',
				nonBrokenUrl: '/pageBase/ok',
			},
			{
				fixture: 'test/fixtures/basetag/empty-base.html',
				nonBrokenUrl: '/pageBase/ok',
			},
		];

		for (const { fixture, nonBrokenUrl } of cases) {
			const mockPool = mockAgent.get('http://example.invalid');
			const fileContent = fs.readFileSync(fixture, 'utf8');
			mockPool
				.intercept({ path: '/pageBase/index', method: 'GET' })
				.reply(200, fileContent, {
					headers: { 'content-type': 'text/html; charset=UTF-8' },
				});
			mockPool.intercept({ path: nonBrokenUrl, method: 'HEAD' }).reply(200, '');

			const results = await check({
				path: 'http://example.invalid/pageBase/index',
			});

			assert.strictEqual(results.links.length, 3);
			assert.strictEqual(
				results.links.filter((x) => x.state === LinkState.BROKEN).length,
				1,
			);
		}
	});

	it('should detect relative urls with absolute base', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		const fileContent = fs.readFileSync(
			'test/fixtures/basetag/absolute.html',
			'utf8',
		);
		mockPool
			.intercept({ path: '/pageBase/index', method: 'GET' })
			.reply(200, fileContent, {
				headers: { 'content-type': 'text/html; charset=UTF-8' },
			});

		const anotherMockPool = mockAgent.get('http://another.example.invalid');
		anotherMockPool.intercept({ path: '/ok', method: 'HEAD' }).reply(200, '');

		const results = await check({
			path: 'http://example.invalid/pageBase/index',
		});

		assert.strictEqual(results.links.length, 3);
		assert.strictEqual(
			results.links.filter((x) => x.state === LinkState.BROKEN).length,
			1,
		);
	});

	it('should detect broken image links', async () => {
		const results = await check({ path: 'test/fixtures/image' });
		assert.strictEqual(
			results.links.filter((x) => x.state === LinkState.BROKEN).length,
			2,
		);
		assert.strictEqual(
			results.links.filter((x) => x.state === LinkState.OK).length,
			2,
		);
	});

	it('should perform a recursive scan', async () => {
		// This test is making sure that we do a recursive scan of links,
		// but also that we don't follow links to another site
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool.intercept({ path: '/', method: 'HEAD' }).reply(200, '');
		const results = await check({
			path: 'test/fixtures/recurse',
			recurse: true,
		});
		// Expected results:
		// 1. index.html (starting page, parent: undefined)
		// 2. first.html (from index.html)
		// 3. second.html (from first.html)
		// 4. http://example.invalid (from second.html, external link)
		// Note: the "/" link from first.html pointing back to index is not
		// reported again since it's an OK link (only broken links are
		// reported for all parents to avoid result inflation)
		assert.strictEqual(results.links.length, 4);
	});

	it('should recurse through local directory redirects without changing hosts', async () => {
		const results = await check({
			path: 'test/fixtures/redirect-recurse',
			recurse: true,
		});
		const brokenLinks = results.links
			.filter((link) => link.state === LinkState.BROKEN)
			.map((link) => path.basename(link.url))
			.sort();

		assert.deepStrictEqual(brokenLinks, ['also-broken', 'broken']);
		assert.strictEqual(results.links.length, 7);
		assert.ok(
			results.links.every((link) => !link.url.startsWith('http://localhost:')),
		);
		assert.ok(
			results.links.some(
				(link) =>
					path.basename(link.url) === 'also-broken' &&
					link.parent?.endsWith(path.join('child-two', 'grandchild')),
			),
		);
	});

	it('should not recurse non-html files', async () => {
		const results = await check({
			path: 'test/fixtures/scripts',
			recurse: true,
		});
		assert.strictEqual(results.links.length, 2);
	});

	it('should not follow non-http[s] links', async () => {
		// Includes mailto, data urls, and irc
		const results = await check({ path: 'test/fixtures/protocols' });
		assert.ok(results.passed);
		assert.strictEqual(
			results.links.filter((x) => x.state === LinkState.SKIPPED).length,
			3,
		);
	});

	it('should work with picture elements', async () => {
		const results = await check({ path: 'test/fixtures/picture' });
		assert.ok(results.passed);
		assert.strictEqual(results.links.length, 4);
	});

	it('should not recurse by default', async () => {
		const results = await check({ path: 'test/fixtures/recurse' });
		assert.strictEqual(results.links.length, 2);
	});

	it('should retry with a GET after a HEAD', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool.intercept({ path: '/', method: 'HEAD' }).reply(405, '');
		mockPool.intercept({ path: '/', method: 'GET' }).reply(200, '');
		const results = await check({ path: 'test/fixtures/basic' });
		assert.ok(results.passed);
	});

	it('should only follow links on the same origin domain', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		const fileContent = fs.readFileSync(
			path.resolve('test/fixtures/baseurl/index.html'),
			'utf8',
		);
		mockPool
			.intercept({ path: '/', method: 'GET' })
			.reply(200, fileContent, { headers: { 'content-type': 'text/html' } });

		const mockPool2 = mockAgent.get('http://example.invalid.br');
		mockPool2.intercept({ path: '/deep.html', method: 'HEAD' }).reply(200, '');

		const results = await check({
			path: 'http://example.invalid',
			recurse: true,
		});
		assert.strictEqual(results.links.length, 2);
		assert.ok(results.passed);
	});

	it('should not attempt to validate preconnect or prefetch urls', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool.intercept({ path: '/site.css', method: 'HEAD' }).reply(200, '');
		mockPool.intercept({ path: '/mixed.css', method: 'HEAD' }).reply(200, '');
		const results = await check({ path: 'test/fixtures/prefetch' });
		assert.ok(results.passed);
		assert.strictEqual(results.links.length, 3);
	});

	it('should attempt a GET request if a HEAD request fails on external links', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool.intercept({ path: '/', method: 'HEAD' }).reply(403, '');
		mockPool.intercept({ path: '/', method: 'GET' }).reply(200, '');
		const results = await check({ path: 'test/fixtures/basic' });
		assert.ok(results.passed);
	});

	it('should support a configurable timeout', async () => {
		// No mock needed - the request will timeout before any response
		const results = await check({
			path: 'test/fixtures/basic',
			timeout: 1,
		});
		assert.ok(!results.passed);
	});

	it('should handle markdown', async () => {
		const results = await check({
			path: 'test/fixtures/markdown/README.md',
			markdown: true,
		});
		assert.strictEqual(results.links.length, 3);
		assert.ok(results.passed);
	});

	it('should throw an error if you pass server-root and an http based path', async () => {
		await expect(() =>
			check({
				path: 'https://jbeckwith.com',
				serverRoot: process.cwd(),
			}),
		).rejects.toThrow(/cannot be defined/);
	});

	it('should allow overriding the server root', async () => {
		const results = await check({
			serverRoot: 'test/fixtures/markdown',
			path: 'README.md',
		});
		assert.strictEqual(results.links.length, 3);
		assert.ok(results.passed);
	});

	it('should allow overriding the server root with a trailing slash', async () => {
		const results = await check({
			serverRoot: 'test/fixtures/markdown/',
			path: 'README.md',
		});
		assert.strictEqual(results.links.length, 3);
		assert.ok(results.passed);
	});

	it('should accept multiple filesystem paths', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool.intercept({ path: '/', method: 'HEAD' }).reply(200, '');
		const results = await check({
			path: ['test/fixtures/basic', 'test/fixtures/image'],
		});
		assert.strictEqual(results.passed, false);
		assert.strictEqual(results.links.length, 6);
	});

	it('should accept multiple absolute file paths in the same directory', async () => {
		const inputPaths = [
			path.resolve('test/fixtures/srcset/_site/foo.html'),
			path.resolve('test/fixtures/srcset/_site/bar.html'),
		];
		const results = await check({ path: inputPaths });
		assert.ok(results.passed);
		assert.deepStrictEqual(
			results.links.map((link) => link.url).sort(),
			inputPaths.sort(),
		);
	});

	it('should accept multiple absolute file paths in different directories', async () => {
		const inputPaths = [
			path.resolve('test/fixtures/relative/ohai.html'),
			path.resolve('test/fixtures/server/test.html'),
		];
		const results = await check({ path: inputPaths });
		assert.ok(results.passed);
		assert.deepStrictEqual(
			results.links.map((link) => link.url).sort(),
			inputPaths.sort(),
		);
	});

	it('should accept an absolute glob that expands to multiple files', async () => {
		const results = await check({
			path: path.resolve('test/fixtures/srcset/_site/*.html'),
		});
		assert.ok(results.passed);
		assert.deepStrictEqual(results.links.map((link) => link.url).sort(), [
			path.resolve('test/fixtures/srcset/_site/bar.html'),
			path.resolve('test/fixtures/srcset/_site/foo.html'),
		]);
	});

	it('should accept mixed absolute and relative paths after glob expansion', async () => {
		const expectedPaths = [
			path.resolve('test/fixtures/srcset/_site/bar.html'),
			path.resolve('test/fixtures/srcset/_site/foo.html'),
		];
		const results = await check({
			path: [expectedPaths[1], 'test/fixtures/srcset/_site/b*.html'],
		});
		assert.ok(results.passed);
		assert.deepStrictEqual(
			results.links.map((link) => link.url).sort(),
			expectedPaths,
		);
	});

	it('should select the same root when an absolute directory comes first or last', async () => {
		const directoryPath = path.resolve('test/fixtures/redirect-recurse');
		const filePath = path.join(directoryPath, 'child-one/index.html');
		for (const inputPaths of [
			[directoryPath, filePath],
			[filePath, directoryPath],
		]) {
			const results = await check({ path: inputPaths });
			assert.ok(results.passed);
			assert.ok(
				results.links.some((link) =>
					link.url.endsWith(path.join('child-one', path.sep)),
				),
			);
		}
	});

	it('should not allow mixed local and remote paths', async () => {
		await expect(
			check({
				path: ['https://jbeckwith.com', 'test/fixtures/basic'],
			}),
		).rejects.toThrow(/cannot be mixed/);
	});

	it('should require at least one path', async () => {
		await expect(
			check({
				path: [],
			}),
		).rejects.toThrow(/At least one/);
	});

	it('should not pollute the original options after merge', async () => {
		const options: CheckOptions = Object.freeze({
			path: 'test/fixtures/basic',
		});
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool.intercept({ path: '/', method: 'HEAD' }).reply(200, '');
		const results = await check(options);
		assert.ok(results.passed);
		assert.strictEqual(options.serverRoot, undefined);
	});

	it('should accept multiple http paths', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		const indexContent = fs.readFileSync(
			'test/fixtures/local/index.html',
			'utf8',
		);
		const page2Content = fs.readFileSync(
			'test/fixtures/local/page2.html',
			'utf8',
		);
		mockPool.intercept({ path: '/', method: 'GET' }).reply(200, indexContent, {
			headers: { 'content-type': 'text/html; charset=UTF-8' },
		});
		mockPool
			.intercept({ path: '/page2.html', method: 'GET' })
			.reply(200, page2Content, {
				headers: { 'content-type': 'text/html; charset=UTF-8' },
			});

		const mockPool2 = mockAgent.get('http://fake2.local');
		mockPool2.intercept({ path: '/', method: 'GET' }).reply(200, indexContent, {
			headers: { 'content-type': 'text/html; charset=UTF-8' },
		});
		mockPool2
			.intercept({ path: '/page2.html', method: 'GET' })
			.reply(200, page2Content, {
				headers: { 'content-type': 'text/html; charset=UTF-8' },
			});

		const results = await check({
			path: ['http://example.invalid', 'http://fake2.local'],
		});
		assert.ok(results.passed);
	});

	it('should print debug information when the env var is set', async () => {
		vi.stubEnv('LINKINATOR_DEBUG', 'true');
		const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
		const results = await check({
			path: 'test/fixtures/markdown/README.md',
		});
		assert.ok(results.passed);
		assert.strictEqual(consoleSpy.mock.calls.length, 1);
	});

	it('should respect globs', async () => {
		const results = await check({
			path: 'test/fixtures/markdown/**/*.md',
		});
		assert.ok(results.passed);
		// Expected results:
		// 1. README.md (starting page)
		// 2. LICENSE.md (starting page)
		// 3. deep/deep.md (starting page)
		// 4. unlinked.md (starting page)
		// 5. boo.jpg (from README.md)
		// 6. mailto link (from LICENSE.md)
		// Note: LICENSE.md is NOT reported again from README.md, unlinked.md,
		// and deep/deep.md since it's an OK link (only broken links are
		// reported for all parents to avoid result inflation)
		assert.strictEqual(results.links.length, 6);
		const licenseLinks = results.links.filter((x) =>
			x.url.endsWith('LICENSE.md'),
		);
		assert.strictEqual(licenseLinks.length, 1);
		assert.ok(licenseLinks[0].url, 'test/fixtures/markdown/LICENSE.md');
	});

	it('should autoscan markdown if specifically in path', async () => {
		const results = await check({
			path: 'test/fixtures/markdown/README.md',
		});
		assert.ok(results.passed);
		assert.strictEqual(results.links.length, 3);
	});

	it('should autoscan mdx files in a repo scan', async () => {
		const results = await check({
			path: 'test/fixtures/mdx-repo/**/*.mdx',
		});
		assert.ok(results.passed);
		assert.strictEqual(results.links.length, 3);
		assert.strictEqual(
			results.links.filter((x) => x.url.endsWith('guide.mdx')).length,
			1,
		);
		assert.strictEqual(
			results.links.filter((x) => x.url.endsWith('LICENSE.md')).length,
			1,
		);
	});

	it('should throw if a glob provides no paths to scan', async () => {
		await expect(
			check({
				path: 'test/fixtures/basic/*.md',
			}),
		).rejects.toThrow(/returned 0 results/);
	});

	it('should send Node.js default User-Agent by default', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		const indexContent = fs.readFileSync(
			'test/fixtures/local/index.html',
			'utf8',
		);
		const page2Content = fs.readFileSync(
			'test/fixtures/local/page2.html',
			'utf8',
		);
		mockPool
			.intercept({
				path: '/',
				method: 'GET',
				headers: (headers) => {
					// Verify Node.js default User-Agent is sent (not a browser UA)
					return headers['user-agent'] === 'node';
				},
			})
			.reply(200, indexContent, {
				headers: { 'content-type': 'text/html; charset=UTF-8' },
			});
		mockPool
			.intercept({
				path: '/page2.html',
				method: 'GET',
				headers: (headers) => {
					return headers['user-agent'] === 'node';
				},
			})
			.reply(200, page2Content, {
				headers: { 'content-type': 'text/html; charset=UTF-8' },
			});

		const results = await check({
			path: 'http://example.invalid',
		});
		assert.ok(results.passed);
	});

	it('should pass custom headers in requests', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool
			.intercept({
				path: '/',
				method: 'HEAD',
				headers: (headers) => {
					// Verify that custom headers are present
					return (
						headers['x-my-header'] === 'my-value' &&
						headers.authorization === 'Bearer token123'
					);
				},
			})
			.reply(200, '');
		const results = await check({
			path: 'test/fixtures/basic',
			headers: {
				'X-My-Header': 'my-value',
				Authorization: 'Bearer token123',
			},
		});
		assert.ok(results.passed);
	});

	it('should merge custom headers with User-Agent when provided', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool
			.intercept({
				path: '/',
				method: 'HEAD',
				headers: (headers) => {
					// Verify that both User-Agent and custom headers are present
					return (
						headers['user-agent']?.includes('Mozilla') &&
						headers['x-custom'] === 'test-value'
					);
				},
			})
			.reply(200, '');
		const results = await check({
			path: 'test/fixtures/basic',
			userAgent: DEFAULT_USER_AGENT,
			headers: {
				'X-Custom': 'test-value',
			},
		});
		assert.ok(results.passed);
	});

	it('should pass headers in GET fallback requests', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		// First HEAD request returns 405
		mockPool
			.intercept({
				path: '/',
				method: 'HEAD',
			})
			.reply(405, '');
		// GET fallback should also have custom headers
		mockPool
			.intercept({
				path: '/',
				method: 'GET',
				headers: (headers) => {
					return headers['x-fallback-test'] === 'fallback-value';
				},
			})
			.reply(200, '');
		const results = await check({
			path: 'test/fixtures/basic',
			headers: {
				'X-Fallback-Test': 'fallback-value',
			},
		});
		assert.ok(results.passed);
	});

	it('should allow custom User-Agent override', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool
			.intercept({
				path: '/',
				method: 'HEAD',
				headers: (headers) => {
					// Custom User-Agent should override the default
					return headers['user-agent'] === 'CustomBot/1.0';
				},
			})
			.reply(200, '');
		const results = await check({
			path: 'test/fixtures/basic',
			userAgent: 'CustomBot/1.0',
		});
		assert.ok(results.passed);
	});

	it('should apply custom User-Agent headers case-insensitively', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool
			.intercept({
				path: '/',
				method: 'HEAD',
				headers: (headers) =>
					headers['user-agent'] === 'HeaderCrawler/6.6' &&
					headers['x-custom'] === 'preserved',
			})
			.reply(200, '');
		const results = await check({
			path: 'test/fixtures/basic',
			userAgent: 'OptionCrawler/5.5',
			headers: {
				'uSeR-aGeNt': 'HeaderCrawler/6.6',
				'X-Custom': 'preserved',
			},
		});
		assert.ok(results.passed);
	});

	it('should surface call stacks on failures in the API', async () => {
		const results = await check({
			path: 'http://example.invalid',
		});
		assert.ok(!results.passed);
		const failureDetails = results.links[0].failureDetails;
		if (!failureDetails || failureDetails.length === 0) {
			assert.fail('unexpected failure details');
		}
		const error = failureDetails[0] as Error;
		// MockAgent returns 'fetch failed' or similar error messages
		assert.ok(error.message.length > 0);
	});

	it('should respect server root with globs', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool.intercept({ path: '/doll1', method: 'GET' }).reply(200, '');
		mockPool.intercept({ path: '/doll2', method: 'GET' }).reply(200, '');
		const results = await check({
			serverRoot: 'test/fixtures/nested',
			path: '*/*.html',
		});
		assert.strictEqual(results.links.length, 4);
		assert.ok(results.passed);
	});

	it('should respect absolute server root', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool.intercept({ path: '/doll1', method: 'GET' }).reply(200, '');
		mockPool.intercept({ path: '/doll2', method: 'GET' }).reply(200, '');
		const results = await check({
			serverRoot: path.resolve('test/fixtures/nested'),
			path: '*/*.html',
		});
		assert.strictEqual(results.links.length, 4);
		assert.ok(results.passed);
	});

	it('should scan links in <meta content="URL"> tags', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool.intercept({ path: '/', method: 'HEAD' }).reply(200, '');
		const results = await check({ path: 'test/fixtures/twittercard' });
		assert.ok(results.passed);
		assert.strictEqual(results.links.length, 2);
	});

	it('should support directory index', async () => {
		const results = await check({
			path: 'test/fixtures/directoryIndex/README.md',
			directoryListing: true,
		});
		assert.ok(results.passed);
		assert.strictEqual(results.links.length, 3);
	});

	it('should disabling directory index by default', async () => {
		const results = await check({
			path: 'test/fixtures/directoryIndex/README.md',
		});
		assert.ok(!results.passed);
		assert.strictEqual(results.links.length, 3);
	});

	it('should provide a relative path in the results', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool.intercept({ path: '/', method: 'HEAD' }).reply(200, '');
		const results = await check({ path: 'test/fixtures/basic' });
		assert.strictEqual(results.links.length, 2);
		const [rootLink, fakeLink] = results.links;
		assert.strictEqual(rootLink.url, path.join('test', 'fixtures', 'basic'));
		assert.strictEqual(fakeLink.url, 'http://example.invalid/');
	});

	it('should provide a server root relative path in the results', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool.intercept({ path: '/', method: 'HEAD' }).reply(200, '');
		const results = await check({
			path: '.',
			serverRoot: 'test/fixtures/basic',
		});
		assert.strictEqual(results.links.length, 2);
		const [rootLink, fakeLink] = results.links;
		assert.strictEqual(rootLink.url, `.${path.sep}`);
		assert.strictEqual(fakeLink.url, 'http://example.invalid/');
	});

	it('should rewrite urls', async () => {
		const results = await check({
			path: 'test/fixtures/rewrite/README.md',
			urlRewriteExpressions: [
				{
					pattern: /NOTLICENSE\.[a-z]+/,
					replacement: 'LICENSE.md',
				},
			],
		});
		assert.ok(results.passed);
	});

	it('should report malformed links as broken', async () => {
		const results = await check({ path: 'test/fixtures/malformed' });
		assert.ok(!results.passed);
		assert.strictEqual(
			results.links.filter((x) => x.state === LinkState.BROKEN).length,
			1,
		);
	});

	it('should handle comma separated srcset', async () => {
		const results = await check({ path: 'test/fixtures/srcset' });
		assert.ok(results.passed);
	});

	it('should extract URLs from meta refresh tags', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool.intercept({ path: '/redirected', method: 'HEAD' }).reply(200, '');
		mockPool.intercept({ path: '/delayed', method: 'HEAD' }).reply(200, '');
		mockPool.intercept({ path: '/uppercase', method: 'HEAD' }).reply(200, '');
		mockPool
			.intercept({ path: '/quoted-target', method: 'HEAD' })
			.reply(200, '');
		const results = await check({ path: 'test/fixtures/metarefresh' });
		assert.ok(results.passed);
		// Should find 4 meta refresh URLs
		const metaRefreshLinks = results.links.filter((link) =>
			link.url?.includes('example.invalid'),
		);
		assert.strictEqual(metaRefreshLinks.length, 4);
	});

	it('should extract URLs from inline CSS in style attributes and tags when checkCss is enabled', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		// Mock all CSS-related URLs
		mockPool.intercept({ path: '/div-bg.jpg', method: 'HEAD' }).reply(200, '');
		mockPool.intercept({ path: '/bg1.png', method: 'HEAD' }).reply(200, '');
		mockPool.intercept({ path: '/bg2.png', method: 'HEAD' }).reply(200, '');
		mockPool
			.intercept({ path: '/bg-inline.jpg', method: 'HEAD' })
			.reply(200, '');
		mockPool
			.intercept({ path: '/header-bg.png', method: 'HEAD' })
			.reply(200, '');
		mockPool
			.intercept({ path: '/imported.css', method: 'HEAD' })
			.reply(200, '');
		mockPool
			.intercept({ path: '/imported2.css', method: 'HEAD' })
			.reply(200, '');
		mockPool
			.intercept({ path: '/regular-link', method: 'HEAD' })
			.reply(200, '');

		const results = await check({ path: 'test/fixtures/css', checkCss: true });
		assert.ok(results.passed);

		// Count URLs extracted from inline styles
		const inlineStyleUrls = results.links.filter((link) =>
			link.url?.includes('example.invalid'),
		);

		// Should find at least:
		// - div-bg.jpg (inline style attribute)
		// - bg1.png, bg2.png (multiple backgrounds in style attribute)
		// - bg-inline.jpg (style tag)
		// - header-bg.png (style tag)
		// - imported.css, imported2.css (@import in style tag)
		// - regular-link (regular anchor)
		assert.ok(
			inlineStyleUrls.length >= 8,
			`Expected at least 8 URLs from inline styles, found ${inlineStyleUrls.length}`,
		);
	});

	it('should NOT extract URLs from inline CSS when checkCss is disabled', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool
			.intercept({ path: '/regular-link', method: 'HEAD' })
			.reply(200, '');

		const results = await check({ path: 'test/fixtures/css', checkCss: false });
		assert.ok(results.passed);

		// Count URLs extracted - should only find regular link, not CSS URLs
		const exampleInvalidUrls = results.links.filter((link) =>
			link.url?.includes('example.invalid'),
		);

		// Should only find the regular anchor link, not CSS URLs
		assert.strictEqual(
			exampleInvalidUrls.length,
			1,
			`Expected only 1 URL (regular link), found ${exampleInvalidUrls.length}`,
		);
	});

	it('should handle encoded urls', async () => {
		const results = await check({
			serverRoot: 'test/fixtures/urlpatterns',
			path: 'index.html',
		});
		assert.ok(results.passed);
	});

	it('should accept a custom user agent', async () => {
		const userAgent = 'linkinator-test';
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool
			.intercept({
				path: '/',
				method: 'HEAD',
				headers: { 'user-agent': userAgent },
			})
			.reply(200, '');
		const results = await check({ path: 'test/fixtures/basic', userAgent });
		assert.ok(results.passed);
	});

	it('should skip Cloudflare bot protection (403 with cf-mitigated)', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		// Simulate Cloudflare bot protection response
		mockPool.intercept({ path: '/', method: 'HEAD' }).reply(403, '', {
			headers: {
				'cf-mitigated': 'challenge',
				server: 'cloudflare',
			},
		});
		const results = await check({ path: 'test/fixtures/basic' });
		// Should pass because Cloudflare 403 with cf-mitigated is skipped, not broken
		assert.ok(results.passed);
		assert.strictEqual(
			results.links.filter((x) => x.state === LinkState.SKIPPED).length,
			1,
		);
		const skippedLink = results.links.find(
			(x) => x.state === LinkState.SKIPPED,
		);
		assert.strictEqual(skippedLink?.status, 403);
	});

	it('should check alternate and canonical link tags', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool.intercept({ path: '/', method: 'HEAD' }).reply(200, '');
		mockPool.intercept({ path: '/es', method: 'HEAD' }).reply(200, '');
		const results = await check({ path: 'test/fixtures/alternate' });
		assert.ok(results.passed);
		// Should check: 1 page + 2 unique URLs (http://example.invalid/ and /es) = 3 total
		// Note: The 4 link tags contain only 2 unique URLs since canonical and some alternates point to /
		assert.strictEqual(results.links.length, 3);
		assert.strictEqual(
			results.links.filter((x) => x.state === LinkState.OK).length,
			3,
		);
	});

	it('should report broken links for all parent pages', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		mockPool.intercept({ path: '/broken123', method: 'HEAD' }).reply(404, '');
		mockPool.intercept({ path: '/broken456', method: 'HEAD' }).reply(404, '');
		mockPool.intercept({ path: '/broken789', method: 'HEAD' }).reply(404, '');
		const results = await check({
			path: [
				'test/fixtures/repeated-broken-link/pageA.html',
				'test/fixtures/repeated-broken-link/pageB.html',
			],
			concurrency: 1,
		});
		assert.ok(!results.passed);

		// We should have 6 results: 2 pages + 4 broken links (broken123 appears twice)
		// pageA.html with parent undefined
		// pageB.html with parent undefined
		// broken123 with parent pageA.html
		// broken456 with parent pageA.html
		// broken123 with parent pageB.html (this is the key - same broken link, different parent)
		// broken789 with parent pageB.html
		assert.strictEqual(results.links.length, 6);

		// Check that broken123 appears twice with different parents
		const broken123Links = results.links.filter(
			(x) => x.url === 'http://example.invalid/broken123',
		);
		assert.strictEqual(broken123Links.length, 2);

		const parents = broken123Links.map((x) => x.parent).sort();
		assert.ok(
			parents[0]?.includes('pageA.html'),
			'broken123 should be reported for pageA.html',
		);
		assert.ok(
			parents[1]?.includes('pageB.html'),
			'broken123 should be reported for pageB.html',
		);

		const displayTexts = broken123Links.map((x) => x.displayText).sort();
		expect(displayTexts).toEqual([
			'Broken Link 123 from A',
			'Broken Link 123 from B',
		]);
	});

	it('should resolve relative links correctly when URL has trailing slash', async () => {
		const mockPool = mockAgent.get('http://example.invalid');
		// Test that when a URL has a trailing slash, relative links like ../../manage/api-keys
		// are resolved correctly relative to that directory
		const htmlContent = `
			<html>
				<body>
					<a href="../../manage/api-keys">API Keys</a>
					<a href="../../manage/branches/">Branches</a>
				</body>
			</html>
		`;
		mockPool
			.intercept({
				path: '/docs/reference/api-reference/',
				method: 'GET',
			})
			.reply(200, htmlContent, {
				headers: { 'content-type': 'text/html' },
			});
		mockPool
			.intercept({ path: '/docs/manage/api-keys', method: 'HEAD' })
			.reply(200, '');
		mockPool
			.intercept({ path: '/docs/manage/branches/', method: 'HEAD' })
			.reply(200, '');

		const results = await check({
			path: 'http://example.invalid/docs/reference/api-reference/',
			recurse: true,
		});

		assert.ok(results.passed, 'All links should be valid');
		// Should find: the page itself + 2 relative links
		assert.strictEqual(results.links.length, 3);
		// Verify the links were resolved correctly relative to the trailing slash URL
		const apiKeysLink = results.links.find((x) =>
			x.url.includes('manage/api-keys'),
		);
		assert.ok(
			apiKeysLink,
			'Should find the api-keys link resolved relative to trailing slash',
		);
	});

	it('should resolve clean URLs when enabled', async () => {
		// Test with cleanUrls enabled
		const results = await check({
			path: 'test/fixtures/server/clean-urls',
			recurse: true,
			cleanUrls: true,
		});

		assert.ok(
			results.passed,
			'All links should be valid with cleanUrls enabled',
		);
		// Should find: index.html (root) + about + contact (relative paths)
		// Match flexibly for cross-platform compatibility
		const aboutLink = results.links.find(
			(x) => x.url.includes('about') && !x.url.includes('about.html'),
		);
		assert.ok(aboutLink, 'Should find the about link');
		assert.strictEqual(
			aboutLink?.state,
			LinkState.OK,
			'about should resolve to about.html',
		);

		const contactLink = results.links.find(
			(x) => x.url.includes('contact') && !x.url.includes('contact.html'),
		);
		assert.ok(contactLink, 'Should find the contact link');
		assert.strictEqual(
			contactLink?.state,
			LinkState.OK,
			'contact should resolve to contact.html',
		);
	});

	it('should NOT resolve clean URLs when disabled', async () => {
		// Test with cleanUrls disabled (default behavior)
		const results = await check({
			path: 'test/fixtures/server/clean-urls',
			recurse: true,
			cleanUrls: false,
		});

		assert.ok(!results.passed, 'Should fail with cleanUrls disabled');
		// The about link should be broken (can't find about.html without cleanUrls)
		// Match flexibly for cross-platform compatibility
		const aboutLink = results.links.find(
			(x) => x.url.includes('about') && !x.url.includes('about.html'),
		);
		assert.ok(aboutLink, 'Should find the about link');
		assert.strictEqual(
			aboutLink?.state,
			LinkState.BROKEN,
			'about should be broken without cleanUrls',
		);
	});

	it('should resolve relative URLs from extensionless documents like a browser', async () => {
		const mockPool = mockAgent.get('http://example.invalid');

		const htmlContent = `
			<html>
				<body>
					<a href="../styling/compact.html">Relative parent link</a>
				</body>
			</html>
		`;

		mockPool
			.intercept({
				path: '/examples/basic/zero_configuration',
				method: 'GET',
			})
			.reply(200, htmlContent, {
				headers: { 'content-type': 'text/html' },
			});

		mockPool
			.intercept({ path: '/examples/styling/compact.html', method: 'GET' })
			.reply(200, '');

		const results = await check({
			path: 'http://example.invalid/examples/basic/zero_configuration',
			recurse: true,
		});

		assert.ok(results.passed, 'All links should be valid');
		const compactLink = results.links.find((x) =>
			x.url.includes('compact.html'),
		);
		assert.ok(compactLink, 'Should find the compact link');
		assert.strictEqual(
			compactLink?.url,
			'http://example.invalid/examples/styling/compact.html',
		);
		assert.strictEqual(
			compactLink?.state,
			LinkState.OK,
			'compact link should be OK',
		);
	});
});
