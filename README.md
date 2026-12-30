# wirechat

A real-time chat application with group rooms and direct messages and a horizontally-scalable backend.

![TypeScript](https://img.shields.io/badge/typescript-%23007ACC.svg?style=for-the-badge&logo=typescript&logoColor=white)
![NodeJS](https://img.shields.io/badge/node.js-%236DA55F.svg?style=for-the-badge&logo=node.js&logoColor=white)
![Express](https://img.shields.io/badge/express.js-000000?style=for-the-badge&logo=express&logoColor=white)
![Prisma](https://img.shields.io/badge/prisma-%23242424.svg?style=for-the-badge&logo=prisma&logoColor=white)
![Postgres](https://img.shields.io/badge/postgres-%23316192.svg?style=for-the-badge&logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/redis-%23DD0031.svg?style=for-the-badge&logo=redis&logoColor=white)
![React](https://img.shields.io/badge/react-%2320232a.svg?style=for-the-badge&logo=react&logoColor=%2361DAFB)
![Zustand](https://img.shields.io/badge/zustand-%23000000.svg?style=for-the-badge&logo=react&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/tailwindcss-%2338bdf8.svg?style=for-the-badge&logo=tailwind-css&logoColor=white)
![React Router](https://img.shields.io/badge/react_router-%23ca4245.svg?style=for-the-badge&logo=react-router&logoColor=white)
![Vite](https://img.shields.io/badge/vite-%23646CFF.svg?style=for-the-badge&logo=vite&logoColor=white)
![React Query](https://img.shields.io/badge/React%20Query-%23FF4154.svg?style=for-the-badge&logo=react%20query&logoColor=white)
![Zod](https://img.shields.io/badge/zod-%233e66b0.svg?style=for-the-badge&logo=zod&logoColor=white)
![Docker](https://img.shields.io/badge/docker-%230db7ed.svg?style=for-the-badge&logo=docker&logoColor=white)


![Group](https://media.discordapp.net/attachments/1304506429545386027/1566466480378486944/image.png?ex=6ae8a518&is=6ae75398&hm=2a83ea6e4e9aeaae712f91985d19709a30026acbd9f7077857645ecde15dd182&=&format=webp&quality=lossless)

The emphasis is on behaviour under real conditions: reconnects, several tabs per user, dead connections, concurrent writes, and more than one server instance.

## Contents

- [Features](#features)
- [Tech stack](#tech-stack)
- [Architecture](#architecture)
- [Getting started](#getting-started)
- [Configuration](#configuration)
- [Project structure](#project-structure)
- [API reference](#api-reference)
- [WebSocket protocol](#websocket-protocol)
- [Authentication flow](#authentication-flow)
- [Development](#development)

## Features

| Area | What it does |
| --- | --- |
| Accounts | Register, log in, log out. A 15-minute access JWT and a rotating refresh token, both in httpOnly cookies. Email verification, and re-verification whenever the email changes. Profile, password and email changes. |
| Rooms | Group rooms and 1-to-1 direct messages. Exactly one DM per pair of users. A group is joined by sharing its id or link. |
| Roles | Owner, admin and member. Promote, demote, kick and transfer ownership. Ownership passes on automatically when the owner leaves. |
| Messaging | Send, edit and delete messages over WebSocket. History is persisted and loaded with cursor pagination. |
| Live state | Typing indicators, online and offline presence, heartbeat-based dead-connection detection, client reconnection with backoff. |
| Live profile | A username or avatar change shows up instantly in every room the user belongs to. |
| Safety | Zod validation on every REST body and WebSocket frame, rate limiting, one-time WebSocket tickets, and one error-code vocabulary shared by REST and WebSocket. |

## Tech stack

| Layer | Technology |
| --- | --- |
| Server | Node.js, Express 5, ws library, Zod |
| Database | PostgreSQL + Prisma |
| Realtime and cache | Redis: pub/sub broadcasts, presence, one-time WebSocket tickets, rate limiting |
| Auth | JWT in an httpOnly cookie, bcrypt |
| Email | Nodemailer. Mailhog in development, Brevo in production |
| Edge | Nginx reverse proxy |
| Client | React, Vite, Tailwind CSS v4, Zustand, TanStack Query, React Router |
| Tooling | TypeScript, tsdown, Vitest, Docker Compose |

## Architecture

```mermaid
flowchart LR
  B["Browser<br/>React client"] -->|"HTTP and WebSocket"| N["Nginx :80"]
  N -->|"/"| C["Static client build"]
  N -->|"/api"| A["Node.js<br/>Express + ws"]
  N -->|"/ws upgrade"| A
  A --> P[("PostgreSQL")]
  A --> R[("Redis")]
  A --> M["SMTP<br/>Mailhog or Brevo"]
```

Nginx is the only public entry point. It serves the client build, proxies `/api` to Express, and forwards `/ws` upgrade requests to the `ws` server running in the same Node process.

### Backend layers

```
route -> middleware (auth, validation) -> controller -> service -> repository -> Prisma
                                                          ^
WebSocket frame -> validation -> handler ----------------+
```

- **Controllers and handlers** translate HTTP requests and WebSocket frames. They hold no business rules.
- **Services** hold the rules (roles, DM deduplication, ownership succession, verification) and are shared by REST and WebSocket.
- **Repositories** are the only code that touches Prisma. Methods that take part in transactions accept an optional transaction client.
- **Errors** are `AppError` instances with a status and a code from a single list. A central handler formats them for REST, and the dispatcher formats them for WebSocket.

### Connecting a WebSocket

Browsers cannot set headers on a WebSocket, and putting the session JWT in the URL would leak it into logs. Wirechat exchanges the cookie for a one-time ticket instead:

```mermaid
sequenceDiagram
  participant C as Client
  participant A as API
  participant R as Redis
  C->>A: POST /api/auth/ws-ticket (cookie)
  A->>R: SET ticket:uuid userId EX 10
  A-->>C: { ticket }
  C->>A: GET /ws?ticket=uuid (upgrade)
  A->>R: GETDEL ticket:uuid
  A-->>C: 101 Switching Protocols
```

### Sending a message

1. The client sends a `MESSAGE` frame. The server validates it and checks room membership.
2. The message is saved to PostgreSQL.
3. The server publishes it to the Redis channel for that room.
4. Every server instance receives it and forwards it to its own local sockets subscribed to that room, the sender included.

### Design decisions

| Decision | Why |
| --- | --- |
| Cookie auth instead of bearer tokens | An httpOnly cookie cannot be read by injected scripts. Same-origin serving through Nginx lets `SameSite=Lax` cover CSRF. |
| One-time, short-lived WebSocket tickets | They keep the JWT out of URLs and logs. A ticket expires in seconds and is consumed atomically with `GETDEL`, so it cannot be replayed. |
| Save first, then broadcast | Redis pub/sub is fire-and-forget. The database is the source of truth, so a client that reconnects simply refetches history. |
| Redis pub/sub for fan-out | No instance needs to know which sockets live on another instance. |
| Cursor pagination for history | Stable while new messages keep arriving. Offset paging would skip or repeat messages mid-scroll. |
| Presence from heartbeats, not only `close` events | Crashed tabs and dropped networks never fire `close`. The server pings every 15 seconds and drops a socket after two missed pongs, and a periodic sweep corrects anything left over. |
| Typing as a pulse | There is no "stopped typing" event to lose. Clients expire the indicator themselves a few seconds after the last pulse. |
| One DM per pair, enforced in the database | A canonical sorted `directKey` with a unique constraint holds no matter who starts the conversation. |
| Client state split by ownership | Server data lives in the TanStack Query cache. Live and UI data lives in Zustand stores. Live messages are written into the query cache, so each room has one list. |

## Getting started

### Prerequisites

- Docker and Docker Compose
- Node.js 22 or newer, to run the client (and the server outside Docker)
- Git

### Run the stack

```bash
git clone <repo-url> wirechat
cd wirechat

# create server/.env from the example in the Configuration section below
docker compose up --build
```

This starts Nginx, the app, PostgreSQL, Redis and Mailhog. Database migrations run automatically on container startup via `prisma migrate deploy`, so no manual migration step is needed.

| URL | What |
| --- | --- |
| `http://localhost` | Nginx: the API at `/api`, WebSocket at `/ws` |
| `http://localhost:8025` | Mailhog web UI. Verification emails arrive here |

### Run the client

```bash
cd client
npm install
npm run dev
```

Open `http://localhost:5173`. The Vite dev server proxies `/api` and `/ws` to Nginx, so the browser sees a single origin and cookies behave exactly as they do in production.

### Try it

1. Sign up at `/register`.
2. Open Mailhog at `http://localhost:8025` and click the verification link.
3. Log in, create a group, and share its link with a second browser profile.

## Configuration

Create `server/.env`. Development values for the Compose stack:

```bash
PORT=4750
NODE_ENV=development
DATABASE_URL=postgresql://dev:dev@db:5432/wirechat
REDIS_URL=redis://redis:6379
JWT_SECRET=replace-with-a-long-random-string

SMTP_HOST=smtp-relay.brevo.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=your-smtp-username
SMTP_PASS=your-smtp-password
SMTP_FROM="Wirechat <no-reply@your-domain.com>"

# origin of the client; used to build the link in verification emails
APP_URL=http://localhost:5173
```

SMTP credentials are not committed. Replace `SMTP_USER` and `SMTP_PASS` with your own Brevo (or other SMTP provider) credentials.

The client keeps a copy of the WebSocket protocol schemas. After changing `server/src/ws/protocol/schemas.ts`, run `npm run sync:protocol` in `client/` to refresh it, and do not edit the copy by hand.

## API reference

All endpoints are JSON. The session cookie is sent automatically on same-origin requests. Errors have the shape `{ "error": "ROOM_NOT_FOUND", "message": "Room not found!" }`, and validation failures add a `details` object of field messages.

### Auth (`/api/auth`)

| Method and path | Auth | Purpose |
| --- | --- | --- |
| `POST /register` | none | Create an account, sign in, send a verification email |
| `POST /login` | none | Sign in |
| `POST /refresh` | `rToken` cookie | Rotate the refresh token and issue a new token pair without extending the session |
| `POST /logout` | none | Revoke the refresh token and clear both session cookies |
| `POST /ws-ticket` | cookie | Get a one-time WebSocket ticket (valid for about 10 seconds) |
| `GET /verify-email?token=` | none | Confirm an email address |
| `POST /resend-verification` | cookie | Send a new verification email |

### Users (`/api/users`)

| Method and path | Purpose |
| --- | --- |
| `GET /me` | Current user. A 401 means logged out |
| `PATCH /me` | Change username or avatar |
| `PATCH /me/password` | Change password (needs the old one) |
| `POST /me/change-email` | Start an email change. Verification resets until the new address is confirmed |
| `DELETE /me` | Delete own account |
| `GET /search?q=` | Find users by username, to start a DM |

### Rooms (`/api/rooms`)

| Method and path | Purpose |
| --- | --- |
| `GET /me` | Rooms the current user belongs to |
| `POST /` | Create a group (the creator becomes owner) |
| `POST /direct` | Open or create the DM with another user |
| `GET /:roomId` | Room details |
| `GET /:roomId/members` | Members and roles |
| `GET /:roomId/messages?limit=&cursor=` | Message history, newest first |
| `GET /message/:messageId` | Get a single message by ID |
| `GET /:roomId/presences` | Which members are online right now |
| `POST /:roomId/join` | Join a group (needs a verified email) |
| `POST /:roomId/leave` | Leave a group |
| `POST /:roomId/promote`, `/demote` | Owner only: change an admin or member's role |
| `POST /:roomId/kick` | Owner kicks anyone below them, admins kick members |
| `POST /:roomId/transfer-ownership` | Owner only |
| `PATCH /:roomId` | Update room name (owner or admin) |
| `DELETE /:roomId` | Delete a group room (owner only) |

Sending, editing and deleting messages is done over WebSocket only.

### Limits

| Field | Rule |
| --- | --- |
| Username | 3 to 30 characters: letters, digits, underscore |
| Password | 8 to 128 characters |
| Room name | 1 to 100 characters |
| Message | 1 to 2000 characters after trimming |
| History page | `limit` 1 to 100, default 50 |

### Rate limits

| Limit | Rule |
|-------|------|
| API rate limit | 500 requests per 5 minutes per IP |
| Auth rate limit | 10 requests per 15 minutes per IP |
| Auth rate limit skip | `/ws-ticket` and `/refresh` endpoints are excluded from auth rate limiting |
| WebSocket message rate limit | 60 messages per 10 seconds per user |

## WebSocket protocol

Connect to `/ws?ticket=<ticket>`. Every frame is JSON shaped `{ "type": ..., "payload": ... }`.

**Client to server**

| Type | Payload | Notes |
| --- | --- | --- |
| `JOIN_ROOM` | `{ roomId }` | Joins a group, or subscribes this socket to a room the user already belongs to |
| `LEAVE_ROOM` | `{ roomId }` | Leaves the room |
| `MESSAGE` | `{ roomId, content }` | Saved, then broadcast to the room |
| `EDIT_MESSAGE` | `{ messageId, content }` | Own messages only |
| `DELETE_MESSAGE` | `{ messageId }` | Own messages only |
| `TYPING` | `{ roomId, isTyping }` | Sent as a pulse while typing |

**Server to client**

| Type | Payload |
| --- | --- |
| `MESSAGE` | `{ id, roomId, senderId, content, createdAt, editedAt, roomVersion }` |
| `MESSAGE_EDITED` | `{ id, roomId, content, editedAt, roomVersion }` |
| `MESSAGE_DELETED` | `{ id, roomId, roomVersion }` |
| `USER_JOINED`, `USER_LEFT` | `{ roomId, userId, timestamp }` |
| `TYPING` | `{ roomId, userId, isTyping }` |
| `PRESENCE_UPDATE` | `{ userId, isOnline }` |
| `USER_UPDATED` | `{ userId, username?, avatarUrl? }` |
| `ERROR` | `{ code, message }` |

Error codes are shared with REST. `INVALID_MESSAGE` means the client sent a malformed frame and is only worth logging. After `UNAUTHORIZED` the client should reconnect with a fresh ticket. Nothing is replayed after a reconnect: refetch message history over REST.

## Authentication flow

"Logged in" means the server accepts the cookie, so the client never reads the token and instead asks the server who it is.

1. On load the client calls `GET /api/users/me`. A 200 returns the user, a 401 means logged out, and anything else is an error screen with a retry button.
2. Login and register set an httpOnly `token` access cookie (`SameSite=Lax`, `Secure` in production, 15 minutes) and an httpOnly `rToken` refresh cookie (`SameSite=Lax`, `Secure` in production, 3 days, scoped to `/api/auth`).
3. When a request gets a 401, the client calls `/api/auth/refresh`. The server consumes the stored SHA-256 hash, issues a new token pair, and preserves the refresh token's original expiry. The client retries the original request once.
4. After a successful login the client refetches `me`, and the route guard sends the user to the app.
5. A reload repeats step 1 and refreshes the session if the access cookie has expired.
6. Logout revokes the presented refresh token in the database, clears both cookies, then the client empties its query cache and resets every store.
7. The email link opens the client's `/verify-email` page, which calls the verify endpoint once.

Email verification gates joining group rooms. Changing the email address resets verification until the new address is confirmed.

## Development

```bash
# server
cd server
npm install
npm test            # unit tests (Vitest)
npm run build       # bundle with tsdown

# client
cd client
npm install
npm run dev
npm run build
```

- **Tests:** the suite is unit tests with Prisma and Redis mocked. It covers the services, validation, middleware and handlers. There is no integration suite against a real database yet.
- **Adding a WebSocket message type:** add the Zod schema to the protocol file, add a handler under `server/src/ws/handlers`, route it in the dispatcher, then run `npm run sync:protocol` in the client.




