'use strict';
/** Emergency & assignment state machines (pure functions → trivially unit-testable). */
const EMERGENCY_STATUSES = ['REPORTED', 'TRIAGED', 'ASSIGNED', 'DISPATCHED', 'ACKNOWLEDGED', 'EN_ROUTE', 'ON_SCENE', 'RESOLVED', 'CANCELLED'];
const EMERGENCY_TRANSITIONS = {
  REPORTED: ['TRIAGED', 'CANCELLED'],
  TRIAGED: ['ASSIGNED', 'CANCELLED'],
  ASSIGNED: ['DISPATCHED', 'TRIAGED', 'CANCELLED'],
  DISPATCHED: ['ACKNOWLEDGED', 'EN_ROUTE', 'CANCELLED'],
  ACKNOWLEDGED: ['EN_ROUTE', 'CANCELLED'],
  EN_ROUTE: ['ON_SCENE', 'CANCELLED'],
  ON_SCENE: ['RESOLVED', 'CANCELLED'],
  RESOLVED: [], CANCELLED: [],
};
const ASSIGNMENT_TRANSITIONS = {
  ASSIGNED: ['DISPATCHED', 'CANCELLED'],
  DISPATCHED: ['ACKNOWLEDGED', 'EN_ROUTE', 'CANCELLED'],
  ACKNOWLEDGED: ['EN_ROUTE', 'CANCELLED'],
  EN_ROUTE: ['ON_SCENE', 'CANCELLED'],
  ON_SCENE: ['RESOLVED', 'CANCELLED'],
  RESOLVED: [], CANCELLED: [],
};
const TERMINAL = new Set(['RESOLVED', 'CANCELLED']);
const canTransition = (table, from, to) => !!table[from] && table[from].includes(to);
const rank = (s) => EMERGENCY_STATUSES.indexOf(s);
/** Chain of statuses to walk through to get from `from` to `to` (inclusive of `to`, exclusive of `from`). */
function pathBetween(from, to) {
  const order = ['REPORTED', 'TRIAGED', 'ASSIGNED', 'DISPATCHED', 'ACKNOWLEDGED', 'EN_ROUTE', 'ON_SCENE', 'RESOLVED'];
  const a = order.indexOf(from); const b = order.indexOf(to);
  if (a < 0 || b < 0 || b <= a) return [];
  return order.slice(a + 1, b + 1);
}
class TransitionError extends Error { constructor(msg) { super(msg); this.status = 409; } }
module.exports = { EMERGENCY_STATUSES, EMERGENCY_TRANSITIONS, ASSIGNMENT_TRANSITIONS, TERMINAL, canTransition, rank, pathBetween, TransitionError };
