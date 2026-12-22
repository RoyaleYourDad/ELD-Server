'use strict';

const express = require('express');

// Body parsers. Reads are public; every write route is gated with
// requireServerAdminApi from ../spine.

function jsonBody(limit) {
  return [express.json({ limit })];
}

function textBody(limit) {
  return [express.text({ type: 'text/plain', limit })];
}

module.exports = {
  jsonBody,
  textBody,
};
