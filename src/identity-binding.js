// Pure user-attested identity binding: strict schema validation plus a
// canonical digest over the entire binding object (excluding the digest field),
// computed with the existing plan.js digest. No I/O, no side effects.
//
// Frozen shape (format 1, schema-fixtures-only):
// {
//   format: 1,
//   mode: 'schema-fixtures-only',
//   schemaRevision: '<fixed revision>',
//   principal: <bounded string>,
//   selection: { user: 24 lower hex, account: nonempty Spotify-ID <= 128
//                chars without whitespace/control, accountId: 24 lower hex,
//                mappingRevision: 64 lower hex,
//                authorizationRevision: nonempty string <= 128 },
//   sourceDigest: 64 lower hex,
//   attestation: { policy: 'user-attested-v1', confirmed: literal true,
//                  confirmedAt: ISO UTC timestamp },
//   digest: 64 lower hex,
// }
//
// The binding asserts user-attested assurance only; there is no
// ownershipVerified flag anywhere in this contract.
import { digest } from './plan.js';

const FORMAT = 1;
const MODE = 'schema-fixtures-only';
const SCHEMA_REVISION = '469122c6d2f417d6b065bc7c60d8a4cce3a0cab6';
const ATTESTATION_POLICY = 'user-attested-v1';

const PRINCIPAL_MAX = 128;
const ACCOUNT_MAX = 128;
const AUTHORIZATION_MAX = 128;

const HEX24_LOWER = /^[0-9a-f]{24}$/;
const HEX64_LOWER = /^[0-9a-f]{64}$/;
// Canonical ISO 8601 UTC instant (what Date.prototype.toISOString emits).
const ISO_UTC = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z$/;
// Printable ASCII without whitespace: the safe Spotify-ID envelope.
const ACCOUNT_CHARS = /^[\x21-\x7e]+$/;

// Generic fixed error message: never leaks payload fragments.
const INVALID = 'identity binding validation failed';

function assertValid(condition) {
  if (!condition) throw new Error(INVALID);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function boundedString(value, max) {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}

// Canonical ISO 8601 UTC instants only: the value must round-trip exactly
// through Date.parse and toISOString. Impossible calendar dates and
// noncanonical spellings (missing or non-3-digit milliseconds) fail.
function isTimestamp(value) {
  if (typeof value !== 'string' || value.length > 64 || !ISO_UTC.test(value)) return false;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return false;
  return new Date(parsed).toISOString() === value;
}

function validSelection(selection) {
  if (!isPlainObject(selection)) return false;
  const keys = Object.keys(selection);
  if (keys.length !== 5 || keys.slice().sort().join(',') !== 'account,accountId,authorizationRevision,mappingRevision,user') return false;
  const { user, account, accountId, mappingRevision, authorizationRevision } = selection;
  if (typeof user !== 'string' || !HEX24_LOWER.test(user)) return false;
  if (typeof account !== 'string' || account.length === 0 || account.length > ACCOUNT_MAX) return false;
  if (!ACCOUNT_CHARS.test(account)) return false;
  if (typeof accountId !== 'string' || !HEX24_LOWER.test(accountId)) return false;
  if (typeof mappingRevision !== 'string' || !HEX64_LOWER.test(mappingRevision)) return false;
  if (!boundedString(authorizationRevision, AUTHORIZATION_MAX)) return false;
  return true;
}

function validBindingShape(binding) {
  if (!isPlainObject(binding)) return false;
  const keys = Object.keys(binding);
  if (keys.length !== 8) return false;
  const expected = ['attestation', 'digest', 'format', 'mode', 'principal', 'schemaRevision', 'selection', 'sourceDigest'];
  if (keys.slice().sort().join(',') !== expected.join(',')) return false;
  if (binding.format !== FORMAT) return false;
  if (binding.mode !== MODE) return false;
  if (binding.schemaRevision !== SCHEMA_REVISION) return false;
  if (!boundedString(binding.principal, PRINCIPAL_MAX)) return false;
  if (typeof binding.sourceDigest !== 'string' || !HEX64_LOWER.test(binding.sourceDigest)) return false;
  if (!validSelection(binding.selection)) return false;
  if (!validAttestation(binding.attestation)) return false;
  if (typeof binding.digest !== 'string' || !HEX64_LOWER.test(binding.digest)) return false;
  return true;
}

function validAttestation(attestation) {
  if (!isPlainObject(attestation)) return false;
  const keys = Object.keys(attestation);
  if (keys.length !== 3 || keys.slice().sort().join(',') !== 'confirmed,confirmedAt,policy') return false;
  if (attestation.policy !== ATTESTATION_POLICY) return false;
  if (attestation.confirmed !== true) return false;
  if (!isTimestamp(attestation.confirmedAt)) return false;
  return true;
}

// Create a validated identity binding from caller-supplied inputs.
// Fail-closed: throws the generic fixed error on any invalid input (never
// returns undefined, so a malformed payload cannot slip past the caller as a
// falsy value). `confirmed` must be the literal true; `confirmedAt` must be
// supplied by the server caller (no default is ever generated here).
export function createIdentityBinding({ principal, selection, sourceDigest, confirmed, confirmedAt } = {}) {
  if (confirmed !== true) throw new Error(INVALID);
  if (!boundedString(principal, PRINCIPAL_MAX)) throw new Error(INVALID);
  if (!validSelection(selection)) throw new Error(INVALID);
  if (typeof sourceDigest !== 'string' || !HEX64_LOWER.test(sourceDigest)) throw new Error(INVALID);
  if (!isTimestamp(confirmedAt)) throw new Error(INVALID);
  const body = {
    format: FORMAT,
    mode: MODE,
    schemaRevision: SCHEMA_REVISION,
    principal,
    selection: {
      user: selection.user,
      account: selection.account,
      accountId: selection.accountId,
      mappingRevision: selection.mappingRevision,
      authorizationRevision: selection.authorizationRevision,
    },
    sourceDigest,
    attestation: { policy: ATTESTATION_POLICY, confirmed: true, confirmedAt },
  };
  return { ...body, digest: digest(body) };
}

// Validate a binding against the caller's context. Throws a generic fixed
// error on any invalid shape, digest mismatch or context inconsistency
// (principal, target user/account, source account and source digest must all
// match the binding). Returns true when the binding is valid.
export function validateIdentityBinding(binding, { principal, target, sourceAccount, sourceDigest } = {}) {
  try {
    assertValid(validBindingShape(binding));
    const { digest: claimed, ...body } = binding;
    assertValid(claimed === digest(body));
    assertValid(binding.principal === principal);
    assertValid(isPlainObject(target));
    assertValid(binding.selection.user === target.user);
    assertValid(binding.selection.account === target.account);
    assertValid(binding.selection.account === sourceAccount);
    assertValid(binding.sourceDigest === sourceDigest);
    return true;
  } catch (e) {
    if (e && e.message === INVALID) throw e;
    throw new Error(INVALID);
  }
}

export default { createIdentityBinding, validateIdentityBinding };
