import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, assert, describe, it } from 'vitest';
import {
	check,
	LinkChecker,
	type LinkResult,
	LinkState,
} from '../src/index.js';

describe('concurrency', () => {
	let server: http.Server | undefined;

	afterEach(async () => {
		if (server) {
			await new Promise<void>((resolve, reject) => {
				server?.close((error) => (error ? reject(error) : resolve()));
			});
			server = undefined;
		}
	});

	it('limits concurrent HTTP requests end to end', async () => {
		let activeRequests = 0;
		let maxActiveRequests = 0;

		server = http.createServer(async (request, response) => {
			activeRequests++;
			maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
			try {
				if (request.url === '/') {
					response.setHeader('content-type', 'text/html');
					response.end(
						Array.from(
							{ length: 12 },
							(_, index) => `<a href="/${index + 1}">link</a>`,
						).join('\n'),
					);
					return;
				}

				await new Promise((resolve) => setTimeout(resolve, 25));
				response.writeHead(200).end();
			} finally {
				activeRequests--;
			}
		});

		await new Promise<void>((resolve, reject) => {
			server?.once('error', reject).listen(0, '127.0.0.1', resolve);
		});
		const { port } = server.address() as AddressInfo;

		const results = await check({
			path: `http://127.0.0.1:${port}/`,
			concurrency: 3,
		});

		assert.ok(results.passed);
		assert.strictEqual(results.links.length, 13);
		assert.strictEqual(maxActiveRequests, 3);
	});

	it('limits concurrent starting URLs end to end', async () => {
		let activeRequests = 0;
		let maxActiveRequests = 0;

		server = http.createServer(async (_request, response) => {
			activeRequests++;
			maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
			try {
				await new Promise((resolve) => setTimeout(resolve, 25));
				response.writeHead(200, { 'content-type': 'text/plain' }).end();
			} finally {
				activeRequests--;
			}
		});

		await new Promise<void>((resolve, reject) => {
			server?.once('error', reject).listen(0, '127.0.0.1', resolve);
		});
		const { port } = server.address() as AddressInfo;

		const results = await check({
			path: Array.from(
				{ length: 12 },
				(_, index) => `http://127.0.0.1:${port}/${index + 1}`,
			),
			concurrency: 3,
		});

		assert.ok(results.passed);
		assert.strictEqual(results.links.length, 12);
		assert.strictEqual(maxActiveRequests, 3);
	});

	it('limits concurrent HTTP requests per host across multiple hosts', async () => {
		const activeByHost = new Map<string, number>();
		const maxByHost = new Map<string, number>();
		let activeTotal = 0;
		let maxTotal = 0;

		const createSlowServer = (name: string) =>
			http.createServer(async (_request, response) => {
				const count = (activeByHost.get(name) ?? 0) + 1;
				activeByHost.set(name, count);
				maxByHost.set(name, Math.max(maxByHost.get(name) ?? 0, count));
				activeTotal++;
				maxTotal = Math.max(maxTotal, activeTotal);
				try {
					await new Promise((resolve) => setTimeout(resolve, 40));
					response.writeHead(200, { 'content-type': 'text/plain' }).end();
				} finally {
					activeByHost.set(name, (activeByHost.get(name) ?? 1) - 1);
					activeTotal--;
				}
			});

		const serverA = createSlowServer('a');
		const serverB = createSlowServer('b');
		try {
			await new Promise<void>((resolve, reject) => {
				serverA.once('error', reject).listen(0, '127.0.0.1', resolve);
			});
			await new Promise<void>((resolve, reject) => {
				serverB.once('error', reject).listen(0, '127.0.0.1', resolve);
			});
			const portA = (serverA.address() as AddressInfo).port;
			const portB = (serverB.address() as AddressInfo).port;

			const urls = [
				...Array.from(
					{ length: 4 },
					(_, i) => `http://127.0.0.1:${portA}/${i}`,
				),
				...Array.from(
					{ length: 4 },
					(_, i) => `http://127.0.0.1:${portB}/${i}`,
				),
			];

			const results = await check({
				path: urls,
				concurrency: 4,
				hostConcurrency: 1,
			});

			assert.ok(results.passed);
			assert.strictEqual(results.links.length, 8);
			assert.strictEqual(maxByHost.get('a'), 1);
			assert.strictEqual(maxByHost.get('b'), 1);
			assert.strictEqual(maxTotal, 2);

			activeByHost.clear();
			maxByHost.clear();
			activeTotal = 0;
			maxTotal = 0;
			const higherResults = await check({
				path: urls,
				concurrency: 4,
				hostConcurrency: 2,
			});
			assert.ok(higherResults.passed);
			assert.strictEqual(higherResults.links.length, 8);
			assert.strictEqual(maxByHost.get('a'), 2);
			assert.strictEqual(maxByHost.get('b'), 2);
			assert.strictEqual(maxTotal, 4);
		} finally {
			await Promise.all([
				new Promise<void>((resolve, reject) =>
					serverA.close((error) => (error ? reject(error) : resolve())),
				),
				new Promise<void>((resolve, reject) =>
					serverB.close((error) => (error ? reject(error) : resolve())),
				),
			]);
		}
	});

	it('aborts queued sitemap waiters blocked by hostConcurrency when a sibling fails', async () => {
		const failServer = http.createServer((_request, response) => {
			response.writeHead(500).end('boom');
		});
		const slowServer = http.createServer(async (_request, response) => {
			await new Promise((resolve) => setTimeout(resolve, 60));
			response.setHeader('content-type', 'application/xml');
			response.end('<urlset></urlset>');
		});
		try {
			await new Promise<void>((resolve, reject) => {
				failServer.once('error', reject).listen(0, '127.0.0.1', resolve);
			});
			await new Promise<void>((resolve, reject) => {
				slowServer.once('error', reject).listen(0, '127.0.0.1', resolve);
			});
			const failOrigin = `http://127.0.0.1:${(failServer.address() as AddressInfo).port}`;
			const slowOrigin = `http://127.0.0.1:${(slowServer.address() as AddressInfo).port}`;

			let thrown: unknown;
			try {
				await check({
					path: `${failOrigin}/`,
					sitemap: [
						`${slowOrigin}/slow.xml`,
						`${slowOrigin}/waiting.xml`,
						`${failOrigin}/fail.xml`,
					],
					concurrency: 3,
					hostConcurrency: 1,
				});
			} catch (error) {
				thrown = error;
			}
			assert.instanceOf(thrown, Error);
			assert.match((thrown as Error).message, /500/);
		} finally {
			await Promise.all([
				new Promise<void>((resolve, reject) =>
					failServer.close((error) => (error ? reject(error) : resolve())),
				),
				new Promise<void>((resolve, reject) =>
					slowServer.close((error) => (error ? reject(error) : resolve())),
				),
			]);
		}
	});

	it('applies hostConcurrency to the rewritten target host', async () => {
		let active = 0;
		let maxActive = 0;

		server = http.createServer(async (_request, response) => {
			active++;
			maxActive = Math.max(maxActive, active);
			try {
				await new Promise((resolve) => setTimeout(resolve, 35));
				response.writeHead(200, { 'content-type': 'text/plain' }).end();
			} finally {
				active--;
			}
		});
		await new Promise<void>((resolve, reject) => {
			server?.once('error', reject).listen(0, '127.0.0.1', resolve);
		});
		const { port } = server.address() as AddressInfo;

		const results = await check({
			path: [
				`http://host-one.invalid/1`,
				`http://host-two.invalid/2`,
				`http://host-three.invalid/3`,
			],
			concurrency: 3,
			hostConcurrency: 1,
			urlRewriteExpressions: [
				{
					pattern: /http:\/\/host-[a-z]+\.invalid/,
					replacement: `http://127.0.0.1:${port}`,
				},
			],
		});

		assert.ok(results.passed);
		assert.strictEqual(results.links.length, 3);
		assert.strictEqual(maxActive, 1);
	});

	for (const status of [200, 404]) {
		for (const concurrency of [1, 2, 5]) {
			it(`drains duplicate reports and cycles with status ${status}, concurrency ${concurrency}`, async () => {
				const requests = new Map<string, number>();
				server = http.createServer((request, response) => {
					const url = request.url as string;
					requests.set(url, (requests.get(url) ?? 0) + 1);
					response.setHeader('content-type', 'text/html');
					if (url === '/') {
						response.end(
							'<a href="/shared">root</a><a href="/a">a</a><a href="/b">b</a>',
						);
					} else if (url === '/shared') {
						response.writeHead(status).end();
					} else {
						const displayText = url === '/a' ? '/a' : '/b';
						response.end(
							`<a href="/shared">${displayText}</a><a href="/shared">same parent</a><a href="/">cycle</a>`,
						);
					}
				});
				await new Promise<void>((resolve, reject) => {
					server?.once('error', reject).listen(0, '127.0.0.1', resolve);
				});
				const { port } = server.address() as AddressInfo;
				const origin = `http://127.0.0.1:${port}`;
				const checker = new LinkChecker();
				const emitted: LinkResult[] = [];
				checker.on('link', (result) => emitted.push(result));
				const result = await checker.check({
					path: `${origin}/`,
					recurse: true,
					concurrency,
				});
				assert.deepStrictEqual(emitted, result.links);
				assert.strictEqual(result.passed, status === 200);
				assert.strictEqual(result.links.length, status === 200 ? 4 : 6);
				assert.deepStrictEqual([...requests.values()], [1, 1, 1, 1]);
				if (status === 404) {
					const broken = result.links.filter(
						(link) => link.state === LinkState.BROKEN,
					);
					assert.deepStrictEqual(broken.map((link) => link.parent).sort(), [
						`${origin}/`,
						`${origin}/a`,
						`${origin}/b`,
					]);
					assert.deepStrictEqual(
						broken.map((link) => link.displayText).sort(),
						['/a', '/b', 'root'],
					);
					assert.ok(broken.every((link) => link.status === 404));
				}
			});
		}

		it(`keeps crawling past a duplicate of a stalled ${status} response`, async () => {
			let stalledResponse: http.ServerResponse | undefined;
			let reachedHealthy: () => void;
			const healthyRequested = new Promise<void>((resolve) => {
				reachedHealthy = resolve;
			});
			server = http.createServer((request, response) => {
				response.setHeader('content-type', 'text/html');
				switch (request.url) {
					case '/':
						response.end(
							'<a href="/stalled">original</a><a href="/page">page</a>',
						);
						break;
					case '/page':
						response.end(
							'<a href="/stalled">duplicate</a><a href="/healthy">healthy</a>',
						);
						break;
					case '/stalled':
						stalledResponse = response;
						break;
					case '/healthy':
						reachedHealthy();
						response.end();
				}
			});
			await new Promise<void>((resolve, reject) => {
				server?.once('error', reject).listen(0, '127.0.0.1', resolve);
			});
			const { port } = server.address() as AddressInfo;
			const origin = `http://127.0.0.1:${port}`;
			const checker = new LinkChecker();
			const emitted: string[] = [];
			checker.on('link', (result) => emitted.push(result.url));
			const scan = checker.check({
				path: `${origin}/`,
				recurse: true,
				concurrency: 2,
			});
			let timer: NodeJS.Timeout | undefined;
			try {
				await Promise.race([
					healthyRequested,
					new Promise<never>((_, reject) => {
						timer = setTimeout(
							() => reject(new Error('Duplicate check blocked healthy URL')),
							2000,
						);
					}),
				]);
			} finally {
				clearTimeout(timer);
				stalledResponse?.writeHead(status).end();
				await scan;
			}
			const results = await scan;
			const stalled = results.links.filter(
				(result) => result.url === `${origin}/stalled`,
			);
			assert.strictEqual(results.passed, status === 200);
			assert.strictEqual(stalled.length, status === 200 ? 1 : 2);
			assert.strictEqual(emitted.length, results.links.length);
			if (status === 404) {
				assert.deepStrictEqual(
					stalled.map(({ parent, displayText, state }) => ({
						parent,
						displayText,
						state,
					})),
					[
						{
							parent: `${origin}/`,
							displayText: 'original',
							state: LinkState.BROKEN,
						},
						{
							parent: `${origin}/page`,
							displayText: 'duplicate',
							state: LinkState.BROKEN,
						},
					],
				);
			}
		});
	}
});
