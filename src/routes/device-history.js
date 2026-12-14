'use strict';

// Admin History page: which PC, at what time, as which user, on which
// application, did what.
//
//   GET /api/admin/device-history
//     -> { ok, devices: [{ ...device row, lastActivityAt, sessionCount,
//                          users, counts }], generatedAt }
//        Every approved-or-revoked device, most recently active first.
//
//   GET /api/admin/device-history/:deviceId?portal=&email=&limit=
//     -> { ok, device, sessions: [{ portal, email, name, start, end, counts,
//                                   entries, entriesTruncated? }] }
//        Sessions newest first. A session is one continuous signed-in period
//        of one portal account on that PC (see core/device-activity.js).

const express = require('express');
const deviceStore = require('../core/device-store');
const activity = require('../core/device-activity');
const { requireServerAdminApi } = require('../spine');

const router = express.Router();

router.get('/api/admin/device-history', requireServerAdminApi, (req, res) => {
  const devices = deviceStore.listDevices({ includeRevoked: true });
  const summary = new Map(activity.overview().map((row) => [row.deviceId, row]));

  // A device with approvals but no recorded activity yet still deserves a row.
  const rows = devices.map((device) => {
    const stats = summary.get(device.deviceId) || {
      deviceId: device.deviceId,
      lastActivityAt: null,
      sessionCount: 0,
      users: [],
      counts: {},
    };
    return { ...device, ...stats };
  });
  rows.sort((a, b) => ((a.lastActivityAt || a.lastSeenAt || '') < (b.lastActivityAt || b.lastSeenAt || '') ? 1 : -1));

  res.json({ ok: true, generatedAt: new Date().toISOString(), devices: rows });
});

router.get('/api/admin/device-history/:deviceId', requireServerAdminApi, (req, res) => {
  const deviceId = typeof req.params.deviceId === 'string' ? req.params.deviceId.trim() : '';
  const device = deviceStore.getDevice(deviceId);
  if (!device) {
    return res.status(404).json({ ok: false, error: 'Device not found.' });
  }

  const portal = typeof req.query.portal === 'string' ? req.query.portal.trim().toLowerCase() : '';
  const email = typeof req.query.email === 'string' ? req.query.email.trim().toLowerCase() : '';
  const limitRaw = Number.parseInt(req.query.limit, 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 500) : 120;

  let sessions = activity.sessionsForDevice(deviceId, { sessionLimit: limit });
  if (portal) sessions = sessions.filter((s) => s.portal === portal);
  if (email) sessions = sessions.filter((s) => (s.email || '') === email);

  res.json({
    ok: true,
    device: {
      deviceId: device.deviceId,
      label: device.label,
      fingerprint: device.fingerprint,
      identities: device.identities || {},
      createdAt: device.createdAt,
      lastSeenAt: device.lastSeenAt,
      ip: device.ip,
      revokedAt: device.revokedAt || null,
    },
    sessions,
  });
});

module.exports = router;
