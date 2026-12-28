import { useCallback, useEffect, useState } from 'react';
import { API_BASE_URL } from '../api.js';
import Modal from './Modal.jsx';
import DocumentDetailModal from './DocumentDetailModal.jsx';
import {
  AlertIcon,
  CheckIcon,
  DocumentIllustration,
  EyeIcon,
  FileTypeIcon,
  LockIcon,
  MoreVerticalIcon,
  TrashIcon,
} from './Icons.jsx';
import {
  PERMISSION_LABELS,
  formatDate,
  getAuthErrorMessage,
} from '../utils/format.js';

const TABS = [
  {
    id: 'shared-with-me',
    label: 'Shared With Me',
    endpoint: '/shares/shared-with-me',
    emptyTitle: 'No shared documents',
    emptyDesc: 'Documents you accept will appear here.',
  },
  {
    id: 'incoming',
    label: 'Requests',
    endpoint: '/shares/incoming',
    emptyTitle: 'No pending requests',
    emptyDesc: 'Incoming sharing requests waiting for your approval will appear here.',
  },
  {
    id: 'outgoing',
    label: 'Outgoing',
    endpoint: '/shares/outgoing',
    emptyTitle: 'No outgoing shares',
    emptyDesc: 'Documents you share from My Documents will appear here.',
  },
];

function SharingPage({ token, accessTokens, onSetAccessToken, onClearAccessToken }) {
  const [activeTab, setActiveTab] = useState('shared-with-me');
  const [shares, setShares] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [busyId, setBusyId] = useState('');

  const [detailTarget, setDetailTarget] = useState(null);
  const [revokeTarget, setRevokeTarget] = useState(null);
  const [menuState, setMenuState] = useState(null);

  const tab = TABS.find((t) => t.id === activeTab) || TABS[0];

  useEffect(() => {
    if (!menuState) return;
    const close = () => setMenuState(null);
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [menuState]);

  const loadShares = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`${API_BASE_URL}${tab.endpoint}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(getAuthErrorMessage(res.status, json.message || 'Could not load shared documents.'));
        return;
      }
      setShares(Array.isArray(json.data) ? json.data : []);
    } catch {
      setError('Could not connect to the server. Make sure the backend is running.');
    } finally {
      setLoading(false);
    }
  }, [tab.endpoint, token]);

  useEffect(() => {
    setFeedback('');
    setMenuState(null);
    loadShares();
  }, [loadShares]);

  const openMenu = (e, share) => {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const menuWidth = 176;
    const left = Math.max(8, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8));
    const top = rect.bottom + 4;
    setMenuState((prev) => (prev?.share?.id === share.id ? null : { share, top, left }));
  };

  const handleRespond = async (shareId, action) => {
    setBusyId(shareId);
    setError('');
    setFeedback('');
    try {
      const res = await fetch(`${API_BASE_URL}/shares/${shareId}/${action}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(getAuthErrorMessage(res.status, json.message || `Could not ${action} request.`));
        return;
      }
      setFeedback(
        action === 'accept'
          ? 'Request accepted. View it under Shared With Me.'
          : 'Request rejected.'
      );
      loadShares();
    } catch {
      setError('Could not connect to the server.');
    } finally {
      setBusyId('');
    }
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return;
    setBusyId(revokeTarget.id);
    setError('');
    setFeedback('');
    try {
      const res = await fetch(`${API_BASE_URL}/shares/${revokeTarget.id}/revoke`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(getAuthErrorMessage(res.status, json.message || 'Could not revoke access.'));
        return;
      }
      setFeedback('Access revoked.');
      setRevokeTarget(null);
      loadShares();
    } catch {
      setError('Could not connect to the server.');
    } finally {
      setBusyId('');
    }
  };

  return (
    <div className="page-enter">
      <div className="page-header">
        <div>
          <h1>Shared Documents</h1>
          <p className="page-desc">
            View documents shared with you and manage your outgoing requests.
          </p>
        </div>
      </div>

      <div className="tab-bar" role="tablist" aria-label="Shared document views">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={activeTab === item.id}
            className={`tab-btn ${activeTab === item.id ? 'active' : ''}`}
            onClick={() => setActiveTab(item.id)}
          >
            {item.label}
          </button>
        ))}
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

      {loading ? (
        <div className="surface loading-state">Loading...</div>
      ) : shares.length === 0 ? (
        <div className="empty-state">
          <DocumentIllustration size="sm" />
          <h3>{tab.emptyTitle}</h3>
          <p>{tab.emptyDesc}</p>
        </div>
      ) : (
        <div className="table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>Document</th>
                <th>{activeTab === 'outgoing' ? 'Recipient' : 'Owner'}</th>
                <th>Permission</th>
                <th>Status</th>
                <th>Expires</th>
                <th className="col-actions" aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {shares.map((share) => {
                const doc = share.document;
                const isDocExpired = doc?.validityStatus === 'Expired';
                const isRowExpired = isDocExpired || Boolean(share.isExpired);
                const person = activeTab === 'outgoing' ? share.recipient : share.owner;

                return (
                  <tr key={share.id}>
                    <td>
                      <div className="doc-cell">
                        <FileTypeIcon mimeType={doc?.mimeType} size={15} />
                        <div className="doc-cell-text">
                          <div className="doc-name-row">
                            {activeTab === 'shared-with-me' && doc && !isRowExpired ? (
                              <button
                                type="button"
                                className="doc-name-btn"
                                onClick={() => setDetailTarget({ doc: { ...doc, _id: doc.id } })}
                              >
                                {doc.originalName}
                              </button>
                            ) : (
                              <span
                                style={{
                                  fontWeight: 500,
                                  fontSize: '13.5px',
                                  color: isRowExpired ? 'var(--text-muted)' : 'var(--text)',
                                }}
                              >
                                {doc?.originalName || 'Deleted document'}
                              </span>
                            )}
                            {doc?.isPasswordProtected && (
                              <span className="inline-green-icon" title="Password protected">
                                <LockIcon size={13} />
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <div style={{ fontSize: '13.5px', fontWeight: 500 }}>{person?.name || '—'}</div>
                      <div className="doc-sub">{person?.email || ''}</div>
                    </td>
                    <td>
                      <span className="badge badge-neutral">{PERMISSION_LABELS.view}</span>
                    </td>
                    <td>
                      {isRowExpired ? (
                        <span className="badge badge-danger">Expired</span>
                      ) : share.status === 'accepted' ? (
                        <span className="badge badge-success">Accepted</span>
                      ) : (
                        <span className="badge badge-warning">Pending</span>
                      )}
                    </td>
                    <td className="muted-cell">
                      {share.expiresAt ? formatDate(share.expiresAt) : '—'}
                    </td>
                    <td className="col-actions" style={{ whiteSpace: 'nowrap' }}>
                      {isRowExpired ? null : activeTab === 'incoming' ? (
                        <div style={{ display: 'inline-flex', gap: '0.4rem' }}>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={busyId === share.id}
                            onClick={() => handleRespond(share.id, 'accept')}
                          >
                            Accept
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={busyId === share.id}
                            onClick={() => handleRespond(share.id, 'reject')}
                          >
                            Reject
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`Actions for ${doc?.originalName || 'share'}`}
                          aria-haspopup="menu"
                          onClick={(e) => openMenu(e, share)}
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
      )}

      {menuState && (
        <div
          className="menu-dropdown"
          role="menu"
          style={{ top: menuState.top, left: menuState.left }}
          onClick={(e) => e.stopPropagation()}
        >
          {activeTab === 'shared-with-me' && menuState.share.document && (
            <button
              type="button"
              className="menu-item"
              role="menuitem"
              onClick={() => {
                const doc = menuState.share.document;
                setMenuState(null);
                setDetailTarget({ doc: { ...doc, _id: doc.id } });
              }}
            >
              <EyeIcon size={15} />
              View
            </button>
          )}
          {activeTab === 'outgoing' && (
            <button
              type="button"
              className="menu-item danger"
              role="menuitem"
              onClick={() => {
                const target = menuState.share;
                setMenuState(null);
                setRevokeTarget(target);
              }}
            >
              <TrashIcon size={15} />
              Revoke access
            </button>
          )}
        </div>
      )}

      {detailTarget && (
        <DocumentDetailModal
          doc={detailTarget.doc}
          token={token}
          sharedPermissions="view"
          canDownload={false}
          accessToken={accessTokens[detailTarget.doc.id] || ''}
          onSetAccessToken={onSetAccessToken}
          onClearAccessToken={onClearAccessToken}
          onClose={() => setDetailTarget(null)}
        />
      )}

      {revokeTarget && (
        <Modal
          title="Revoke access"
          subtitle={revokeTarget.document?.originalName || 'Shared document'}
          size="sm"
          onClose={() => !busyId && setRevokeTarget(null)}
          footer={
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setRevokeTarget(null)}
                disabled={Boolean(busyId)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={handleConfirmRevoke}
                disabled={Boolean(busyId)}
              >
                {busyId ? 'Revoking...' : 'Revoke'}
              </button>
            </>
          }
        >
          <p style={{ fontSize: '13.5px', color: 'var(--text)' }}>
            Remove view access for{' '}
            <strong>{revokeTarget.recipient?.name || revokeTarget.recipient?.email}</strong>?
          </p>
        </Modal>
      )}
    </div>
  );
}

export default SharingPage;
