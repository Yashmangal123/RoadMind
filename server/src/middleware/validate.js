'use strict';
const { z } = require('zod');
/** validate(schema, 'body'|'query'|'params') — replaces the value with the parsed (typed, trimmed) result. */
const validate = (schema, where = 'body') => (req, res, next) => {
  const r = schema.safeParse(req[where]);
  if (!r.success) {
    const issues = (r.error.issues || r.error.errors || []).map((i) => ({ path: (i.path || []).join('.'), message: i.message }));
    return res.status(400).json({ error: 'ValidationError', message: issues.map((i) => `${i.path || 'value'}: ${i.message}`).join('; '), issues });
  }
  if (where === 'query') Object.defineProperty(req, 'query', { value: r.data, writable: true, configurable: true }); else req[where] = r.data;
  next();
};
module.exports = { validate, z };
