const express = require('express');
const authRoutes = require('./routes/authRoutes');
const userRoutes = require('./routes/userRoutes');
const documentRoutes = require('./routes/documentRoutes');
const shareRoutes = require('./routes/shareRoutes');
const adminRoutes = require('./routes/adminRoutes');
const { notFoundHandler, errorHandler } = require('./middleware/errorMiddleware');

const app = express();

// Basic request logger (never logs headers, bodies, tokens, passwords, or query strings)
app.use((req, res, next) => {
  const start = Date.now();
  const requestPath = req.path;
  res.on('finish', () => {
    console.log(`[REQUEST] ${req.method} ${requestPath} -> ${res.statusCode} (${Date.now() - start}ms)`);
  });
  next();
});

// CORS middleware for local development and deployed frontend origin(s)
app.use((req, res, next) => {
  const envOrigins = (process.env.FRONTEND_URL || '')
    .split(',')
    .map((url) => url.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  const allowedOrigins = [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://[::1]:5173',
    ...envOrigins,
  ];
  const origin = req.headers.origin;

  if (allowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }

  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Document-Access-Token');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  next();
});

// Built-in middleware to parse incoming JSON request bodies
app.use(express.json());

// Basic root route
app.get('/', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Welcome to SecureDocs API',
  });
});

// Health-check endpoint to verify the server is running
app.get('/api/health', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'SecureDocs API is running',
    data: {
      status: 'ok',
      environment: process.env.NODE_ENV || 'development',
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    },
  });
});

// Authentication, user, document, sharing, and admin routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/documents', documentRoutes);
app.use('/api/shares', shareRoutes);
app.use('/api/admin', adminRoutes);

// Catch unknown routes and forward a 404 error to the error handler
app.use(notFoundHandler);

// Centralized error handler (must be registered last)
app.use(errorHandler);

module.exports = app;
