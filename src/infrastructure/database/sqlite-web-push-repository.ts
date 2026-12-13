import { chmodSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

type VapidKeys = { publicKey: string; privateKey: string };
type Subscription = { endpoint: string; keys: { auth: string; p256dh: string } };

/** Stores VAPID keys, browser subscriptions and reminder deliveries for one Web instance. */
export class SqliteWebPushRepository {
  readonly #database: DatabaseSync;

  constructor(filename: string) {
    if (filename !== ':memory:') mkdirSync(path.dirname(filename), { recursive: true });
    this.#database = new DatabaseSync(filename);
    // The database contains the Web instance's private VAPID key and browser credentials.
    if (filename !== ':memory:') chmodSync(filename, 0o600);
    this.#database.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS reminder_claims (
        actor TEXT NOT NULL,
        activity_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        PRIMARY KEY (actor, activity_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS reminder_claims_expiration ON reminder_claims (expires_at);
      CREATE TABLE IF NOT EXISTS vapid_keys (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        public_key TEXT NOT NULL,
        private_key TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        endpoint TEXT PRIMARY KEY,
        actor TEXT NOT NULL,
        auth TEXT NOT NULL,
        p256dh TEXT NOT NULL,
        user_agent TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS push_subscriptions_actor ON push_subscriptions (actor);
    `);
  }

  #write<T>(operation: () => T): T {
    this.#database.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      this.#database.exec('COMMIT');
      return result;
    } catch (error) {
      this.#database.exec('ROLLBACK');
      throw error;
    }
  }

  getOrCreateKeys(generate: () => VapidKeys): VapidKeys {
    return this.#write(() => {
      const keys = this.#database
        .prepare('SELECT public_key AS publicKey, private_key AS privateKey FROM vapid_keys WHERE id = 1')
        .get() as VapidKeys | undefined;
      if (keys) return keys;
      const pair = generate();
      this.#database
        .prepare('INSERT INTO vapid_keys (id, public_key, private_key) VALUES (1, ?, ?)')
        .run(pair.publicKey, pair.privateKey);
      return pair;
    });
  }

  save(actor: string, subscription: Subscription, userAgent?: string): 'created' | 'updated' | 'conflict' {
    const { endpoint, keys } = subscription;
    return this.#write(() => {
      const current = this.#database
        .prepare('SELECT actor, auth, p256dh FROM push_subscriptions WHERE endpoint = ?')
        .get(endpoint);
      if (current && current.actor !== actor && (current.auth !== keys.auth || current.p256dh !== keys.p256dh)) {
        return 'conflict';
      }
      this.#database
        .prepare(
          `
          INSERT INTO push_subscriptions (endpoint, actor, auth, p256dh, user_agent)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(endpoint) DO UPDATE SET
            actor = excluded.actor, auth = excluded.auth, p256dh = excluded.p256dh, user_agent = excluded.user_agent
        `,
        )
        .run(endpoint, actor, keys.auth, keys.p256dh, userAgent ?? '');
      return current ? 'updated' : 'created';
    });
  }

  list(actor: string): Subscription[] {
    const rows = this.#database
      .prepare('SELECT endpoint, auth, p256dh FROM push_subscriptions WHERE actor = ?')
      .all(actor) as { endpoint: string; auth: string; p256dh: string }[];
    return rows.map(({ endpoint, auth, p256dh }) => {
      return { endpoint, keys: { auth, p256dh } };
    });
  }

  remove(actor: string, { endpoint, keys }: Subscription): void {
    this.#database
      .prepare('DELETE FROM push_subscriptions WHERE actor = ? AND endpoint = ? AND auth = ? AND p256dh = ?')
      .run(actor, endpoint, keys.auth, keys.p256dh);
  }

  claimReminder(actor: string, activityId: string): boolean {
    return this.#write(() => {
      this.#database.exec('DELETE FROM reminder_claims WHERE expires_at <= unixepoch()');
      const result = this.#database
        .prepare(
          `INSERT INTO reminder_claims (actor, activity_id, expires_at)
           VALUES (?, ?, unixepoch('now', '+30 days'))
           ON CONFLICT (actor, activity_id) DO NOTHING`,
        )
        .run(actor, activityId);
      return result.changes === 1;
    });
  }

  close(): void {
    this.#database.close();
  }
}
