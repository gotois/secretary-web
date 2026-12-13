import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'ava';
import { SqliteWebPushRepository } from '../../src/infrastructure/database/sqlite-web-push-repository.ts';

const alice = 'https://core.example/users/1';
const bob = 'https://core.example/users/2';
const subscription = { endpoint: 'https://push.example/Device', keys: { auth: 'secret', p256dh: 'public' } };

test('Web processes sharing a database use the same VAPID keys and subscriptions', (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'secretary-push-'));
  const filename = path.join(directory, 'push.sqlite');
  const first = new SqliteWebPushRepository(filename);
  const second = new SqliteWebPushRepository(filename);
  t.teardown(() => {
    first.close();
    second.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const pair = { publicKey: 'public', privateKey: 'private' };
  t.deepEqual(
    first.getOrCreateKeys(() => {
      return pair;
    }),
    pair,
  );
  t.deepEqual(
    second.getOrCreateKeys(() => {
      throw new Error('Keys already exist');
    }),
    pair,
  );
  t.assert(first.save(alice, subscription) === 'created');
  t.deepEqual(second.list(alice), [subscription]);
});

test('Another actor needs both matching keys to claim an endpoint', (t) => {
  const store = new SqliteWebPushRepository(':memory:');
  t.teardown(() => {
    store.close();
  });
  store.save(alice, subscription);
  for (const key of ['auth', 'p256dh']) {
    const keys = { ...subscription.keys, [key]: 'different' };
    t.assert(store.save(bob, { ...subscription, keys }) === 'conflict');
  }
  t.deepEqual(store.list(alice), [subscription]);
  t.deepEqual(store.list(bob), []);
});

test('A delayed expiration cannot remove a reassigned or renewed endpoint', (t) => {
  const store = new SqliteWebPushRepository(':memory:');
  t.teardown(() => {
    store.close();
  });
  store.save(alice, subscription);
  t.assert(store.save(bob, subscription) === 'updated');
  store.remove(alice, subscription);
  t.deepEqual(store.list(bob), [subscription]);
  const renewed = { ...subscription, keys: { ...subscription.keys, auth: 'new' } };
  t.assert(store.save(bob, renewed) === 'updated');
  store.remove(bob, subscription);
  t.deepEqual(store.list(bob), [renewed]);
  store.remove(bob, renewed);
  t.deepEqual(store.list(bob), []);
});

test('Reminder retries are deduplicated per actor and activity', (t) => {
  const store = new SqliteWebPushRepository(':memory:');
  t.teardown(() => {
    store.close();
  });
  t.assert(store.claimReminder(alice, 'first'));
  t.assert(!store.claimReminder(alice, 'first'));
  t.assert(store.claimReminder(bob, 'first'));
  t.assert(store.claimReminder(alice, 'second'));
});

test('The next delivery removes expired reminder claims', (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'secretary-push-'));
  const filename = path.join(directory, 'push.sqlite');
  const store = new SqliteWebPushRepository(filename);
  const database = new DatabaseSync(filename);
  t.teardown(() => {
    database.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.claimReminder(alice, 'expired');
  database.exec('UPDATE reminder_claims SET expires_at = 0');
  t.assert(store.claimReminder(alice, 'new'));
  t.assert(!database.prepare('SELECT 1 FROM reminder_claims WHERE activity_id = ?').get('expired'));
  t.assert(store.claimReminder(alice, 'expired'));
});
