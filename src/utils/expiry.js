const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DEFAULT_REMINDER_DAYS = 30;
const MIN_REMINDER_DAYS = 0;
const MAX_REMINDER_DAYS = 3650; // 10 years

const VALID_FILTER_VALUES = ['valid', 'expiringSoon', 'expired', 'noExpiryDate'];

// Returns today's calendar date normalized to UTC midnight (00:00:00.000Z)
const getTodayUTC = (referenceDate = new Date()) => {
  return new Date(
    Date.UTC(
      referenceDate.getUTCFullYear(),
      referenceDate.getUTCMonth(),
      referenceDate.getUTCDate()
    )
  );
};

// Strictly parses YYYY-MM-DD (or ISO string starting with YYYY-MM-DD) to UTC midnight.
// Returns null if empty; throws nothing and returns { valid: false } on bad input.
const parseExpiryDate = (value) => {
  if (value === null || value === undefined || value === '') {
    return { valid: true, date: null };
  }

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      return { valid: false, date: null };
    }
    return { valid: true, date: getTodayUTC(value) };
  }

  if (typeof value !== 'string') {
    return { valid: false, date: null };
  }

  const trimmed = value.trim();
  if (trimmed === '') {
    return { valid: true, date: null };
  }

  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$/);
  if (!match) {
    return { valid: false, date: null };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return { valid: false, date: null };
  }

  const date = new Date(Date.UTC(year, month - 1, day));

  // Verify JS did not silently roll over impossible dates like 2026-02-31
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return { valid: false, date: null };
  }

  return { valid: true, date };
};

// Validates reminder days (integer between 0 and 3650)
const parseReminderDays = (value) => {
  if (value === undefined || value === null || value === '') {
    return { valid: true, days: DEFAULT_REMINDER_DAYS };
  }

  if (typeof value === 'boolean' || (typeof value === 'string' && value.trim() === '')) {
    return { valid: false, days: null };
  }

  const num = Number(value);
  if (!Number.isInteger(num) || num < MIN_REMINDER_DAYS || num > MAX_REMINDER_DAYS) {
    return { valid: false, days: null };
  }

  return { valid: true, days: num };
};

// Calculates validity status dynamically using UTC calendar-date comparison.
// Boundary rules (inclusive reminder window):
//   - null / invalid expiryDate       -> 'No Expiry Date'
//   - diffDays < 0 (before today)     -> 'Expired'
//   - 0 <= diffDays <= reminderDays   -> 'Expiring Soon'
//   - diffDays > reminderDays         -> 'Valid'
const calculateValidityStatus = (
  expiryDate,
  reminderDays = DEFAULT_REMINDER_DAYS,
  referenceDate = new Date()
) => {
  const parsed = parseExpiryDate(expiryDate);
  if (!parsed.valid || !parsed.date) {
    return 'No Expiry Date';
  }

  const parsedDays = parseReminderDays(reminderDays);
  const windowDays = parsedDays.valid ? parsedDays.days : DEFAULT_REMINDER_DAYS;

  const today = getTodayUTC(referenceDate);
  const diffDays = Math.round((parsed.date.getTime() - today.getTime()) / MS_PER_DAY);

  if (diffDays < 0) {
    return 'Expired';
  }

  if (diffDays <= windowDays) {
    return 'Expiring Soon';
  }

  return 'Valid';
};

// Adds expiry defaults, strips sensitive/internal fields, and computes validityStatus dynamically
const formatDocumentResponse = (doc, referenceDate = new Date()) => {
  const obj = doc && typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
  delete obj.accessPassword;
  delete obj.accessPasswordVersion;
  delete obj.storageName;

  const expiryDate = obj.expiryDate ?? null;
  const expiryReminderDays =
    typeof obj.expiryReminderDays === 'number' ? obj.expiryReminderDays : DEFAULT_REMINDER_DAYS;

  return {
    ...obj,
    isFavourite: Boolean(obj.isFavourite),
    isPasswordProtected: Boolean(obj.isPasswordProtected),
    expiryDate,
    expiryReminderDays,
    validityStatus: calculateValidityStatus(expiryDate, expiryReminderDays, referenceDate),
  };
};

// Builds a MongoDB filter condition for validityStatus (evaluated inside MongoDB, not in RAM)
const buildValidityFilter = (validityStatus, referenceDate = new Date()) => {
  const today = getTodayUTC(referenceDate);

  if (validityStatus === 'noExpiryDate') {
    return { expiryDate: null };
  }

  if (validityStatus === 'expired') {
    return { expiryDate: { $ne: null, $lt: today } };
  }

  if (validityStatus === 'expiringSoon') {
    return {
      expiryDate: { $ne: null, $gte: today },
      $expr: {
        $lte: [
          '$expiryDate',
          {
            $dateAdd: {
              startDate: today,
              unit: 'day',
              amount: { $ifNull: ['$expiryReminderDays', DEFAULT_REMINDER_DAYS] },
            },
          },
        ],
      },
    };
  }

  if (validityStatus === 'valid') {
    return {
      expiryDate: { $ne: null },
      $expr: {
        $gt: [
          '$expiryDate',
          {
            $dateAdd: {
              startDate: today,
              unit: 'day',
              amount: { $ifNull: ['$expiryReminderDays', DEFAULT_REMINDER_DAYS] },
            },
          },
        ],
      },
    };
  }

  return null;
};

module.exports = {
  DEFAULT_REMINDER_DAYS,
  MIN_REMINDER_DAYS,
  MAX_REMINDER_DAYS,
  VALID_FILTER_VALUES,
  getTodayUTC,
  parseExpiryDate,
  parseReminderDays,
  calculateValidityStatus,
  formatDocumentResponse,
  buildValidityFilter,
};
