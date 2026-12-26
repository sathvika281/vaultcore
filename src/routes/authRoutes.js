const express = require('express');
const { register, login } = require('../controllers/authController');
const { createRateLimiter } = require('../middleware/rateLimitMiddleware');

const router = express.Router();

// Protect authentication endpoints from repeated brute-force/spam attempts
const loginRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  maxAttempts: 15,
  message: 'Too many login attempts. Please try again later.',
});

const registerRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  maxAttempts: 20,
  message: 'Too many registration attempts. Please try again later.',
});

router.post('/register', registerRateLimiter, register);
router.post('/login', loginRateLimiter, login);

module.exports = router;
