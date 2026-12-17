'use strict';
// Fork (see AGENTS.md): an optional maintenance account for whoever runs the installation (e.g. the company
// that deploys and maintains it for clients). It is deliberately limited, NOT a hidden backdoor:
//   - It has NO password and NO code baked in: it cannot sign in at all until the operator enrols their own
//     hardware security key (YubiKey / FIDO2) from a position of control — from the server itself (loopback)
//     or by placing a one-time enrolment file in the data folder. Nobody, not even a global admin, can enrol
//     a key remotely.
//   - Sign-in is ONLY the hardware key (WebAuthn, user-verification required — the key needs its PIN). There
//     is no password, OTP or recovery path, so a leaked database reveals no usable secret.
//   - Several keys can be enrolled, and keys can be added or removed later (from loopback, or while signed in
//     with an already-enrolled key). Losing every key means re-enrolling from the server (loopback).
//   - It is hidden from the normal account lists, but its presence and its keys are visible from the server
//     (loopback) and every sign-in is in the login records, so it is auditable, not secret.
// This module only decides WHO may enrol/list/remove keys and keeps the account row; the WebAuthn crypto is
// the shared src/auth-factors.js, and sign-in goes through the normal passkey route.
const fs = require('fs');
const path = require('path');

const MAINT_ID = 'maint', MAINT_USERNAME = '__maintenance__', MAINT_NAME = '维护管理员';
const isLoopback = ip => /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/.test(String(ip || ''));

// ensureRow(): creates/returns the account row (admin, no password). upsertKeyName / listKeys / removeKey /
// clear operate on the passkey factors of MAINT_ID through the provided auth-factors instance.
function createMaintenanceAdmin({ dataDir, factors, ensureRow, countKeys }) {
  const enrollFile = path.join(dataDir, 'maint-enroll');
  const enrollFileOpen = () => { try { return fs.existsSync(enrollFile); } catch (e) { return false; } };
  const consumeEnrollFile = () => { try { fs.rmSync(enrollFile, { force: true }); } catch (e) {} };
  // May the caller add a key now? From the server itself, with the one-time file, or already signed in as maint.
  const mayEnroll = (ip, signedInAsMaint) => !!signedInAsMaint || isLoopback(ip) || enrollFileOpen();
  // May the caller see/remove keys? From the server itself, or signed in as maint.
  const mayManage = (ip, signedInAsMaint) => !!signedInAsMaint || isLoopback(ip);
  return {
    MAINT_ID, MAINT_USERNAME, MAINT_NAME, isLoopback,
    enrollFile, enrollFileOpen, consumeEnrollFile, mayEnroll, mayManage,
    isMaint: id => id === MAINT_ID,
    // After a key is enrolled by the file path, remove the file so one placement adds one key.
    enrolled(viaFile) { if (viaFile) this.consumeEnrollFile(); },
    ensureRow, countKeys: () => countKeys(),
  };
}

module.exports = { createMaintenanceAdmin, MAINT_ID, MAINT_USERNAME, MAINT_NAME, isLoopback };
