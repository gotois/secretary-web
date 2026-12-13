import type { Request, Response } from 'express';
import { SECRETARY, SERVER } from '#env';

/**
 * Возвращает полное описание API и публичных адресов Secretary.
 * @param _request - Публичный запрос без сессии.
 * @param response - Текстовый ответ Web.
 */
export default function getLlmsFull(_request: Request, response: Response): void {
  const core = new URL(SECRETARY.HOST).origin;
  response.type('text/plain').send(`# Secretary API

## 1. Project Overview

- Web: ${SERVER.HOST} — public documentation, browser sessions and calendar subscriptions
- Core: ${core} — calendar JSON-RPC, REST and ActivityPub
- OpenAPI: ${core}/?format=json
- OIDC issuer: ${SECRETARY.ISSUER}
- MCP: ${SECRETARY.MCP} — Streamable HTTP for AI assistants

Unless otherwise specified, API paths below are relative to Core.

**Supported Content-Types:**
- application/json
- application/activity+json
- application/ld+json
- application/jrd+json
- application/vc+ld+json
- text/calendar
- text/markdown
- text/plain

---

## 2. Architecture Summary

**Request flow:**
Client → CORS/CSP/Session middleware → Route → Auth middleware → Controller → Service/Adapter → DB

**Component relationships:**
- REST API and ActivityPub use the local actor URL '${core}/users/{id}'
- Auth issues JWT access tokens. Core verifies the signature, issuer, audience, expiry and scope, then resolves the local account for the issuer/subject pair.
- MCP server is OAuth 2.1 protected resource; tokens from the same OIDC issuer are used
- Web and MCP call Core via HTTP at ${core}/rpc
- ActivityPub activities are stored in Apache Jena (SPARQL triplestore)
- User data is in MSSQL; sessions in Redis; cryptographic keys in SQLite

## 3. ActivityPub Implementation

### 3.1 Actor

URL: GET /actor
Content-Type: application/activity+json

**Notes:**
- Server actor is a Service type, not Person
- Inbox/outbox on /actor are **not implemented** (commented out)
- Public key uses Ed25519 (Multibase encoded), stored in SQLite

### 3.2 Actor Keys

URL: GET /actor/keys
Returns the Ed25519 public key document:

### 3.3 Collections

#### Inbox (GET)
- URL: GET /users/{id}/inbox
- Auth: Bearer required
- Content-Type response: application/activity+json
- Data source: Jena SPARQL (queries activities where as:to = actorIri)
- Authorization: request.auth.sub must match actorIri (own inbox only)

#### Inbox (POST — federation receive)
- URL: POST /users/{id}/inbox
- Auth: HTTP Signature (verified via verify-http-sign middleware)
- Content-Type accepted: application/activity+json
- Process:
  1. Verifies the HTTP Message Signature and the digest of the original request body.
  2. Validates the activity has a type and looks up the recipient profile.
  3. Claims a recipient-scoped Redis deduplication key using the activity ID, or the request-body digest when there is no ID. A completed duplicate is acknowledged without repeating side effects; a concurrent delivery gets 503, and reuse of an ID with different content gets 409.
  4. Applies calendar invitation/reply handling for supported calendar activity types. Stale calendar replies are marked complete and do not continue through generic delivery.
  5. Issues a Verifiable Credential wrapping the activity and stores the activity in Jena.
  6. Sends the credential to the recipient's configured webhook subscriptions. Individual failures are logged; if all configured webhooks fail, delivery fails and the Redis claim is released so a retry can run.
  7. Marks the Redis claim complete.
- Response: 202 Accepted (plain text), including for an already completed duplicate.
- Redis claims expire after 30 minutes while processing and 30 days after completion. Redis loss or expiry can allow a previous activity to be processed again; persistent MSSQL claims are a future improvement.

#### Outbox (GET)
- URL: GET /users/{id}/outbox
- Auth: none (public feed)
- Content-Type response: application/activity+json
- Data source: Jena SPARQL (queries activities where as:actor = actorIri)

### 3.4 Activity Flow

**Creating an activity (via JSON-RPC create):**
1. Client sends POST /rpc with method create and task parameters
2. Server creates task in MSSQL
3. Server creates ActivityPub Create activity object:
  {
    "@context": ["https://www.w3.org/ns/activitystreams", {"@language": "ru"}],
    "id": "{user.sub}/activities/{uuid}",
    "type": "Create",
    "actor": "{user.sub}",
    "published": "ISO8601",
    "object": "{task.id}",
    "to": ["{user.sub}"]
  }

4. Server fetches user's RSA key from MSSQL (getUserKeys)
5. Server sends activity to {user.sub}/inbox with HTTP Signature
6. Inbox handler stores activity in Jena

**Receiving a federated activity:**
1. Remote server sends POST /users/{id}/inbox
2. verify-http-sign middleware verifies the HTTP Message Signature and request-body digest (fetching the actor key when needed)
3. Redis claims the recipient-scoped activity ID, or the request-body digest if the activity has no ID; completed duplicates skip delivery side effects
4. Calendar invitation/reply processing runs for supported calendar activity types
5. The activity is wrapped in a Verifiable Credential and stored in Jena
6. Recipient-configured webhook subscriptions receive the credential
7. Redis marks successful delivery complete; failed delivery releases the claim for retry

### 3.5 HTTP Signatures

**Algorithm:** rsa-v1_5-sha256 (RSASSA-PKCS1-v1_5 + SHA-256)
**Library:** http-message-sig

**Signed components (outgoing):**
@method, @target-uri, host, date, content-digest

**Headers used:**
- Signature: sig1=:base64...:
- Signature-Input: sig1=("@method" "@target-uri" "host" "date" "content-digest");keyid="...";alg="rsa-v1_5-sha256";created=...;expires=...
- content-digest: sha-256=:base64hash:
- content-type: application/activity+json
- date: RFC7231 date
- host: hostname

**Signing flow (outgoing):**
1. Compute SHA-256 of body → base64 → content-digest header
2. Import RSA private key (PKCS8 PEM from MSSQL)
3. Build signature base string from listed components
4. Sign with RSASSA-PKCS1-v1_5
5. Add Signature + Signature-Input headers

**Verification flow (incoming):**
1. Extract keyid from Signature-Input
2. Fetch public key document from keyid URL via HTTP
3. Check alg == rsa-v1_5-sha256
4. Check created <= now <= expires
5. Verify signature using fetched public key (SPKI PEM format in publicKey.publicKeyPem)
6. Returns 401 Invalid signature on failure

**Errors on invalid signature:**
- 401 Unauthorized: Invalid signature

---

## 4. REST API Reference

### GET /
**Description:** Swagger UI (OpenAPI documentation)
**Auth:** none

---

### GET /health?service={service}
**Description:** Health check for internal services
**Auth:** none
**Query params:** service (required): redis | mssql | ai
**Response 200:** text/plain — e.g. "Redis Connected"
**Response 400:** { "error": string }

---

### GET /actor
**Description:** Server Actor profile (ActivityPub Service)
**Auth:** none
**Response 200:** application/activity+json — Actor object (see §3.1)

---

### GET /actor/keys
**Description:** Server Ed25519 public key document
**Auth:** none
**Response 200:** application/json — KeyDocument (see §3.2)

---

### GET /actor/documents/:uuid
**Description:** Retrieve a specific document by UUID
**Auth:** none (public)
**Response 200:** application/activity+json

---

### GET /users/:id
**Description:** Get user profile by numeric ID
**Auth:** none
**Path:** id — integer (1..9007199254740991), e.g. 5112277379
**Response 200:** application/activity+json — Activity object
**Response 400:** { "error": "User get error" }

---

### GET /users/:id/activities/:uuid
**Description:** Get single ActivityPub Activity by UUID
**Auth:** none
**Response 200:** application/activity+json — Activity object
**Response 404:** Not Found

---

### POST /users/:id/inbox
**Description:** Receive federated ActivityPub activity (federation endpoint)
**Auth:** HTTP Signature (verified from keyId in Signature-Input)
**Content-Type:** application/activity+json
**Request body:** Activity object with required type field
**Response 202:** Accepted
**Response 400:** Invalid Activity | Invalid Profile

---

### GET /users/:id/inbox
**Description:** Get user's personal inbox (own activities received)
**Auth:** Bearer (own sub only)
**Response 200:** application/activity+json — OrderedCollection
**Response 403:** Forbidden (if auth.sub ≠ actorIri)
**Response 404:** User not found

---

### GET /users/:id/outbox
**Description:** Get user's public outbox (activities authored by user)
**Auth:** none
**Response 200:** application/activity+json — OrderedCollection

---

### DELETE /users/:id
**Description:** Delete user account
**Auth:** Bearer
**Response 200:** text/plain

---

### POST /rpc
**Description:** JSON-RPC 2.0 endpoint for task operations
**Auth:** Bearer
**Content-Type:** application/json
**Accept:** application/json | text/markdown | text/plain | text/calendar
**Request format:** JSON-RPC 2.0
**Response format (success):**
{ "jsonrpc": "2.0", "id": "string", "result": <value> }

**Response format (error):**
{
  "jsonrpc": "2.0",
  "id": "string",
  "error": { "code": <code>, "message": <value> }
}

**Methods:**

#### create — Create a calendar entry and return an ActivityStreams Event as JSON-LD
#### show — Read a JSON-LD Collection of calendar entries and invitations
#### check-slot — Read secretary:FreeBusy from availability rules
#### edit — Edit task
#### remind-once — Set one-time reminder
#### remind-repeatedly — Set recurring reminder
#### share — Invite someone to participate in a task or meeting
#### remove — Delete task
#### approval — Answer a task offer or respond to a calendar invitation

**Task identifier contract:** use id_task for one task and id_tasks for a non-empty
array of tasks. Identifiers are JSON numbers and positive MSSQL INT values
(1..2147483647); numeric strings are invalid.

---

### GET /tasks/:id
**Description:** Get task by ID (JSON or iCalendar)
**Auth:** Bearer
**Accept:** application/json | text/calendar
**Response 200:** Task object or ICS string
**Response 401/404:** standard

---

### POST ${new URL('/web/push/subscribe', SERVER.HOST).href}
**Description:** Register a browser subscription for Web Push reminders on this Web instance
**Auth:** Authenticated Secretary account via Web session or Telegram Mini App
**Request:**
json
{
  "endpoint": "https://fcm.googleapis.com/...",
  "expirationTime": null,
  "keys": { "p256dh": "...", "auth": "..." }
}

**Response 201:** empty body
**Response 400:** Invalid push endpoint or subscription keys

---

### GET ${new URL('/web/push', SERVER.HOST).href}
**Description:** Get the public VAPID key for this Web instance
**Auth:** none
**Response 200:** { "publicKey": string }

---

### GET /nodeinfo/2.1
**Description:** NodeInfo 2.1 document
**Auth:** none
**Response 200:**

---

### GET /telemetry
**Description:** (telemetry rejection)
**Auth:** none

---

## 5. Data Models

interface Profile {
  sub: string;        // "${core}/users/{id}" — WebId
  name: string;       // "FirstName LastName"
  role: number;       // 0=GUEST, 1=USER, 2=ADMIN
  tz: string;         // IANA timezone, e.g. "Europe/Moscow"
  username?: string;  // display name / handle
  phone?: string;
  email?: string;
  tid?: string;       // Telegram user ID
  yaid?: string;      // Yandex user ID
  domain: string;     // server hostname
}

interface Activity {
  "@context": string | string[];  // "https://www.w3.org/ns/activitystreams"
  id: string;                     // IRI
  type: string;                   // "Create" | "Follow" | "Like" | etc.
  actor: string;                  // actor IRI
  published?: string;             // ISO8601
  to?: string[];                  // recipient IRIs
  object?: string | object;       // object IRI or embedded object
}

interface OrderedCollection {
  "@context": string;
  id: string;
  type: "OrderedCollection";
  totalItems: number;
  orderedItems: Activity[];
}

interface Actor {
  "@context": string[];
  id: string;
  type: "Service";
  preferredUsername: string;
  publicKey: PublicKey | false;
}

interface PublicKey {
  id: string;
  owner: string;
  type: string;
  publicKeyMultibase: string;
}

interface Task {
  id_task: number;
  name: string;
  description?: string;
  id_tasks_status: number;   // 1=TENTATIVE, 2=IN_PROGRESS, ...
  id_user: number;
  id_category: number;       // 1=Work,2=Home,3=Rest,4=Personal
  priority: number;          // 1=high,2=mid,3=low
  start_date: string;        // ISO8601
  end_date?: string;
  estimated_unix_time: number;  // seconds
  location?: string;
  latitude?: number;
  longitude?: number;
  link_meeting?: string;
  id_cal_class: number;      // 1=confidential,2=private,3=public
  uid_task: string;          // UUID
}

interface VerifiableCredential {
  "@context": ["https://www.w3.org/2018/credentials/v1", "https://www.w3.org/ns/activitystreams"];
  id: string;
  type: ["VerifiableCredential"];
  issuer: string;            // "${core}/actor"
  issuanceDate: string;      // ISO8601
  credentialSubject: Activity;
}

// OIDC Token claims
interface AccessTokenClaims {
  sub: string;    // WebId URI
  webid: string;  // solid sub (extra claim)
  iss: string;
  aud: string;
  exp: number;
  iat: number;
}

interface IdTokenClaims {
  sub: string;
  iss: string;
  aud: string;
  exp: number;
  iat: number;
}

// Profile claims (userinfo / id_token with profile scope)
interface ProfileClaims {
  name: string;
  tid: string;
  role: number;
  tz: string;
  phone?: string;
  username?: string;
}

---

## 6. OIDC / Authentication

Core protects its APIs with access tokens from the configured Auth issuer.
Use the discovery document at ${new URL('/.well-known/openid-configuration', SECRETARY.ISSUER).href}.
The resource for REST and JSON-RPC is ${core}. MCP clients connect to ${SECRETARY.MCP}.

Authorization: Bearer <access_token>
Authorization: DPoP <access_token> (send the matching DPoP proof header)
Authorization: TMA <initData>
Authorization: Basic <base64(login:password)>

Direct Basic and Telegram authentication require the Core account exchange
to be configured for this issuer. Resource access still uses the local user's
permissions. Opaque Bearer tokens require configured online introspection.

ActivityPub inbox POSTs use HTTP Message Signatures. The calendar subscription
in Web supports HTTP Basic and makes Core RPC reads using a scoped access JWT.

---

## 7. .well-known Endpoints

### WebFinger
**Endpoint:** GET /.well-known/webfinger?resource={acct_or_url}
**Response Content-Type:** application/jrd+json
**With resource param (user lookup):**

Resource can be: WebId URL or acct:id@domain

### NodeInfo
**Discovery:** GET /.well-known/nodeinfo
**Full document:** GET /nodeinfo/2.1

### DID Document
**Endpoint:** GET /.well-known/did.json
Returns the server's did:web document with its public Ed25519 verification method
and assertionMethod. The private key is never included in the response.

---

## 8. MCP Server

**Protocol:** Model Context Protocol (MCP)
**Transport:** Streamable HTTP (SSE + POST)
**Endpoint:** ${SECRETARY.MCP}
**Auth:** Bearer token for the MCP resource

Initialize a session with POST, then use tools/list to discover available tools.
Send the returned mcp-session-id on subsequent requests. Use DELETE to close the session.

**Model-facing calendar tools:**
- check-slot — read busy intervals from saved availability rules for a period. Read events and invitations separately with show
- list-calendar-tasks — list saved tasks, meetings, and events; backed by JSON-RPC show
- create, edit, remove — create, update or delete a task

**Read-only app tools:**
- show — legacy calendar alias for the embedded app
- list-calendar-tasks — saved calendar entries

**Other API-backed tools:**
- approval, remind-once, remind-repeatedly, share
- set-availability-once, set-availability-repeatedly

There is no calendar-tasks tool. The stable model-facing name is list-calendar-tasks.

## 9. Error handling

### JSON-RPC Error Codes

| Scenario | HTTP | Code | Message | MCP representation |
|----------|------|------|---------|--------------------|
| Invalid JSON | 400 | -32700 | Parse error | Protocol error |
| Invalid request envelope | 400 | -32600 | Invalid Request | Protocol error |
| Unknown method | 200 | -32601 | Method not found | Protocol error |
| Invalid method parameters | 200 | -32602 | Invalid params | Tool result with isError=true |
| MCP session not found | 404 | -32001 | Session not found | Protocol error |
| Invalid task identifier | 200 | -32002 | Invalid task id | Tool result with isError=true |
| Operation forbidden | 200 | -32003 | Operation forbidden | Tool result with isError=true |
| Task not found | 200 | -32004 | Task not found | Tool result with isError=true |
| Offer not found | 200 | -32005 | Offer not found | Tool result with isError=true |
| Offer forbidden | 200 | -32006 | Offer forbidden | Tool result with isError=true |
| Unexpected execution failure | 200 | -32603 | Internal error | Tool result with isError=true |

JSON-RPC notifications return no JSON-RPC response. The /rpc endpoint acknowledges
them with HTTP 204 and MCP Streamable HTTP uses its transport-level acknowledgement.
Error data is optional and allowlisted; stack traces, credentials, complete arguments,
task contents, and arbitrary upstream error objects are never public error data.

MCP tool execution errors use the following stable shape:

    {
      "isError": true,
      "content": [{ "type": "text", "text": "Task not found" }],
      "structuredContent": {
        "error": {
          "code": -32004,
          "name": "TASK_NOT_FOUND",
          "message": "Task not found",
          "data": { "id_task": 123 }
        }
      }
    }

### Auth Errors

| Scenario             | Response                                                |
|----------------------|---------------------------------------------------------|
| No Authorization     | 401 + WWW-Authenticate: Bearer, DPoP on Core API routes |
| Invalid Bearer JWT   | 401 Unauthorized                                        |
| Expired OIDC token   | 401 Access denied                                     |
| Invalid HTTP Sig     | 401 Invalid signature                                 |

### Federation / ActivityPub Errors

| Scenario               | Response                  |
|------------------------|---------------------------|
| Bad signature on inbox | 401 from verify-http-sign |
| keyId not reachable    | 401 (fetchKey returns null) |
| Signature expired      | 401 Signature expired   |
| Unknown algorithm      | 401 Algorithm not supported |
| Future created time    | 401 Signature created in the future |

---

## 10. Constraints & Gotchas

### API Constraints
- JSON-RPC body limit: 0.5mb`);
}
