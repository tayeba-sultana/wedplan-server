# WedPlan — Wedding Planning Platform API

[Live website](https://wedplan-client-smoky.vercel.app/) · [Live API](https://wedplan-server-mw75.onrender.com/) · [Client repository](https://github.com/tayeba-sultana/wedplan-client) · [Server repository](https://github.com/tayeba-sultana/wedplan-server)

WedPlan connects customers planning a wedding with vendors across Bangladesh. This Express service manages the shared catalog, booking requests, account permissions, image uploads and vendor subscriptions. The [Next.js client](https://github.com/tayeba-sultana/wedplan-client) hosts sign-in and issues the JWTs used by protected API routes.

## Marketplace rules

- **Discovery.** Only approved, active listings appear in public search and category totals. The six categories are Photography, Makeup, Venue, Decor, Catering and Wedding Fashion. Search accepts literal text, location, category, minimum and maximum BDT prices, sort order and pagination.
- **Publishing.** Vendor submissions start pending and inactive. Owners manage their listings while administrators control approval. Free vendors can publish three services. Premium vendors have unlimited active slots and a badge during the paid period. Publication checks the current database record, including expiration.
- **Bookings.** A customer requests a service for an event date and location. Only the customer can cancel a pending request. Only the owning vendor can accept or reject it. A partial unique index prevents duplicate pending or accepted requests for the same customer and service.
- **Images.** The authenticated upload route validates file signatures, declared type and the 5 MB limit before forwarding an image to ImgBB. A profile photo is optional. Each service needs one to ten images. The server saves image references with profile and service updates.
- **Moderation.** Admins can block or unblock accounts, review or remove listings and inspect transactions. The admin API exposes no transaction editing actions.

## Roles and API map

All paths below are relative to the [API origin](https://wedplan-server-mw75.onrender.com/). See [API.md](API.md) for parameters, response shapes and lifecycle rules.

| Access | Important endpoints | Purpose |
| --- | --- | --- |
| Public | `GET /health`, `GET /api/services`, `GET /api/services/categories` | Check availability, browse listings and count services by category. |
| Signed in | `GET /api/auth/me`, `GET /api/services/:id` | Read the current user and authorized listing details. |
| Signed in | `PATCH /api/profile`, `POST /api/uploads/image` | Update permitted profile fields and upload a photo. |
| Customer | `GET /api/customer/overview`, `GET /api/customer/bookings`, `POST /api/customer/bookings`, `PATCH /api/customer/bookings/:id/cancel` | Review, request and cancel bookings. |
| Vendor | `GET /api/vendor/overview`, `GET /api/vendor/services`, `POST /api/vendor/services`, `PATCH /api/vendor/services/:id`, `DELETE /api/vendor/services/:id` | Manage the vendor's own catalog. |
| Vendor | `GET /api/vendor/bookings`, `PATCH /api/vendor/bookings/:id/status` | Review and respond to requests. |
| Vendor | `GET /api/vendor/subscription`, `POST /api/vendor/checkout` | Check entitlement or start test Checkout. |
| Admin | `GET /api/admin/overview`, `GET /api/admin/users`, `GET /api/admin/services`, `GET /api/admin/transactions` | Monitor activity and search records. |
| Admin | `PATCH /api/admin/users/:id/status`, `PATCH /api/admin/services/:id/status`, `DELETE /api/admin/services/:id` | Manage access and moderate services. |
| Stripe | `POST /api/stripe/webhook` | Process signed test events. |

Try the [service directory](https://wedplan-server-mw75.onrender.com/api/services) or [category counts](https://wedplan-server-mw75.onrender.com/api/services/categories) without an account.

## Authentication and storage

The client obtains a 15-minute JWT from Better Auth. Express reads the Bearer token and uses `jose` with the client's public JWKS to verify its signature, issuer, audience and expiration. It looks up the subject in MongoDB and checks the current role and blocked status. Protected writes derive identity from that authenticated user.

| MongoDB collection | Responsibility |
| --- | --- |
| `user` | Shared Better Auth identity, role, profile, account status and vendor entitlement. |
| `services` | Owner, gallery, BDT price, location, moderation state and visibility. |
| `bookings` | Customer, vendor and service references, event details and booking status. |
| `transactions` | Read-only payment receipts with invoice, subscription and vendor references. |
| `vendor_service_locks` | Advisory locks for publication checks on standalone MongoDB. |

Better Auth manages its own session, account, verification and signing-key data. Use a shared Atlas database or another replica set for transactional billing and publication checks.

### Stripe test subscriptions

Premium costs **৳500 per month**. The server fixes the price at 50,000 minor units and binds Checkout to the authenticated vendor. The webhook receives raw request bytes before the JSON parser. The Stripe SDK verifies the signature and the handler rejects live events.

Verified Stripe Checkout and invoice events are processed
server-side to record transactions and activate Premium.
Payment recovery supports the current Stripe API and
validates the authenticated vendor and checkout attempt.
Duplicate processing is prevented. A frontend redirect
alone cannot activate Premium.

Renewal extends the subscription period, while cancellation
and expiration are handled securely. When Premium expires,
the three oldest active listings remain published and
additional listings are paused without deleting bookings.

**Testing scope.** Automated tests cover signed webhook
events, duplicate protection, payment recovery and live-mode
rejection. A successful Stripe sandbox payment was verified,
with Premium activation and a paid BDT 500 transaction
confirmed on the deployed application. The temporary sandbox
has a limited lifetime. No real payments are processed.

## Technology

Node.js, Express 5, MongoDB's native driver, Better Auth JWTs, jose, Stripe, ImgBB, CORS, dotenv, nodemon and the Node.js test runner.

## Local development

Use Node.js 24 and npm. Run the [client](https://github.com/tayeba-sultana/wedplan-client#local-development) on port 3000 for sign-in and JWKS.

```sh
git clone https://github.com/tayeba-sultana/wedplan-server.git
cd wedplan-server
npm ci
```

Copy [.env.example](.env.example) to `.env` and set the same MongoDB connection and database name as the client. Leave unused provider secrets empty.

```dotenv
PORT=5000
MONGODB_URI=<mongodb-connection-string>
DB_NAME=wedplan
CLIENT_URL=http://localhost:3000
DNS_SERVERS=system
BETTER_AUTH_URL=http://localhost:3000
AUTH_JWKS_URL=http://localhost:3000/api/auth/jwks
JWT_ISSUER=http://localhost:3000
JWT_AUDIENCE=wedplan-api
IMGBB_API_KEY=<server-only-imgbb-key>
STRIPE_SECRET_KEY=<stripe-test-secret>
STRIPE_WEBHOOK_SECRET=<test-endpoint-signing-secret>
STRIPE_PREMIUM_CURRENCY=bdt
STRIPE_PREMIUM_AMOUNT=50000
```

| Command | Purpose |
| --- | --- |
| `npm run dev` | Run with automatic restarts. |
| `npm start` | Start the Express API. |
| `npm run seed` | Optionally create or refresh two demo vendors and six approved services in the configured database. Existing seed IDs are preserved. |
| `npm test` | Run the API and business-rule tests. |

Check [local health](http://localhost:5000/health) after startup. For Render, set `CLIENT_URL`, `BETTER_AUTH_URL` and `JWT_ISSUER` to `https://wedplan-client-smoky.vercel.app`. Set `AUTH_JWKS_URL` to `https://wedplan-client-smoky.vercel.app/api/auth/jwks` and keep `JWT_AUDIENCE=wedplan-api` on both deployments.
