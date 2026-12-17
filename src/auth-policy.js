'use strict';
// Fork (see AGENTS.md): when a second factor is required at sign-in. Shared by the company server and the
// portal so both enforce the same rules. 2FA here means a one-time code (TOTP) OR a passkey / security key.
//
// Rules (the operator asked for these):
//   - A device that has signed in to this account before is "verified"; on a verified device no second
//     factor is asked (the first factor — password or a linked Google/LINE/Facebook account — is enough).
//   - On an UNVERIFIED device:
//       * password sign-in: a second factor is required if the account has one. Administrators are required
//         to HAVE one: an admin without any second factor is allowed in but must set one up right away
//         (forceSetup), and cannot do anything else until they do.
//       * third-party (social) sign-in: a second factor is ALWAYS required. Linking a social account forces a
//         second factor on first (enforced where the link is made), so the account always has one.
//   - Linking a social account requires the account to already have a second factor.

// decide({ method, isAdmin, hasSecond, deviceVerified }) -> { need, forceSetup }
//   need       : a second factor must be presented now
//   forceSetup : no second factor exists but the account must set one up before proceeding
function decide({ method, isAdmin = false, hasSecond = false, deviceVerified = false }) {
  if (deviceVerified) return { need: false, forceSetup: false };
  if (method === 'social') return { need: hasSecond, forceSetup: !hasSecond };  // social always needs 2FA
  // password (or anything else): need it when present; admins without it must set it up
  if (hasSecond) return { need: true, forceSetup: false };
  return { need: false, forceSetup: !!isAdmin };
}

// Whether linking a social account is allowed (the account must already have a second factor).
const canLinkSocial = hasSecond => !!hasSecond;

module.exports = { decide, canLinkSocial };
