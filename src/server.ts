import { Buffer } from 'node:buffer';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import escapeHtml from 'escape-html';
import { marked } from 'marked';
import { gfmHeadingId } from 'marked-gfm-heading-id';
import mime from 'mime';

// Configure marked to generate GitHub-style heading IDs for fragment validation
marked.use(gfmHeadingId());

export type WebServerOptions = {
	// The local path that should be mounted as a static web server
	root: string;
	// The port on which to start the local web server
	port?: number;
	// The host on which to start the local web server
	host?: string;
	// If markdown should be automatically compiled and served
	markdown?: boolean;
	// Should directories automatically serve an inde page
	directoryListing?: boolean;
	// Enable clean URLs (e.g., /about resolves to /about.html)
	cleanUrls?: boolean;
	// A URL prefix, such as /v2, stripped before a local file is looked up
	basePath?: string;
};

/**
 * Spin up a local HTTP server to serve static requests from disk
 * @private
 * @returns Promise that resolves with the instance of the HTTP server
 */
export async function startWebServer(options: WebServerOptions) {
	const root = path.resolve(options.root);
	const host = options.host ?? '127.0.0.1';
	return new Promise<http.Server>((resolve, reject) => {
		const server = http
			.createServer(async (request, response) =>
				handleRequest(request, response, root, options),
			)
			.listen(options.port || 0, host, () => {
				if (!options.port) {
					const addr = server.address() as AddressInfo;
					options.port = addr.port;
				}
				resolve(server);
			})
			.on('error', reject);
	});
}

/**
 * Stop the given web server
 * @param server The server instance to stop
 * @returns Promise that resolves when the server is fully stopped
 */
export async function stopWebServer(server: http.Server) {
	return new Promise<void>((resolve, reject) => {
		server.close((err) => {
			if (err) {
				reject(err);
			} else {
				resolve();
			}
		});
		server.closeAllConnections();
	});
}

function basePathParts(basePath?: string): string[] {
	if (!basePath) {
		return [];
	}
	return basePath.split('/').filter(Boolean).map(decodeURIComponent);
}

async function handleRequest(
	request: http.IncomingMessage,
	response: http.ServerResponse,
	root: string,
	options: WebServerOptions,
) {
	const url = new URL(request.url || '/', `http://localhost:${options.port}`);
	let pathParts: string[];
	try {
		pathParts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
	} catch {
		// A '%' that is not followed by two hex digits (e.g. a link to "100%.html") is not
		// valid percent-encoding, and decodeURIComponent throws. Uncaught, that rejection
		// ends the whole process; answer 400 so the link is reported as broken instead.
		response.writeHead(400, {
			'Content-Type': 'text/plain; charset=UTF-8',
		});
		response.end('Bad Request');
		return;
	}
	const baseParts = basePathParts(options.basePath);
	if (
		baseParts.length > 0 &&
		(pathParts.length < baseParts.length ||
			!baseParts.every((part, index) => pathParts[index] === part))
	) {
		response.writeHead(404);
		response.end();
		return;
	}
	pathParts = pathParts.slice(baseParts.length);
	const originalPath = path.join(root, ...pathParts);
	if (url.pathname.endsWith('/')) {
		pathParts.push('index.html');
	}

	const localPath = path.join(root, ...pathParts);
	if (!isInsideRoot(root, localPath)) {
		response.writeHead(500);
		response.end();
		return;
	}

	const maybeListing =
		options.directoryListing && localPath.endsWith(`${path.sep}index.html`);

	try {
		const stats = await fs.stat(localPath);
		const isDirectory = stats.isDirectory();
		if (isDirectory) {
			// This means we got a path with no / at the end!
			// Create a proper redirect URL that preserves query parameters
			// Fix for issue #595 - thanks to @maddsua for the solution in PR #596
			const redirectUrl = new URL(url);
			if (!redirectUrl.pathname.endsWith('/')) {
				redirectUrl.pathname += '/';
			}

			const document = "<html><body>Redirectin'</body></html>";
			response.statusCode = 301;
			response.setHeader('Content-Type', 'text/html; charset=UTF-8');
			response.setHeader('Content-Length', Buffer.byteLength(document));
			// Keep the redirect relative so the client preserves the hostname it used
			// to reach the temporary server. An absolute localhost URL changes the
			// origin of crawls started on 127.0.0.1 and stops recursive traversal.
			response.setHeader(
				'Location',
				`${redirectUrl.pathname}${redirectUrl.search}${redirectUrl.hash}`,
			);
			response.end(document);
			return;
		}
	} catch {
		// Try clean URLs: if file not found and cleanUrls is enabled, try adding .html
		if (options.cleanUrls && !localPath.endsWith('.html')) {
			try {
				const htmlPath = `${localPath}.html`;
				// Verify it's still within the root directory (security check)
				if (isInsideRoot(root, htmlPath)) {
					const htmlStats = await fs.stat(htmlPath);
					if (!htmlStats.isDirectory()) {
						// File exists! Serve it with the original URL
						const data = await fs.readFile(htmlPath, { encoding: 'utf8' });
						const mimeType = 'text/html; charset=UTF-8';
						response.setHeader('Content-Type', mimeType);
						response.setHeader('Content-Length', Buffer.byteLength(data));
						response.writeHead(200);
						response.end(data);
						return;
					}
				}
			} catch {
				// Fall through to normal 404 handling
			}
			if (!maybeListing) {
				return404(response);
				return;
			}
		}
	}

	try {
		let data = await fs.readFile(localPath, { encoding: 'utf8' });
		let mimeType = mime.getType(localPath);
		const extensions = ['.md', '.mdx'];
		const isMarkdown = extensions.some((ext) =>
			request.url?.toLowerCase().endsWith(ext),
		);
		if (isMarkdown && options.markdown) {
			const markedData = marked(data, { gfm: true });
			if (typeof markedData === 'string') {
				data = markedData;
			} else if (
				(typeof markedData === 'object' || typeof markedData === 'function') &&
				typeof markedData.then === 'function'
			) {
				data = await markedData;
			}

			mimeType = 'text/html; charset=UTF-8';
		}

		response.setHeader('Content-Type', mimeType || '');
		response.setHeader('Content-Length', Buffer.byteLength(data));
		response.writeHead(200);
		response.end(data);
	} catch {
		if (maybeListing) {
			try {
				const files = await fs.readdir(originalPath);
				const fileList = files
					// Encode the name for the URL (the server decodes each path segment) and
					// escape it for the link text, so any legal file name lists and links correctly.
					.map(
						(f) =>
							`<li><a href="${encodeURIComponent(f)}">${escapeHtml(f)}</a></li>`,
					)
					.join('\r\n');
				const data = `<html><body><ul>${fileList}</ul></body></html>`;
				response.writeHead(200);
				response.end(data);
			} catch {
				return404(response);
			}
		} else {
			return404(response);
		}
	}
}

/**
 * Check that a resolved path is the root itself or lies below it.
 * A plain string prefix test is not enough: '/srv/site-private' starts with '/srv/site'.
 * @param root Absolute, resolved root directory
 * @param candidate Absolute path to check
 * @returns true if candidate is inside root
 */
function isInsideRoot(root: string, candidate: string) {
	const relative = path.relative(root, candidate);
	return (
		relative === '' ||
		(relative !== '..' &&
			!relative.startsWith(`..${path.sep}`) &&
			!path.isAbsolute(relative))
	);
}

function return404(response: http.ServerResponse) {
	response.writeHead(404, {
		'Content-Type': 'text/plain; charset=UTF-8',
	});
	response.end('Not Found');
}
