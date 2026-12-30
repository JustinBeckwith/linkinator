import { promises as fs } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export type Flags = {
	concurrency?: number;
	config?: string;
	recurse?: boolean;
	sitemap?: boolean | string | string[];
	sitemapUrl?: string | string[];
	skip?: string | string[];
	format?: string;
	silent?: boolean;
	verbosity?: string;
	timeout?: number;
	markdown?: boolean;
	checkCss?: boolean;
	checkFragments?: boolean;
	skipFragment?: string | string[];
	serverRoot?: string;
	directoryListing?: boolean;
	cleanUrls?: boolean;
	redirects?: 'allow' | 'warn' | 'error';
	requireHttps?: 'off' | 'warn' | 'error';
	allowInsecureCerts?: boolean;
	retry?: boolean;
	retryErrors?: boolean;
	retryErrorsCount?: number;
	retryErrorsJitter?: number;
	urlRewriteSearch?: string;
	urlRewriteReplace?: string;
	userAgent?: string;
	urlRewriteExpressions?: Array<{
		pattern: string | RegExp;
		replacement: string;
	}>;
	header?: string[];
	statusCode?: string | string[];
	statusCodes?: Record<string, string>;
};

const validConfigExtensions = ['.js', '.mjs', '.cjs', '.json'];
type ConfigExtensions = (typeof validConfigExtensions)[number];

export async function getConfig(flags: Flags): Promise<Flags> {
	// Check to see if a config file path was passed
	let config: Partial<Flags>;
	if (flags.config) {
		config = await parseConfigFile(flags.config);
	} else {
		config = (await tryGetDefaultConfig()) || {};
	}

	// `meow` is set up to pass boolean flags as `undefined` if not passed.
	// copy the struct, and delete properties that are `undefined` so the merge
	// doesn't blast away config level settings.
	const strippedFlags = { ...flags };
	for (const [key, value] of Object.entries(strippedFlags)) {
		if (value === undefined || (Array.isArray(value) && value.length === 0)) {
			delete (strippedFlags as Record<string, Record<string, unknown>>)[key];
		}
	}

	// Combine the flags passed on the CLI with the flags in the config file,
	// with CLI flags getting precedence
	config = { ...config, ...strippedFlags };
	return config;
}

/**
 * Attempt to load `linkinator.config.json`, assuming the user hasn't
 * passed a specific path to a config.
 * @returns The contents of the default config if present, or an empty config.
 */
async function tryGetDefaultConfig() {
	const defaultConfigPath = path.join(process.cwd(), 'linkinator.config.json');
	try {
		const config = await parseConfigFile(defaultConfigPath);
		return config;
	} catch {
		return {};
	}
}

async function parseConfigFile(configPath: string): Promise<Flags> {
	const typeOfConfig = getTypeOfConfig(configPath);

	switch (typeOfConfig) {
		case '.json': {
			return readJsonConfigFile(configPath);
		}

		case '.js':
		case '.mjs':
		case '.cjs': {
			return importConfigFile(configPath);
		}

		default: {
			throw new Error(`Config file ${configPath} is invalid`);
		}
	}
}

function getTypeOfConfig(configPath: string): ConfigExtensions {
	// Returning json in case file doesn't have an extension for backward compatibility
	const configExtension = path.extname(configPath) || '.json';

	if (validConfigExtensions.includes(configExtension)) {
		return configExtension;
	}

	throw new Error(
		`Config file should be either of extensions ${validConfigExtensions.join(
			',',
		)}`,
	);
}

async function importConfigFile(configPath: string): Promise<Flags> {
	const config = (await import(
		pathToFileURL(path.resolve(process.cwd(), configPath)).href
	)) as { default: Flags };
	return config.default;
}

async function readJsonConfigFile(configPath: string): Promise<Flags> {
	const configFileContents = await fs.readFile(configPath, {
		encoding: 'utf8',
	});

	try {
		return JSON.parse(configFileContents) as Flags;
	} catch (error) {
		throw new Error(`Error parsing ${configPath}: ${error}`);
	}
}

// Preserve legacy lists while keeping escaped separators, character classes,
// groups and counted repetitions together. RegExp validates the resulting rules.
export function parseSkipPatterns(input?: string | string[]) {
	const values = typeof input === 'string' ? [input] : (input ?? []);
	return values.flatMap((value) => {
		const rules: string[] = [];
		let start = 0;
		let inClass = false;
		let depth = 0;
		for (const { 0: token, index } of value.matchAll(/\\.|\{\d+,\d*\}|./gs)) {
			if (inClass) {
				if (token === ']') inClass = false;
			} else if (token === '[') inClass = true;
			else if (token === '(') depth++;
			else if (token === ')') depth--;
			else if (!depth && /^[,\s]$/.test(token)) {
				if (index > start) rules.push(value.slice(start, index));
				start = index + 1;
			}
		}
		if (start < value.length) rules.push(value.slice(start));
		return rules;
	});
}
