import { useCallback, useEffect, useState } from 'react';
import { API_BASE_URL } from '../api.js';
import { AlertIcon, CheckIcon, DocumentIllustration } from './Icons.jsx';
import { formatDate, getAuthErrorMessage } from '../utils/format.js';

function AdminUsersPage({ token, currentUserId }) {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [updatingId, setUpdatingId] = useState('');

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`${API_BASE_URL}/admin/users`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(getAuthErrorMessage(res.status, json.message || 'Could not load users.'));
        return;
      }
      setUsers(Array.isArray(json.data) ? json.data : []);
    } catch {
      setError('Could not connect to the server. Make sure the backend is running.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  const handleRoleChange = async (targetUser, nextRole) => {
    if (targetUser.role === nextRole) return;
    setUpdatingId(targetUser.id);
    setError('');
    setFeedback('');
    try {
      const res = await fetch(`${API_BASE_URL}/admin/users/${targetUser.id}/role`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ role: nextRole }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(getAuthErrorMessage(res.status, json.message || 'Could not update role.'));
        return;
      }
      setFeedback(`Updated ${targetUser.name}'s role to ${nextRole}.`);
      loadUsers();
    } catch {
      setError('Could not connect to the server.');
    } finally {
      setUpdatingId('');
    }
  };

  return (
    <div className="page-enter">
      <div className="page-header">
        <div>
          <h1>Manage Users</h1>
          <p className="page-desc">
            Review registered accounts and update roles.
          </p>
        </div>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          <AlertIcon size={16} />
          <span>{error}</span>
        </div>
      )}

      {feedback && (
        <div className="alert alert-success" role="status">
          <CheckIcon size={16} />
          <span>{feedback}</span>
        </div>
      )}

      {loading ? (
        <div className="surface loading-state">Loading users...</div>
      ) : users.length === 0 ? (
        <div className="empty-state">
          <DocumentIllustration size="sm" />
          <h3>No users found.</h3>
        </div>
      ) : (
        <div className="table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Role</th>
                <th>Joined</th>
                <th style={{ textAlign: 'right' }}>Update Role</th>
              </tr>
            </thead>
            <tbody>
              {users.map((entry) => {
                const isSelf = String(entry.id) === String(currentUserId);
                return (
                  <tr key={entry.id}>
                    <td style={{ fontWeight: 500 }}>
                      {entry.name} {isSelf && <span className="doc-sub">(You)</span>}
                    </td>
                    <td className="muted-cell">{entry.email}</td>
                    <td>
                      <span className={`badge ${entry.role === 'admin' ? 'badge-success' : 'badge-neutral'}`}>
                        {entry.role === 'admin' ? 'Admin' : 'User'}
                      </span>
                    </td>
                    <td className="muted-cell">{formatDate(entry.createdAt)}</td>
                    <td style={{ textAlign: 'right' }}>
                      <select
                        className="select"
                        style={{ height: '30px', fontSize: '12.5px' }}
                        value={entry.role}
                        disabled={updatingId === entry.id || isSelf}
                        title={isSelf ? 'Self-demotion is blocked to prevent locking yourself out.' : 'Change user role'}
                        onChange={(e) => handleRoleChange(entry, e.target.value)}
                      >
                        <option value="user">user</option>
                        <option value="admin">admin</option>
                      </select>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default AdminUsersPage;
