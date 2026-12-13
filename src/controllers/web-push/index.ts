import type { Request, Response } from 'express';
import { SECRETARY, SERVER } from '#env';
import { normalizeIssuer } from '../../infrastructure/oidc/secretary-account.ts';
import { registerWebhook } from '../../infrastructure/secretary/post-authorization-gateway.ts';
import { parseSubscription, publicKey, saveSubscription } from '../../infrastructure/web-push.ts';

/**
 * Returns the VAPID public key of this Web instance.
 * @param _request - Browser request
 * @param response - Public key response
 * @returns Public VAPID key
 */
export function getPushKey(_request: Request, response: Response): Response {
  return response.json({ publicKey });
}

/**
 * Registers a browser for the authenticated Secretary actor.
 * @param request - Authenticated browser request
 * @param response - Registration status
 * @returns Empty success response or an HTTP error
 */
export async function registerPush(request: Request, response: Response): Promise<Response> {
  const user = request.user;
  response.set('Cache-Control', 'no-store');
  if (!user?.actor_id || !user.access_token || user.oidc_issuer !== normalizeIssuer(SECRETARY.ISSUER)) {
    return response.status(401).send('Secretary account required');
  }
  const subscription = parseSubscription(request.body);
  const userAgent = request.body?.userAgent;
  if (!subscription || (userAgent !== undefined && (typeof userAgent !== 'string' || userAgent.length > 512))) {
    return response.sendStatus(400);
  }

  // Browser-only accounts do not go through the Telegram welcome flow.
  try {
    const status = await registerWebhook(
      SECRETARY.HOST,
      'Bearer ' + user.access_token,
      new URL('/webhook', SERVER.HOST).href,
    );
    if (status < 200 || status >= 300) return response.sendStatus(status >= 400 && status < 500 ? status : 502);
  } catch {
    return response.sendStatus(502);
  }

  try {
    const status = await saveSubscription(user.actor_id, subscription, userAgent);
    return status === 201 ? response.status(201).end() : response.sendStatus(status);
  } catch {
    return response.sendStatus(500);
  }
}
