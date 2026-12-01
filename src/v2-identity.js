// V2 identity discovery adapter: schema-backed, read-only, fixture-only.
//
// Resolves explicit server-side grants into concrete destination V2 identity
// targets (destination user + linked Spotify account) against the pinned
// upstream V2 schemas (user _id/username; spotifyaccounts
// _id/owner/spotifyId/status/linkedAt), pinned upstream 469122c6. D45: archive
// ownership is user-attested; this adapter performs no independent
// verification and reports sourceOwnershipVerified: false unconditionally.
//
// Contract highlights:
// - mode 'schema-fixtures-only' is the only accepted mode; anything else
//   (including any live mode) is rejected at construction. No production,
//   network or auth access is performed by this module.
// - grants(principal) is the single enumeration authority: {revision,
//   userIds}. No grants (empty userIds) -> empty target list and the record
//   snapshot is never read. Grants and selections are validated strictly;
//   malformed input fails closed with generic errors that never echo foreign
//   identifiers (raw hex IDs, usernames, Spotify IDs, secrets).
// - readRecords() supplies the raw allowlisted projection snapshot
//   {users, accounts}. The whole snapshot is validated before any target is
//   produced: malformed/missing records, duplicate user/account document IDs,
//   duplicate Spotify IDs, reassigned/dangling owners, invalid statuses and
//   invalid linkedAt dates all fail closed (whole-snapshot rejection).
// - Each target covers exactly one linked account; several accounts per owner
//   are supported. Frozen ID semantics: target.account is the literal Spotify
//   ID (Infos.account, nonempty <=128 printable ASCII without
//   whitespace/control) and target.accountId is the account document ObjectId
//   rendered as 24 lowercase hex. label is the destination username only. Only allowlisted
//   schema fields are digested: mappingRevision = sha256 over the pinned
//   schema revision, user _id/username and account
//   _id/owner/spotifyId/status/linkedAt (canonical JSON, key-sorted), so it is
//   position-independent and stable. Snapshot order is irrelevant.
// - Tokens, password hashes, e-mails, scopes, admin flags and Infos fields
//   are never requested, digested or returned, whatever the raw records
//   contain.
// - resolve(principal, selection) accepts only the exact selection object
//   {user, account, accountId, mappingRevision, authorizationRevision},
//   re-discovers freshly (new grants + new snapshot read) and rejects stale,
//   revoked, changed or ambiguous selections; it returns the full target.
// - IDs are mongodb.ObjectId values end to end. Plain strings or coerced
//   look-alikes are rejected, never silently accepted by hex-string equality.
// Node builtins + the mongodb ObjectId type only. No Mongo connections, no
// writes, no production imports.
import { createHash } from 'node:crypto';
import { ObjectId } from 'mongodb';

// Frozen schema revision pin: the exact full upstream revision, never an
// alias. Must match the identity-binding contract byte for byte.
export const V2_SCHEMA_REVISION = '469122c6d2f417d6b065bc7c60d8a4cce3a0cab6';

const FIXTURE_PREFIX = 'ysv2_importer_test_';
const ALLOWED_MODES = new Set(['schema-fixtures-only']);
const ACCOUNT_STATUSES = new Set(['active', 'expired', 'untracked']);
const HEX24 = /^[0-9a-f]{24}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const MAX_REVISION_LENGTH = 128;
const MAX_PRINCIPAL_LENGTH = 128;
// Spotify-ID boundary, consistent with the identity binding: bounded
// printable ASCII without whitespace or control characters.
const SPOTIFY_ID_MAX = 128;
const SPOTIFY_ID_CHARS = /^[\x21-\x7e]+$/;
const SELECTION_KEYS = [
  'user',
  'account',
  'accountId',
  'mappingRevision',
  'authorizationRevision',
];

// Generic, identifier-free failure. Reason codes are fixed vocabulary and
// contain no record, user or Spotify identifiers.
function fail(reason) {
  const error = new Error(`v2 identity discovery rejected the request (${reason})`);
  throw error;
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function revisionOk(revision) {
  return (
    typeof revision === 'string' &&
    revision.length > 0 &&
    revision.length <= MAX_REVISION_LENGTH
  );
}

function objectIdOk(value) {
  return value instanceof ObjectId;
}

// Validates the grants response and returns {revision, ownerSet} of
// normalized lowercase hex owner IDs.
function validateGrants(grants) {
  if (!isPlainObject(grants)) fail('grants-malformed');
  if (!revisionOk(grants.revision)) fail('grants-malformed');
  if (!Array.isArray(grants.userIds)) fail('grants-malformed');
  const ownerSet = new Set();
  for (const userId of grants.userIds) {
    if (typeof userId !== 'string' || !HEX24.test(userId)) fail('grants-malformed');
    if (ownerSet.has(userId)) fail('grants-malformed');
    ownerSet.add(userId);
  }
  return { revision: grants.revision, ownerSet };
}

// Validates the whole raw snapshot and indexes it. Any anomaly rejects the
// entire snapshot (fail closed); no partial output is ever produced.
function validateSnapshot(raw) {
  if (!isPlainObject(raw)) fail('snapshot-rejected');
  const { users, accounts } = raw;
  if (!Array.isArray(users) || !Array.isArray(accounts)) fail('snapshot-rejected');

  const usersById = new Map();
  for (const user of users) {
    if (!isPlainObject(user)) fail('snapshot-rejected');
    if (!objectIdOk(user._id)) fail('snapshot-rejected');
    if (typeof user.username !== 'string' || user.username.length === 0) {
      fail('snapshot-rejected');
    }
    const key = user._id.toString();
    if (usersById.has(key)) fail('snapshot-rejected');
    usersById.set(key, { hex: key, username: user.username });
  }

  const accountsById = new Map();
  const accountsBySpotifyId = new Map();
  const indexed = [];
  for (const account of accounts) {
    if (!isPlainObject(account)) fail('snapshot-rejected');
    if (!objectIdOk(account._id) || !objectIdOk(account.owner)) fail('snapshot-rejected');
    if (
      typeof account.spotifyId !== 'string' ||
      account.spotifyId.length === 0 ||
      account.spotifyId.length > SPOTIFY_ID_MAX ||
      !SPOTIFY_ID_CHARS.test(account.spotifyId)
    ) {
      fail('snapshot-rejected');
    }
    if (typeof account.status !== 'string' || !ACCOUNT_STATUSES.has(account.status)) {
      fail('snapshot-rejected');
    }
    if (!(account.linkedAt instanceof Date) || Number.isNaN(account.linkedAt.getTime())) {
      fail('snapshot-rejected');
    }
    const key = account._id.toString();
    const ownerHex = account.owner.toString();
    if (accountsById.has(key)) fail('snapshot-rejected');
    if (accountsBySpotifyId.has(account.spotifyId)) fail('snapshot-rejected');
    if (!usersById.has(ownerHex)) fail('snapshot-rejected'); // dangling owner
    accountsById.set(key, true);
    accountsBySpotifyId.set(account.spotifyId, true);
    indexed.push({
      accountHex: key,
      ownerHex,
      spotifyId: account.spotifyId,
      status: account.status,
      linkedAtIso: account.linkedAt.toISOString(),
    });
  }
  return { usersById, accounts: indexed };
}

// Position-independent digest over the allowlisted schema/user/account fields
// only (schema pin, user _id + username, account _id/owner/spotifyId/
// status/linkedAt). Secrets, tokens, e-mails, admin flags, primary, sync
// cursors and Infos associations are never part of the digest.
function mappingRevisionFor(schemaRevision, user, account) {
  const canonical = JSON.stringify({
    account: {
      _id: account.accountHex,
      linkedAt: account.linkedAtIso,
      owner: account.ownerHex,
      spotifyId: account.spotifyId,
      status: account.status,
    },
    schemaRevision,
    user: { _id: user.hex, username: user.username },
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function buildTarget(schemaRevision, user, account, authorizationRevision) {
  return {
    user: user.hex,
    // Frozen semantics: `account` is the literal Spotify ID (Infos.account);
    // `accountId` is the account document ObjectId rendered as 24 lowercase
    // hex.
    account: account.spotifyId,
    accountId: account.accountHex,
    status: account.status,
    linkedAt: account.linkedAtIso,
    label: user.username,
    mappingRevision: mappingRevisionFor(schemaRevision, user, account),
    authorizationRevision,
  };
}

export class V2IdentityDirectory {
  constructor({ readRecords, grants, mode = 'schema-fixtures-only' } = {}) {
    if (typeof readRecords !== 'function') {
      throw new TypeError('v2 identity directory requires a readRecords function');
    }
    if (typeof grants !== 'function') {
      throw new TypeError('v2 identity directory requires a grants function');
    }
    if (!ALLOWED_MODES.has(mode)) {
      throw new TypeError(`unsupported v2 identity directory mode: ${mode}`);
    }
    this.#readRecords = readRecords;
    this.#grants = grants;
    this.#mode = mode;
  }

  // Explicit grants -> validated snapshot -> targets for granted owners only.
  // With no grants the snapshot is never read and the target list is empty.
  async discover(principal) {
    const { revision, ownerSet } = await this.#authorization(principal);
    if (ownerSet.size === 0) {
      return {
        mode: this.#mode,
        schemaRevision: V2_SCHEMA_REVISION,
        sourceOwnershipVerified: false,
        targets: [],
      };
    }

    const snapshot = await this.#loadSnapshot();
    const missingOwner = [...ownerSet].some((hex) => !snapshot.usersById.has(hex));
    if (missingOwner) fail('snapshot-rejected'); // granted owner missing from users

    const targets = [];
    for (const account of snapshot.accounts) {
      if (!ownerSet.has(account.ownerHex)) continue;
      const user = snapshot.usersById.get(account.ownerHex);
      targets.push(buildTarget(V2_SCHEMA_REVISION, user, account, revision));
    }
    targets.sort((a, b) =>
      a.user === b.user
        ? (a.account < b.account ? -1 : a.account > b.account ? 1 : 0)
        : (a.user < b.user ? -1 : 1),
    );
    return {
      mode: this.#mode,
      schemaRevision: V2_SCHEMA_REVISION,
      sourceOwnershipVerified: false,
      targets,
    };
  }

  // Re-discovers freshly and matches the exact selection. Stale mapping or
  // authorization revisions, revoked grants, changed snapshot fields and
  // unknown/cross-principal selections all reject with the same generic
  // error; nothing about the snapshot is revealed through failure modes.
  async resolve(principal, selection) {
    validateSelection(selection);
    const result = await this.discover(principal);
    const matches = result.targets.filter(
      (target) =>
        target.user === selection.user &&
        target.account === selection.account &&
        target.accountId === selection.accountId &&
        target.mappingRevision === selection.mappingRevision &&
        target.authorizationRevision === selection.authorizationRevision,
    );
    if (matches.length !== 1) fail('selection-not-resolvable');
    return { ...matches[0] };
  }

  // Narrow recovery authority only: validates current server-side grants without
  // reading an interrupted/missing target. This does NOT resolve a mapping and
  // must never be accepted for preview, approval, preparation or import.
  async authorizeRecoveryGrant(principal, selection) {
    validateSelection(selection);
    const {revision,ownerSet}=await this.#authorization(principal);
    if(revision!==selection.authorizationRevision||!ownerSet.has(selection.user))fail('selection-not-resolvable');
    return {recoveryOnly:true,authorizationRevision:revision,user:selection.user};
  }

  async #authorization(principal) {
    // Bounded principal before any grant lookup: nonempty string <= 128.
    if (
      typeof principal !== 'string' ||
      principal.length === 0 ||
      principal.length > MAX_PRINCIPAL_LENGTH
    ) {
      fail('principal-invalid');
    }
    let grants;
    try {
      grants = await this.#grants(principal);
    } catch {
      fail('grants-unavailable');
    }
    return validateGrants(grants);
  }

  async #loadSnapshot() {
    let raw;
    try {
      raw = await this.#readRecords();
    } catch {
      fail('snapshot-unavailable');
    }
    return validateSnapshot(raw);
  }

  #readRecords;
  #grants;
  #mode;
}

function validateSelection(selection) {
  if (!isPlainObject(selection)) fail('selection-invalid');
  const keys = Object.keys(selection).sort();
  if (keys.length !== SELECTION_KEYS.length) fail('selection-invalid');
  for (const key of SELECTION_KEYS) {
    if (!Object.hasOwn(selection, key)) fail('selection-invalid');
  }
  if (typeof selection.user !== 'string' || !HEX24.test(selection.user)) fail('selection-invalid');
  // `account` is the Spotify ID: nonempty, bounded, no whitespace/control.
  if (
    typeof selection.account !== 'string' ||
    selection.account.length === 0 ||
    selection.account.length > SPOTIFY_ID_MAX ||
    !SPOTIFY_ID_CHARS.test(selection.account)
  ) {
    fail('selection-invalid');
  }
  // `accountId` is the account document ObjectId as 24 lowercase hex.
  if (typeof selection.accountId !== 'string' || !HEX24.test(selection.accountId)) fail('selection-invalid');
  if (typeof selection.mappingRevision !== 'string' || !HEX64.test(selection.mappingRevision)) fail('selection-invalid');
  if (!revisionOk(selection.authorizationRevision)) fail('selection-invalid');
}

// Read-only fixture Mongo identity reader for synthetic/local test databases.
// The database name must be a clearly separated fixture database
// (ysv2_importer_test_*); anything else is refused before any query. Only the
// two allowlisted projections are requested — user _id/username and account
// _id/owner/spotifyId/status/linkedAt — and never secrets (tokens, password
// hashes, e-mails, scopes) or Infos associations. The reader performs no
// connections and no writes of its own; the caller supplies the db handle.
// The directory applies grants filtering downstream, so the reader may return
// the full allowlisted fixture snapshot.
export function createFixtureMongoIdentityReader(db) {
  if (!isPlainObject(db) || typeof db.databaseName !== 'string') {
    throw new TypeError('fixture identity reader requires a database handle');
  }
  if (!db.databaseName.startsWith(FIXTURE_PREFIX)) {
    throw new TypeError('fixture identity reader only accepts ysv2_importer_test_ databases');
  }
  return {
    async readRecords() {
      const users = await db
        .collection('users')
        .find({}, { projection: { _id: 1, username: 1 } })
        .toArray();
      const accounts = await db
        .collection('spotifyaccounts')
        .find({}, { projection: { _id: 1, owner: 1, spotifyId: 1, status: 1, linkedAt: 1 } })
        .toArray();
      return { users, accounts };
    },
  };
}
