const bcrypt = require('bcrypt');
const User = require('../models/User');
const { generateToken } = require('../utils/token');
const {
  MAX_NAME_LENGTH,
  isValidEmail,
  validatePassword,
} = require('../utils/validation');

// POST /api/auth/register
const register = async (req, res, next) => {
  try {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      const error = new Error('Request body must be a JSON object');
      error.statusCode = 400;
      return next(error);
    }

    const rawName = req.body.name;
    const rawEmail = req.body.email;
    const password = req.body.password;

    const errors = [];

    if (typeof rawName !== 'string' || rawName.trim() === '') {
      errors.push('Name is required');
    } else if (rawName.trim().length > MAX_NAME_LENGTH) {
      errors.push(`Name must not exceed ${MAX_NAME_LENGTH} characters`);
    }

    if (typeof rawEmail !== 'string' || rawEmail.trim() === '') {
      errors.push('Email is required');
    } else if (!isValidEmail(rawEmail)) {
      errors.push('Please enter a valid email address');
    }

    if (typeof password !== 'string' || password.trim() === '') {
      errors.push('Password is required');
    } else {
      const missingPasswordRules = validatePassword(password);
      if (missingPasswordRules.length > 0) {
        errors.push(`Password must contain ${missingPasswordRules.join(', ')}`);
      }
    }

    if (errors.length > 0) {
      const error = new Error(errors.length === 1 ? errors[0] : 'Validation failed');
      error.statusCode = 400;
      error.errors = errors;
      return next(error);
    }

    const name = rawName.trim();
    const email = rawEmail.trim().toLowerCase();

    const existingUser = await User.findOne({ email });

    if (existingUser) {
      const error = new Error('Email is already registered');
      error.statusCode = 409;
      return next(error);
    }

    // Hash the plain-text password before saving (10 salt rounds).
    // Do NOT trim the password so intentional characters stay intact.
    const hashedPassword = await bcrypt.hash(password, 10);

    // Always force role to 'user' on public registration
    const user = await User.create({
      name,
      email,
      password: hashedPassword,
      role: 'user',
    });

    res.status(201).json({
      success: true,
      message: 'User registered successfully',
      data: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        createdAt: user.createdAt,
      },
    });
  } catch (error) {
    // Handle race-condition duplicate email enforced by MongoDB unique index
    if (error.code === 11000) {
      const dupError = new Error('Email is already registered');
      dupError.statusCode = 409;
      return next(dupError);
    }
    next(error);
  }
};

// POST /api/auth/login
const login = async (req, res, next) => {
  try {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      const error = new Error('Request body must be a JSON object');
      error.statusCode = 400;
      return next(error);
    }

    const rawEmail = req.body.email;
    const password = req.body.password;
    const errors = [];

    if (typeof rawEmail !== 'string' || rawEmail.trim() === '') {
      errors.push('Email is required');
    } else if (!isValidEmail(rawEmail)) {
      errors.push('Please enter a valid email address');
    }

    if (typeof password !== 'string' || password.length === 0) {
      errors.push('Password is required');
    }

    if (errors.length > 0) {
      const error = new Error(errors.length === 1 ? errors[0] : 'Validation failed');
      error.statusCode = 400;
      error.errors = errors;
      return next(error);
    }

    const email = rawEmail.trim().toLowerCase();

    // Explicitly select password because User model hides it by default.
    // Note: Login intentionally does NOT enforce the new registration password-strength
    // policy so existing registered users can continue logging in normally.
    const user = await User.findOne({ email }).select('+password');

    if (!user) {
      const error = new Error('Invalid email or password');
      error.statusCode = 401;
      return next(error);
    }

    const isMatch = await bcrypt.compare(password, user.password);

    if (!isMatch) {
      const error = new Error('Invalid email or password');
      error.statusCode = 401;
      return next(error);
    }

    const token = generateToken(user._id);

    res.status(200).json({
      success: true,
      message: 'Login successful',
      data: {
        token,
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          role: user.role,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  register,
  login,
};
