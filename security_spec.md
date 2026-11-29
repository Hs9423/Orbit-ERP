# Ladli Beauty Retail ERP — Security Specification

## 1. Master Data Invariants
1. All Firestore reads and writes require a verified Google-authenticated user (`request.auth != null && request.auth.token.email_verified == true`).
2. Store Owner bootstrap: `himanshu9423@gmail.com` (verified) is trusted Owner (`isAdmin()`). Additional Owners/Staff must be activated via `/users/{uid}` or invited via `/staffInvites/{inviteId}` by an Owner (`isAdmin()`).
3. Non-invited strangers signing in with Google cannot self-activate (`active` must be `false` unless invited or bootstrap owner) and cannot read/write any store operational or financial collections.
4. Self-Privilege Escalation Prevention: Users creating `/users/{uid}` cannot assign `role: 'Owner'` (unless bootstrap owner) and users updating their own profile can only edit `name` and `updatedAt`.
5. Owner-Only Financial & Audit Data Isolation: `financeTx`, `financeConfig`, `peopleRegistry`, `fundingLedger`, `activityLog`, and `staffInvites` are strictly restricted to `isAdmin()`.
6. Strict Key & Type Validation (`isValid[Entity]`): Every create/update validates required keys (`hasAll`), allowed keys (`hasOnly` / `affectedKeys().hasOnly`), types, numeric bounds, string length limits (`image <= 450000` bytes), valid document IDs (`^[a-zA-Z0-9_\-\.]+$` or `^[a-zA-Z0-9_\-]+$`), and server timestamps (`request.time`).
7. Terminal State Locking: Credit notes (`returns` with `creditRedeemed == true`) cannot be un-redeemed or modified except by an Owner (`isAdmin()`).

## 2. The "Dirty Dozen" Attack Payloads
1. **Unauthenticated Product Read**: Anonymous client attempts `get /products/HK00101` -> `PERMISSION_DENIED`.
2. **Unverified Email Spoof**: Token with `email: 'himanshu9423@gmail.com'` and `email_verified: false` attempts `get /financeTx/tx1` -> `PERMISSION_DENIED`.
3. **Self-Assigned Owner Role**: Random user attempts `create /users/attackerUid` with `role: 'Owner', active: true` -> `PERMISSION_DENIED`.
4. **Role Escalation Update**: Active Staff attempts `update /users/staffUid` changing `role` to `'Owner'` -> `PERMISSION_DENIED`.
5. **Shadow Ghost Field Injection**: Active Staff attempts `create /products/P999` with extra field `isVerified: true` -> `PERMISSION_DENIED`.
6. **ID Poisoning Attack**: Attempt `create /products/AAAA... (200 chars)` or `/products/bad$id` -> `PERMISSION_DENIED`.
7. **Denial-of-Wallet Payload Bloat**: Attempt `create /products/P1` with 900KB `notes` or 1MB `image` -> `PERMISSION_DENIED`.
8. **Timestamp Forgery**: Attempt `create /sales/S1` with backdated `createdAt` not matching `request.time` -> `PERMISSION_DENIED`.
9. **Staff Accessing Owner Finance**: Active Staff attempts `list /financeTx` or `create /financeConfig/opening` -> `PERMISSION_DENIED`.
10. **PII Scraping on Users**: Active Staff attempts `get /users/otherStaffUid` or `list /users` -> `PERMISSION_DENIED`.
11. **Terminal Credit Note Reversal**: Active Staff attempts `update /returns/R1` changing `creditRedeemed` from `true` back to `false` -> `PERMISSION_DENIED`.
12. **Client-Bypassed List Query**: Uninvited verified user attempts `list /products` with `where('storeId', '==', 'ladli_agra')` -> `PERMISSION_DENIED`.
