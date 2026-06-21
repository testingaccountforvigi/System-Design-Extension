import { Logger } from './logger';

/**
 * Simple in-memory LRU-style cache for AI prompt responses.
 *
 * - Keyed by a stable hash of the prompt string.
 * - Entries are evicted when the cache exceeds `maxSize`.
 * - TTL-based expiry keeps stale completions from appearing.
 *
 * Usage:
 *   const cache = new PromptCache({ maxSize: 100, ttlMs: 5 * 60_000 });
 *   cache.set(prompt, response);
 *   const hit = cache.get(prompt);   // undefined on miss / expiry
 */

interface CacheEntry {
  value: string;
  expiresAt: number;
}

export class PromptCache {
  private readonly store = new Map<string, CacheEntry>();
  private readonly maxSize: number;
  private readonly ttlMs: number;

  constructor(options: { maxSize?: number; ttlMs?: number } = {}) {
    this.maxSize = options.maxSize ?? 200;
    this.ttlMs = options.ttlMs ?? 5 * 60_000; // 5 minutes default
  }

  get(prompt: string): string | undefined {
    const key = this.hashPrompt(prompt);
    const entry = this.store.get(key);

    if (!entry) {
      return undefined;
    }

    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      Logger.debug(`[Cache] EXPIRED key=${key.slice(0, 8)}…`);
      return undefined;
    }

    // Move to end (most-recently-used) by re-inserting
    this.store.delete(key);
    this.store.set(key, entry);

    Logger.debug(`[Cache] HIT key=${key.slice(0, 8)}…`);
    return entry.value;
  }

  set(prompt: string, value: string): void {
    const key = this.hashPrompt(prompt);

    // Evict oldest entry if at capacity
    if (this.store.size >= this.maxSize && !this.store.has(key)) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey) {
        this.store.delete(oldestKey);
        Logger.debug(`[Cache] EVICTED key=${oldestKey.slice(0, 8)}…`);
      }
    }

    this.store.set(key, {
      value,
      expiresAt: Date.now() + this.ttlMs,
    });

    Logger.debug(`[Cache] SET key=${key.slice(0, 8)}… size=${this.store.size}`);
  }

  clear(): void {
    const prev = this.store.size;
    this.store.clear();
    Logger.info(`[Cache] Cleared ${prev} entries`);
  }

  get size(): number {
    return this.store.size;
  }

  // ── private ──────────────────────────────────────────────────────────────

  /**
   * Deterministic hash using the djb2 algorithm — fast, zero dependencies.
   * Returns a 32-character hex string.
   */
  private hashPrompt(prompt: string): string {
    let hash = 5381;
    for (let i = 0; i < prompt.length; i++) {
      hash = ((hash << 5) + hash) ^ prompt.charCodeAt(i);
      hash = hash >>> 0; // keep as unsigned 32-bit
    }
    // Combine with length to reduce collisions on prefix-similar prompts
    return `${hash.toString(16).padStart(8, '0')}${prompt.length
      .toString(16)
      .padStart(8, '0')}`;
  }
}
