import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { config } from '../config';

/** Never let a Redis outage retain the provider mapping lock indefinitely. */
export async function boundedRecoveryQueueOperation<T>(operation: Promise<T>, disconnect: () => void, timeoutMs = 3000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => { disconnect(); reject(new Error('Recovery queue acknowledgement timed out.')); }, timeoutMs);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

/** Separate producer for this HTTP operation; workers retain their persistent connections. */
export function createAdminRecoveryQueue() {
  const url = new URL(config.redis.url);
  // Match the existing reviews queue's Redis database (the worker uses the default DB).
  const client = new Redis({ host: url.hostname, port: Number(url.port || 6379), password: url.password || undefined,
    enableOfflineQueue: false, maxRetriesPerRequest: 1, connectTimeout: 1500, commandTimeout: 2500,
    retryStrategy: () => null });
  client.on('error', () => undefined);
  const queue = new Queue('reviews', { connection: client });
  queue.on('error', () => undefined);
  const close = () => { client.disconnect(); };
  return { run: <T>(operation: (queue: Queue) => Promise<T>) => boundedRecoveryQueueOperation(Promise.resolve().then(() => operation(queue)), close), close };
}
