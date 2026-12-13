'use strict';

// Device-signed request gates.
//
// requireDevice             device signature required; an admin session is also accepted
// requireDeviceStrict       device signature only (no admin session)
// requireDeviceOrAdmin      alias for requireDevice (device or admin)
// requireAdminOrDevice      admin session or device signature (admin routes)
// requireDeviceOrLegacy     requireDevice, except ELD_ALLOW_LEGACY_CLIENTS=1 lets
//                           requests without device headers through for migration
//
// A request body is verified by the route's parser (jsonBody/textBody): the
// signature binds the exact bytes received, so parsing never happens before the
// device gate. GET/HEAD requests are verified immediately in the gate.

const express = require('express');
const deviceStore = require('../core/device-store');
const signature = require('../core/request-signature');
const { isAdminAuthed, clientIp } = require('../spine');

const BAD_SIGNATURE = 'BAD_SIGNATURE';

function legacyEnabled() {
  return process.env.ELD_ALLOW_LEGACY_CLIENTS === '1';
}

// Explicit opt-out for development. Production always enforces the listed
// route policy; ELD_REQUIRE_DEVICE=1 forces it everywhere the gates are used.
function enforcementDisabled() {
  return process.env.ELD_REQUIRE_DEVICE === '0' && process.env.NODE_ENV !== 'production';
}

function deviceIdOf(req) {
  const raw = req.get && req.get('x-eld-device');
  return typeof raw === 'string' ? raw.trim() : '';
}

function hasDeviceHeaders(req) {
  return !!(
    (req.get && req.get('x-eld-device')) ||
    (req.get && req.get('x-eld-ts')) ||
    (req.get && req.get('x-eld-nonce')) ||
    (req.get && req.get('x-eld-sig'))
  );
}

function hasBody(req) {
  const te = req.headers && req.headers['transfer-encoding'];
  if (te) return true;
  const length = Number(req.headers && req.headers['content-length']);
  return Number.isFinite(length) && length > 0;
}

function deny(res, code, error) {
  return res.status(401).json({ ok: false, error, code });
}

function attachDevice(req, device) {
  req.device = {
    deviceId: device.deviceId,
    label: device.label || null,
    fingerprint: device.fingerprint || null,
    employeeEmail: device.employeeEmail || null,
  };
}

function finishDevice(req) {
  const device = req.deviceAuth.device;
  req.deviceAuth.needsBody = false;
  attachDevice(req, device);
  deviceStore.touch(device.deviceId, { ip: clientIp(req) });
}

/** Returns true when the request is authenticated (or an error was sent). */
function authenticate(req, res) {
  const deviceId = deviceIdOf(req);
  if (!deviceId) {
    deny(res, 'ENROLL_REQUIRED', 'This device is not enrolled.');
    return false;
  }
  const device = deviceStore.getDevice(deviceId);
  if (!device) {
    deny(res, 'ENROLL_REQUIRED', 'This device is not enrolled.');
    return false;
  }
  if (device.revokedAt) {
    deny(res, 'DEVICE_REVOKED', 'This device has been revoked.');
    return false;
  }

  const inspected = signature.inspectRequest(req, device);
  if (!inspected.ok) {
    deny(res, inspected.code, 'Signed request rejected.');
    return false;
  }

  req.deviceAuth = {
    device,
    ts: inspected.ts,
    nonce: inspected.nonce,
    sig: inspected.sig,
    needsBody: hasBody(req),
    error: null,
  };

  if (!req.deviceAuth.needsBody) {
    const checked = signature.verifyRequest({
      device,
      method: req.method,
      path: req.originalUrl,
      ts: req.deviceAuth.ts,
      nonce: req.deviceAuth.nonce,
      sig: req.deviceAuth.sig,
    });
    if (!checked.ok) {
      deny(res, checked.code, 'Signed request rejected.');
      return false;
    }
    finishDevice(req);
  }
  return true;
}

function requireDevice(req, res, next) {
  if (isAdminAuthed(req)) return next();
  if (enforcementDisabled() && !hasDeviceHeaders(req)) return next();
  if (!authenticate(req, res)) return;
  return next();
}

function requireDeviceStrict(req, res, next) {
  if (enforcementDisabled() && !hasDeviceHeaders(req)) return next();
  if (!authenticate(req, res)) return;
  return next();
}

function requireDeviceOrLegacy(req, res, next) {
  if (isAdminAuthed(req)) return next();
  if (!hasDeviceHeaders(req) && (legacyEnabled() || enforcementDisabled())) return next();
  if (!authenticate(req, res)) return;
  return next();
}

function requireAdminOrDevice(req, res, next) {
  if (isAdminAuthed(req)) return next();
  if (!authenticate(req, res)) return;
  return next();
}

/**
 * express body-parser verify hook: finish the deferred device signature over
 * the exact bytes the parser received. Never throws; bodyGuard reports failure.
 *
 * body-parser calls verify(req, res, buf, encoding) — the buffer is the THIRD
 * argument. Taking (req, buffer) here silently hashed the response object and
 * rejected every signed write.
 */
function bodyVerify(req, res, buffer) {
  if (!req.deviceAuth || !req.deviceAuth.needsBody) return;
  if (!Buffer.isBuffer(buffer)) {
    req.deviceAuth.error = BAD_SIGNATURE;
    return;
  }
  try {
    const checked = signature.verifyRequest({
      device: req.deviceAuth.device,
      method: req.method,
      path: req.originalUrl,
      ts: req.deviceAuth.ts,
      nonce: req.deviceAuth.nonce,
      sig: req.deviceAuth.sig,
      rawBody: buffer,
    });
    if (!checked.ok) {
      req.deviceAuth.error = checked.code;
      return;
    }
    finishDevice(req);
  } catch {
    req.deviceAuth.error = BAD_SIGNATURE;
  }
}

/** Middleware placed after a body parser to reject a failed deferred check. */
function bodyGuard(req, res, next) {
  if (req.deviceAuth) {
    if (req.deviceAuth.error) {
      return deny(res, req.deviceAuth.error, 'Signed request rejected.');
    }
    if (req.deviceAuth.needsBody) {
      return deny(res, BAD_SIGNATURE, 'Signed request rejected.');
    }
  }
  return next();
}

function jsonBody(limit) {
  return [
    express.json({ limit, verify: bodyVerify }),
    bodyGuard,
  ];
}

function textBody(limit) {
  return [
    express.text({ type: 'text/plain', limit, verify: bodyVerify }),
    bodyGuard,
  ];
}

module.exports = {
  requireDevice,
  requireDeviceStrict,
  requireDeviceOrAdmin: requireDevice,
  requireAdminOrDevice,
  requireDeviceOrLegacy,
  jsonBody,
  textBody,
  bodyVerify,
  bodyGuard,
  legacyEnabled,
  enforcementDisabled,
};
