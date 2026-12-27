import { useCallback, useEffect, useRef, useState } from 'react';
import { API_BASE_URL } from '../api.js';
import Modal from './Modal.jsx';
import {
  ActivityEventIcon,
  AlertIcon,
  DocumentIllustration,
  DownloadIcon,
  EyeIcon,
  EyeOffIcon,
  LockIcon,
} from './Icons.jsx';
import {
  PERMISSION_LABELS,
  VIEWABLE_MIME_TYPES,
  formatActionLabel,
  formatDate,
  formatDateTime,
  formatFileSize,
  formatValidityLabel,
  getAuthErrorMessage,
  getFilenameFromHeader,
  getMimeShortLabel,
  getValidityTone,
} from '../utils/format.js';

function DocumentDetailModal({
  doc: initialDoc,
  token,
  accessToken,
  sharedPermissions,
  canDownload: canDownloadProp,
  onSetAccessToken,
  onClearAccessToken,
  onClose,
}) {
  const docId = initialDoc?._id || initialDoc?.id;
  const [doc, setDoc] = useState(initialDoc);
  const [activities, setActivities] = useState([]);
  const [loadingMeta, setLoadingMeta] = useState(true);

  // Preview state
  const [previewUrl, setPreviewUrl] = useState('');
  const [previewType, setPreviewType] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [needsPassword, setNeedsPassword] = useState(false);
  const previewUrlRef = useRef('');

  // Inline password unlock state
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState('');

  // Download state
  const [downloading, setDownloading] = useState(false);

  const effectivePermissions = sharedPermissions || doc?.sharedPermissions || null;
  const isExpired = doc?.validityStatus === 'Expired';
  const canView = !isExpired;
  const canDownload =
    !isExpired &&
    (typeof canDownloadProp === 'boolean' ? canDownloadProp && !effectivePermissions : !effectivePermissions);
  const isViewableType = VIEWABLE_MIME_TYPES.includes(doc?.mimeType);

  const revokePreviewUrl = () => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = '';
    }
  };

  useEffect(() => {
    return () => {
      revokePreviewUrl();
    };
  }, []);

  // Load fresh metadata and recent activity (activity only for owner/admin views)
  useEffect(() => {
    let ignore = false;

    const loadDetails = async () => {
      setLoadingMeta(true);
      try {
        const res = await fetch(`${API_BASE_URL}/documents/${docId}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const json = await res.json();
        if (!ignore && res.ok && json.success && json.data) {
          setDoc(json.data);
        }
      } catch {
        // Keep initialDoc if metadata refresh fails
      } finally {
        if (!ignore) setLoadingMeta(false);
      }

      if (!effectivePermissions) {
        try {
          const res = await fetch(`${API_BASE_URL}/documents/${docId}/activity?page=1&limit=5`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          const json = await res.json();
          if (!ignore && res.ok && json.success && Array.isArray(json.data?.activities)) {
            setActivities(json.data.activities);
          }
        } catch {
          // Optional recent activity section
        }
      }
    };

    if (docId) loadDetails();
    return () => {
      ignore = true;
    };
  }, [docId, token, effectivePermissions]);

  const loadPreview = useCallback(
    async (docAccessToken) => {
      if (!canView || !isViewableType) return;

      setPreviewLoading(true);
      setPreviewError('');
      setNeedsPassword(false);

      try {
        const headers = { Authorization: `Bearer ${token}` };
        if (docAccessToken) headers['X-Document-Access-Token'] = docAccessToken;

        const res = await fetch(`${API_BASE_URL}/documents/${docId}/view`, { headers });

        if (!res.ok) {
          let errJson = null;
          try {
            errJson = await res.json();
          } catch {
            errJson = null;
          }

          if (
            (res.status === 401 || res.status === 403) &&
            errJson?.message &&
            errJson.message.toLowerCase().includes('password')
          ) {
            if (docAccessToken && onClearAccessToken) onClearAccessToken(docId);
            setNeedsPassword(true);
            return;
          }

          setPreviewError(getAuthErrorMessage(res.status, errJson?.message || 'Unable to load preview.'));
          return;
        }

        const blob = await res.blob();
        revokePreviewUrl();
        const url = URL.createObjectURL(blob);
        previewUrlRef.current = url;
        setPreviewUrl(url);
        setPreviewType(res.headers.get('Content-Type') || doc.mimeType);
      } catch {
        setPreviewError('Could not connect to the server to load the preview.');
      } finally {
        setPreviewLoading(false);
      }
    },
    [canView, isViewableType, token, docId, doc?.mimeType, onClearAccessToken]
  );

  // Automatically fetch preview if allowed and either unprotected or already unlocked in session memory
  useEffect(() => {
    if (!docId || !canView || !isViewableType) return;
    if (doc?.isPasswordProtected && !accessToken) {
      setNeedsPassword(true);
      return;
    }
    loadPreview(accessToken);
  }, [docId, doc?.isPasswordProtected, accessToken, canView, isViewableType, loadPreview]);

  const handleUnlock = async (e) => {
    e.preventDefault();
    if (!passwordInput) {
      setUnlockError('Please enter the document access password.');
      return;
    }

    setUnlocking(true);
    setUnlockError('');

    try {
      const res = await fetch(`${API_BASE_URL}/documents/${docId}/verify-password`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ password: passwordInput }),
      });
      const json = await res.json();

      if (!res.ok || !json.success || !json.data?.accessToken) {
        setUnlockError(json.message || 'incorrect password try again');
        return;
      }

      const newAccessToken = json.data.accessToken;
      setPasswordInput('');
      setNeedsPassword(false);
      if (onSetAccessToken) {
        onSetAccessToken(docId, newAccessToken);
      } else if (canView && isViewableType) {
        await loadPreview(newAccessToken);
      }
    } catch {
      setUnlockError('Could not connect to the server.');
    } finally {
      setUnlocking(false);
    }
  };

  const handleDownload = async () => {
    if (!canDownload) return;
    if (doc?.isPasswordProtected && !accessToken) {
      setNeedsPassword(true);
      return;
    }

    setDownloading(true);
    setPreviewError('');

    try {
      const headers = { Authorization: `Bearer ${token}` };
      if (accessToken) headers['X-Document-Access-Token'] = accessToken;

      const res = await fetch(`${API_BASE_URL}/documents/${docId}/download`, { headers });

      if (!res.ok) {
        let errJson = null;
        try {
          errJson = await res.json();
        } catch {
          errJson = null;
        }
        if (
          (res.status === 401 || res.status === 403) &&
          errJson?.message?.toLowerCase().includes('password')
        ) {
          if (onClearAccessToken) onClearAccessToken(docId);
          setNeedsPassword(true);
          return;
        }
        setPreviewError(getAuthErrorMessage(res.status, errJson?.message || 'Download failed.'));
        return;
      }

      const blob = await res.blob();
      const filename = getFilenameFromHeader(res.headers.get('Content-Disposition'), doc.originalName);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch {
      setPreviewError('Could not download the file.');
    } finally {
      setDownloading(false);
    }
  };

  const validityTone = getValidityTone(doc?.validityStatus);

  return (
    <Modal
      title={doc?.originalName || 'Document Details'}
      subtitle={`${getMimeShortLabel(doc?.mimeType, doc?.originalName)} · ${formatFileSize(doc?.size)}`}
      size="lg"
      onClose={onClose}
      footer={
        <>
          {previewUrl && (
            <a
              href={previewUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-secondary"
            >
              <EyeIcon size={15} />
              Open in Tab
            </a>
          )}
          {canDownload && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleDownload}
              disabled={downloading}
            >
              <DownloadIcon size={15} />
              {downloading ? 'Downloading...' : 'Download'}
            </button>
          )}
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      <div className="detail-layout">
        <div className="preview-box">
          {!canView ? (
            <div style={{ textAlign: 'center', padding: '1.5rem' }}>
              <div className="empty-icon">
                <DownloadIcon size={18} />
              </div>
              <h3 style={{ fontSize: '14px', fontWeight: 600 }}>
                {isExpired ? 'Document expired' : 'Download-only share'}
              </h3>
              <p className="field-hint" style={{ marginTop: '0.25rem' }}>
                {isExpired
                  ? 'This document has expired and can no longer be viewed.'
                  : 'The owner granted download permission without inline preview.'}
              </p>
            </div>
          ) : needsPassword ? (
            <form
              onSubmit={handleUnlock}
              style={{ width: '100%', maxWidth: '300px', padding: '1rem' }}
              className="form-stack"
            >
              <div style={{ textAlign: 'center' }}>
                <span className="file-icon-box" style={{ width: '40px', height: '40px', marginBottom: '0.6rem' }}>
                  <LockIcon size={18} />
                </span>
                <h3 style={{ fontSize: '14px', fontWeight: 600 }}>Password protected</h3>
                <p className="field-hint">Enter the document password to unlock preview.</p>
              </div>
              {unlockError && (
                <div className="alert alert-error" style={{ marginBottom: 0 }}>
                  <AlertIcon size={15} />
                  <span>{unlockError}</span>
                </div>
              )}
              <div className="password-wrap">
                <input
                  type={showPassword ? 'text' : 'password'}
                  className="input"
                  placeholder="Document password"
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  autoFocus
                />
                <button
                  type="button"
                  className="password-toggle"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword((p) => !p)}
                >
                  {showPassword ? <EyeOffIcon size={15} /> : <EyeIcon size={15} />}
                </button>
              </div>
              <button type="submit" className="btn btn-primary btn-full" disabled={unlocking}>
                {unlocking ? 'Verifying...' : 'Unlock Document'}
              </button>
            </form>
          ) : previewLoading ? (
            <div className="loading-state">Loading preview...</div>
          ) : previewError ? (
            <div style={{ padding: '1rem', width: '100%' }}>
              <div className="alert alert-error" style={{ marginBottom: 0 }}>
                <AlertIcon size={15} />
                <span>{previewError}</span>
              </div>
            </div>
          ) : !isViewableType ? (
            <div style={{ textAlign: 'center', padding: '1.5rem' }}>
              <DocumentIllustration size="sm" />
              <h3 style={{ fontSize: '14px', fontWeight: 600, marginTop: '0.75rem' }}>Preview not available</h3>
              <p className="field-hint" style={{ marginTop: '0.25rem' }}>
                Inline preview supports PDF, PNG, JPG, WEBP, and TXT files.
              </p>
            </div>
          ) : previewUrl && previewType.startsWith('image/') ? (
            <img src={previewUrl} alt={doc.originalName} className="preview-img" />
          ) : previewUrl ? (
            <iframe src={previewUrl} title={doc.originalName} className="preview-iframe" />
          ) : (
            <div className="loading-state">Preparing preview...</div>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.15rem' }}>
          <div className="meta-list">
            <div className="meta-item">
              <div className="meta-label">Document Name</div>
              <div className="meta-value">{doc?.originalName}</div>
            </div>
            <div className="meta-item">
              <div className="meta-label">File Type & Size</div>
              <div className="meta-value">
                {doc?.mimeType || '—'} · {formatFileSize(doc?.size)}
              </div>
            </div>
            <div className="meta-item">
              <div className="meta-label">Uploaded</div>
              <div className="meta-value">{formatDateTime(doc?.createdAt)}</div>
            </div>
            <div className="meta-item">
              <div className="meta-label">Last Modified</div>
              <div className="meta-value">{formatDateTime(doc?.updatedAt || doc?.createdAt)}</div>
            </div>
            <div className="meta-item">
              <div className="meta-label">Expiry Status</div>
              <div className="meta-value" style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                <span className={`badge badge-${validityTone}`}>
                  {formatValidityLabel(doc?.validityStatus)}
                </span>
                {doc?.expiryDate && (
                  <span className="doc-sub">
                    {formatDate(doc.expiryDate)} ({doc.expiryReminderDays ?? 30}d reminder)
                  </span>
                )}
              </div>
            </div>
            <div className="meta-item">
              <div className="meta-label">Access Protection</div>
              <div className="meta-value">
                {doc?.isPasswordProtected ? (
                  <span className="badge badge-success">
                    <LockIcon size={11} />
                    Password Protected
                  </span>
                ) : (
                  <span className="doc-sub">Standard account access</span>
                )}
              </div>
            </div>
            {effectivePermissions && (
              <div className="meta-item">
                <div className="meta-label">Shared Permission</div>
                <div className="meta-value">
                  <span className="badge badge-neutral">
                    {PERMISSION_LABELS[effectivePermissions] || effectivePermissions}
                  </span>
                </div>
              </div>
            )}
          </div>

          {!effectivePermissions && (
            <div>
              <div className="meta-label" style={{ marginBottom: '0.45rem' }}>
                Recent Activity
              </div>
              {loadingMeta && activities.length === 0 ? (
                <div className="doc-sub">Loading activity...</div>
              ) : activities.length === 0 ? (
                <div className="doc-sub">No activity recorded yet.</div>
              ) : (
                <ul className="activity-list">
                  {activities.map((item) => (
                    <li key={item.id} className="activity-row" style={{ padding: '0.55rem 0.7rem' }}>
                      <span className="activity-icon-wrap" style={{ width: '24px', height: '24px' }}>
                        <ActivityEventIcon action={item.action} size={12} />
                      </span>
                      <div className="activity-content">
                        <div className="activity-title" style={{ fontSize: '12.5px' }}>
                          {formatActionLabel(item.action)}
                        </div>
                        <div className="activity-time" style={{ fontSize: '11.5px' }}>
                          {formatDateTime(item.createdAt)}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

export default DocumentDetailModal;
