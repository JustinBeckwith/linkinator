import { EventEmitter } from 'node:events';

export type QueueOptions = {
	concurrency: number;
	hostConcurrency?: number;
};

export type QueueItemOptions = {
	delay?: number;
	key?: string;
};

type QueueItem = {
	fn: AsyncFunction;
	timeToRun: number;
	key?: string;
};

export type AsyncFunction = () => Promise<void>;

export class Queue extends EventEmitter {
	private readonly q: QueueItem[] = [];
	private activeFunctions = 0;
	private readonly activeByKey = new Map<string, number>();
	private readonly concurrency: number;
	private readonly hostConcurrency?: number;
	private wakeup: NodeJS.Timeout | undefined;
	private wakeupTime: number | undefined;

	constructor(options: QueueOptions) {
		super();
		this.concurrency = options.concurrency;
		this.hostConcurrency = options.hostConcurrency;
	}

	on(event: 'done', listener: () => void): this;
	// biome-ignore lint/suspicious/noExplicitAny: this can actually be any
	on(event: string | symbol, listener: (...arguments_: any[]) => void): this {
		return super.on(event, listener);
	}

	add(function_: AsyncFunction, options?: QueueItemOptions) {
		const delay = options?.delay || 0;
		const timeToRun = Date.now() + delay;
		this.q.push({
			fn: function_,
			timeToRun,
			key: options?.key,
		});
		this.scheduleWakeup();
	}

	async onIdle() {
		if (this.activeFunctions === 0 && this.q.length === 0) {
			return;
		}

		return new Promise<void>((resolve) => {
			this.once('done', () => {
				resolve();
			});
		});
	}

	/** Remove retry delays so an aborted run can drain queued work promptly. */
	runPendingNow() {
		const now = Date.now();
		for (const item of this.q) {
			item.timeToRun = now;
		}
		this.cancelWakeup();
		this.tick();
	}

	private tick() {
		// Check if we're complete
		if (this.activeFunctions === 0 && this.q.length === 0) {
			this.cancelWakeup();
			this.emit('done');
			return;
		}

		// Inspect each currently queued item once. Delayed items are moved to the
		// back and handled by a referenced timer for the earliest due item.
		const queuedItems = this.q.length;
		for (let i = 0; i < queuedItems; i++) {
			// Check if we have too many concurrent functions executing
			if (this.activeFunctions >= this.concurrency) {
				break;
			}

			// Grab the element at the front of the array
			const item = this.q.shift();
			if (item === undefined) {
				throw new Error('unexpected undefined item in queue');
			}
			// Make sure this element is ready to execute - if not, to the back of the stack
			if (item.timeToRun <= Date.now() && this.canRun(item)) {
				// This function is ready to go!
				this.activeFunctions++;
				this.incrementKey(item.key);
				item
					.fn()
					.catch(() => {
						// Errors are handled within crawl() and stored in results.
						// Silently catch here to prevent unhandled promise rejections.
					})
					.finally(() => {
						this.activeFunctions--;
						this.decrementKey(item.key);
						this.tick();
					});
			} else {
				this.q.push(item);
			}
		}

		if (this.q.length === 0) {
			this.cancelWakeup();
			return;
		}

		this.scheduleWakeup();
	}

	private cancelWakeup() {
		if (this.wakeup !== undefined) {
			clearTimeout(this.wakeup);
			this.wakeup = undefined;
			this.wakeupTime = undefined;
		}
	}

	private canRun(item: QueueItem): boolean {
		if (this.hostConcurrency === undefined || item.key === undefined) {
			return true;
		}
		return (this.activeByKey.get(item.key) ?? 0) < this.hostConcurrency;
	}

	private incrementKey(key?: string) {
		if (this.hostConcurrency === undefined || key === undefined) {
			return;
		}
		this.activeByKey.set(key, (this.activeByKey.get(key) ?? 0) + 1);
	}

	private decrementKey(key?: string) {
		if (this.hostConcurrency === undefined || key === undefined) {
			return;
		}
		const remaining = (this.activeByKey.get(key) as number) - 1;
		if (remaining === 0) {
			this.activeByKey.delete(key);
		} else {
			this.activeByKey.set(key, remaining);
		}
	}

	private scheduleWakeup() {
		if (this.activeFunctions >= this.concurrency || this.q.length === 0) {
			return;
		}

		let nextRun = Number.POSITIVE_INFINITY;
		for (const item of this.q) {
			if (this.canRun(item)) {
				nextRun = Math.min(nextRun, item.timeToRun);
			}
		}
		if (nextRun === Number.POSITIVE_INFINITY) {
			this.cancelWakeup();
			return;
		}
		if (
			this.wakeup !== undefined &&
			this.wakeupTime !== undefined &&
			this.wakeupTime <= nextRun
		) {
			return;
		}

		if (this.wakeup !== undefined) {
			this.cancelWakeup();
		}

		this.wakeupTime = nextRun;
		this.wakeup = setTimeout(
			() => {
				this.wakeup = undefined;
				this.wakeupTime = undefined;
				this.tick();
			},
			Math.max(0, nextRun - Date.now()),
		);
	}
}
