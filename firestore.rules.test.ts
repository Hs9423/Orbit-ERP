/**
 * Dirty Dozen adversarial security rule verification payloads for Ladli Beauty Retail ERP.
 * Targets @firebase/rules-unit-testing when run against a local Firestore emulator.
 */
export const DIRTY_DOZEN_SPECS = [
  { id: 1, name: 'Unauthenticated Product Read', path: 'products/HK00101', op: 'get', expected: 'PERMISSION_DENIED' },
  { id: 2, name: 'Unverified Email Admin Spoof', path: 'financeTx/tx1', op: 'get', expected: 'PERMISSION_DENIED' },
  { id: 3, name: 'Self-Assigned Owner Role on Create', path: 'users/attackerUid', op: 'create', expected: 'PERMISSION_DENIED' },
  { id: 4, name: 'Staff Role Escalation on Update', path: 'users/staffUid', op: 'update', expected: 'PERMISSION_DENIED' },
  { id: 5, name: 'Shadow Ghost Field on Product', path: 'products/P999', op: 'create', expected: 'PERMISSION_DENIED' },
  { id: 6, name: 'ID Poisoning (>128 chars or invalid chars)', path: 'products/bad$id', op: 'create', expected: 'PERMISSION_DENIED' },
  { id: 7, name: 'Denial-of-Wallet Bloat (>450KB image)', path: 'products/P1', op: 'create', expected: 'PERMISSION_DENIED' },
  { id: 8, name: 'Timestamp Forgery (non-request.time)', path: 'sales/S1', op: 'create', expected: 'PERMISSION_DENIED' },
  { id: 9, name: 'Staff Accessing Owner Finance Ledger', path: 'financeTx', op: 'list', expected: 'PERMISSION_DENIED' },
  { id: 10, name: 'PII Scraping on Users Collection', path: 'users', op: 'list', expected: 'PERMISSION_DENIED' },
  { id: 11, name: 'Terminal Credit Note Reversal by Staff', path: 'returns/R1', op: 'update', expected: 'PERMISSION_DENIED' },
  { id: 12, name: 'Uninvited Google User List Bypass', path: 'products', op: 'list', expected: 'PERMISSION_DENIED' },
] as const;
