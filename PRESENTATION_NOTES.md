# SecureDocs — B.Tech Presentation & Viva Notes

Simple, code-accurate notes written so a B.Tech student can explain every part of SecureDocs clearly during a presentation or viva.

---

## 1. What SecureDocs Is & The Problem It Solves

- **What it is:** SecureDocs is a secure, multi-user **Document Management System** built with Node.js, Express.js, MongoDB Atlas (Mongoose), Node.js streams, and a minimal React + Vite frontend.
- **Problem it solves:** Simply storing uploaded files in a shared folder causes serious security and reliability issues:
  - Weak or plain-text passwords compromise accounts.
  - Missing ownership checks let one user read or delete another user's private files.
  - Loading entire files into RAM wastes memory during uploads and downloads.
  - Trusting filenames or browser MIME types allows path-traversal attacks and disguised executables.
- **How SecureDocs solves it:** Strong password validation + `bcrypt`, JWT authentication with rate limiting, ownership + RBAC middleware, streamed uploads with magic-byte checks & SHA-256 duplicate detection, per-document bcrypt passwords, consent-based view-only sharing, Recycle Bin recovery, private favourites, dynamic UTC expiry tracking, and append-only activity history.

---

## 2. Architecture & Request Flow

```text
React Frontend (localhost:5173)
        |  Fetch API / XHR (JSON or FormData + Bearer JWT)
        v
Express Backend (localhost:5000)
  1. Request logger (method, path, status, ms — never logs secrets)
  2. CORS middleware (localhost:5173 / 127.0.0.1:5173, exposes Content-Disposition)
  3. express.json() (parses JSON; skips multipart uploads)
  4. Rate limiters (/api/auth/login, /api/auth/register, /api/documents/:id/verify-password)
  5. Middleware (protect -> authorizeRoles if admin route)
  6. Controller (validation + ownership/share checks + business logic)
  7. MongoDB Atlas (metadata/shares/activity) + storage/ (file bytes via streams)
  8. Consistent JSON response (or centralized errorHandler)
```

---

## 3. Core Concepts in Simple Language

### Why MongoDB + local `storage/`?
- **MongoDB** holds small, searchable structured records (`users`, `documents`, `documentshares`, `documentactivities`).
- **`storage/`** holds the actual binary file bytes using unique UUID filenames (`crypto.randomUUID()`), keeping database queries fast and enabling streaming I/O.
- `storageName` is stripped from API responses so internal filenames are never exposed.

### Streams, Busboy & SHA-256 Duplicate Detection
- **`busboy`** parses `multipart/form-data` as a Readable stream (`fileStream`) instead of buffering the whole file in RAM.
- While chunks stream straight to disk via `pipeline()`, we simultaneously:
  1. Count bytes (`10 MB` per-file limit, reject `0`-byte files).
  2. Feed each chunk into `crypto.createHash('sha256')` to compute the **SHA-256 content hash**.
  3. Save only the first **`512` bytes** to verify the **magic-byte file signature** (blocks `.exe` renamed to `.pdf`, checks PDF/PNG/JPEG/WEBP/DOC/DOCX headers, rejects null bytes in text files).
- Duplicate detection compares `contentHash` scoped strictly to `owner: req.user._id` (detects identical files even with different names, warns if in Recycle Bin, never leaks another user's document, and requires explicit `confirmDuplicate: 'true'` to upload anyway).
- **Total account limit** enforces at most `20` documents per user (active + Recycle Bin), returning **`20 files limit is exceeded`** on single or bulk uploads when exceeded.
- **Bulk upload** processes files independently and supports partial success (`207 Multi-Status`).

### Authentication, Password Policy & Rate Limiting
- **Registration:** Validates email syntax & normalization (`trim` + `lowercase`), enforces strong passwords (`8–128` chars, uppercase, lowercase, number, special character), hashes with `bcrypt` (`10` salt rounds), and forces `role: 'user'`.
- **Login:** Does **not** enforce the new registration password rules so legacy users keep logging in; always returns generic `401 "Invalid email or password"` to prevent account enumeration.
- **Rate limiting (`rateLimitMiddleware.js`):** Simple in-memory `Map` returning `429` + `Retry-After` on `/api/auth/login`, `/api/auth/register`, and `/api/documents/:id/verify-password`.

### Document Password Protection & Consent-Based Sharing
- **Document passwords** are separate from account login passwords, stored as bcrypt hashes (`select: false`) with an integer `accessPasswordVersion`.
- Verifying a document password issues a **10-minute `X-Document-Access-Token`** bound to `(userId, documentId, accessPasswordVersion)` and kept **only in React memory** (never `localStorage`). Changing or removing the password bumps `accessPasswordVersion`, immediately invalidating old tokens.
- **Sharing** is **consent-based** (recipient must explicitly `accept`) and **strictly view-only** (only the document owner can download). Sharing never bypasses document password protection.

### Recycle Bin, Favourites & Activity History
- **Recycle Bin:** Soft-delete sets `isDeleted`, `deletedAt`, and `deletedBy` while keeping the physical file and `isFavourite` intact. Restore recovers the file without reactivating revoked shares. Permanent delete removes the file from `storage/`, cleans up lingering `DocumentShare` rows, deletes the `Document` record, and **preserves `DocumentActivity`**.
- **Favourites:** Stored as `isFavourite` boolean on `Document` (private to owner, idempotent, filtered via `?favourite=true`, hidden when deleted, preserved on restore).
- **Activity History:** Append-only `DocumentActivity` records successful actions (including `VIEW`, `SHARED_DOCUMENT_VIEWED`, `PERMANENT_DELETE`, and `performedBy`) without ever storing passwords, JWTs, or file contents.

### Dynamic Document Expiry
- Expiry dates are normalized to **UTC midnight (`00:00:00.000Z`)** so timezone offsets don't shift dates by a day.
- `validityStatus` is calculated dynamically (`Valid`/`Active`, `Expiring Soon`, `Expired`, `No Expiry Date`) and filtered inside MongoDB using `$dateAdd` and `$expr`.
- Past dates are rejected when uploading, editing expiry, or setting share expiration.

---

## 4. Likely Viva Questions & Short Answers

1. **Why hash passwords with `bcrypt` instead of encrypting or storing plain text?**
   `bcrypt` is a slow, one-way salted hash. Even if MongoDB is exposed, original passwords cannot be recovered.
2. **How do you detect duplicates even when a file is renamed?**
   By computing a **SHA-256 hash** of the actual file bytes while streaming — identical content produces the exact same hash regardless of filename.
3. **Why check magic bytes if you already check the file extension?**
   Anyone can rename `virus.exe` to `report.pdf`. Checking the opening bytes (`%PDF-` vs. `MZ`) catches disguised executables.
4. **How do you prevent a stolen access token from unlocking another document?**
   The short-lived `X-Document-Access-Token` encodes `userId`, `documentId`, and `accessPasswordVersion` inside the signed JWT and verifies all three on every request.
5. **What is the difference between `401` and `403`?**
   `401` = missing/invalid/expired authentication (who are you?). `403` = authenticated, but not permitted for that resource/action.
6. **Why does Activity History survive permanent deletion?**
   `DocumentActivity` has no cascading delete and stores `documentName` and `documentOwnerId` snapshots directly, so audit records stay valid even after the `Document` row is deleted.
7. **Why use UTC midnight for expiry dates?**
   To compare calendar dates consistently across server and client timezones without marking a document expired early on its expiry day.
8. **Does hiding buttons in React secure the API?**
   No. Every rule (ownership, view-only sharing, password locks, extension preservation, rate limiting) is enforced on the Express backend.
