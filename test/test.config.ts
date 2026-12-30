import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execa } from 'execa';
import { assert, describe, expect, it } from 'vitest';
import { type Flags, getConfig, parseSkipPatterns } from '../src/config.js';

describe('config', () => {
	it('should allow passing no config', async () => {
		const cfg: Flags = {
			format: 'json',
			recurse: true,
			silent: true,
			skip: '🌳',
			concurrency: 22,
			timeout: 1,
		};
		const config = await getConfig(cfg);
		assert.deepStrictEqual(config, cfg);
	});

	it('should throw with a reasonable message if the path doesnt exist', async () => {
		const cfg = {
			config: '/path/does/not/exist',
		};
		await expect(getConfig(cfg)).rejects.toThrow(
			/ENOENT: no such file or directory/,
		);
		await expect(
			getConfig({ config: '/path.dot/does/not/exist' }),
		).rejects.toThrow(/ENOENT: no such file or directory/);
	});

	it('should throw a reasonable message if invalid extension is passed', async () => {
		await expect(
			getConfig({ config: 'invalid_extension.cfg' }),
		).rejects.toThrow(/Config file should be either of extensions/);
	});

	it('should merge config settings from the CLI and object', async () => {
		const configPath = path.resolve(
			'test/fixtures/config/linkinator.config.json',
		);
		const expected = JSON.parse(await fs.readFile(configPath, 'utf8')) as Flags;
		expected.skip = 'loo';
		const config = await getConfig({
			config: configPath,
			skip: 'loo',
		});
		delete config.config;
		assert.deepStrictEqual(config, expected);
	});

	describe('json config file', () => {
		it('should parse a json config file with absolute path', async () => {
			const configPath = path.resolve(
				'test/fixtures/config/linkinator.config.json',
			);

			const expected = JSON.parse(
				await fs.readFile(configPath, 'utf8'),
			) as Flags;
			const config = await getConfig({ config: configPath });
			delete config.config;

			assert.deepStrictEqual(config, expected);
		});

		it('should parse a json config file with relative path', async () => {
			const configPath = 'test/fixtures/config/linkinator.config.json';
			const expected = JSON.parse(
				await fs.readFile(configPath, 'utf8'),
			) as Flags;
			const config = await getConfig({ config: configPath });
			delete config.config;

			assert.deepStrictEqual(config, expected);
		});

		it('should throw with reasonable message if json file is in invalid format ', async () => {
			const configPath = 'test/fixtures/config/linkinator.config.invalid.json';
			await expect(getConfig({ config: configPath })).rejects.toThrow(
				/Error parsing/,
			);
		});
	});

	describe('js config file', () => {
		it('should import .js config file with relative path', async () => {
			const configPath = 'test/fixtures/config/linkinator.config.js';
			const actualConfig = await getConfig({ config: configPath });
			const expectedConfig = {
				format: 'json',
				recurse: true,
				silent: true,
				concurrency: 17,
				skip: '🌛',
				directoryListing: false,
				userAgent: 'ConfigCrawler/8.8',
				header: ['X-Config-Header:preserved'],
			};
			delete actualConfig.config;

			assert.deepStrictEqual(actualConfig, expectedConfig);
		});

		it('should import .js config file with absolute path', async () => {
			const configPath = path.resolve(
				'test/fixtures/config/linkinator.config.js',
			);
			const actualConfig = await getConfig({ config: configPath });
			const expectedConfig = {
				format: 'json',
				recurse: true,
				silent: true,
				concurrency: 17,
				skip: '🌛',
				directoryListing: false,
				userAgent: 'ConfigCrawler/8.8',
				header: ['X-Config-Header:preserved'],
			};
			delete actualConfig.config;

			assert.deepStrictEqual(actualConfig, expectedConfig);
		});
	});

	describe('.mjs config file', () => {
		it('should import .mjs config file with relative path', async () => {
			const configPath = 'test/fixtures/config/linkinator.config.mjs';
			const actualConfig = await getConfig({ config: configPath });
			const expectedConfig = {
				format: 'json',
				recurse: true,
				silent: true,
				concurrency: 17,
				skip: '🪐',
				directoryListing: false,
				userAgent: 'ConfigCrawler/8.8',
				header: ['X-Config-Header:preserved'],
			};
			delete actualConfig.config;

			assert.deepStrictEqual(actualConfig, expectedConfig);
		});

		it('should import .mjs config with absolute path', async () => {
			const configPath = path.resolve(
				'test/fixtures/config/linkinator.config.mjs',
			);
			const actualConfig = await getConfig({ config: configPath });
			const expectedConfig = {
				format: 'json',
				recurse: true,
				silent: true,
				concurrency: 17,
				skip: '🪐',
				directoryListing: false,
				userAgent: 'ConfigCrawler/8.8',
				header: ['X-Config-Header:preserved'],
			};
			delete actualConfig.config;

			assert.deepStrictEqual(actualConfig, expectedConfig);
		});
	});

	describe('.cjs config file', () => {
		it('should import cjs config with relative path', async () => {
			const configPath = 'test/fixtures/config/linkinator.config.cjs';
			const actualConfig = await getConfig({ config: configPath });
			const expectedConfig = {
				format: 'json',
				recurse: true,
				silent: true,
				concurrency: 17,
				skip: '🌊',
				directoryListing: false,
				userAgent: 'ConfigCrawler/8.8',
				header: ['X-Config-Header:preserved'],
			};
			delete actualConfig.config;

			assert.deepStrictEqual(actualConfig, expectedConfig);
		});

		it('should import cjs config with absolute path', async () => {
			const configPath = path.resolve(
				'test/fixtures/config/linkinator.config.cjs',
			);
			console.log(configPath);
			const actualConfig = await getConfig({ config: configPath });
			const expectedConfig = {
				format: 'json',
				recurse: true,
				silent: true,
				concurrency: 17,
				skip: '🌊',
				directoryListing: false,
				userAgent: 'ConfigCrawler/8.8',
				header: ['X-Config-Header:preserved'],
			};
			delete actualConfig.config;

			assert.deepStrictEqual(actualConfig, expectedConfig);
		});
	});

	describe('special characters in config file path', () => {
		it('should import .mjs and .cjs config files whose path contains # and %20', async () => {
			const tempRoot = await fs.mkdtemp(
				path.join(os.tmpdir(), 'linkinator-cfg-'),
			);
			const specialDir = path.join(tempRoot, 'dir#1%20test');
			const configModuleUrl = new URL('../build/src/config.js', import.meta.url)
				.href;
			try {
				await fs.mkdir(specialDir, { recursive: true });
				const mjsPath = path.join(specialDir, 'linkinator.config.mjs');
				const cjsPath = path.join(specialDir, 'linkinator.config.cjs');
				await fs.writeFile(
					mjsPath,
					"export default { concurrency: 5, skip: 'mjs-ok' };\n",
					'utf8',
				);
				await fs.writeFile(
					cjsPath,
					"module.exports = { concurrency: 6, skip: 'cjs-ok' };\n",
					'utf8',
				);

				// Run under Node directly so Vitest's module loader does not mask file URL handling.
				const { stdout } = await execa(process.execPath, [
					'--input-type=module',
					'-e',
					`const { getConfig } = await import(${JSON.stringify(configModuleUrl)});
					const mjs = await getConfig({ config: ${JSON.stringify(mjsPath)} });
					delete mjs.config;
					const cjs = await getConfig({ config: ${JSON.stringify(cjsPath)} });
					delete cjs.config;
					console.log(JSON.stringify({ mjs, cjs }));`,
				]);

				assert.deepStrictEqual(JSON.parse(stdout), {
					mjs: { concurrency: 5, skip: 'mjs-ok' },
					cjs: { concurrency: 6, skip: 'cjs-ok' },
				});
			} finally {
				await fs.rm(tempRoot, { recursive: true, force: true });
			}
		});
	});
});

describe('skip pattern lists', () => {
	it('keeps regex syntax intact across repeated and delimited values', () => {
		expect(
			parseSkipPatterns([
				String.raw`  a{1,3},b{2,} [a, b\]] , (?:x,(y z))`,
				String.raw`a\,b,c\ d,`,
			]),
		).toEqual([
			'a{1,3}',
			'b{2,}',
			String.raw`[a, b\]]`,
			'(?:x,(y z))',
			String.raw`a\,b`,
			String.raw`c\ d`,
		]);
		expect(parseSkipPatterns('one,two three')).toEqual(['one', 'two', 'three']);
		expect(parseSkipPatterns()).toEqual([]);
	});
});
