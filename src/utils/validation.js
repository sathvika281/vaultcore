const mongoose = require('mongoose');

const MAX_EMAIL_LENGTH = 254;
const MAX_NAME_LENGTH = 100;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

// Validates email syntax, whitespace, and length (without claiming mailbox ownership)
const isValidEmail = (email) => {
  if (typeof email !== 'string') {
    return false;
  }

  const trimmed = email.trim();
  if (!trimmed || trimmed.length > MAX_EMAIL_LENGTH) {
    return false;
  }

  // Reject any internal whitespace
  if (/\s/.test(trimmed)) {
    return false;
  }

  const parts = trimmed.split('@');
  if (parts.length !== 2) {
    return false;
  }

  const [localPart, domain] = parts;
  if (!localPart || localPart.length > 64 || !domain || domain.length > 253) {
    return false;
  }

  // Reject leading/trailing dots or consecutive dots
  if (
    localPart.startsWith('.') ||
    localPart.endsWith('.') ||
    localPart.includes('..') ||
    domain.startsWith('.') ||
    domain.endsWith('.') ||
    domain.includes('..')
  ) {
    return false;
  }

  // Domain must include a dot and a valid top-level domain (at least 2 letters)
  const labels = domain.split('.');
  if (labels.length < 2) {
    return false;
  }

  const tld = labels[labels.length - 1];
  if (!/^[a-zA-Z]{2,}$/.test(tld)) {
    return false;
  }

  // Each domain label must contain only letters, digits, or internal hyphens
  for (const label of labels) {
    if (!label || !/^[a-zA-Z0-9-]+$/.test(label) || label.startsWith('-') || label.endsWith('-')) {
      return false;
    }
  }

  return true;
};

// Checks new registration password against VaultCore's strength policy.
// Returns an array of clear error messages describing every missing requirement.
const validatePassword = (password) => {
  const errors = [];

  if (typeof password !== 'string') {
    return ['Password must be a string'];
  }

  if (password.length < MIN_PASSWORD_LENGTH) {
    errors.push(`at least ${MIN_PASSWORD_LENGTH} characters`);
  }

  if (password.length > MAX_PASSWORD_LENGTH) {
    errors.push(`no more than ${MAX_PASSWORD_LENGTH} characters`);
  }

  if (!/[A-Z]/.test(password)) {
    errors.push('at least one uppercase letter');
  }

  if (!/[a-z]/.test(password)) {
    errors.push('at least one lowercase letter');
  }

  if (!/[0-9]/.test(password)) {
    errors.push('at least one number');
  }

  if (!/[^A-Za-z0-9\s]/.test(password)) {
    errors.push('at least one special character');
  }

  return errors;
};

// Checks whether an ID is a valid MongoDB ObjectId
const isValidObjectId = (id) => {
  return mongoose.Types.ObjectId.isValid(id);
};

module.exports = {
  MAX_EMAIL_LENGTH,
  MAX_NAME_LENGTH,
  MIN_PASSWORD_LENGTH,
  MAX_PASSWORD_LENGTH,
  isValidEmail,
  validatePassword,
  isValidObjectId,
};
