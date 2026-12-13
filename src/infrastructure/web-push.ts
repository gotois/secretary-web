import { ECDH } from 'node:crypto';
import webpush, { type PushSubscription } from 'web-push';
import { DATABASE, SERVER } from '#env';
import { SqliteWebPushRepository } from './database/sqlite-web-push-repository.ts';

const store = new SqliteWebPushRepository(DATABASE.WEB_PUSH);
const keys = store.getOrCreateKeys(webpush.generateVAPIDKeys);
export const publicKey = keys.publicKey;

/**
 * Checks both new subscriptions and stored delivery targets.
 * @param value - Browser push endpoint
 * @returns Whether this Web instance trusts the endpoint
 */
function trustedEndpoint(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const url = URL.parse(value);
  if (!url || url.href !== value || url.protocol !== 'https:' || url.username || url.password || url.hash) return false;
  const configured = (process.env.WEB_PUSH_ORIGINS ?? '').split(',');
  for (const origin of configured) {
    if (origin.trim() === url.origin) return true;
  }
  if (url.port) return false;
  return (
    url.hostname === 'fcm.googleapis.com' ||
    url.hostname === 'updates.push.services.mozilla.com' ||
    url.hostname.endsWith('.push.apple.com') ||
    url.hostname.endsWith('.notify.windows.com')
  );
}

/**
 * Validates canonical base64url key material.
 * @param value - Browser key
 * @param length - Required byte length
 * @returns Whether the key has the expected encoding and size
 */
function validKey(value: unknown, length: number): value is string {
  if (typeof value !== 'string' || value.length > 100) return false;
  const bytes = Buffer.from(value, 'base64url');
  return bytes.length === length && bytes.toString('base64url') === value;
}

/**
 * Selects only verified fields from a browser subscription.
 * @param body - Request body
 * @returns Validated subscription or undefined
 */
export function parseSubscription(body: unknown): PushSubscription | undefined {
  if (!body || typeof body !== 'object') return;
  const { endpoint, keys } = body as Partial<PushSubscription>;
  if (!trustedEndpoint(endpoint) || !validKey(keys?.p256dh, 65) || !validKey(keys?.auth, 16)) return;
  try {
    ECDH.convertKey(Buffer.from(keys.p256dh, 'base64url'), 'prime256v1');
  } catch {
    return;
  }
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

/**
 * Removes expired endpoints without exposing subscription secrets in logs.
 * @param actor - Authenticated Core actor
 * @param subscription - Browser subscription
 * @param title - Notification title
 * @param body - Notification text
 * @returns 410 for an expired subscription
 */
async function deliver(
  actor: string,
  subscription: PushSubscription,
  title: string,
  body: string,
): Promise<void | 410> {
  if (!trustedEndpoint(subscription.endpoint)) return;
  try {
    await webpush.sendNotification(subscription, JSON.stringify({ title, body }), {
      timeout: 5000,
      vapidDetails: { subject: SERVER.HOST, ...keys },
    });
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode;
    if (status === 404 || status === 410) {
      store.remove(actor, subscription);
      return 410;
    }
    console.error('Unable to send Web Push notification');
  }
}

/**
 * Sends a welcome notification only on initial registration.
 * @param actor - Authenticated Core actor
 * @param subscription - Validated browser subscription
 * @param userAgent - Optional browser description
 * @returns Registration HTTP status
 */
export async function saveSubscription(
  actor: string,
  subscription: PushSubscription,
  userAgent?: string,
): Promise<number> {
  const result = store.save(actor, subscription, userAgent);
  if (result === 'conflict') return 409;
  if (result === 'created' && (await deliver(actor, subscription, 'Привет!', 'WebPush подключен')) === 410) return 410;
  return 201;
}

/**
 * Sends a generic notification once per signed reminder.
 * @param actor - Core actor receiving the reminder
 * @param activityId - Stable ID of this occurrence
 */
export async function sendReminderPush(actor: string, activityId: string): Promise<void> {
  try {
    const subscriptions = store.list(actor);
    if (subscriptions.length === 0 || !store.claimReminder(actor, activityId)) return;
    await Promise.all(
      subscriptions.map((subscription) => {
        return deliver(actor, subscription, 'Secretary', 'У вас запланировано напоминание.');
      }),
    );
  } catch {
    // Push delivery must not cause a retry of the signed webhook or the Telegram message.
    console.error('Unable to process Web Push subscriptions');
  }
}
