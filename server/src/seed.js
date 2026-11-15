'use strict';
/** Seeds demo users (and vehicle identities are created by the simulator at startup). */
const bcrypt = require('bcryptjs');
const { User } = require('./models');
const log = require('./utils/logger');

const DEMO_USERS = [
  { email: 'admin@roadmind.dev', name: 'Alex Admin', password: 'Admin@123', role: 'ADMIN', blurb: 'Full access · simulation lab · user management' },
  { email: 'dispatcher@roadmind.dev', name: 'Dana Dispatcher', password: 'Dispatch@123', role: 'DISPATCHER', blurb: 'RescueGrid dispatch · assign units' },
  { email: 'fleet@roadmind.dev', name: 'Farah Fleet', password: 'Fleet@123', role: 'FLEET_MANAGER', fleetIds: ['FLEET-QUICKDROP', 'FLEET-LOGISTICS'], blurb: 'QuickDrop + Logistics fleets only' },
  { email: 'observer@roadmind.dev', name: 'Omar Observer', password: 'Observer@123', role: 'OBSERVER', blurb: 'Read-only command center' },
  { email: 'responder@roadmind.dev', name: 'Riya Responder', password: 'Responder@123', role: 'RESPONDER', vehicleId: 'AMB-01', blurb: 'Crew of ambulance AMB-01' },
];
async function seedUsers() {
  let created = 0;
  for (const u of DEMO_USERS) {
    const exists = await User.findOne({ email: u.email }).lean(); if (exists) continue;
    await User.create({ email: u.email, name: u.name, role: u.role, fleetIds: u.fleetIds || [], vehicleId: u.vehicleId || null, passwordHash: await bcrypt.hash(u.password, 10) }); created++;
  }
  if (created) log.info(`seeded ${created} demo user(s)`);
  return created;
}
if (require.main === module) {
  const mongoose = require('mongoose'); const config = require('./config');
  mongoose.connect(config.mongoUri).then(seedUsers).then(() => { console.log('Demo users ready:'); DEMO_USERS.forEach((u) => console.log(`  ${u.role.padEnd(14)} ${u.email} / ${u.password}`)); process.exit(0); }).catch((e) => { console.error(e); process.exit(1); });
}
module.exports = { seedUsers, DEMO_USERS };
