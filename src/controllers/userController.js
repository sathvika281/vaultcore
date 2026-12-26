const User = require('../models/User');
const { isValidObjectId } = require('../utils/validation');

// GET /api/admin/users - List all users (without passwords)
const listUsers = async (req, res, next) => {
  try {
    const users = await User.find().select('name email role createdAt');

    const safeUsers = users.map((user) => ({
      id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      createdAt: user.createdAt,
    }));

    res.status(200).json({
      success: true,
      message: 'Users fetched successfully',
      data: safeUsers,
    });
  } catch (error) {
    next(error);
  }
};

// PUT /api/admin/users/:id/role - Update a user's role ('user' or 'admin')
const updateUserRole = async (req, res, next) => {
  try {
    const userId = req.params.id;
    const role = req.body && req.body.role;

    if (!isValidObjectId(userId)) {
      const error = new Error('Invalid user ID');
      error.statusCode = 400;
      return next(error);
    }

    if (role !== 'user' && role !== 'admin') {
      const error = new Error('Invalid role. Allowed values: user, admin');
      error.statusCode = 400;
      return next(error);
    }

    // Prevent an admin from accidentally demoting themselves
    if (userId === req.user._id.toString() && role !== 'admin') {
      const error = new Error('Admins cannot remove their own admin role');
      error.statusCode = 400;
      return next(error);
    }

    const user = await User.findById(userId);

    if (!user) {
      const error = new Error('User not found');
      error.statusCode = 404;
      return next(error);
    }

    user.role = role;
    await user.save();

    res.status(200).json({
      success: true,
      message: 'User role updated successfully',
      data: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        createdAt: user.createdAt,
      },
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  listUsers,
  updateUserRole,
};
