#!/usr/bin/env node
'use strict';
// Local helper to generate a P-256 VAPID keypair for Web Push (MVP-16B).
// Prints to stdout only; never modifies files or remote environments.
const { generateKeyPairSync } = require('node:crypto');

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const pubJwk = publicKey.export({ format: 'jwk' });
const privJwk = privateKey.export({ format: 'jwk' });
const rawPublic = Buffer.concat([
  Buffer.from([0x04]),
  Buffer.from(pubJwk.x, 'base64url'),
  Buffer.from(pubJwk.y, 'base64url'),
]);

console.log(`WEB_PUSH_VAPID_PUBLIC_KEY=${rawPublic.toString('base64url')}`);
console.log(`WEB_PUSH_VAPID_PRIVATE_KEY=${privJwk.d}`);
