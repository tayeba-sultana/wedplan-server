const express = require('express');
const corsMiddleware = require('./middleware/cors');
const notFound = require('./middleware/notFound');
const errorHandler = require('./middleware/errorHandler');
const routes = require('./routes');

const app = express();

app.disable('x-powered-by');

app.use(corsMiddleware);
app.use('/api/uploads', require('./routes/uploadRoutes'));
app.post('/api/stripe/webhook', express.raw({ type: 'application/json' }),
  require('./utils/http').asyncHandler(require('./controllers/billingController').webhook));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

app.use(routes);

app.use(notFound);
app.use(errorHandler);

module.exports = app;
