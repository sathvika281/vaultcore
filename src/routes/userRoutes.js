const express = require('express');
const { protect } = require('../middleware/authMiddleware');

const router = express.Router();

// GET /api/users/me - Returns the logged-in user's basic profile
router.get('/me', protect, (req, res) => {
  res.status(200).json({
    success: true,
    message: 'User profile fetched successfully',
    data: {
      id: req.user._id,
      name: req.user.name,
      email: req.user.email,
      role: req.user.role,
      createdAt: req.user.createdAt,
    },
  });
});

module.exports = router;
