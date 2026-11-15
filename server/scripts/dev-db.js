#!/usr/bin/env node
'use strict';
/** Starts a throw-away in-memory MongoDB on 127.0.0.1:27017 for local development (needs mongodb-memory-server, a devDependency). */
const { MongoMemoryServer } = require('mongodb-memory-server');
(async () => {
  const m = await MongoMemoryServer.create({ instance: { port: 27017, ip: '127.0.0.1' } });
  console.log('In-memory MongoDB ready:', m.getUri());
  process.on('SIGINT', async () => { await m.stop(); process.exit(0); });
})().catch((e) => { console.error(e); process.exit(1); });
