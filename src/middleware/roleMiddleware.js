// Checks whether the authenticated user has an allowed role
const authorizeRoles = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user) {
      const error = new Error('Authentication required');
      error.statusCode = 401;
      return next(error);
    }

    if (!allowedRoles.includes(req.user.role)) {
      const error = new Error('Access forbidden: insufficient permissions');
      error.statusCode = 403;
      return next(error);
    }

    next();
  };
};

module.exports = {
  authorizeRoles,
};
