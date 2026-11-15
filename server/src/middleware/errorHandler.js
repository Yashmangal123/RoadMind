'use strict';
const log = require('../utils/logger');
function notFound(req, res) { res.status(404).json({ error: 'NotFound', message: `No route ${req.method} ${req.originalUrl}` }); }
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  let status = err.status || err.statusCode || 500;
  if (err.name === 'CastError') status = 400;
  if (err.code === 11000) status = 409;
  if (err.type === 'entity.too.large') status = 413;
  if (err instanceof SyntaxError && 'body' in err) status = 400;
  if (status >= 500) log.error(`${req.method} ${req.originalUrl}`, err.stack || err);
  res.status(status).json({ error: err.name || 'Error', message: status >= 500 && process.env.NODE_ENV === 'production' ? 'Internal server error' : err.message });
}
module.exports = { notFound, errorHandler };
