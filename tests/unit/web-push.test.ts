import { createECDH, randomBytes } from 'node:crypto';
import type { Request, Response as ExpressResponse } from 'express';
import test from 'ava';
import webpush from 'web-push';
import { DATABASE, SECRETARY, SERVER } from '../../src/app/config.ts';
import { getActivity } from '../../src/helpers/activity.ts';

DATABASE.WEB_PUSH = ':memory:';
SERVER.HOST = 'https://web.example.test';
SECRETARY.HOST = 'https://core.example.test';
SECRETARY.ISSUER = 'https://auth.example.test';
const actor = SECRETARY.HOST + '/users/1';
const { getPushKey, registerPush } = await import('../../src/controllers/web-push/index.ts');
const { parseSubscription, sendReminderPush } = await import('../../src/infrastructure/web-push.ts');

const subscription = {
  endpoint: 'https://fcm.googleapis.com/device',
  keys: {
    p256dh: createECDH('prime256v1').generateKeys().toString('base64url'),
    auth: randomBytes(16).toString('base64url'),
  },
};

test('Web rejects untrusted push services and malformed browser keys', (t) => {
  for (const endpoint of [
    'http://fcm.googleapis.com/device',
    'https://other.test/device',
    'https://user@fcm.googleapis.com/device',
  ]) {
    t.assert(!parseSubscription({ ...subscription, endpoint }));
  }
  for (const keys of [
    { ...subscription.keys, auth: 'bad' },
    { ...subscription.keys, p256dh: Buffer.alloc(65).toString('base64url') },
  ]) {
    t.assert(!parseSubscription({ ...subscription, keys }));
  }
});

test('Announce accepts both reminder formats only for the targeted owner', (t) => {
  const reminder = {
    id: actor + '/activities/1',
    type: 'Announce',
    actor,
    target: actor,
    to: [actor],
    object: SECRETARY.HOST + '/tasks/1',
  };
  for (const message of [{ summary: 'repeat' }, { summaryMap: { ru: 'once' } }]) {
    const activity = getActivity({ credentialSubject: { ...reminder, ...message } });
    t.assert(activity?.target === actor);
    t.assert(Boolean(activity?.summaryMap?.ru));
  }
  for (const change of [{ target: 'other' }, { actor: 'other' }, { to: [actor, 'other'] }, { id: 'other' }]) {
    t.assert(!getActivity({ credentialSubject: { ...reminder, summary: 'private', ...change } }));
  }
});

test.serial('Web stores subscriptions locally and only registers the webhook with Core', async (t) => {
  const requests: unknown[] = [];
  const messages: unknown[] = [];
  const fetcher = globalThis.fetch;
  const send = webpush.sendNotification;
  t.teardown(() => {
    globalThis.fetch = fetcher;
    webpush.sendNotification = send;
  });
  let webhookStatus = 503;
  globalThis.fetch = (url, options) => {
    requests.push({
      url: String(url),
      authorization: new Headers(options.headers).get('authorization'),
      body: JSON.parse(String(options.body)),
    });
    return Promise.resolve(new Response(undefined, { status: webhookStatus }));
  };
  let expired = false;
  webpush.sendNotification = (target, payload, options) => {
    messages.push({ target, body: JSON.parse(String(payload)).body, publicKey: options.vapidDetails.publicKey });
    if (expired) return Promise.reject(Object.assign(new Error('Gone'), { statusCode: 410 }));
    return Promise.resolve({ statusCode: 201, headers: {}, body: '' });
  };
  const statuses: number[] = [];
  let keyResponse: { publicKey: string };
  const response = {
    set() {
      return this;
    },
    json(data) {
      keyResponse = data;
      return this;
    },
    status(value) {
      statuses.push(value);
      return this;
    },
    end() {
      return this;
    },
    sendStatus(value) {
      statuses.push(value);
      return this;
    },
    send() {
      return this;
    },
  } as unknown as ExpressResponse;
  const request = {
    body: subscription,
    user: { actor_id: actor, access_token: 'access-token', oidc_issuer: 'https://other.test' },
  } as unknown as Request;
  getPushKey(request, response);
  const { publicKey } = keyResponse;
  t.deepEqual(keyResponse, { publicKey });
  t.assert(Buffer.from(publicKey, 'base64url').length === 65);
  await registerPush(request, response);
  request.user.oidc_issuer = SECRETARY.ISSUER;
  await registerPush(request, response);
  webhookStatus = 201;
  await registerPush(request, response);
  await registerPush(request, response);
  t.deepEqual(statuses, [401, 502, 201, 201]);
  const webhook = {
    url: SECRETARY.HOST + '/webhook/settings',
    authorization: 'Bearer access-token',
    body: { webhookUrl: SERVER.HOST + '/webhook' },
  };
  t.deepEqual(requests, [webhook, webhook, webhook]);
  await sendReminderPush(actor, 'once');
  await sendReminderPush(actor, 'once');
  await sendReminderPush('other', 'other');
  expired = true;
  await sendReminderPush(actor, 'repeat');
  await sendReminderPush(actor, 'expired');
  const reminder = { target: subscription, publicKey, body: 'У вас запланировано напоминание.' };
  t.deepEqual(messages, [{ target: subscription, publicKey, body: 'WebPush подключен' }, reminder, reminder]);
});
