/**
 * Navigation model. Two pages share the map (Command Center and RescueGrid dispatch); every other destination is a
 * secondary page. Role rules are unchanged from the original application.
 */
import { BarChart3, Brain, FlaskConical, Gauge, History as HistoryIcon, LayoutDashboard, Siren, Smartphone, Truck, Users } from 'lucide-react';

const OPS = ['ADMIN', 'DISPATCHER', 'OBSERVER', 'FLEET_MANAGER'];
const STAFF = ['ADMIN', 'DISPATCHER', 'OBSERVER'];

/** Map pages: the map is mounted once and shared. */
export const MODES = [
  { id: 'observe', to: '/', label: 'Command Center', icon: LayoutDashboard, roles: OPS, blurb: 'Live city map, vehicles, hazards and incidents', group: 'Operations' },
  { id: 'dispatch', to: '/dispatch', label: 'RescueGrid', icon: Siren, roles: STAFF, blurb: 'Compare units and routes, then dispatch', group: 'Operations' },
];

export const SECONDARY = [
  { to: '/intelligence', label: 'Road Intelligence', icon: Brain, roles: OPS, blurb: 'Hazard evidence, formulas and confidence history', group: 'Operations' },
  { to: '/vehicles', label: 'Vehicles & Twin', icon: Truck, roles: OPS, blurb: 'Fleet table and per-vehicle digital twin', group: 'Operations' },
  { to: '/history', label: 'History Explorer', icon: HistoryIcon, roles: OPS, blurb: 'Stored telemetry merged with live events', group: 'Insights' },
  { to: '/analytics', label: 'Analytics', icon: BarChart3, roles: OPS, blurb: 'Patterns, outcomes and trends', group: 'Insights' },
  { to: '/lab', label: 'Simulation Lab', icon: FlaskConical, roles: STAFF, blurb: 'Scenarios, chaos and stress tests', group: 'Platform' },
  { to: '/performance', label: 'Performance', icon: Gauge, roles: STAFF, blurb: 'Measured throughput and latency', group: 'Platform' },
  { to: '/hud', label: 'Responder HUD', icon: Smartphone, roles: ['ADMIN', 'DISPATCHER', 'RESPONDER'], blurb: 'Crew view of the active dispatch', group: 'Platform' },
  { to: '/users', label: 'Users & Roles', icon: Users, roles: ['ADMIN'], blurb: 'Accounts and access', group: 'Platform' },
];

/** Sidebar order: map pages first, then the rest, grouped. */
export const ALL = [...MODES, ...SECONDARY];
export const homeFor = (role) => (role === 'RESPONDER' ? '/hud' : '/');
export const modesFor = (role) => MODES.filter((m) => m.roles.includes(role));
export const secondaryFor = (role) => SECONDARY.filter((n) => n.roles.includes(role));
export const navFor = (role) => ALL.filter((n) => n.roles.includes(role));
export const allowedPath = (role, path) => ALL.some((n) => n.to === path && n.roles.includes(role));
