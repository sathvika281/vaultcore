import { useEffect, useState } from 'react';
import { API_BASE_URL } from '../api.js';
import { AlertIcon, LogOutIcon, ShieldIcon } from './Icons.jsx';
import { formatDateTime, getAuthErrorMessage, getInitials } from '../utils/format.js';

function AccountPage({ token, user, onLogout }) {
  const [profile, setProfile] = useState(user);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let ignore = false;

    const loadProfile = async () => {
      setLoading(true);
      setError('');
      try {
        const res = await fetch(`${API_BASE_URL}/users/me`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const json = await res.json();
        if (ignore) return;
        if (!res.ok || !json.success) {
          setError(getAuthErrorMessage(res.status, json.message || 'Could not load profile details.'));
          return;
        }
        setProfile(json.data);
      } catch {
        if (!ignore) setError('Could not connect to the server.');
      } finally {
        if (!ignore) setLoading(false);
      }
    };

    loadProfile();
    return () => {
      ignore = true;
    };
  }, [token]);

  const roleLabel = profile?.role === 'admin' ? 'Administrator' : 'Standard User';

  return (
    <div className="page-enter">
      <div className="page-header">
        <div>
          <h1>Account &amp; Security</h1>
          <p className="page-desc">Your profile details and security overview.</p>
        </div>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          <AlertIcon size={16} />
          <span>{error}</span>
        </div>
      )}

      <div className="account-grid">
        <div className="surface" style={{ padding: '1.35rem' }}>
          <div className="profile-header">
            <span className="avatar-circle lg">{getInitials(profile?.name)}</span>
            <div>
              <div style={{ fontSize: '15.5px', fontWeight: 600 }}>{profile?.name || '—'}</div>
              <div className="doc-sub">{profile?.email || '—'}</div>
            </div>
          </div>

          <div className="meta-list">
            <div className="meta-item">
              <div className="meta-label">Full Name</div>
              <div className="meta-value">{profile?.name || '—'}</div>
            </div>
            <div className="meta-item">
              <div className="meta-label">Email Address</div>
              <div className="meta-value">{profile?.email || '—'}</div>
            </div>
            <div className="meta-item">
              <div className="meta-label">Role</div>
              <div className="meta-value">
                <span className={`badge ${profile?.role === 'admin' ? 'badge-success' : 'badge-neutral'}`}>
                  {roleLabel}
                </span>
              </div>
            </div>
            <div className="meta-item">
              <div className="meta-label">Member Since</div>
              <div className="meta-value">
                {loading ? 'Loading...' : formatDateTime(profile?.createdAt)}
              </div>
            </div>
          </div>

          <div style={{ marginTop: '1.25rem' }}>
            <button type="button" className="btn btn-danger-outline" onClick={onLogout}>
              <LogOutIcon size={15} />
              Sign out
            </button>
          </div>
        </div>

        <div className="surface" style={{ padding: '1.35rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem' }}>
            <span className="inline-green-icon">
              <ShieldIcon size={16} />
            </span>
            <h2 style={{ fontSize: '14.5px', fontWeight: 600 }}>Security overview</h2>
          </div>

          <div>
            <div className="security-row">
              <div>
                <div style={{ fontWeight: 500 }}>Session authentication</div>
                <div className="doc-sub">Signed JWT bearer token</div>
              </div>
              <span className="badge badge-success">Active</span>
            </div>

            <div className="security-row">
              <div>
                <div style={{ fontWeight: 500 }}>Password storage</div>
                <div className="doc-sub">Hashed with bcrypt</div>
              </div>
              <span className="badge badge-neutral">Hashed</span>
            </div>

            <div className="security-row">
              <div>
                <div style={{ fontWeight: 500 }}>Document unlock tokens</div>
                <div className="doc-sub">In-memory only, 10 min expiry</div>
              </div>
              <span className="badge badge-neutral">Memory only</span>
            </div>

            <div className="security-row">
              <div>
                <div style={{ fontWeight: 500 }}>Shared access</div>
                <div className="doc-sub">Consent-based, view only</div>
              </div>
              <span className="badge badge-success">Enabled</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default AccountPage;
