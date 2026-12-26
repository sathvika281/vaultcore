const jwt = require('jsonwebtoken');
const User = require('../models/User');

// Verifies JWT from Authorization header and attaches user to req.user
const protect = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      const error = new Error('Access denied. No token provided');
      error.statusCode = 401;
      return next(error);
    }

    const token = authHeader.split(' ')[1];

    if (!token) {
      const error = new Error('Access denied. No token provided');
      error.statusCode = 401;
      return next(error);
    }

    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch (err) {
      const message =
        err.name === 'TokenExpiredError'
          ? 'Token has expired'
          : 'Invalid token';
      const error = new Error(message);
      error.statusCode = 401;
      return next(error);
    }

    // Password is automatically excluded because User model sets select: false
    const user = await User.findById(decoded.userId);

    if (!user) {
      const error = new Error('User not found for this token');
      error.statusCode = 401;
      return next(error);
    }

    req.user = user;
    next();
  } catch (error) {
    next(error);
  }
};

module.exports = {
  protect,
};
