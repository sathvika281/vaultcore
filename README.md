# SecureDocs — Secure Document Management System

SecureDocs is a full-stack, multi-user document management system built as a modular monolithic backend (**Node.js + Express + MongoDB Atlas**) with a minimal, responsive **React + Vite** frontend.

Users can register with strong password validation, log in securely with JWTs, upload single or multiple files using Node.js streams (with magic-byte validation and SHA-256 duplicate detection), favourite documents, track expiry dates, lock documents with separate bcrypt passwords, share documents with consent (view-only), restore files from a Recycle Bin, and inspect activity history.

---

## Problem Statement

Managing files securely across multiple users requires more than saving files to disk:
- Weak or plain-text passwords expose user accounts.
- Without ownership checks and role-based access control (RBAC), one user could access or delete another user's private files.
- Loading large files fully into memory during uploads and downloads wastes RAM.
- Trusting user-provided filenames or browser MIME types enables path-traversal attacks and disguised executables.

## Objectives

1. Build a modular REST API using Node.js, Express.js (CommonJS), and MongoDB/Mongoose.
2. Implement strong authentication (`bcrypt`, JWT, email normalization, password policy, login rate limiting).
3. Enforce strict ownership, role-based access control (`user`, `admin`), and consent-based view-only sharing.
4. Process file uploads and downloads efficiently with Node.js streams, magic-byte checks, and SHA-256 duplicate detection.
5. Support Recycle Bin recovery, private favourites, dynamic expiry tracking, and append-only activity history.
6. Provide a calm, minimal React frontend that integrates cleanly with every backend endpoint.

---

## Main Features

1. **Authentication & Account Security (Phase 1):** Email syntax validation & normalization, strong password policy (`8–128` chars, uppercase, lowercase, number, special character), live frontend strength bar & confirm password, `bcrypt` hashing, JWT auth, anti-enumeration login errors, and rate limiting on `/api/auth/login` and `/api/auth/register`.
2. **Stream Upload, Validation & Bulk Upload (Phase 2):** Single & bulk upload (max `10` files per bulk batch, max `20` total files per user account across active + Recycle Bin, max `10 MB` per file) via `busboy` + `pipeline()`, extension + MIME matching, opening-byte (magic signature) checks rejecting disguised executables, sanitized filenames, incremental SHA-256 duplicate detection (with active & Recycle Bin awareness and explicit `confirmDuplicate` override), and partial-success reporting (`207`).
3. **Document Management, Sharing & Access Protection (Phase 3):** Ownership checks on every endpoint, rename extension preservation, hidden internal `storageName`, optional per-document bcrypt access passwords with rate-limited verification (`POST /api/documents/:id/verify-password`), 10-minute in-memory `X-Document-Access-Token` bound to `(userId, documentId, accessPasswordVersion)`, consent-based **view-only** sharing (only the uploader can download), and inline streaming preview (`pdf`, `png`, `jpg`, `webp`, `txt`).
4. **Recycle Bin, Favourites & Activity History (Phase 4):** Soft-delete, restore, sortable Recycle Bin, safe permanent deletion (cleans physical file + lingering shares while preserving activity history), private idempotent favourites (`PUT /api/documents/:id/favourite` + `?favourite=true`), and append-only `DocumentActivity` including `VIEW` and `SHARED_DOCUMENT_VIEWED` with actor attribution.
5. **Document Expiry & Validity Tracking (Phase 5):** Optional UTC calendar expiry dates (`>= today` on upload/edit/share), configurable reminder windows (`0–3650` days, default `30`), dynamic `validityStatus` (`Valid`/`Active`, `Expiring Soon`, `Expired`, `No Expiry Date`), and MongoDB `$dateAdd`/`$expr` filtering.
6. **Admin APIs:** Role-gated user listing, role updates (blocks self-demotion), and active document listing.
7. **Minimal React Frontend (`client/`):** Pale sage-green sidebar (`#F0F4EC`), warm-white background (`#FAFAF6`), consistent green outline icons, ultra-minimal **Home** welcome page, unified **Shared Documents** tabs, and clean dialogs.

---

## Technology Stack

| Layer | Technology | Purpose |
|---|---|---|
| Backend Runtime | Node.js | JavaScript runtime |
| API Framework | Express.js | REST routing & middleware |
| Database | MongoDB Atlas | Stores users, metadata, shares, and activity logs |
| ODM | Mongoose | Schemas, models, indexes, and queries |
| Security | `bcrypt`, `jsonwebtoken` | Password hashing, JWT auth, doc access tokens |
| File Uploads | `busboy` | Streaming `multipart/form-data` parser |
| File I/O & Hashing | Node.js `fs`, `path`, `crypto`, `stream/promises` | Safe UUID paths, SHA-256 hashing, streams |
| Config | `dotenv` | Environment variables from `.env` |
| Dev Tool | `nodemon` | Auto-restart during backend development |
| Frontend | React, Vite, CSS, Fetch API / XHR | Minimal responsive UI with real upload progress |
| API Testing | Postman / Node scripts | REST API and integration testing |

---

## Project Folder Structure

```text
VaultCore/
|-- client/                         # React + Vite frontend
|   |-- src/
|   |   |-- components/
|   |   |   |-- AccountPage.jsx         # Profile & security overview
|   |   |   |-- ActivityPage.jsx        # Activity timeline & modal
|   |   |   |-- AdminUsersPage.jsx      # Admin user list & role updates
|   |   |   |-- DocumentDetailModal.jsx # Inline preview, metadata & unlock
|   |   |   |-- DocumentsPage.jsx       # Document table, favourites, filters, actions
|   |   |   |-- Icons.jsx               # Sage-green outline icons & illustration
|   |   |   |-- Modal.jsx               # Reusable dialog component
|   |   |   |-- OverviewPage.jsx        # Minimal Home welcome page
|   |   |   |-- RecycleBinPage.jsx      # Deleted docs, restore, permanent delete
|   |   |   |-- SharingPage.jsx         # Shared With Me, Requests & Outgoing tabs
|   |   |   |-- UploadDialog.jsx        # Single/bulk upload, progress & duplicates
|   |   |-- utils/
|   |   |   |-- format.js               # Formatting, password strength & email helpers
|   |   |-- api.js                      # Backend API base URL configuration
|   |   |-- App.jsx                     # Sidebar shell, auth views & route guards
|   |   |-- index.css                   # Pale sage & warm-white design system
|   |   |-- main.jsx                    # React entry point
|-- src/                            # Express backend (CommonJS)
|   |-- config/db.js                    # MongoDB Atlas connection
|   |-- controllers/
|   |   |-- authController.js           # Register & login
|   |   |-- documentController.js       # Upload, bulk, CRUD, view, download, trash, fav, pw, activity
|   |   |-- shareController.js          # Consent-based view-only sharing workflow
|   |   |-- userController.js           # Profile & admin user management
|   |-- middleware/
|   |   |-- authMiddleware.js           # Bearer JWT verification (protect)
|   |   |-- errorMiddleware.js          # 404 & centralized error handler
|   |   |-- rateLimitMiddleware.js      # In-memory rate limiter for auth & doc password
|   |   |-- roleMiddleware.js           # Role-based access control (authorizeRoles)
|   |-- models/
|   |   |-- Document.js                 # Metadata, hash, soft-delete, expiry, pw, favourite
|   |   |-- DocumentActivity.js         # Append-only activity history schema
|   |   |-- DocumentShare.js            # Sharing requests & accepted shares schema
|   |   |-- User.js                     # User account schema
|   |-- routes/                         # admin, auth, document, share, user routes
|   |-- utils/
|   |   |-- activityLogger.js           # Safe activity logging & formatting
|   |   |-- expiry.js                   # UTC expiry math & response sanitizer
|   |   |-- fileValidation.js           # Filename, extension, MIME & magic-byte checks
|   |   |-- token.js                    # JWT & document access token helpers
|   |   |-- validation.js               # Email, password policy & ObjectId helpers
|   |-- app.js                          # Express app, logger, CORS, routes, errors
|   |-- server.js                       # Loads .env, connects DB, starts HTTP server
|-- storage/                        # Local uploaded files (ignored by Git)
|-- .env                            # Local secrets (ignored by Git)
|-- package.json
|-- PRESENTATION_NOTES.md
|-- README.md
```

---

## MongoDB Collections

| Collection | Model File | Purpose |
|---|---|---|
| `users` | `src/models/User.js` | User accounts (`email` unique & lowercased, `password` bcrypt hash `select: false`, `role` enum `'user'|'admin'`). |
| `documents` | `src/models/Document.js` | Document metadata (`originalName`, unique UUID `storageName` hidden from API responses, `mimeType`, `size`, SHA-256 `contentHash`, `owner`, soft-delete fields, `expiryDate`/`expiryReminderDays`, bcrypt `accessPassword`/`accessPasswordVersion` `select: false`, `isFavourite`). |
| `documentshares` | `src/models/DocumentShare.js` | Consent-based sharing records (`documentId`, `ownerId`, `recipientId`, `permissions`, `status`, `expiresAt`, `respondedAt`) with partial unique index preventing duplicate active shares. |
| `documentactivities` | `src/models/DocumentActivity.js` | Append-only audit events (`documentId`, `documentName`, `documentOwnerId`, `userId`, `action`, `details`, `metadata`, `createdAt`) surviving permanent document deletion. |

---

## API Route Groups

| Group | Base Path | Key Endpoints |
|---|---|---|
| Health | `/` & `/api/health` | `GET /`, `GET /api/health` |
| Auth | `/api/auth` | `POST /register`, `POST /login` (rate-limited) |
| Users | `/api/users` | `GET /me` |
| Documents | `/api/documents` | `POST /upload`, `POST /bulk-upload`, `GET /`, `GET /trash`, `GET /activity/me`, `GET /:id`, `GET /:id/view`, `GET /:id/download`, `GET /:id/activity`, `PUT /:id`, `PUT /:id/favourite`, `PUT /:id/expiry`, `PUT /:id/restore`, `POST/PUT/DELETE /:id/password`, `POST /:id/verify-password` (rate-limited), `DELETE /:id`, `DELETE /:id/permanent` |
| Sharing | `/api/shares` | `POST /`, `GET /incoming`, `GET /shared-with-me`, `GET /outgoing`, `PUT /:id/accept`, `PUT /:id/reject`, `PUT /:id/permissions`, `PUT /:id/revoke` |
| Admin | `/api/admin` | `GET /users`, `GET /documents`, `PUT /users/:id/role` |

### Query Parameters on `GET /api/documents`
- `search` (case-insensitive escaped regex), `mimeType`, `validityStatus` (`valid|expiringSoon|expired|noExpiryDate`), `favourite` (`true|false`), `sortBy` (`createdAt|originalName|size`), `order` (`asc|desc`), `page`, `limit` (`1–100`).

---

## Environment Variables

Create `.env` in the project root using placeholders only (never commit real secrets):

```env
PORT=5000
NODE_ENV=development
MONGO_URI=mongodb+srv://<username>:<password>@<cluster-url>/vaultcore?retryWrites=true&w=majority
JWT_SECRET=<your-long-random-secret>
JWT_EXPIRES_IN=1d
```

---

## Setup & Running (Windows PowerShell)

```powershell
# Install dependencies
cd c:\VaultCore
npm install
cd c:\VaultCore\client
npm install

# Terminal 1 — Backend (http://localhost:5000)
cd c:\VaultCore
npm run dev

# Terminal 2 — Frontend (http://localhost:5173)
cd c:\VaultCore\client
npm run dev

# Frontend production build
cd c:\VaultCore\client
npm run build
```

---

## Known Limitations

- Files are stored in the local `storage/` folder (no cloud object storage).
- Rate limiting (`login`, `register`, `verify-password`) uses an in-memory `Map` (single-instance, resets on server restart).
- Sharing is intentionally **view-only** (`permissions: 'view'`); only the document owner can download.
- No email verification, password reset, refresh tokens, antivirus scanning, or file encryption at rest.
- First admin account must be promoted directly in MongoDB (`role: "admin"`).
