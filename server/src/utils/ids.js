'use strict';
const crypto = require('crypto');
/** Short, sortable, collision-resistant ids: prefix + base36 time + random. */
let counter = 0;
function newId(prefix) {
  counter = (counter + 1) % 46656;
  return `${prefix}-${Date.now().toString(36).toUpperCase()}${counter.toString(36).toUpperCase().padStart(3, '0')}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}
module.exports = { newId };
