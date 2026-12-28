import { useCallback, useEffect, useState } from 'react';
import { API_BASE_URL } from './api.js';
import OverviewPage from './components/OverviewPage.jsx';
import DocumentsPage from './components/DocumentsPage.jsx';
import SharingPage from './components/SharingPage.jsx';
import ActivityPage from './components/ActivityPage.jsx';
import RecycleBinPage from './components/RecycleBinPage.jsx';
import AccountPage from './components/AccountPage.jsx';
import AdminUsersPage from './components/AdminUsersPage.jsx';
import UploadDialog from './components/UploadDialog.jsx';
import {
  AlertIcon,
  CheckIcon,
  ClockIcon,
  EyeIcon,
  EyeOffIcon,
  FolderIcon,
  HomeIcon,
  LogOutIcon,
  MenuIcon,
  ShieldIcon,
  TrashIcon,
  UsersIcon,
  VaultLogoIcon,
} from './components/Icons.jsx';
import { getInitials, getPasswordStrength, validateEmailAddress } from './utils/format.js';

const TOKEN_KEY = 'vaultcore_token';
const USER_KEY = 'vaultcore_user';

const VALID_PAGES = [
  'home',
  'documents',
  'shared',
  'recycle-bin',
  'activity',
  'account',
  'admin-documents',
  'admin-users',
];

const PAGE_TITLES = {
  home: 'Home',
  documents: 'My Documents',
  shared: 'Shared Documents',
  'recycle-bin': 'Recycle Bin',
  activity: 'Activity',
  account: 'Account & Security',
  'admin-documents': 'All Documents',
  'admin-users': 'Manage Users',
};

function getHashRoute() {
  const hash = window.location.hash.replace('#', '').trim();
  if (hash === 'login' || hash === 'register') return hash;
  if (hash === 'overview' || hash === 'dashboard') return 'home';
  if (
    hash === 'shared-with-me' ||
    hash === 'sharing-requests' ||
    hash === 'outgoing-shares'
  ) {
    return 'shared';
  }
  if (VALID_PAGES.includes(hash)) return hash;
  return 'login';
}

function readStoredAuth() {
  try {
    const token = localStorage.getItem(TOKEN_KEY);
    const rawUser = localStorage.getItem(USER_KEY);
    const user = rawUser ? JSON.parse(rawUser) : null;
    if (!token || !user) return { token: null, user: null };
    return { token, user };
  } catch {
    return { token: null, user: null };
  }
}

function AuthView({ mode, onSwitch, onSuccess, bannerMessage, onClearBanner }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [errorList, setErrorList] = useState([]);

  useEffect(() => {
    setError('');
    setErrorList([]);
    setPassword('');
    setConfirmPassword('');
    setShowPassword(false);
    setShowConfirmPassword(false);
  }, [mode]);

  const strength = getPasswordStrength(password);
  const passwordsMismatch =
    mode === 'register' && confirmPassword.length > 0 && password !== confirmPassword;
  const registrationPasswordValid =
    mode !== 'register' || (password.length > 0 && strength.level === 3);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setErrorList([]);
    if (onClearBanner) onClearBanner();

    const trimmedName = name.trim();
    const normalizedEmail = email.trim().toLowerCase();

    if (mode === 'register') {
      const clientErrors = [];
      if (!trimmedName) clientErrors.push('Name is required');
      if (!normalizedEmail) {
        clientErrors.push('Email is required');
      } else if (!validateEmailAddress(normalizedEmail)) {
        clientErrors.push('Please enter a valid email address');
      }

      if (!password || password.trim() === '') {
        clientErrors.push('Password is required');
      } else if (password.length > 128) {
        clientErrors.push('Password must be no more than 128 characters');
      } else {
        const missing = strength.checks.filter((c) => !c.met).map((c) => c.label.toLowerCase());
        if (missing.length > 0) {
          clientErrors.push(`Password must contain ${missing.join(', ')}`);
        }
      }

      if (!confirmPassword) {
        clientErrors.push('Please confirm your password');
      } else if (password !== confirmPassword) {
        clientErrors.push('Passwords do not match');
      }

      if (clientErrors.length > 0) {
        setError(clientErrors.length === 1 ? clientErrors[0] : 'Please fix the following:');
        setErrorList(clientErrors.length > 1 ? clientErrors : []);
        return;
      }
    } else {
      if (!normalizedEmail) {
        setError('Email is required');
        return;
      }
      if (!validateEmailAddress(normalizedEmail)) {
        setError('Please enter a valid email address');
        return;
      }
      if (!password) {
        setError('Password is required');
        return;
      }
    }

    setLoading(true);
    try {
      const endpoint = mode === 'register' ? '/auth/register' : '/auth/login';
      // Never send confirmPassword to the backend
      const body =
        mode === 'register'
          ? { name: trimmedName, email: normalizedEmail, password }
          : { email: normalizedEmail, password };

      const res = await fetch(`${API_BASE_URL}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();

      if (!res.ok || !json.success) {
        setError(json.message || 'Authentication failed. Please check your details.');
        setErrorList(Array.isArray(json.errors) && json.errors.length > 1 ? json.errors : []);
        return;
      }

      if (mode === 'register') {
        setName('');
        setPassword('');
        setConfirmPassword('');
        onSuccess('registered', null, 'Account created. Please sign in.');
      } else {
        onSuccess('login', json.data);
      }
    } catch {
      setError('Could not connect to the server. Make sure the backend is running.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-shell">
      <div className="auth-brand">
        <span className="brand-mark">
          <VaultLogoIcon size={17} />
        </span>
        <span>SecureDocs</span>
      </div>

      <main className="auth-card">
        <h1>{mode === 'register' ? 'Create account' : 'Sign in'}</h1>
        <p className="auth-card-sub">
          {mode === 'register'
            ? 'Start managing your documents securely.'
            : 'Enter your email and password to continue.'}
        </p>

        {bannerMessage && (
          <div className="alert alert-success" role="status">
            <CheckIcon size={15} />
            <span>{bannerMessage}</span>
          </div>
        )}

        {error && (
          <div className="alert alert-error" role="alert">
            <AlertIcon size={15} />
            <div>
              <span>{error}</span>
              {errorList.length > 0 && (
                <ul className="alert-list">
                  {errorList.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="form-stack" noValidate>
          {mode === 'register' && (
            <div className="field">
              <label htmlFor="auth-name">Full Name</label>
              <input
                id="auth-name"
                type="text"
                className="input input-full"
                placeholder="Your name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="name"
                maxLength={100}
              />
            </div>
          )}

          <div className="field">
            <label htmlFor="auth-email">Email</label>
            <input
              id="auth-email"
              type="email"
              className="input input-full"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              maxLength={254}
            />
          </div>

          <div className="field">
            <label htmlFor="auth-password">Password</label>
            <div className="password-wrap">
              <input
                id="auth-password"
                type={showPassword ? 'text' : 'password'}
                className="input"
                placeholder={mode === 'register' ? 'Create a strong password' : 'Enter your password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                maxLength={128}
              />
              <button
                type="button"
                className="password-toggle"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((prev) => !prev)}
              >
                {showPassword ? <EyeOffIcon size={15} /> : <EyeIcon size={15} />}
              </button>
            </div>

            {mode === 'register' && (
              <div className="pw-strength" aria-live="polite">
                {password.length > 0 && (
                  <>
                    <div className="pw-strength-head">
                      <span>Password strength</span>
                      <span className={`pw-strength-label ${strength.tone}`}>
                        {strength.label}
                      </span>
                    </div>
                    <div className="pw-strength-track">
                      <div
                        className={`pw-strength-fill ${strength.tone}`}
                        style={{ width: `${strength.percent}%` }}
                      />
                    </div>
                  </>
                )}
                <ul className="pw-rules">
                  {strength.checks.map((rule) => (
                    <li key={rule.key} className={`pw-rule ${rule.met ? 'met' : ''}`}>
                      <span className="pw-rule-dot" aria-hidden="true" />
                      <span>{rule.label}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {mode === 'register' && (
            <div className="field">
              <label htmlFor="auth-confirm-password">Confirm Password</label>
              <div className="password-wrap">
                <input
                  id="auth-confirm-password"
                  type={showConfirmPassword ? 'text' : 'password'}
                  className="input"
                  placeholder="Re-enter your password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  autoComplete="new-password"
                  maxLength={128}
                />
                <button
                  type="button"
                  className="password-toggle"
                  aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                  onClick={() => setShowConfirmPassword((prev) => !prev)}
                >
                  {showConfirmPassword ? <EyeOffIcon size={15} /> : <EyeIcon size={15} />}
                </button>
              </div>
              {passwordsMismatch && (
                <p className="field-error" role="alert">
                  Passwords do not match
                </p>
              )}
            </div>
          )}

          <button
            type="submit"
            className="btn btn-primary btn-full"
            disabled={
              loading ||
              (mode === 'register' && (passwordsMismatch || (password.length > 0 && !registrationPasswordValid)))
            }
          >
            {loading
              ? mode === 'register'
                ? 'Creating account...'
                : 'Signing in...'
              : mode === 'register'
                ? 'Create Account'
                : 'Sign In'}
          </button>
        </form>

        <p className="auth-switch">
          {mode === 'register' ? (
            <>
              Already have an account?{' '}
              <button type="button" className="link-btn" onClick={() => onSwitch('login')}>
                Sign in
              </button>
            </>
          ) : (
            <>
              New to SecureDocs?{' '}
              <button type="button" className="link-btn" onClick={() => onSwitch('register')}>
                Create account
              </button>
            </>
          )}
        </p>
      </main>

      <div className="auth-footer">SecureDocs · Secure Document Management</div>
    </div>
  );
}

function App() {
  const [auth, setAuth] = useState(() => readStoredAuth());
  const [route, setRoute] = useState(() => getHashRoute());
  const [authBanner, setAuthBanner] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(false);

  // Short-lived per-document access tokens kept strictly in memory (never localStorage)
  const [accessTokens, setAccessTokens] = useState({});

  // Global upload dialog state + refresh trigger
  const [uploadState, setUploadState] = useState(null);
  const [docsRefreshKey, setDocsRefreshKey] = useState(0);

  const isAuthenticated = Boolean(auth.token && auth.user);
  const isAdmin = auth.user?.role === 'admin';

  // Enforce route guards when hash changes
  useEffect(() => {
    const syncRoute = () => {
      const next = getHashRoute();
      if (!isAuthenticated && next !== 'login' && next !== 'register') {
        window.location.hash = 'login';
        setRoute('login');
        return;
      }
      if (isAuthenticated && (next === 'login' || next === 'register')) {
        window.location.hash = 'home';
        setRoute('home');
        return;
      }
      if (!isAdmin && (next === 'admin-documents' || next === 'admin-users')) {
        window.location.hash = 'home';
        setRoute('home');
        return;
      }
      setRoute(next);
    };

    syncRoute();
    window.addEventListener('hashchange', syncRoute);
    return () => window.removeEventListener('hashchange', syncRoute);
  }, [isAuthenticated, isAdmin]);

  const navigate = useCallback((page) => {
    setSidebarOpen(false);
    window.location.hash = page;
    setRoute(page);
  }, []);

  const handleSetAccessToken = useCallback((docId, accessToken) => {
    setAccessTokens((prev) => ({ ...prev, [docId]: accessToken }));
  }, []);

  const handleClearAccessToken = useCallback((docId) => {
    setAccessTokens((prev) => {
      if (!(docId in prev)) return prev;
      const next = { ...prev };
      delete next[docId];
      return next;
    });
  }, []);

  const handleAuthSuccess = (type, data, message) => {
    if (type === 'registered') {
      setAuthBanner(message || 'Account created. Please sign in.');
      window.location.hash = 'login';
      setRoute('login');
      return;
    }

    if (data?.token && data?.user) {
      localStorage.setItem(TOKEN_KEY, data.token);
      localStorage.setItem(USER_KEY, JSON.stringify(data.user));
      setAuth({ token: data.token, user: data.user });
      setAccessTokens({});
      setAuthBanner('');
      window.location.hash = 'home';
      setRoute('home');
    }
  };

  const handleLogout = () => {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    setAuth({ token: null, user: null });
    setAccessTokens({});
    setUploadState(null);
    setSidebarOpen(false);
    setAuthBanner('');
    window.location.hash = 'login';
    setRoute('login');
  };

  const handleUploaded = () => {
    setDocsRefreshKey((k) => k + 1);
  };

  if (!isAuthenticated) {
    return (
      <AuthView
        mode={route === 'register' ? 'register' : 'login'}
        onSwitch={(next) => {
          setAuthBanner('');
          window.location.hash = next;
          setRoute(next);
        }}
        onSuccess={handleAuthSuccess}
        bannerMessage={authBanner}
        onClearBanner={() => setAuthBanner('')}
      />
    );
  }

  const activePage = VALID_PAGES.includes(route) ? route : 'home';

  const navItems = [
    { id: 'home', label: 'Home', icon: HomeIcon },
    { id: 'documents', label: 'My Documents', icon: FolderIcon },
    { id: 'shared', label: 'Shared Documents', icon: UsersIcon },
    { id: 'recycle-bin', label: 'Recycle Bin', icon: TrashIcon },
    { id: 'activity', label: 'Activity', icon: ClockIcon },
  ];

  const adminNavItems = isAdmin
    ? [
        { id: 'admin-documents', label: 'All Documents', icon: FolderIcon },
        { id: 'admin-users', label: 'Manage Users', icon: UsersIcon },
      ]
    : [];

  return (
    <div className="shell">
      {sidebarOpen && (
        <div className="sidebar-backdrop" onClick={() => setSidebarOpen(false)} />
      )}

      <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`} aria-label="Sidebar">
        <div className="sidebar-brand">
          <span className="brand-mark">
            <VaultLogoIcon size={17} />
          </span>
          <span className="brand-title">SecureDocs</span>
        </div>

        <nav className="sidebar-nav" aria-label="Primary navigation">
          <div className="nav-list">
            {navItems.map((item) => {
              const NavIcon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`sidebar-item ${activePage === item.id ? 'active' : ''}`}
                  onClick={() => navigate(item.id)}
                >
                  <NavIcon size={16} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          {adminNavItems.length > 0 && (
            <div>
              <div className="nav-section-label">Admin</div>
              <div className="nav-list">
                {adminNavItems.map((item) => {
                  const NavIcon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`sidebar-item ${activePage === item.id ? 'active' : ''}`}
                      onClick={() => navigate(item.id)}
                    >
                      <NavIcon size={16} />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </nav>

        <div className="sidebar-footer">
          <button
            type="button"
            className={`sidebar-item ${activePage === 'account' ? 'active' : ''}`}
            onClick={() => navigate('account')}
          >
            <ShieldIcon size={16} />
            <span>Account &amp; Security</span>
          </button>

          <div className="sidebar-user">
            <span className="avatar-circle">{getInitials(auth.user?.name)}</span>
            <div className="sidebar-user-meta">
              <div className="sidebar-user-name">{auth.user?.name}</div>
              <div className="sidebar-user-email">{auth.user?.email}</div>
            </div>
          </div>

          <button type="button" className="sidebar-item" onClick={handleLogout}>
            <LogOutIcon size={16} />
            <span>Logout</span>
          </button>
        </div>
      </aside>

      <div className="workspace">
        <header className="mobile-topbar">
          <div className="mobile-topbar-left">
            <button
              type="button"
              className="icon-btn bordered"
              aria-label="Open navigation menu"
              onClick={() => setSidebarOpen(true)}
            >
              <MenuIcon size={17} />
            </button>
            <span className="mobile-topbar-title">{PAGE_TITLES[activePage] || 'SecureDocs'}</span>
          </div>
        </header>

        <main className={`workspace-content ${activePage === 'home' ? 'is-home' : ''}`}>
          {activePage === 'home' && (
            <OverviewPage onOpenUpload={(mode = 'single') => setUploadState({ mode })} />
          )}

          {activePage === 'documents' && (
            <DocumentsPage
              key="my-docs"
              token={auth.token}
              user={auth.user}
              adminMode={false}
              docsRefreshKey={docsRefreshKey}
              accessTokens={accessTokens}
              onSetAccessToken={handleSetAccessToken}
              onClearAccessToken={handleClearAccessToken}
              onOpenUpload={(mode = 'single') => setUploadState({ mode })}
            />
          )}

          {activePage === 'shared' && (
            <SharingPage
              token={auth.token}
              accessTokens={accessTokens}
              onSetAccessToken={handleSetAccessToken}
              onClearAccessToken={handleClearAccessToken}
            />
          )}

          {activePage === 'recycle-bin' && (
            <RecycleBinPage
              token={auth.token}
              onClearAccessToken={handleClearAccessToken}
            />
          )}

          {activePage === 'activity' && (
            <ActivityPage token={auth.token} docsRefreshKey={docsRefreshKey} />
          )}

          {activePage === 'account' && (
            <AccountPage token={auth.token} user={auth.user} onLogout={handleLogout} />
          )}

          {activePage === 'admin-documents' && isAdmin && (
            <DocumentsPage
              key="admin-docs"
              token={auth.token}
              user={auth.user}
              adminMode={true}
              docsRefreshKey={docsRefreshKey}
              accessTokens={accessTokens}
              onSetAccessToken={handleSetAccessToken}
              onClearAccessToken={handleClearAccessToken}
              onOpenUpload={(mode = 'single') => setUploadState({ mode })}
            />
          )}

          {activePage === 'admin-users' && isAdmin && (
            <AdminUsersPage token={auth.token} currentUserId={auth.user?.id} />
          )}
        </main>
      </div>

      {uploadState && (
        <UploadDialog
          token={auth.token}
          initialMode={uploadState.mode}
          onClose={() => setUploadState(null)}
          onUploaded={handleUploaded}
        />
      )}
    </div>
  );
}

export default App;
