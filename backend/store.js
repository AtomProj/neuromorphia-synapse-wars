// ============================================================================
// NEUROMORPHIA: SYNAPSE WARS — Portable Storage Adapter Factory
// Supports Firestore (default on Google Cloud) and drop-in PostgreSQL migration
// for future self-hosted / Russian VPS deployment (set STORAGE_DRIVER=postgres).
// ============================================================================

import { createFirestoreStore } from './firestoreStore.js';

export function createStore() {
  const driver = (process.env.STORAGE_DRIVER || 'firestore').toLowerCase();
  if (driver === 'postgres') {
    throw new Error(
      'PostgreSQL adapter placeholder: implement backend/postgresStore.js with pg Pool using process.env.DATABASE_URL for VPS hosting.'
    );
  }
  return createFirestoreStore();
}
