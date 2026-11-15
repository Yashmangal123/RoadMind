'use strict';
/**
 * Room-level authorisation. The browser may ask to join any room name; the SERVER decides.
 *
 *  room                  who may join
 *  city:overview         everyone (aggregates, hazards, risk map, general timeline)
 *  zone:<Z-x-y>          ADMIN, DISPATCHER, OBSERVER           (live positions of all vehicles in a zone)
 *  fleet:<fleetId>       ADMIN, DISPATCHER, OBSERVER; FLEET_MANAGER only for own fleets
 *  vehicle:<id>          ADMIN, DISPATCHER, OBSERVER; FLEET_MANAGER if vehicle in own fleet; RESPONDER own unit
 *  dispatch:operations   ADMIN, DISPATCHER, OBSERVER           (emergencies, assignments, routes, corridor)
 *  responder:<id>        ADMIN, DISPATCHER; RESPONDER own unit only
 *  incident:<id>         ADMIN, DISPATCHER, OBSERVER; RESPONDER if their unit is assigned
 *  metrics:live          ADMIN, DISPATCHER, OBSERVER           (performance center feed)
 */
const STAFF = new Set(['ADMIN', 'DISPATCHER', 'OBSERVER']);
const ID = /^[A-Za-z0-9_.:-]{1,64}$/;

function authorizeRoom(user, room, ctx) {
  if (typeof room !== 'string' || room.length > 80) return false;
  const [kind, ...rest] = room.split(':'); const arg = rest.join(':');
  switch (kind) {
    case 'city': return arg === 'overview';
    case 'metrics': return arg === 'live' && STAFF.has(user.role);
    case 'dispatch': return arg === 'operations' && STAFF.has(user.role);
    case 'zone': return !!ctx.city.isZone(arg) && STAFF.has(user.role);
    case 'fleet':
      if (!ID.test(arg)) return false;
      if (STAFF.has(user.role)) return true;
      return user.role === 'FLEET_MANAGER' && (user.fleetIds || []).includes(arg);
    case 'vehicle': {
      if (!ID.test(arg)) return false;
      if (STAFF.has(user.role)) return true;
      if (user.role === 'RESPONDER') return user.vehicleId === arg;
      if (user.role === 'FLEET_MANAGER') { const v = ctx.registry.get(arg); return !!v && (user.fleetIds || []).includes(v.fleetId); }
      return false;
    }
    case 'responder':
      if (!ID.test(arg)) return false;
      return user.role === 'ADMIN' || user.role === 'DISPATCHER' || (user.role === 'RESPONDER' && user.vehicleId === arg);
    case 'incident': {
      if (!ID.test(arg)) return false;
      if (STAFF.has(user.role)) return true;
      if (user.role === 'RESPONDER') { const em = ctx.emergencies.map.get(arg); return !!em && em.assignedUnits.includes(user.vehicleId); }
      return false;
    }
    default: return false;
  }
}

/** Rooms every authenticated socket joins automatically. */
function defaultRooms(user) {
  const rooms = ['city:overview'];
  if (STAFF.has(user.role)) rooms.push('dispatch:operations', 'metrics:live');
  if (user.role === 'FLEET_MANAGER') for (const f of user.fleetIds || []) rooms.push(`fleet:${f}`);
  if (user.role === 'RESPONDER' && user.vehicleId) rooms.push(`responder:${user.vehicleId}`, `vehicle:${user.vehicleId}`);
  return rooms;
}
module.exports = { authorizeRoom, defaultRooms };
