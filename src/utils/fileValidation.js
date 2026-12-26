const path = require('path');

const MAX_ORIGINAL_FILENAME_LENGTH = 200;
const SIGNATURE_BYTES_TO_CAPTURE = 512;

// Supported extensions mapped to their accepted MIME types and canonical stored MIME type
const ALLOWED_FILE_TYPES = {
  '.pdf': {
    canonicalMime: 'application/pdf',
    allowedMimes: ['application/pdf'],
  },
  '.txt': {
    canonicalMime: 'text/plain',
    allowedMimes: ['text/plain'],
  },
  '.csv': {
    canonicalMime: 'text/csv',
    allowedMimes: ['text/csv', 'application/csv', 'text/plain', 'application/vnd.ms-excel'],
  },
  '.json': {
    canonicalMime: 'application/json',
    allowedMimes: ['application/json', 'text/plain'],
  },
  '.png': {
    canonicalMime: 'image/png',
    allowedMimes: ['image/png'],
  },
  '.jpg': {
    canonicalMime: 'image/jpeg',
    allowedMimes: ['image/jpeg'],
  },
  '.jpeg': {
    canonicalMime: 'image/jpeg',
    allowedMimes: ['image/jpeg'],
  },
  '.webp': {
    canonicalMime: 'image/webp',
    allowedMimes: ['image/webp'],
  },
  '.doc': {
    canonicalMime: 'application/msword',
    allowedMimes: ['application/msword'],
  },
  '.docx': {
    canonicalMime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    allowedMimes: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  },
};

const startsWithBytes = (buffer, bytes) => {
  if (!buffer || buffer.length < bytes.length) return false;
  for (let i = 0; i < bytes.length; i += 1) {
    if (buffer[i] !== bytes[i]) return false;
  }
  return true;
};

// Detects obvious executable headers so disguised binaries are never accepted
const isExecutableHeader = (buffer) => {
  if (!buffer || buffer.length < 2) return false;
  // Windows PE / MZ executable (.exe, .dll)
  if (startsWithBytes(buffer, [0x4d, 0x5a])) return true;
  // Linux ELF binary
  if (startsWithBytes(buffer, [0x7f, 0x45, 0x4c, 0x46])) return true;
  // macOS Mach-O binaries
  if (
    startsWithBytes(buffer, [0xfe, 0xed, 0xfa, 0xce]) ||
    startsWithBytes(buffer, [0xfe, 0xed, 0xfa, 0xcf]) ||
    startsWithBytes(buffer, [0xce, 0xfa, 0xed, 0xfe]) ||
    startsWithBytes(buffer, [0xcf, 0xfa, 0xed, 0xfe]) ||
    startsWithBytes(buffer, [0xca, 0xfe, 0xba, 0xbe])
  ) {
    return true;
  }
  return false;
};

// Sanitizes a user-supplied filename for safe MongoDB display (never used as a filesystem path)
const sanitizeOriginalFilename = (rawFilename) => {
  if (typeof rawFilename !== 'string') {
    return { valid: false, error: 'Filename is missing' };
  }

  // Strip null bytes and control characters
  const cleanedInput = rawFilename.replace(/[\x00-\x1f\x7f]/g, '').trim();
  if (!cleanedInput) {
    return { valid: false, error: 'Filename is missing' };
  }

  // Strip both POSIX and Windows directory segments to defeat path traversal like ../../file.pdf
  const segments = cleanedInput.split(/[\\/]+/).filter(Boolean);
  const baseName = segments.length > 0 ? segments[segments.length - 1].trim() : '';

  if (!baseName || baseName === '.' || baseName === '..') {
    return { valid: false, error: 'Invalid filename' };
  }

  // Reject bare traversal markers or hidden dot-only names
  const safeBase = baseName.replace(/\.\.+/g, '.').trim();
  if (!safeBase || safeBase === '.') {
    return { valid: false, error: 'Invalid filename' };
  }

  if (safeBase.length > MAX_ORIGINAL_FILENAME_LENGTH) {
    const ext = path.extname(safeBase);
    const stemMax = Math.max(1, MAX_ORIGINAL_FILENAME_LENGTH - ext.length);
    const truncated = safeBase.slice(0, stemMax) + ext;
    return { valid: true, originalName: truncated, wasTruncated: true };
  }

  return { valid: true, originalName: safeBase, wasTruncated: false };
};

// Validates file extension and declared MIME type against VaultCore's allowlist
const validateExtensionAndMime = (originalName, declaredMime) => {
  const ext = path.extname(originalName).toLowerCase();
  if (!ext) {
    return { valid: false, ext: '', error: 'File must have a supported extension.' };
  }

  const rule = ALLOWED_FILE_TYPES[ext];
  if (!rule) {
    return { valid: false, ext, error: 'This file type is not supported.' };
  }

  const normalizedMime = String(declaredMime || '').trim().toLowerCase();
  if (!normalizedMime) {
    return { valid: false, ext, error: 'File MIME type is missing.' };
  }

  if (!rule.allowedMimes.includes(normalizedMime)) {
    return {
      valid: false,
      ext,
      error: `File extension (${ext}) does not match the declared file type (${normalizedMime}).`,
    };
  }

  return { valid: true, ext, mimeType: rule.canonicalMime };
};

// Verifies the opening bytes (magic signature) match the claimed supported file type
const verifyFileSignature = (ext, headBuffer) => {
  if (!headBuffer || headBuffer.length === 0) {
    return { valid: false, error: 'Empty files (0 bytes) cannot be uploaded.' };
  }

  if (isExecutableHeader(headBuffer)) {
    return { valid: false, error: 'Executable files are not allowed.' };
  }

  switch (ext) {
    case '.pdf':
      if (!startsWithBytes(headBuffer, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
        return { valid: false, error: 'File content does not match a valid PDF document.' };
      }
      return { valid: true };

    case '.png':
      if (!startsWithBytes(headBuffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
        return { valid: false, error: 'File content does not match a valid PNG image.' };
      }
      return { valid: true };

    case '.jpg':
    case '.jpeg':
      if (!startsWithBytes(headBuffer, [0xff, 0xd8, 0xff])) {
        return { valid: false, error: 'File content does not match a valid JPEG image.' };
      }
      return { valid: true };

    case '.webp': {
      const riffOk = startsWithBytes(headBuffer, [0x52, 0x49, 0x46, 0x46]); // RIFF
      const webpOk =
        headBuffer.length >= 12 &&
        headBuffer.subarray(8, 12).toString('ascii') === 'WEBP';
      if (!riffOk || !webpOk) {
        return { valid: false, error: 'File content does not match a valid WEBP image.' };
      }
      return { valid: true };
    }

    case '.doc':
      if (!startsWithBytes(headBuffer, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
        return { valid: false, error: 'File content does not match a valid DOC document.' };
      }
      return { valid: true };

    case '.docx':
      if (
        !startsWithBytes(headBuffer, [0x50, 0x4b, 0x03, 0x04]) &&
        !startsWithBytes(headBuffer, [0x50, 0x4b, 0x05, 0x06]) &&
        !startsWithBytes(headBuffer, [0x50, 0x4b, 0x07, 0x08])
      ) {
        return { valid: false, error: 'File content does not match a valid DOCX document.' };
      }
      return { valid: true };

    case '.txt':
    case '.csv':
    case '.json':
      // Reject binary files disguised as plain text/CSV/JSON (null byte check)
      if (headBuffer.includes(0x00)) {
        return { valid: false, error: `File content does not look like a valid ${ext.slice(1).toUpperCase()} file.` };
      }
      return { valid: true };

    default:
      return { valid: false, error: 'This file type is not supported.' };
  }
};

module.exports = {
  MAX_ORIGINAL_FILENAME_LENGTH,
  SIGNATURE_BYTES_TO_CAPTURE,
  ALLOWED_FILE_TYPES,
  sanitizeOriginalFilename,
  validateExtensionAndMime,
  verifyFileSignature,
};
