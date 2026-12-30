import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, assert, describe, it } from 'vitest';
import { makeRequest, resetSharedAgents } from '../src/request.js';

describe('http1', () => {
	afterEach(() => {
		resetSharedAgents();
	});

	it('speaks HTTP/1.1 when http1 is set', async () => {
		const protocols: string[] = [];
		const server = http.createServer((request, response) => {
			protocols.push(request.httpVersion);
			response.writeHead(204);
			response.end();
		});
		await new Promise<void>((resolve) => {
			server.listen(0, '127.0.0.1', () => resolve());
		});
		const port = (server.address() as AddressInfo).port;
		try {
			const response = await makeRequest('GET', `http://127.0.0.1:${port}/`, {
				redirect: 'manual',
				http1: true,
			});
			assert.strictEqual(response.status, 204);
			assert.deepStrictEqual(protocols, ['1.1']);
		} finally {
			await new Promise<void>((resolve, reject) => {
				server.close((error) => (error ? reject(error) : resolve()));
			});
		}
	});
});
