import { useCallback, useEffect, useState } from 'react';
import { API_BASE_URL } from '../api.js';
import Modal from './Modal.jsx';
import DocumentDetailModal from './DocumentDetailModal.jsx';
import { ActivityModal } from './ActivityPage.jsx';
import {
  AlertIcon,
  CalendarIcon,
  CheckIcon,
  ClockIcon,
  DocumentIllustration,
  DownloadIcon,
  EditIcon,
  EyeIcon,
  EyeOffIcon,
  FileTypeIcon,
  LockIcon,
  MoreVerticalIcon,
  SearchIcon,
  ShareIcon,
  SlidersIcon,
  StarIcon,
  TrashIcon,
} from './Icons.jsx';
import {
  PERMISSION_LABELS,
  formatDate,
  formatValidityLabel,
  getAuthErrorMessage,
  getDateInputValue,
  getFilenameFromHeader,
  getMimeShortLabel,
  getTodayDateString,
  getValidityTone,
} from '../utils/format.js';

function DocumentsPage({
  token,
  user,
  adminMode = false,
  docsRefreshKey = 0,
  accessTokens,
  onSetAccessToken,
  onClearAccessToken,
  onOpenUpload,
}) {
  const [documents, setDocuments] = useState([]);
  const [pagination, setPagination] = useState({
    currentPage: 1,
    totalPages: 1,
    totalDocuments: 0,
    limit: 10,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  // Search and unobtrusive collapsible filters
  const [search, setSearch] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [mimeType, setMimeType] = useState('');
  const [validityStatus, setValidityStatus] = useState('');
  const [favouriteOnly, setFavouriteOnly] = useState(false);
  const [sortBy, setSortBy] = useState('createdAt');
  const [order, setOrder] = useState('desc');
  const [limit, setLimit] = useState(10);
  const [page, setPage] = useState(1);
  const [togglingFavId, setTogglingFavId] = useState('');

  // Fixed-position three-dot action menu
  const [menuState, setMenuState] = useState(null); // { doc, top, left }

  // Active modals
  const [detailDoc, setDetailDoc] = useState(null);
  const [activityDoc, setActivityDoc] = useState(null);
  const [renameDoc, setRenameDoc] = useState(null);
  const [renameValue, setRenameValue] = useState('');
  const [expiryDoc, setExpiryDoc] = useState(null);
  const [expiryDateInput, setExpiryDateInput] = useState('');
  const [expiryReminderInput, setExpiryReminderInput] = useState('30');
  const [passwordDoc, setPasswordDoc] = useState(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [shareDoc, setShareDoc] = useState(null);
  const [shareEmail, setShareEmail] = useState('');
  const [shareExpiry, setShareExpiry] = useState('');
  const [deleteDoc, setDeleteDoc] = useState(null);

  // Unlock modal for password-protected downloads
  const [unlockState, setUnlockState] = useState(null);
  const [unlockInput, setUnlockInput] = useState('');
  const [showUnlockPassword, setShowUnlockPassword] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [modalError, setModalError] = useState('');

  useEffect(() => {
    if (!menuState) return;
    const close = () => setMenuState(null);
    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuState]);

  const fetchDocuments = useCallback(async () => {
    setLoading(true);
    setError('');

    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (mimeType) params.set('mimeType', mimeType);
      if (validityStatus) params.set('validityStatus', validityStatus);
      if (favouriteOnly && !adminMode) params.set('favourite', 'true');
      params.set('sortBy', sortBy);
      params.set('order', order);
      params.set('page', String(page));
      params.set('limit', String(limit));

      const endpoint = adminMode ? `${API_BASE_URL}/admin/documents` : `${API_BASE_URL}/documents`;
      const res = await fetch(`${endpoint}?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();

      if (!res.ok || !json.success) {
        setError(getAuthErrorMessage(res.status, json.message || 'Could not load documents.'));
        return;
      }

      setDocuments(json.data?.documents || []);
      setPagination(
        json.data?.pagination || { currentPage: 1, totalPages: 1, totalDocuments: 0, limit }
      );
    } catch {
      setError('Could not connect to the server. Make sure the backend is running.');
    } finally {
      setLoading(false);
    }
  }, [token, adminMode, search, mimeType, validityStatus, favouriteOnly, sortBy, order, page, limit]);

  useEffect(() => {
    fetchDocuments();
  }, [fetchDocuments, docsRefreshKey]);

  const openActionMenu = (e, doc) => {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const menuWidth = 196;
    const estimatedHeight = 300;
    const left = Math.max(8, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8));
    const openUp = window.innerHeight - rect.bottom < estimatedHeight && rect.top > estimatedHeight;
    const top = openUp ? Math.max(8, rect.top - estimatedHeight - 4) : rect.bottom + 4;
    setMenuState((prev) => (prev?.doc?._id === doc._id ? null : { doc, top, left }));
  };

  const isDocOwner = (doc) => {
    const ownerId = typeof doc.owner === 'object' ? doc.owner?._id || doc.owner?.id : doc.owner;
    return String(ownerId) === String(user?.id);
  };

  const performDownload = async (doc, docAccessToken) => {
    setError('');
    setFeedback('');

    try {
      const headers = { Authorization: `Bearer ${token}` };
      if (docAccessToken) headers['X-Document-Access-Token'] = docAccessToken;

      const res = await fetch(`${API_BASE_URL}/documents/${doc._id}/download`, { headers });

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
          onClearAccessToken(doc._id);
          setUnlockState({ doc });
          setUnlockInput('');
          setModalError('');
          return;
        }
        setError(getAuthErrorMessage(res.status, errJson?.message || 'Download failed.'));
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
      setFeedback(`Downloaded "${filename}".`);
    } catch {
      setError('Could not download the file.');
    }
  };

  const handleDownloadClick = (doc) => {
    const cached = accessTokens[doc._id] || '';
    if (doc.isPasswordProtected && !cached) {
      setUnlockState({ doc });
      setUnlockInput('');
      setShowUnlockPassword(false);
      setModalError('');
      return;
    }
    performDownload(doc, cached);
  };

  const handleUnlockSubmit = async (e) => {
    e.preventDefault();
    if (!unlockInput) {
      setModalError('Please enter the document access password.');
      return;
    }

    setSubmitting(true);
    setModalError('');

    try {
      const targetDoc = unlockState.doc;
      const res = await fetch(`${API_BASE_URL}/documents/${targetDoc._id}/verify-password`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ password: unlockInput }),
      });
      const json = await res.json();

      if (!res.ok || !json.success || !json.data?.accessToken) {
        setModalError(json.message || 'incorrect password try again');
        return;
      }

      const newToken = json.data.accessToken;
      onSetAccessToken(targetDoc._id, newToken);
      setUnlockState(null);
      setUnlockInput('');
      await performDownload(targetDoc, newToken);
    } catch {
      setModalError('Could not connect to the server.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRenameSubmit = async (e) => {
    e.preventDefault();
    const trimmed = renameValue.trim();
    if (!trimmed) {
      setModalError('Document name cannot be empty.');
      return;
    }

    setSubmitting(true);
    setModalError('');
    try {
      const res = await fetch(`${API_BASE_URL}/documents/${renameDoc._id}`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ originalName: trimmed }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setModalError(getAuthErrorMessage(res.status, json.message || 'Could not rename document.'));
        return;
      }
      setFeedback(`Renamed to "${trimmed}".`);
      setRenameDoc(null);
      fetchDocuments();
    } catch {
      setModalError('Could not connect to the server.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleExpirySubmit = async (e) => {
    e.preventDefault();
    if (expiryDateInput && expiryDateInput < getTodayDateString()) {
      setModalError('Expiry date cannot be in the past');
      return;
    }
    const parsedDays = expiryReminderInput === '' ? 30 : Number(expiryReminderInput);
    if (!Number.isInteger(parsedDays) || parsedDays < 0 || parsedDays > 3650) {
      setModalError('Reminder days must be a whole number between 0 and 3650.');
      return;
    }

    setSubmitting(true);
    setModalError('');
    try {
      const res = await fetch(`${API_BASE_URL}/documents/${expiryDoc._id}/expiry`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          expiryDate: expiryDateInput || null,
          expiryReminderDays: parsedDays,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setModalError(getAuthErrorMessage(res.status, json.message || 'Could not update expiry.'));
        return;
      }
      setFeedback(expiryDateInput ? 'Expiry updated.' : 'Expiry removed.');
      setExpiryDoc(null);
      fetchDocuments();
    } catch {
      setModalError('Could not connect to the server.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemoveExpiry = async () => {
    setSubmitting(true);
    setModalError('');
    try {
      const res = await fetch(`${API_BASE_URL}/documents/${expiryDoc._id}/expiry`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          expiryDate: null,
          expiryReminderDays: expiryDoc.expiryReminderDays ?? 30,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setModalError(getAuthErrorMessage(res.status, json.message || 'Could not remove expiry.'));
        return;
      }
      setFeedback('Expiry removed.');
      setExpiryDoc(null);
      fetchDocuments();
    } catch {
      setModalError('Could not connect to the server.');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePasswordSubmit = async (e) => {
    e.preventDefault();
    if (!newPassword || newPassword.length < 6) {
      setModalError('Password must be at least 6 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setModalError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    setModalError('');
    try {
      const method = passwordDoc.isPasswordProtected ? 'PUT' : 'POST';
      const res = await fetch(`${API_BASE_URL}/documents/${passwordDoc._id}/password`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ password: newPassword }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setModalError(getAuthErrorMessage(res.status, json.message || 'Could not save document password.'));
        return;
      }
      onClearAccessToken(passwordDoc._id);
      setFeedback(
        passwordDoc.isPasswordProtected
          ? `Password updated for "${passwordDoc.originalName}".`
          : `Password protection enabled for "${passwordDoc.originalName}".`
      );
      setPasswordDoc(null);
      setNewPassword('');
      setConfirmPassword('');
      fetchDocuments();
    } catch {
      setModalError('Could not connect to the server.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemovePassword = async () => {
    setSubmitting(true);
    setModalError('');
    try {
      const res = await fetch(`${API_BASE_URL}/documents/${passwordDoc._id}/password`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setModalError(getAuthErrorMessage(res.status, json.message || 'Could not remove password protection.'));
        return;
      }
      onClearAccessToken(passwordDoc._id);
      setFeedback(`Password protection removed from "${passwordDoc.originalName}".`);
      setPasswordDoc(null);
      setNewPassword('');
      setConfirmPassword('');
      fetchDocuments();
    } catch {
      setModalError('Could not connect to the server.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleShareSubmit = async (e) => {
    e.preventDefault();
    const email = shareEmail.trim();
    if (!email) {
      setModalError('Please enter the recipient email address.');
      return;
    }

    setSubmitting(true);
    setModalError('');
    try {
      const payload = {
        documentId: shareDoc._id,
        recipientEmail: email,
        permissions: 'view',
      };
      if (shareExpiry) payload.expiresAt = shareExpiry;

      const res = await fetch(`${API_BASE_URL}/shares`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setModalError(getAuthErrorMessage(res.status, json.message || 'Could not send sharing request.'));
        return;
      }
      setFeedback(`Share request sent to ${email}.`);
      setShareDoc(null);
      setShareEmail('');
      setShareExpiry('');
    } catch {
      setModalError('Could not connect to the server.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleMoveToTrash = async () => {
    setSubmitting(true);
    setModalError('');
    try {
      const res = await fetch(`${API_BASE_URL}/documents/${deleteDoc._id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setModalError(getAuthErrorMessage(res.status, json.message || 'Could not delete document.'));
        return;
      }
      onClearAccessToken(deleteDoc._id);
      setFeedback(`Moved "${deleteDoc.originalName}" to Recycle Bin.`);
      setDeleteDoc(null);
      fetchDocuments();
    } catch {
      setModalError('Could not connect to the server.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleFavourite = async (doc) => {
    if (togglingFavId === doc._id) return;
    const nextValue = !doc.isFavourite;
    setTogglingFavId(doc._id);
    setError('');
    setFeedback('');
    try {
      const res = await fetch(`${API_BASE_URL}/documents/${doc._id}/favourite`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ isFavourite: nextValue }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(getAuthErrorMessage(res.status, json.message || 'Could not update favourite.'));
        return;
      }
      setFeedback(nextValue ? `Added "${doc.originalName}" to favourites.` : `Removed "${doc.originalName}" from favourites.`);
      if (favouriteOnly && !nextValue) {
        fetchDocuments();
      } else {
        setDocuments((prev) =>
          prev.map((item) => (item._id === doc._id ? { ...item, isFavourite: nextValue } : item))
        );
      }
    } catch {
      setError('Could not connect to the server.');
    } finally {
      setTogglingFavId('');
    }
  };

  const hasFilters = Boolean(
    mimeType || validityStatus || favouriteOnly || sortBy !== 'createdAt' || order !== 'desc'
  );
  const hasSearchOrFilters = Boolean(search.trim() || hasFilters);

  const clearFilters = () => {
    setSearch('');
    setMimeType('');
    setValidityStatus('');
    setFavouriteOnly(false);
    setSortBy('createdAt');
    setOrder('desc');
    setPage(1);
  };

  return (
    <div className="page-enter">
      <div className="page-header">
        <div>
          <h1>{adminMode ? 'All Documents' : 'My Documents'}</h1>
          <p className="page-desc">
            {adminMode
              ? 'Active documents stored across all accounts.'
              : 'Manage your uploaded documents.'}
          </p>
        </div>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          <AlertIcon size={15} />
          <span>{error}</span>
        </div>
      )}

      {feedback && (
        <div className="alert alert-success" role="status">
          <CheckIcon size={15} />
          <span>{feedback}</span>
        </div>
      )}

      <div className="toolbar">
        <div className="search-wrap">
          <SearchIcon size={15} className="search-icon" />
          <input
            type="search"
            className="input input-search"
            placeholder="Search documents..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
        </div>

        <button
          type="button"
          className="btn btn-secondary"
          aria-expanded={showFilters}
          onClick={() => setShowFilters((prev) => !prev)}
        >
          <SlidersIcon size={15} />
          Filters
        </button>

        {!adminMode && (
          <button type="button" className="btn btn-primary" onClick={() => onOpenUpload('single')}>
            Upload Document
          </button>
        )}
      </div>

      {showFilters && (
        <div className="filter-panel">
          {!adminMode && (
            <select
              className="select"
              aria-label="Filter by favourites"
              value={favouriteOnly ? 'favourites' : 'all'}
              onChange={(e) => {
                setFavouriteOnly(e.target.value === 'favourites');
                setPage(1);
              }}
            >
              <option value="all">All documents</option>
              <option value="favourites">Favourites only</option>
            </select>
          )}

          <select
            className="select"
            aria-label="Filter by file type"
            value={mimeType}
            onChange={(e) => {
              setMimeType(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All types</option>
            <option value="application/pdf">PDF</option>
            <option value="text/plain">TXT</option>
            <option value="text/csv">CSV</option>
            <option value="application/json">JSON</option>
            <option value="image/png">PNG</option>
            <option value="image/jpeg">JPG</option>
            <option value="image/webp">WEBP</option>
            <option value="application/msword">DOC</option>
            <option value="application/vnd.openxmlformats-officedocument.wordprocessingml.document">DOCX</option>
          </select>

          <select
            className="select"
            aria-label="Filter by expiry status"
            value={validityStatus}
            onChange={(e) => {
              setValidityStatus(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All expiry statuses</option>
            <option value="valid">Active</option>
            <option value="expiringSoon">Expiring Soon</option>
            <option value="expired">Expired</option>
            <option value="noExpiryDate">No Expiry Date</option>
          </select>

          <select
            className="select"
            aria-label="Sort by"
            value={sortBy}
            onChange={(e) => {
              setSortBy(e.target.value);
              setPage(1);
            }}
          >
            <option value="createdAt">Sort: Date</option>
            <option value="originalName">Sort: Name</option>
            <option value="size">Sort: Size</option>
          </select>

          <select
            className="select"
            aria-label="Sort order"
            value={order}
            onChange={(e) => {
              setOrder(e.target.value);
              setPage(1);
            }}
          >
            <option value="desc">Newest first</option>
            <option value="asc">Oldest first</option>
          </select>

          <select
            className="select"
            aria-label="Items per page"
            value={limit}
            onChange={(e) => {
              setLimit(Number(e.target.value));
              setPage(1);
            }}
          >
            <option value={5}>5 / page</option>
            <option value={10}>10 / page</option>
            <option value={20}>20 / page</option>
            <option value={50}>50 / page</option>
          </select>

          {hasFilters && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={clearFilters}>
              Reset
            </button>
          )}
        </div>
      )}

      {loading ? (
        <div className="surface loading-state">Loading documents...</div>
      ) : documents.length === 0 ? (
        <div className="empty-state">
          <DocumentIllustration size="sm" />
          <h3>{hasSearchOrFilters ? 'No matching documents' : 'No documents yet'}</h3>
          <p>
            {hasSearchOrFilters
              ? 'Try changing your search or filters.'
              : adminMode
                ? 'Uploaded documents will appear here.'
                : 'Upload your first document to get started.'}
          </p>
          {hasSearchOrFilters ? (
            <button type="button" className="btn btn-secondary" onClick={clearFilters}>
              Clear filters
            </button>
          ) : (
            !adminMode && (
              <button type="button" className="btn btn-primary" onClick={() => onOpenUpload('single')}>
                Upload Document
              </button>
            )
          )}
        </div>
      ) : (
        <>
          <div className="table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Document</th>
                  {adminMode && <th>Owner</th>}
                  <th>Type</th>
                  <th>Uploaded</th>
                  <th>Expiry</th>
                  <th className="col-actions" aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {documents.map((doc) => {
                  const ownerLabel =
                    typeof doc.owner === 'object'
                      ? doc.owner?.name || doc.owner?.email || '—'
                      : String(doc.owner || '—').slice(0, 8);
                  const hasExpiry = Boolean(doc.expiryDate);
                  const isExpired = doc.validityStatus === 'Expired';

                  return (
                    <tr key={doc._id}>
                      <td>
                        <div className="doc-cell">
                          <FileTypeIcon mimeType={doc.mimeType} size={15} />
                          <div className="doc-cell-text">
                            <div className="doc-name-row">
                              {isExpired ? (
                                <span
                                  style={{ fontWeight: 500, fontSize: '13.5px', color: 'var(--text-muted)' }}
                                  title="This document has expired and can no longer be viewed"
                                >
                                  {doc.originalName}
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  className="doc-name-btn"
                                  onClick={() => setDetailDoc(doc)}
                                  title={doc.originalName}
                                >
                                  {doc.originalName}
                                </button>
                              )}
                              {isDocOwner(doc) && !isExpired && (
                                <button
                                  type="button"
                                  className="icon-btn"
                                  style={{ width: '24px', height: '24px' }}
                                  disabled={togglingFavId === doc._id}
                                  aria-label={
                                    doc.isFavourite
                                      ? `Remove ${doc.originalName} from favourites`
                                      : `Add ${doc.originalName} to favourites`
                                  }
                                  title={doc.isFavourite ? 'Remove from favourites' : 'Add to favourites'}
                                  onClick={() => handleToggleFavourite(doc)}
                                >
                                  <StarIcon size={13} filled={Boolean(doc.isFavourite)} />
                                </button>
                              )}
                              {doc.isPasswordProtected && (
                                <span
                                  className="inline-green-icon"
                                  title="Password protected"
                                  aria-label="Password protected"
                                >
                                  <LockIcon size={13} />
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>
                      {adminMode && <td className="muted-cell">{ownerLabel}</td>}
                      <td className="muted-cell">
                        {getMimeShortLabel(doc.mimeType, doc.originalName)}
                      </td>
                      <td className="muted-cell">{formatDate(doc.createdAt)}</td>
                      <td>
                        {hasExpiry ? (
                          <span
                            className={`badge badge-${getValidityTone(doc.validityStatus)}`}
                            title={`Expires ${formatDate(doc.expiryDate)}`}
                          >
                            {formatValidityLabel(doc.validityStatus)}
                          </span>
                        ) : (
                          <span className="muted-cell">—</span>
                        )}
                      </td>
                      <td className="col-actions">
                        {!isExpired && (
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label={`Actions for ${doc.originalName}`}
                            aria-haspopup="menu"
                            onClick={(e) => openActionMenu(e, doc)}
                          >
                            <MoreVerticalIcon size={16} />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {pagination.totalPages > 1 && (
            <div className="pagination">
              <span>
                Page {pagination.currentPage} of {pagination.totalPages}
              </span>
              <div className="pagination-btns">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => p - 1)}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={page >= pagination.totalPages}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* Three-dot contextual menu */}
      {menuState && (
        <div
          className="menu-dropdown"
          role="menu"
          style={{ top: menuState.top, left: menuState.left }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              const target = menuState.doc;
              setMenuState(null);
              setDetailDoc(target);
            }}
          >
            <EyeIcon size={15} />
            View
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              const target = menuState.doc;
              setMenuState(null);
              setModalError('');
              setRenameValue(target.originalName);
              setRenameDoc(target);
            }}
          >
            <EditIcon size={15} />
            Rename
          </button>
          {(!adminMode || isDocOwner(menuState.doc)) && (
            <button
              type="button"
              className="menu-item"
              role="menuitem"
              onClick={() => {
                const target = menuState.doc;
                setMenuState(null);
                setModalError('');
                setShareEmail('');
                setShareExpiry('');
                setShareDoc(target);
              }}
            >
              <ShareIcon size={15} />
              Share
            </button>
          )}
          {(!adminMode || isDocOwner(menuState.doc)) && (
            <button
              type="button"
              className="menu-item"
              role="menuitem"
              onClick={() => {
                const target = menuState.doc;
                setMenuState(null);
                setModalError('');
                setNewPassword('');
                setConfirmPassword('');
                setShowNewPassword(false);
                setPasswordDoc(target);
              }}
            >
              <LockIcon size={15} />
              Password protection
            </button>
          )}
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              const target = menuState.doc;
              setMenuState(null);
              setModalError('');
              setExpiryDateInput(getDateInputValue(target.expiryDate));
              setExpiryReminderInput(String(target.expiryReminderDays ?? 30));
              setExpiryDoc(target);
            }}
          >
            <CalendarIcon size={15} />
            Manage expiry
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              const target = menuState.doc;
              setMenuState(null);
              setActivityDoc(target);
            }}
          >
            <ClockIcon size={15} />
            Activity
          </button>
          {isDocOwner(menuState.doc) && (
            <button
              type="button"
              className="menu-item"
              role="menuitem"
              onClick={() => {
                const target = menuState.doc;
                setMenuState(null);
                handleDownloadClick(target);
              }}
            >
              <DownloadIcon size={15} />
              Download
            </button>
          )}
          <div className="menu-divider" />
          <button
            type="button"
            className="menu-item danger"
            role="menuitem"
            onClick={() => {
              const target = menuState.doc;
              setMenuState(null);
              setModalError('');
              setDeleteDoc(target);
            }}
          >
            <TrashIcon size={15} />
            Delete
          </button>
        </div>
      )}

      {detailDoc && (
        <DocumentDetailModal
          doc={detailDoc}
          token={token}
          canDownload={isDocOwner(detailDoc)}
          accessToken={accessTokens[detailDoc._id] || ''}
          onSetAccessToken={onSetAccessToken}
          onClearAccessToken={onClearAccessToken}
          onClose={() => setDetailDoc(null)}
        />
      )}

      {activityDoc && (
        <ActivityModal doc={activityDoc} token={token} onClose={() => setActivityDoc(null)} />
      )}

      {/* Rename dialog */}
      {renameDoc && (
        <Modal
          title="Rename document"
          subtitle={renameDoc.originalName}
          size="sm"
          onClose={() => !submitting && setRenameDoc(null)}
          footer={
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setRenameDoc(null)}
                disabled={submitting}
              >
                Cancel
              </button>
              <button type="submit" form="rename-form" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Saving...' : 'Save'}
              </button>
            </>
          }
        >
          {modalError && (
            <div className="alert alert-error">
              <AlertIcon size={15} />
              <span>{modalError}</span>
            </div>
          )}
          <form id="rename-form" onSubmit={handleRenameSubmit} className="form-stack">
            <div className="field">
              <label htmlFor="rename-input">Document name</label>
              <input
                id="rename-input"
                type="text"
                className="input input-full"
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                autoFocus
                required
              />
            </div>
          </form>
        </Modal>
      )}

      {/* Manage expiry dialog */}
      {expiryDoc && (
        <Modal
          title="Manage expiry"
          subtitle={expiryDoc.originalName}
          size="sm"
          onClose={() => !submitting && setExpiryDoc(null)}
          footer={
            <>
              {expiryDoc.expiryDate && (
                <button
                  type="button"
                  className="btn btn-danger-outline"
                  style={{ marginRight: 'auto' }}
                  onClick={handleRemoveExpiry}
                  disabled={submitting}
                >
                  Remove expiry
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setExpiryDoc(null)}
                disabled={submitting}
              >
                Cancel
              </button>
              <button type="submit" form="expiry-form" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Saving...' : 'Save'}
              </button>
            </>
          }
        >
          {modalError && (
            <div className="alert alert-error">
              <AlertIcon size={15} />
              <span>{modalError}</span>
            </div>
          )}
          <form id="expiry-form" onSubmit={handleExpirySubmit} className="form-stack">
            <div className="field">
              <label htmlFor="expiry-date-input">Expiry date</label>
              <input
                id="expiry-date-input"
                type="date"
                min={getTodayDateString()}
                className="input input-full"
                value={expiryDateInput}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  setExpiryDateInput(nextVal);
                  if (nextVal && nextVal < getTodayDateString()) {
                    setModalError('Expiry date cannot be in the past');
                  } else if (modalError === 'Expiry date cannot be in the past') {
                    setModalError('');
                  }
                }}
              />
            </div>
            <div className="field">
              <label htmlFor="expiry-reminder-input">Reminder days</label>
              <input
                id="expiry-reminder-input"
                type="number"
                min="0"
                max="3650"
                className="input input-full"
                value={expiryReminderInput}
                onChange={(e) => setExpiryReminderInput(e.target.value)}
              />
              <p className="field-hint">
                Status becomes Expiring Soon within this many days before expiry.
              </p>
            </div>
          </form>
        </Modal>
      )}

      {/* Password protection dialog */}
      {passwordDoc && (
        <Modal
          title="Password protection"
          subtitle={passwordDoc.originalName}
          size="sm"
          onClose={() => !submitting && setPasswordDoc(null)}
          footer={
            <>
              {passwordDoc.isPasswordProtected && (
                <button
                  type="button"
                  className="btn btn-danger-outline"
                  style={{ marginRight: 'auto' }}
                  onClick={handleRemovePassword}
                  disabled={submitting}
                >
                  Remove protection
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setPasswordDoc(null)}
                disabled={submitting}
              >
                Cancel
              </button>
              <button type="submit" form="doc-password-form" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Saving...' : passwordDoc.isPasswordProtected ? 'Change password' : 'Enable'}
              </button>
            </>
          }
        >
          {modalError && (
            <div className="alert alert-error">
              <AlertIcon size={15} />
              <span>{modalError}</span>
            </div>
          )}
          <form id="doc-password-form" onSubmit={handlePasswordSubmit} className="form-stack">
            <div className="field">
              <label htmlFor="doc-new-pw">
                {passwordDoc.isPasswordProtected ? 'New password' : 'Set password'}
              </label>
              <div className="password-wrap">
                <input
                  id="doc-new-pw"
                  type={showNewPassword ? 'text' : 'password'}
                  className="input"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Minimum 6 characters"
                  autoComplete="new-password"
                  autoFocus
                />
                <button
                  type="button"
                  className="password-toggle"
                  aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowNewPassword((p) => !p)}
                >
                  {showNewPassword ? <EyeOffIcon size={15} /> : <EyeIcon size={15} />}
                </button>
              </div>
            </div>

            <div className="field">
              <label htmlFor="doc-confirm-pw">Confirm password</label>
              <input
                id="doc-confirm-pw"
                type={showNewPassword ? 'text' : 'password'}
                className="input input-full"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter password"
                autoComplete="new-password"
              />
            </div>

            <p className="field-hint">
              Stored as a bcrypt hash and separate from your account password.
            </p>
          </form>
        </Modal>
      )}

      {/* Share dialog (View-only enforced by backend) */}
      {shareDoc && (
        <Modal
          title="Share document"
          subtitle={shareDoc.originalName}
          size="sm"
          onClose={() => !submitting && setShareDoc(null)}
          footer={
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setShareDoc(null)}
                disabled={submitting}
              >
                Cancel
              </button>
              <button type="submit" form="share-form" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Sending...' : 'Send request'}
              </button>
            </>
          }
        >
          {modalError && (
            <div className="alert alert-error">
              <AlertIcon size={15} />
              <span>{modalError}</span>
            </div>
          )}
          <form id="share-form" onSubmit={handleShareSubmit} className="form-stack">
            <div className="field">
              <label htmlFor="share-email">Recipient email</label>
              <input
                id="share-email"
                type="email"
                className="input input-full"
                placeholder="user@example.com"
                value={shareEmail}
                onChange={(e) => setShareEmail(e.target.value)}
                autoFocus
                required
              />
            </div>

            <div className="field">
              <label>Permission</label>
              <div className="badge badge-neutral" style={{ padding: '0.38rem 0.65rem' }}>
                {PERMISSION_LABELS.view}
              </div>
              <p className="field-hint">
                Recipients can only view this document after accepting. Only you can download it.
              </p>
            </div>

            <div className="field">
              <label htmlFor="share-expiry">Expiration date (optional)</label>
              <input
                id="share-expiry"
                type="date"
                min={getTodayDateString()}
                className="input input-full"
                value={shareExpiry}
                onChange={(e) => setShareExpiry(e.target.value)}
              />
            </div>

            {shareDoc.isPasswordProtected && (
              <div className="alert alert-warning" style={{ marginBottom: 0 }}>
                <LockIcon size={15} />
                <span>The recipient will also need the document password to view it.</span>
              </div>
            )}
          </form>
        </Modal>
      )}

      {/* Unlock modal for downloading password-protected documents */}
      {unlockState && (
        <Modal
          title="Enter document password"
          subtitle={unlockState.doc.originalName}
          size="sm"
          onClose={() => !submitting && setUnlockState(null)}
          footer={
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setUnlockState(null)}
                disabled={submitting}
              >
                Cancel
              </button>
              <button type="submit" form="unlock-form" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Verifying...' : 'Unlock'}
              </button>
            </>
          }
        >
          {modalError && (
            <div className="alert alert-error">
              <AlertIcon size={15} />
              <span>{modalError}</span>
            </div>
          )}
          <form id="unlock-form" onSubmit={handleUnlockSubmit} className="form-stack">
            <div className="field">
              <label htmlFor="unlock-pw-input">Document password</label>
              <div className="password-wrap">
                <input
                  id="unlock-pw-input"
                  type={showUnlockPassword ? 'text' : 'password'}
                  className="input"
                  value={unlockInput}
                  onChange={(e) => setUnlockInput(e.target.value)}
                  placeholder="Enter password"
                  autoFocus
                />
                <button
                  type="button"
                  className="password-toggle"
                  aria-label={showUnlockPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowUnlockPassword((p) => !p)}
                >
                  {showUnlockPassword ? <EyeOffIcon size={15} /> : <EyeIcon size={15} />}
                </button>
              </div>
            </div>
          </form>
        </Modal>
      )}

      {/* Delete confirmation (soft delete to Recycle Bin) */}
      {deleteDoc && (
        <Modal
          title="Delete document"
          subtitle={deleteDoc.originalName}
          size="sm"
          onClose={() => !submitting && setDeleteDoc(null)}
          footer={
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setDeleteDoc(null)}
                disabled={submitting}
              >
                Cancel
              </button>
              <button type="button" className="btn btn-danger" onClick={handleMoveToTrash} disabled={submitting}>
                {submitting ? 'Deleting...' : 'Delete'}
              </button>
            </>
          }
        >
          {modalError && (
            <div className="alert alert-error">
              <AlertIcon size={15} />
              <span>{modalError}</span>
            </div>
          )}
          <p style={{ fontSize: '13.5px', color: 'var(--text)' }}>
            This document will be moved to the Recycle Bin. You can restore it later.
          </p>
        </Modal>
      )}
    </div>
  );
}

export default DocumentsPage;
