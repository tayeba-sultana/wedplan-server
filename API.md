# WedPlan frontend API

All paths below include the /api prefix. Send Authorization: Bearer <JWT> except for the first two catalog routes. The vendor, customer and admin prefixes require the matching role. Blocked accounts receive 403. Use JSON unless sending FormData.

Successful responses use `{success:true,data:{...}}`. Tables show the contents of data. Creation and upload return 201, other successes 200. The existing GET /api/auth/me returns `{success:true,user}` directly.

Errors use `{success:false,error:{code,message,details?}}`. Expect 400 for invalid fields or IDs, 401 for missing or invalid JWT, 403 for permissions or ACTIVE_SERVICE_LIMIT, 404 for missing resources, 409 for DUPLICATE_BOOKING or conflicting state, 413 for oversized payloads, 502 for upload failure and 503 for unavailable dependencies.

IDs are strings and dates are ISO strings. A question mark indicates an optional field. Paginated routes take page (default 1) and limit (default 20, maximum 100). Pagination contains total, page, limit and totalPages (minimum 1).

## Catalog

| Route | Query | Data |
| --- | --- | --- |
| GET /api/services | search or q, category, location, name, minPrice, maxPrice, sort, page, limit | {services: ServiceSummary[], pagination} |
| GET /api/services/categories | none | {categories: [{category,count}]} |
| GET /api/services/:id | JWT required | {service: Service} |

Search matches name, description, location or category as case-insensitive literal text. Use sort=price_asc or price_desc. Default order is newest first. Only approved active listings count. Owners and admins can also open hidden services by ID.

Categories are photography, makeup, venue, decor, catering and `wedding-fashion` (Wedding Fashion). Use these values in service forms and category filters.

Service input requires name (2–120 characters), category, price (nonnegative number), location (2–200), description (10–5000) and images (1–10 HTTP or HTTPS URLs or bundled `/weddings/{category}.webp` paths). shortDescription is optional (up to 300 characters).

New and demo listings use BDT (৳) in major units. Price filters and price ordering include only BDT listings. Legacy listings without a currency have no confirmed taka quote. Submit a new price with `currency: "BDT"` when repricing one. Service summaries and booking service references include currency when known.

Service includes the input fields plus id, vendorId, status (pending, approved or rejected), isActive (boolean), createdAt and updatedAt. Catalog and admin reads add vendor (null or {id,name,businessName,subscriptionPlan}, plus email for admin). ServiceSummary omits description. Vendor lists and mutation responses omit vendor.

## Vendor

| Route | Body | Data |
| --- | --- | --- |
| GET /api/vendor/overview | ? | {services:{total,active,pendingApproval,approved,rejected,activeLimit,plan},bookings:Counts,recentBookings:Booking[]} |
| GET /api/vendor/services | ? | {services:Service[]} |
| POST /api/vendor/services | Service input | {service:Service} |
| PATCH /api/vendor/services/:id | Any service input fields and/or isActive boolean | {service:Service} |
| DELETE /api/vendor/services/:id | ? | {deleted:true,id} |
| GET /api/vendor/bookings | ? | {bookings:Booking[]} |
| PATCH /api/vendor/bookings/:id/status | {status:"accepted"} or {status:"rejected"} | {booking:Booking} |

New services start pending and inactive. Editing rejected content resubmits it for review. Activate approved listings with isActive=true. Free vendors have three active slots. Premium has activeLimit=null until expiry.

## Customer

| Route | Body | Data |
| --- | --- | --- |
| GET /api/customer/overview | ? | {bookings:Counts,recentBookings:Booking[]} |
| GET /api/customer/bookings | ? | {bookings:Booking[]} |
| POST /api/customer/bookings | {serviceId,eventDate,eventLocation,message?} | {booking:Booking} |
| PATCH /api/customer/bookings/:id/cancel | ? | {booking:Booking} |

Use YYYY-MM-DD or an ISO timestamp for eventDate. eventLocation takes 2?300 characters and message up to 2000. Only pending requests can change status. A pending or accepted request prevents another for that customer and service. Own-service requests are forbidden.

Counts contains total, pending, accepted, rejected and cancelled. Booking contains id, serviceId, customerId, vendorId, eventDate, eventLocation, message, status, createdAt and updatedAt. Booking lists, mutations and customer overview add nullable service {id,name,category,price,location,image}, customer {id,name,email} and vendor {id,name,businessName}. Overviews return up to five recent bookings.

## Admin

All three list routes accept search or q, page and limit.

| Route | Additional query or body | Data |
| --- | --- | --- |
| GET /api/admin/overview | ? | {users:{customer,vendor,admin,total},services:{pending,pendingApproval,approved,rejected,total},bookings:Counts,transactions:{total},recentBookings:Booking[]} |
| GET /api/admin/users | role=customer/vendor/admin, status=blocked/active | {users:User[],pagination} |
| PATCH /api/admin/users/:id/status | {isBlocked:boolean} or {status:"blocked"/"active"} | {user:User} |
| GET /api/admin/services | status, category, vendorId, isActive=true/false | {services:Service[],pagination} |
| PATCH /api/admin/services/:id/status | {status:"approved"/"rejected"/"pending",isActive?:boolean} | {service:Service} |
| DELETE /api/admin/services/:id | ? | {deleted:true,id} |
| GET /api/admin/transactions | status | {transactions:Transaction[],pagination} |

Approval preserves availability by default. Send isActive=true with approval to publish immediately within the vendor limit. Rejection and pending review deactivate the listing.

User has id, name, email, role, isBlocked, businessName and subscriptionPlan. The list also returns subscriptionExpiresAt, roleSelected and createdAt. Transaction contains id and available transactionId, provider, bookingId, vendorId, customerId, amount, currency, status, createdAt and updatedAt. Transactions are read-only.

## Account and images

PATCH /api/profile accepts one or more of name, businessName, phone, location, bio, avatarUrl or image. The last two are aliases for a photo URL. Omit both to preserve the photo. Send null or an empty string to clear both fields. Identity, email, role, block and plan fields are protected. Returns {user:User} with roleSelected, subscriptionExpiresAt, phone, location, bio and avatarUrl.

POST /api/uploads/image takes FormData with image or file, or JSON {image,mimeType?,name?} with base64 or a data URL. JPEG, PNG, WebP and GIF up to 5 MiB. Returns {url,displayUrl,deleteUrl,thumbUrl,mimeType,size,width,height}. Size is bytes. Delete and thumbnail URLs and dimensions may be null. Keep deleteUrl private. Configure IMGBB_API_KEY only on the server.

## Server checks

Run npm test for isolated route checks. Run npm run seed with a reachable development MongoDB to populate two demo vendor records and six approved active services. Re-running refreshes the demo listings. No login credentials or payment flows are created.

## Vendor subscriptions in Stripe test mode

- POST /api/vendor/checkout requires an authenticated vendor. Send an empty JSON object. The server sets the vendor, monthly interval and BDT 500 price and returns data.url. A missing test configuration returns 503.
- GET /api/vendor/subscription returns premium, expiresAt, available, active, subscriptionOpen and confirmed. The optional attempt query must match the paid attempt for confirmed to be true. Check again reconciles a matching pending attempt using the server-saved Checkout Session and Stripe test records. The attempt alone cannot grant access.
- POST /api/stripe/webhook requires the original JSON bytes and Stripe-Signature. Only signed test events are processed. Admin transactions remain read-only. Receipts store BDT in major units with a unique document ID per invoice.

### Setup

1. Use a Stripe sandbox with BDT card payments supported, and MongoDB Atlas or a replica set for atomic billing writes. Set the first CLIENT_URL origin to the client, such as http://localhost:3000.
2. In the server .env set STRIPE_SECRET_KEY to a sandbox key (sk_test_, rk_test_ or rkcs_test_) with permission to create and read Checkout Sessions and read subscriptions, invoices and invoice payments. Set STRIPE_PREMIUM_CURRENCY=bdt and STRIPE_PREMIUM_AMOUNT=50000. Keep secrets out of client variables.
3. Forward test events to the Express server. For local development use the Stripe CLI with the sandbox account.

```sh
stripe listen --events checkout.session.completed,checkout.session.async_payment_succeeded,invoice.payment_succeeded,customer.subscription.updated,customer.subscription.deleted,checkout.session.expired --forward-to http://localhost:5000/api/stripe/webhook
```

4. Set STRIPE_WEBHOOK_SECRET to the signing secret from this listener or the matching sandbox endpoint. Use snapshot events with the invoice parent.subscription_details schema (SDK API version 2026-12-16.endive). Restart the backend.
5. Open /dashboard/vendor?tab=plans as a vendor and use Stripe test details only. A completed redirect alone grants nothing. Verify a single receipt in the admin dashboard and Premium on the vendor's listings.

Paid Checkout events and Check again verify the paid invoice and active subscription item period. Both share the invoice receipt with invoice.payment_succeeded, which also handles renewals. Failed renewals grant no additional time. Cancel subscriptions in the Stripe sandbox. Scheduled cancellations keep the paid period, while subscription deletion or terminal cancellation revokes access. Expiration checks run at startup and every minute. Publication always checks the current vendor record. The three oldest active listings stay published after downgrade and additional services are paused without deleting bookings. A pending Stripe subscription can recover on a later paid renewal. An expired Checkout Session releases the pending attempt.
