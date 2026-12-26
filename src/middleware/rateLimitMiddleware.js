// Simple in-memory rate limiter for authentication routes (no Redis or extra packages needed)
const createRateLimiter = ({
  windowMs = 15 * 60 * 1000, // 15 minutes
  maxAttempts = 15,
  message = 'Too many attempts. Please try again later.',
} = {}) => {
  const attempts = new Map();

  // Periodically remove expired records so memory stays small
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of attempts.entries()) {
      if (now >= entry.resetAt) {
        attempts.delete(key);
      }
    }
  }, windowMs);

  // Do not keep Node process alive solely for cleanup timer
  if (typeof cleanupTimer.unref === 'function') {
    cleanupTimer.unref();
  }

  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip || req.socket?.remoteAddress || 'unknown';
    let entry = attempts.get(key);

    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      attempts.set(key, entry);
    }

    entry.count += 1;

    if (entry.count > maxAttempts) {
      const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        success: false,
        message,
      });
    }

    next();
  };
};

module.exports = {
  createRateLimiter,
};
