import { useCallback, useEffect, useState } from 'react';
import { API_BASE_URL } from '../api.js';
import Modal from './Modal.jsx';
import {
  AlertIcon,
  CheckIcon,
  DocumentIllustration,
  FileTypeIcon,
} from './Icons.jsx';
import { formatDateTime, getAuthErrorMessage } from '../utils/format.js';

function RecycleBinPage({ token, onClearAccessToken }) {
  const [documents, setDocuments] = useState([]);
  const [pagination, setPagination] = useState({ currentPage: 1, totalPages: 1, totalDocuments: 0 });
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [busyId, setBusyId] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(null);

  const loadTrash = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`${API_BASE_URL}/documents/trash?page=${page}&limit=10`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(getAuthErrorMessage(res.status, json.message || 'Could not load Recycle Bin.'));
        return;
      }
      setDocuments(json.data?.documents || []);
      setPagination(
        json.data?.pagination || { currentPage: 1, totalPages: 1, totalDocuments: 0 }
      );
    } catch {
      setError('Could not connect to the server. Make sure the backend is running.');
    } finally {
      setLoading(false);
    }
  }, [page, token]);

  useEffect(() => {
    loadTrash();
  }, [loadTrash]);

  const handleRestore = async (doc) => {
    setBusyId(doc._id);
    setError('');
    setFeedback('');
    try {
      const res = await fetch(`${API_BASE_URL}/documents/${doc._id}/restore`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(getAuthErrorMessage(res.status, json.message || 'Could not restore document.'));
        return;
      }
      setFeedback(`Restored "${doc.originalName}".`);
      loadTrash();
    } catch {
      setError('Could not connect to the server.');
    } finally {
      setBusyId('');
    }
  };

  const handlePermanentDelete = async () => {
    if (!confirmDelete) return;
    setBusyId(confirmDelete._id);
    setError('');
    setFeedback('');
    try {
      const res = await fetch(`${API_BASE_URL}/documents/${confirmDelete._id}/permanent`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(getAuthErrorMessage(res.status, json.message || 'Could not permanently delete document.'));
        return;
      }
      onClearAccessToken(confirmDelete._id);
      setFeedback(`Permanently deleted "${confirmDelete.originalName}".`);
      setConfirmDelete(null);
      loadTrash();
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
          <h1>Recycle Bin</h1>
          <p className="page-desc">
            Restore deleted documents or remove them permanently.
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

      {loading ? (
        <div className="surface loading-state">Loading...</div>
      ) : documents.length === 0 ? (
        <div className="empty-state">
          <DocumentIllustration size="sm" />
          <h3>No deleted documents.</h3>
        </div>
      ) : (
        <>
          <div className="table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Document</th>
                  <th>Deleted</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {documents.map((doc) => (
                  <tr key={doc._id}>
                    <td>
                      <div className="doc-cell">
                        <FileTypeIcon mimeType={doc.mimeType} size={15} />
                        <span style={{ fontWeight: 500, fontSize: '13.5px' }}>
                          {doc.originalName}
                        </span>
                      </div>
                    </td>
                    <td className="muted-cell">{formatDateTime(doc.deletedAt)}</td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <div style={{ display: 'inline-flex', gap: '0.45rem' }}>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={busyId === doc._id}
                          onClick={() => handleRestore(doc)}
                        >
                          Restore
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger-outline btn-sm"
                          disabled={busyId === doc._id}
                          onClick={() => setConfirmDelete(doc)}
                        >
                          Permanently Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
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

      {confirmDelete && (
        <Modal
          title="Permanently delete document"
          subtitle={confirmDelete.originalName}
          size="sm"
          onClose={() => !busyId && setConfirmDelete(null)}
          footer={
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setConfirmDelete(null)}
                disabled={Boolean(busyId)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={handlePermanentDelete}
                disabled={Boolean(busyId)}
              >
                {busyId ? 'Deleting...' : 'Delete permanently'}
              </button>
            </>
          }
        >
          <p style={{ fontSize: '13.5px', color: 'var(--text)' }}>
            This permanently deletes the file and its record. This action cannot be undone.
          </p>
        </Modal>
      )}
    </div>
  );
}

export default RecycleBinPage;
