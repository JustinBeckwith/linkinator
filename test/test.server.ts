import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fetch as undiciFetch } from 'undici';
import { afterAll, assert, beforeAll, describe, it } from 'vitest';
import { startWebServer, stopWebServer } from '../src/server.js';

describe('server', () => {
	let server: Server;
	let rootUrl: string;
	const contents = fs.readFileSync('test/fixtures/server/index.html', 'utf8');
	beforeAll(async () => {
		server = await startWebServer({
			directoryListing: true,
			markdown: true,
			root: 'test/fixtures/server',
		});
		const addr = server.address() as AddressInfo;
		rootUrl = `http://127.0.0.1:${addr.port}`;
	});
	afterAll(async () => {
		await stopWebServer(server);
	});

	it('should serve basic file', async () => {
		const url = rootUrl;
		const response = await undiciFetch(url);
		const data = await response.text();
		assert.strictEqual(data, contents);
		const expectedContentType = 'text/html';
		assert.strictEqual(
			response.headers.get('content-type'),
			expectedContentType,
		);
	});

	it('should show a directory listing if asked nicely', async () => {
		const url = `${rootUrl}/bag/`;
		const response = await undiciFetch(url);
		const data = await response.text();
		const expected =
			'<html><body><ul><li><a href="bag.html">bag.html</a></li></ul></body></html>';
		assert.strictEqual(data, expected);
	});

	it('should serve correct mime type', async () => {
		const url = `${rootUrl}/script.js`;
		const response = await undiciFetch(url);
		const expectedContentType = 'text/javascript';
		assert.strictEqual(
			response.headers.get('content-type'),
			expectedContentType,
		);
	});

	it('should protect against path escape attacks', async () => {
		const url = `${rootUrl}/../../etc/passwd`;
		const response = await undiciFetch(url);
		assert.strictEqual(response.status, 404);
		assert.strictEqual(await response.text(), 'Not Found');
	});

	it('should not serve a sibling directory that shares the root name prefix', async () => {
		// %2f survives URL parsing, so this segment decodes to '../server-sibling/secret.txt'
		// and resolves to test/fixtures/server-sibling, which starts with the root's path.
		const fileResponse = await undiciFetch(
			`${rootUrl}/%2e%2e%2fserver-sibling%2fsecret.txt`,
		);
		assert.strictEqual(fileResponse.status, 500);
		assert.ok(!(await fileResponse.text()).includes('sibling secret'));

		const listingResponse = await undiciFetch(
			`${rootUrl}/%2e%2e%2fserver-sibling/`,
		);
		assert.strictEqual(listingResponse.status, 500);
		assert.ok(!(await listingResponse.text()).includes('secret.txt'));
	});

	it('should return a 404 for missing paths', async () => {
		const url = `${rootUrl}/does/not/exist`;
		const response = await undiciFetch(url);
		assert.strictEqual(response.status, 404);
		assert.strictEqual(await response.text(), 'Not Found');
	});

	it.each([
		['a stray percent sign', '100%.html'],
		['invalid UTF-8', '%FF.html'],
	])('should return 400 for a path containing %s', async (_, filename) => {
		const response = await undiciFetch(`${rootUrl}/${filename}`);
		assert.strictEqual(response.status, 400);
		assert.strictEqual(await response.text(), 'Bad Request');
	});

	it('should not leak filesystem details in 404 responses', async () => {
		const url = `${rootUrl}/does/not/exist`;
		const response = await undiciFetch(url);
		const data = await response.text();
		assert.strictEqual(response.status, 404);
		assert.strictEqual(data, 'Not Found');
		assert.ok(!data.includes('ENOENT'));
		assert.ok(!data.includes('does/not/exist'));
		assert.ok(!data.includes('test/fixtures/server'));
	});

	it('should bind the temporary server to loopback only', () => {
		const addr = server.address() as AddressInfo;
		assert.strictEqual(addr.address, '127.0.0.1');
	});

	it('should work with directories with a .', async () => {
		const url = `${rootUrl}/5.0/`;
		const response = await undiciFetch(url);
		const data = await response.text();
		assert.strictEqual(response.status, 200);
		assert.strictEqual(data, contents);
	});

	it('should ignore query strings', async () => {
		const url = `${rootUrl}/index.html?a=b`;
		const response = await undiciFetch(url);
		const data = await response.text();
		assert.strictEqual(response.status, 200);
		assert.strictEqual(data, contents);
	});

	it('should ignore query strings in a directory', async () => {
		const url = `${rootUrl}/?a=b`;
		const response = await undiciFetch(url);
		const data = await response.text();
		assert.strictEqual(response.status, 200);
		assert.strictEqual(data, contents);
	});

	it('should handle query strings when path requires redirect to directory', async () => {
		// This reproduces issue #595 - /checkout?services=setup-cctv
		// where /checkout is a directory that should redirect to /checkout/
		const url = `${rootUrl}/checkout?services=setup-cctv`;
		const redirectResponse = await undiciFetch(url, { redirect: 'manual' });
		assert.strictEqual(redirectResponse.status, 301);
		assert.strictEqual(
			redirectResponse.headers.get('location'),
			'/checkout/?services=setup-cctv',
		);
		assert.strictEqual(
			redirectResponse.headers.get('content-type'),
			'text/html; charset=UTF-8',
		);
		assert.strictEqual(
			await redirectResponse.text(),
			"<html><body>Redirectin'</body></html>",
		);

		const response = await undiciFetch(url);
		const data = await response.text();
		assert.strictEqual(response.status, 200);
		assert.strictEqual(
			response.url,
			`${rootUrl}/checkout/?services=setup-cctv`,
		);
		assert.strictEqual(data, '<html><body>Checkout page</body></html>');
	});

	it('should return a relative redirect for a directory without a query', async () => {
		const response = await undiciFetch(`${rootUrl}/checkout`, {
			redirect: 'manual',
		});

		assert.strictEqual(response.status, 301);
		assert.strictEqual(response.headers.get('location'), '/checkout/');
	});

	it('should preserve encoded query values in directory redirects', async () => {
		const response = await undiciFetch(
			`${rootUrl}/5.0?return=%2Fdocs%2Fapi&tag=one&tag=two`,
			{ redirect: 'manual' },
		);

		assert.strictEqual(response.status, 301);
		assert.strictEqual(
			response.headers.get('location'),
			'/5.0/?return=%2Fdocs%2Fapi&tag=one&tag=two',
		);
	});

	it('should not redirect a directory path that already has a slash', async () => {
		const response = await undiciFetch(`${rootUrl}/checkout/`, {
			redirect: 'manual',
		});

		assert.strictEqual(response.status, 200);
		assert.strictEqual(response.headers.get('location'), null);
		assert.strictEqual(
			await response.text(),
			'<html><body>Checkout page</body></html>',
		);
	});
});

describe('server directory listing with special file names', () => {
	let server: Server;
	let rootUrl: string;
	let root: string;

	beforeAll(async () => {
		// Created at runtime: names with " or < cannot be checked in (Windows).
		root = fs.mkdtempSync(path.join(os.tmpdir(), 'linkinator-listing-'));
		fs.writeFileSync(path.join(root, 'a&b.html'), 'ampersand');
		fs.writeFileSync(path.join(root, 'notes#1.html'), 'hash');
		if (process.platform !== 'win32') {
			fs.writeFileSync(path.join(root, 'a" data-x="<b>.html'), 'quote');
		}
		server = await startWebServer({ directoryListing: true, root });
		const addr = server.address() as AddressInfo;
		rootUrl = `http://127.0.0.1:${addr.port}`;
	});

	afterAll(async () => {
		await stopWebServer(server);
		fs.rmSync(root, { recursive: true, force: true });
	});

	it('should escape file names in the listing HTML', async () => {
		const data = await (await undiciFetch(`${rootUrl}/`)).text();
		assert.include(data, '<li><a href="a%26b.html">a&amp;b.html</a></li>');
		assert.include(data, '<li><a href="notes%231.html">notes#1.html</a></li>');
		if (process.platform !== 'win32') {
			assert.include(
				data,
				'<li><a href="a%22%20data-x%3D%22%3Cb%3E.html">a&quot; data-x=&quot;&lt;b&gt;.html</a></li>',
			);
			assert.notInclude(data, 'data-x="');
		}
	});

	it('should link to files that can be fetched', async () => {
		const data = await (await undiciFetch(`${rootUrl}/`)).text();
		const hrefs = [...data.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
		assert.isNotEmpty(hrefs);
		for (const href of hrefs) {
			const response = await undiciFetch(`${rootUrl}/${href}`);
			assert.strictEqual(response.status, 200, href);
		}
	});
});

describe('server with cleanUrls', () => {
	let server: Server;
	let rootUrl: string;

	beforeAll(async () => {
		server = await startWebServer({
			root: 'test/fixtures/server/clean-urls',
			cleanUrls: true,
		});
		const addr = server.address() as AddressInfo;
		rootUrl = `http://127.0.0.1:${addr.port}`;
	});

	afterAll(async () => {
		await stopWebServer(server);
	});

	it('should resolve extensionless URL to .html file', async () => {
		const url = `${rootUrl}/about`;
		const response = await undiciFetch(url);
		const data = await response.text();
		assert.strictEqual(response.status, 200);
		assert.strictEqual(
			data,
			'<html><body><h1>About Page</h1><a href="contact">Contact</a></body></html>\n',
		);
	});

	it('should resolve nested extensionless URL to .html file', async () => {
		const url = `${rootUrl}/contact`;
		const response = await undiciFetch(url);
		const data = await response.text();
		assert.strictEqual(response.status, 200);
		assert.strictEqual(
			data,
			'<html><body><h1>Contact Page</h1></body></html>\n',
		);
	});

	it('should still serve files with .html extension', async () => {
		const url = `${rootUrl}/about.html`;
		const response = await undiciFetch(url);
		const data = await response.text();
		assert.strictEqual(response.status, 200);
		assert.strictEqual(
			data,
			'<html><body><h1>About Page</h1><a href="contact">Contact</a></body></html>\n',
		);
	});

	it('should return 404 for non-existent extensionless URLs', async () => {
		const url = `${rootUrl}/nonexistent`;
		const response = await undiciFetch(url);
		assert.strictEqual(response.status, 404);
	});

	it('should serve index.html for root path', async () => {
		const url = `${rootUrl}/`;
		const response = await undiciFetch(url);
		const data = await response.text();
		assert.strictEqual(response.status, 200);
		assert.strictEqual(
			data,
			'<html><body><h1>Home Page</h1><a href="about">About</a></body></html>\n',
		);
	});

	it('should protect against path traversal with clean URLs', async () => {
		const url = `${rootUrl}/../../../etc/passwd`;
		const response = await undiciFetch(url);
		assert.strictEqual(response.status, 404);
	});
});

describe('server without cleanUrls', () => {
	let server: Server;
	let rootUrl: string;

	beforeAll(async () => {
		server = await startWebServer({
			root: 'test/fixtures/server/clean-urls',
			cleanUrls: false,
		});
		const addr = server.address() as AddressInfo;
		rootUrl = `http://127.0.0.1:${addr.port}`;
	});

	afterAll(async () => {
		await stopWebServer(server);
	});

	it('should NOT resolve extensionless URL when cleanUrls is disabled', async () => {
		const url = `${rootUrl}/about`;
		const response = await undiciFetch(url);
		assert.strictEqual(response.status, 404);
	});

	it('should still serve files with .html extension', async () => {
		const url = `${rootUrl}/about.html`;
		const response = await undiciFetch(url);
		const data = await response.text();
		assert.strictEqual(response.status, 200);
		assert.strictEqual(
			data,
			'<html><body><h1>About Page</h1><a href="contact">Contact</a></body></html>\n',
		);
	});
});

describe('server base path', () => {
	let server: Server;
	let rootUrl: string;
	beforeAll(async () => {
		server = await startWebServer({
			root: 'test/fixtures/server',
			basePath: '/v2',
		});
		const addr = server.address() as AddressInfo;
		rootUrl = `http://127.0.0.1:${addr.port}`;
	});
	afterAll(async () => {
		await stopWebServer(server);
	});

	it('serves a file under the base path from the local root', async () => {
		const response = await undiciFetch(`${rootUrl}/v2/`);
		assert.strictEqual(response.status, 200);
		assert.strictEqual(
			await response.text(),
			fs.readFileSync('test/fixtures/server/index.html', 'utf8'),
		);
	});

	it('does not serve the same file without the base path', async () => {
		const response = await undiciFetch(`${rootUrl}/`);
		assert.strictEqual(response.status, 404);
		await response.text();
	});
});

describe('server root containment', () => {
	let server: Server;
	let rootUrl: string;
	let temporaryDirectory: string;

	beforeAll(async () => {
		temporaryDirectory = fs.mkdtempSync(
			path.join(os.tmpdir(), 'linkinator-containment-'),
		);
		const root = path.join(temporaryDirectory, 'site');
		for (const name of ['site', 'site-private', 'other']) {
			fs.mkdirSync(path.join(temporaryDirectory, name));
			fs.writeFileSync(path.join(temporaryDirectory, name, 'notes.txt'), name);
			fs.writeFileSync(path.join(temporaryDirectory, name, 'page.html'), name);
		}
		fs.mkdirSync(path.join(root, '..allowed'));
		fs.writeFileSync(path.join(root, '..allowed', 'notes.txt'), 'allowed');
		server = await startWebServer({
			root,
			cleanUrls: true,
			directoryListing: true,
		});
		const addr = server.address() as AddressInfo;
		rootUrl = `http://127.0.0.1:${addr.port}`;
	});

	afterAll(async () => {
		if (server) await stopWebServer(server);
		fs.rmSync(temporaryDirectory, { recursive: true, force: true });
	});

	it.each([
		'/%2e%2e%2fsite-private%2fnotes.txt',
		'/%2e%2e%2fsite-private%2fpage',
		'/%2e%2e%2fsite-private/',
		'/%2e%2e%2fother%2fnotes.txt',
		'/%2e%2e%2f',
	])('should reject an encoded path outside the root: %s', async (pathname) => {
		const response = await undiciFetch(`${rootUrl}${pathname}`, {
			redirect: 'manual',
		});
		assert.strictEqual(response.status, 500);
		assert.strictEqual(await response.text(), '');
	});

	it('should not serve a sibling HTML file when the root is missing', async () => {
		const root = path.join(temporaryDirectory, 'missing');
		fs.writeFileSync(`${root}.html`, 'outside root');
		const missingRootServer = await startWebServer({ root, cleanUrls: true });
		try {
			const addr = missingRootServer.address() as AddressInfo;
			const response = await undiciFetch(
				`http://127.0.0.1:${addr.port}/%2e%2e%2fmissing`,
			);
			assert.strictEqual(response.status, 404);
			assert.strictEqual(await response.text(), 'Not Found');
		} finally {
			await stopWebServer(missingRootServer);
		}
	});

	it.skipIf(process.platform !== 'win32')(
		'should reject encoded Windows separators',
		async () => {
			const response = await undiciFetch(
				`${rootUrl}/%2e%2e%5csite-private%5cnotes.txt`,
			);
			assert.strictEqual(response.status, 500);
			assert.strictEqual(await response.text(), '');
		},
	);

	it.each([
		['/notes.txt', 'site'],
		['/page', 'site'],
		['/..allowed/notes.txt', 'allowed'],
	])('should still serve paths inside the root: %s', async (pathname, expected) => {
		const response = await undiciFetch(`${rootUrl}${pathname}`);
		assert.strictEqual(response.status, 200);
		assert.strictEqual(await response.text(), expected);
	});
});
