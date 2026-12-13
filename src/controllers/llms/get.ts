import type { Request, Response } from 'express';
import { SECRETARY, SERVER } from '#env';

/**
 * Возвращает краткое описание сервисов Secretary.
 * @param _request - Публичный запрос без сессии.
 * @param response - Текстовый ответ Web.
 */
export default function getLlms(_request: Request, response: Response): void {
  const core = new URL(SECRETARY.HOST).origin;
  response.type('text/plain').send(`# Secretary

> Calendar and task management with ActivityPub federation and a separate MCP service.

- Web: ${SERVER.HOST}
- Full documentation: ${new URL('/llms-full.txt', SERVER.HOST).href}
- OIDC issuer: ${SECRETARY.ISSUER}
- MCP (Streamable HTTP): ${SECRETARY.MCP}

## Core API

- [GET /](${core}/): Swagger UI (OpenAPI documentation)
- [GET /health](${core}/health): Health check
- [POST /rpc](${core}/rpc): JSON-RPC 2.0 — task operations (create, show, check-slot, edit, remind-once, remind-repeatedly, share, remove, approval)
- [GET /tasks/:id](${core}/tasks/:id): Get task by ID (JSON or iCalendar), Bearer auth

## ActivityPub

- [GET /actor](${core}/actor): Server Actor profile (Service type, Ed25519 key)
- [GET /actor/keys](${core}/actor/keys): Ed25519 public key document
- [GET /users/:id](${core}/users/:id): User profile (ActivityPub Person)
- [GET /users/:id/inbox](${core}/users/:id/inbox): Personal inbox, Bearer auth
- [POST /users/:id/inbox](${core}/users/:id/inbox): Receive federated activity, HTTP Signature auth
- [GET /users/:id/outbox](${core}/users/:id/outbox): Public outbox
- [GET /.well-known/webfinger](${core}/.well-known/webfinger): WebFinger lookup

## MCP Tools

- create — Create task
- list-calendar-tasks — Read events and invitations (JSON-RPC show)
- check-slot — Read busy intervals from availability rules
- edit — Edit task
- remind-once — Set one-time reminder
- remind-repeatedly — Set recurring reminder
- share — Invite a participant
- remove — Delete task
- approval — Answer a task offer or respond to a calendar invitation`);
}
