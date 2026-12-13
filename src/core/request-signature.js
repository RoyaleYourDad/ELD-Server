'use strict';

// Signed-request verification for enrolled devices.
//
// Canonical string (UTF-8, newline separated, no trailing newline):
//   v1
//   <METHOD uppercase>
//   <path with query string, no origin>
//   <hex sha256 of raw body; empty string when there is no body>
//   <unix milliseconds>
//   <nonce: 16 random bytes hex>
//
// ECDSA P-256 / SHA-256, base64url (no padding). WebCrypto emits raw r||s, so
// the verifier uses dsaEncoding: 'ieee-p1363'. Every failure is closed.

const crypto = require('crypto');

const MAX_SKEW_MS = 120_000;
const NONCE_TTL_MS = 10 * 60 * 1000;
const NONCE_LIMIT = 256;

// deviceId -> Map(nonce -> expiresAt). Insertion order doubles as LRU order.
const nonceCache = new Map();

function bodyHash(rawBody) {
  if (rawBody == null) return '';
  const buf = Buffer.isBuffer(rawBody)
    ? rawBody
    : Buffer.from(String(rawBody), 'utf8');
  if (buf.length === 0) return '';
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function canonicalString({ method, path, bodyHash: hash, ts, nonce }) {
  return [
    'v1',
    String(method || '').toUpperCase(),
    String(path || ''),
    String(hash || ''),
    String(ts),
    String(nonce),
  ].join('\n');
}

function decodeSignature(sig) {
  if (typeof sig !== 'string' || !sig) return null;
  // base64url, no padding.
  if (!/^[A-Za-z0-9_-]+$/.test(sig)) return null;
  try {
    const buf = Buffer.from(sig, 'base64url');
    // P-256 raw signature is exactly 64 bytes (r || s).
    if (buf.length !== 64) return null;
    return buf;
  } catch {
    return null;
  }
}

function verifyCanonical(publicKeyJwk, canonical, signature) {
  try {
    const key = crypto.createPublicKey({ key: publicKeyJwk, format: 'jwk' });
    const verifier = crypto.createVerify('SHA256');
    verifier.update(canonical, 'utf8');
    verifier.end();
    return verifier.verify({ key, dsaEncoding: 'ieee-p1363' }, signature);
  } catch {
    return false;
  }
}

function hasNonce(deviceId, nonce, now) {
  const map = nonceCache.get(deviceId);
  if (!map) return false;
  const expiresAt = map.get(nonce);
  if (expiresAt === undefined) return false;
  if (expiresAt <= now) {
    map.delete(nonce);
    return false;
  }
  return true;
}

function rememberNonce(deviceId, nonce, now) {
  let map = nonceCache.get(deviceId);
  if (!map) {
    map = new Map();
    nonceCache.set(deviceId, map);
  }
  map.delete(nonce);
  map.set(nonce, now + NONCE_TTL_MS);
  while (map.size > NONCE_LIMIT) {
    map.delete(map.keys().next().value);
  }
}

function purgeExpired(now) {
  for (const [deviceId, map] of nonceCache.entries()) {
    for (const [nonce, expiresAt] of map.entries()) {
      if (expiresAt <= now) map.delete(nonce);
    }
    if (map.size === 0) nonceCache.delete(deviceId);
  }
}

/**
 * Validate the signed headers (format + timestamp skew + replay) without yet
 * touching a body. Returns the values needed to finish verification later.
 */
function inspectRequest(req, device) {
  try {
    const tsRaw = req.get && req.get('x-eld-ts');
    const nonce = req.get && req.get('x-eld-nonce');
    const sig = req.get && req.get('x-eld-sig');

    if (typeof tsRaw !== 'string' || !/^\d{1,16}$/.test(tsRaw.trim())) {
      return { ok: false, code: 'BAD_SIGNATURE' };
    }
    const ts = Number(tsRaw.trim());
    if (!Number.isSafeInteger(ts)) return { ok: false, code: 'BAD_SIGNATURE' };

    const now = Date.now();
    if (Math.abs(now - ts) > MAX_SKEW_MS) {
      return { ok: false, code: 'STALE_TIMESTAMP' };
    }

    if (typeof nonce !== 'string' || !/^[0-9a-f]{32}$/i.test(nonce)) {
      return { ok: false, code: 'BAD_SIGNATURE' };
    }
    if (typeof sig !== 'string' || !sig) {
      return { ok: false, code: 'BAD_SIGNATURE' };
    }

    purgeExpired(now);
    if (hasNonce(device.deviceId, nonce, now)) {
      return { ok: false, code: 'REPLAYED_NONCE' };
    }

    return { ok: true, ts, nonce, sig };
  } catch {
    return { ok: false, code: 'BAD_SIGNATURE' };
  }
}

/**
 * Verify the full signature over the canonical string. On success the nonce is
 * recorded so a replay is rejected. Fails closed on any error.
 */
function verifyRequest({ device, method, path, ts, nonce, sig, rawBody }) {
  try {
    if (!device || !device.publicKeyJwk) return { ok: false, code: 'BAD_SIGNATURE' };

    const now = Date.now();
    if (!Number.isSafeInteger(ts) || Math.abs(now - ts) > MAX_SKEW_MS) {
      return { ok: false, code: 'STALE_TIMESTAMP' };
    }
    if (typeof nonce !== 'string' || !/^[0-9a-f]{32}$/i.test(nonce)) {
      return { ok: false, code: 'BAD_SIGNATURE' };
    }

    const sigBuf = decodeSignature(sig);
    if (!sigBuf) return { ok: false, code: 'BAD_SIGNATURE' };

    const canonical = canonicalString({
      method,
      path,
      bodyHash: bodyHash(rawBody),
      ts,
      nonce,
    });
    if (!verifyCanonical(device.publicKeyJwk, canonical, sigBuf)) {
      return { ok: false, code: 'BAD_SIGNATURE' };
    }

    purgeExpired(now);
    if (hasNonce(device.deviceId, nonce, now)) {
      return { ok: false, code: 'REPLAYED_NONCE' };
    }
    rememberNonce(device.deviceId, nonce, now);
    return { ok: true };
  } catch {
    return { ok: false, code: 'BAD_SIGNATURE' };
  }
}

/** Tests only: drop every cached nonce. */
function resetNonces() {
  nonceCache.clear();
}

module.exports = {
  MAX_SKEW_MS,
  NONCE_TTL_MS,
  NONCE_LIMIT,
  bodyHash,
  canonicalString,
  inspectRequest,
  verifyRequest,
  resetNonces,
};
