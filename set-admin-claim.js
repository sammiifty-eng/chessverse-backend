#!/usr/bin/env node
/**
 * CHESSVERSE — Trusted Firebase Admin Custom Claim Utility
 *
 * Usage:
 *   node set-admin-claim.js grant  <FIREBASE_UID>
 *   node set-admin-claim.js revoke <FIREBASE_UID>
 *   node set-admin-claim.js check  <FIREBASE_UID>
 *
 * Requires FIREBASE_SERVICE_ACCOUNT_JSON or GOOGLE_APPLICATION_CREDENTIALS in environment.
 * NEVER run this in a browser or commit service account keys to git.
 */

'use strict';

require('dotenv').config();
const admin = require('firebase-admin');

function initAdmin() {
  if (admin.apps.length) return;
  const projectId = process.env.FIREBASE_PROJECT_ID || 'chess-d8972';
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    const svc = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    admin.initializeApp({
      credential: admin.credential.cert(svc),
      projectId: svc.project_id || projectId,
    });
  } else {
    admin.initializeApp({
      credential: admin.credential.applicationDefault(),
      projectId,
    });
  }
}

async function main() {
  const [action, uid] = process.argv.slice(2);
  if (!['grant', 'revoke', 'check'].includes(action) || !uid || uid.length < 10) {
    console.error('Usage: node set-admin-claim.js <grant|revoke|check> <FIREBASE_UID>');
    process.exit(1);
  }

  initAdmin();
  const user = await admin.auth().getUser(uid);
  const existing = user.customClaims || {};

  if (action === 'check') {
    console.log(`UID: ${uid} (${user.email || user.displayName || 'no email'})`);
    console.log('Custom claims:', JSON.stringify(existing, null, 2));
    return;
  }

  const nextClaims = { ...existing, admin: action === 'grant' };
  if (action === 'revoke') delete nextClaims.admin;

  await admin.auth().setCustomUserClaims(uid, nextClaims);
  // Revoke existing refresh tokens so clients pick up the new claim promptly.
  await admin.auth().revokeRefreshTokens(uid);

  console.log(
    `Successfully ${action === 'grant' ? 'GRANTED' : 'REVOKED'} admin claim for UID ${uid}. ` +
    'User must sign out and sign back in (or force token refresh) to receive updated claims.'
  );
}

main().catch((err) => {
  console.error('Failed:', err.message);
  process.exit(1);
});
