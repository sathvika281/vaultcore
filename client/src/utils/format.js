export const VIEWABLE_MIME_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'text/plain',
];

export const PERMISSION_LABELS = {
  view: 'View only',
  download: 'Download only',
  view_and_download: 'View & Download',
};

export const ACTION_LABELS = {
  UPLOAD: 'Uploaded document',
  VIEW: 'Viewed document',
  DOWNLOAD: 'Downloaded document',
  RENAME: 'Renamed document',
  UPDATE_EXPIRY: 'Updated expiry',
  DELETE: 'Moved to Recycle Bin',
  RESTORE: 'Restored document',
  PERMANENT_DELETE: 'Permanently deleted',
  PASSWORD_PROTECTION_ENABLED: 'Enabled password protection',
  PASSWORD_CHANGED: 'Changed document password',
  PASSWORD_PROTECTION_REMOVED: 'Removed password protection',
  SHARE_REQUESTED: 'Sent sharing request',
  SHARE_ACCEPTED: 'Accepted sharing request',
  SHARE_REJECTED: 'Rejected sharing request',
  SHARE_REVOKED: 'Revoked sharing access',
  SHARE_PERMISSION_UPDATED: 'Updated sharing permissions',
  SHARED_DOCUMENT_VIEWED: 'Viewed shared document',
  SHARED_DOCUMENT_DOWNLOADED: 'Downloaded shared document',
};

export function formatActionLabel(action) {
  return ACTION_LABELS[action] || String(action || '').replaceAll('_', ' ');
}

export function formatFileSize(bytes) {
  if (typeof bytes !== 'number' || Number.isNaN(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function formatDateTime(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function getDateInputValue(isoDate) {
  if (!isoDate) return '';
  return String(isoDate).slice(0, 10);
}

export function getTodayDateString() {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const day = String(now.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getFileExtension(name) {
  if (!name || typeof name !== 'string') return '';
  const idx = name.lastIndexOf('.');
  if (idx <= 0 || idx === name.length - 1) return '';
  return name.slice(idx + 1).toUpperCase().slice(0, 6);
}

export function getMimeShortLabel(mimeType, originalName) {
  const ext = getFileExtension(originalName);
  if (mimeType === 'application/pdf') return 'PDF';
  if (mimeType === 'text/plain') return 'TXT';
  if (mimeType === 'text/csv') return 'CSV';
  if (mimeType === 'application/json') return 'JSON';
  if (mimeType === 'image/png') return 'PNG';
  if (mimeType === 'image/jpeg') return 'JPG';
  if (mimeType === 'image/webp') return 'WEBP';
  if (mimeType === 'application/msword') return 'DOC';
  if (mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'DOCX';
  return ext || 'FILE';
}

export function getValidityTone(status) {
  if (status === 'Valid' || status === 'Active') return 'success';
  if (status === 'Expiring Soon') return 'warning';
  if (status === 'Expired') return 'danger';
  return 'neutral';
}

export function formatValidityLabel(status) {
  if (status === 'Valid') return 'Active';
  return status || 'No Expiry Date';
}

export function getFilenameFromHeader(header, fallback) {
  if (!header) return fallback;
  const match = header.match(/filename="([^"]+)"/i);
  return match ? match[1] : fallback;
}

export function getAuthErrorMessage(status, fallback) {
  if (status === 401) return 'Your session has expired. Please sign in again.';
  if (status === 403) return fallback || 'Access denied. You do not have permission for this action.';
  return fallback;
}

export function getInitials(name) {
  if (!name) return 'U';
  const parts = String(name).trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function validateEmailAddress(email) {
  if (typeof email !== 'string') return false;
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > 254 || /\s/.test(trimmed)) return false;

  const parts = trimmed.split('@');
  if (parts.length !== 2) return false;
  const [localPart, domain] = parts;
  if (!localPart || localPart.length > 64 || !domain || domain.length > 253) return false;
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

  const labels = domain.split('.');
  if (labels.length < 2) return false;
  if (!/^[a-zA-Z]{2,}$/.test(labels[labels.length - 1])) return false;

  return labels.every(
    (label) => label && /^[a-zA-Z0-9-]+$/.test(label) && !label.startsWith('-') && !label.endsWith('-')
  );
}

export function getPasswordChecks(password) {
  const value = typeof password === 'string' ? password : '';
  return [
    { key: 'length', label: 'At least 8 characters', met: value.length >= 8 && value.length <= 128 },
    { key: 'upper', label: 'Uppercase letter', met: /[A-Z]/.test(value) },
    { key: 'lower', label: 'Lowercase letter', met: /[a-z]/.test(value) },
    { key: 'number', label: 'Number', met: /[0-9]/.test(value) },
    { key: 'special', label: 'Special character', met: /[^A-Za-z0-9\s]/.test(value) },
  ];
}

export function getPasswordStrength(password) {
  if (!password) {
    return { label: '', level: 0, percent: 0, tone: 'none', checks: getPasswordChecks('') };
  }
  const checks = getPasswordChecks(password);
  const metCount = checks.filter((c) => c.met).length;
  const withinMax = password.length <= 128;

  if (metCount === 5 && withinMax) {
    return { label: 'Strong', level: 3, percent: 100, tone: 'strong', checks };
  }
  if (metCount >= 3 && withinMax) {
    return { label: 'Moderate', level: 2, percent: 66, tone: 'moderate', checks };
  }
  return { label: 'Weak', level: 1, percent: 33, tone: 'weak', checks };
}
