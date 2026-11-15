'use strict';
const config = require('../config');
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };
const min = LEVELS[config.logLevel] ?? 20;
const fmt = (lvl, args) => console[lvl === 'error' ? 'error' : 'log'](`[${new Date().toISOString().slice(11, 23)}] ${lvl.toUpperCase().padEnd(5)}`, ...args);
module.exports = {
  debug: (...a) => LEVELS.debug >= min && fmt('debug', a),
  info: (...a) => LEVELS.info >= min && fmt('info', a),
  warn: (...a) => LEVELS.warn >= min && fmt('warn', a),
  error: (...a) => LEVELS.error >= min && fmt('error', a),
};
