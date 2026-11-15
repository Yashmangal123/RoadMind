'use strict';
/** Process-wide event bus decoupling domain services from Socket.IO broadcasting. */
const { EventEmitter } = require('events');
const bus = new EventEmitter();
bus.setMaxListeners(100);
module.exports = bus;
