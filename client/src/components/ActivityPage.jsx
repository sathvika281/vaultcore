import { useEffect, useState } from 'react';
import { API_BASE_URL } from '../api.js';
import Modal from './Modal.jsx';
import { ActivityEventIcon, AlertIcon, DocumentIllustration } from './Icons.jsx';
import { formatActionLabel, formatDateTime, getAuthErrorMessage } from '../utils/format.js';

function formatActivityDetails(item) {
  const parts = [];
  if (item.metadata?.previousName && item.metadata?.newName) {
    parts.push(`${item.metadata.previousName} → ${item.metadata.newName}`);
  } else if (item.details) {
    parts.push(item.details);
  }
  return parts.join(' · ');
}

export function ActivityModal({ doc, token, onClose }) {
  const docId = doc?._id || doc?.id;
  const [activities, setActivities] = useState([]);
  const [pagination, setPagination] = useState({ currentPage: 1, totalPages: 1, totalActivities: 0 });
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let ignore = false;

    const load = async () => {
      setLoading(true);
      setError('');
      try {
        const res = await fetch(`${API_BASE_URL}/documents/${docId}/activity?page=${page}&limit=8`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const json = await res.json();
        if (ignore) return;

        if (!res.ok || !json.success) {
          setError(getAuthErrorMessage(res.status, json.message || 'Could not load activity.'));
          return;
        }
        setActivities(json.data?.activities || []);
        setPagination(
          json.data?.pagination || { currentPage: 1, totalPages: 1, totalActivities: 0 }
        );
      } catch {
        if (!ignore) setError('Could not connect to the server.');
      } finally {
        if (!ignore) setLoading(false);
      }
    };

    if (docId) load();
    return () => {
      ignore = true;
    };
  }, [docId, page, token]);

  return (
    <Modal
      title="Activity"
      subtitle={doc?.originalName || 'Document history'}
      size="md"
      onClose={onClose}
      footer={
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Close
        </button>
      }
    >
      {error && (
        <div className="alert alert-error">
          <AlertIcon size={15} />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="loading-state">Loading activity...</div>
      ) : activities.length === 0 ? (
        <div className="loading-state">No activity recorded yet.</div>
      ) : (
        <ul className="activity-list">
          {activities.map((item) => {
            const detailText = formatActivityDetails(item);
            return (
              <li key={item.id} className="activity-row">
                <span className="activity-icon-wrap">
                  <ActivityEventIcon action={item.action} size={14} />
                </span>
                <div className="activity-content">
                  <div className="activity-top">
                    <span className="activity-title">{formatActionLabel(item.action)}</span>
                    <span className="activity-time">{formatDateTime(item.createdAt)}</span>
                  </div>
                  {detailText && <div className="activity-sub">{detailText}</div>}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {!loading && pagination.totalPages > 1 && (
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
    </Modal>
  );
}

function ActivityPage({ token, docsRefreshKey }) {
  const [activities, setActivities] = useState([]);
  const [pagination, setPagination] = useState({ currentPage: 1, totalPages: 1, totalActivities: 0 });
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let ignore = false;

    const load = async () => {
      setLoading(true);
      setError('');
      try {
        const res = await fetch(`${API_BASE_URL}/documents/activity/me?page=${page}&limit=12`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const json = await res.json();
        if (ignore) return;

        if (!res.ok || !json.success) {
          setError(getAuthErrorMessage(res.status, json.message || 'Could not load activity.'));
          return;
        }
        setActivities(json.data?.activities || []);
        setPagination(
          json.data?.pagination || { currentPage: 1, totalPages: 1, totalActivities: 0 }
        );
      } catch {
        if (!ignore) setError('Could not connect to the server. Make sure the backend is running.');
      } finally {
        if (!ignore) setLoading(false);
      }
    };

    load();
    return () => {
      ignore = true;
    };
  }, [page, token, docsRefreshKey]);

  return (
    <div className="page-enter">
      <div className="page-header">
        <div>
          <h1>Activity</h1>
          <p className="page-desc">
            Recent actions across your documents.
          </p>
        </div>
      </div>

      {error && (
        <div className="alert alert-error">
          <AlertIcon size={15} />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="surface loading-state">Loading activity...</div>
      ) : activities.length === 0 ? (
        <div className="empty-state">
          <DocumentIllustration size="sm" />
          <h3>No activity yet.</h3>
        </div>
      ) : (
        <>
          <ul className="activity-list">
            {activities.map((item) => (
              <li key={item.id} className="activity-row">
                <span className="activity-icon-wrap">
                  <ActivityEventIcon action={item.action} size={15} />
                </span>
                <div className="activity-content">
                  <div className="activity-top">
                    <span className="activity-title">
                      {formatActionLabel(item.action)}
                      {item.documentName && (
                        <span className="activity-doc"> · {item.documentName}</span>
                      )}
                    </span>
                    <span className="activity-time">{formatDateTime(item.createdAt)}</span>
                  </div>
                  {(item.performedBy?.name || item.details) && (
                    <div className="activity-sub">
                      {item.performedBy?.name ? `By ${item.performedBy.name}` : ''}
                      {item.performedBy?.name && item.details ? ' · ' : ''}
                      {item.details || ''}
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>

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
    </div>
  );
}

export default ActivityPage;
