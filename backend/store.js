// ============================================================================
// NEUROMORPHIA: NEURONS — Portable Storage Adapter Factory
// Auto-selects PostgreSQL 16 when DATABASE_URL or STORAGE_DRIVER=postgres is set
// (production Russian VPS / Neuromorphia shared DB), or built-in Node 22 SQLite
// (zero-config standalone VPS & local dev).
// ============================================================================

import { createSqlStore } from './sqlStore.js';

export async function createStore({ hub = null } = {}) {
  const explicit = (process.env.STORAGE_DRIVER || '').trim().toLowerCase();
  const hasPgUrl = Boolean((process.env.DATABASE_URL || '').trim());

  if (explicit === 'firestore') {
    const { createFirestoreStore } = await import('./firestoreStore.js');
    return createFirestoreStore();
  }

  const driver = explicit === 'postgres' || (!explicit && hasPgUrl) ? 'postgres' : 'sqlite';
  return createSqlStore({
    driver,
    databaseUrl: process.env.DATABASE_URL || '',
    sqlitePath: process.env.SQLITE_PATH || '',
    hub,
  });
}
