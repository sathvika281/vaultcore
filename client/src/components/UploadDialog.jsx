import { useEffect, useRef, useState } from 'react';
import { API_BASE_URL } from '../api.js';
import Modal from './Modal.jsx';
import {
  AlertIcon,
  CheckIcon,
  EyeIcon,
  EyeOffIcon,
  FileIcon,
  UploadIcon,
  XIcon,
} from './Icons.jsx';
import { formatFileSize, getAuthErrorMessage, getTodayDateString } from '../utils/format.js';

const MAX_BULK_FILES = 10;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ACCEPTED_TYPES = '.pdf,.txt,.csv,.json,.png,.jpg,.jpeg,.webp,.doc,.docx';

function sendFormDataWithProgress(url, token, formData, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && typeof onProgress === 'function') {
        const percent = Math.round((event.loaded / event.total) * 100);
        onProgress(percent);
      }
    };

    xhr.onload = () => {
      let json = null;
      try {
        json = JSON.parse(xhr.responseText);
      } catch {
        json = null;
      }
      resolve({ status: xhr.status, ok: xhr.status >= 200 && xhr.status < 300, data: json });
    };

    xhr.onerror = () => {
      reject(new Error('Network error while uploading. Please check that the server is running.'));
    };

    xhr.send(formData);
  });
}

function UploadDialog({ token, initialMode = 'single', onClose, onUploaded }) {
  const [mode, setMode] = useState(initialMode);
  const [isDragging, setIsDragging] = useState(false);

  // Single upload state
  const [singleFile, setSingleFile] = useState(null);
  const [expiryDate, setExpiryDate] = useState('');
  const [reminderDays, setReminderDays] = useState('30');
  const [accessPassword, setAccessPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [duplicateWarning, setDuplicateWarning] = useState(null);

  // Bulk upload state
  const [bulkFiles, setBulkFiles] = useState([]);
  const [bulkDuplicateFiles, setBulkDuplicateFiles] = useState([]);
  const [bulkResult, setBulkResult] = useState(null);

  // Shared upload status state
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [totalUserDocs, setTotalUserDocs] = useState(null);

  const fileInputRef = useRef(null);

  const refreshDocCount = async () => {
    try {
      const [activeRes, trashRes] = await Promise.all([
        fetch(`${API_BASE_URL}/documents?page=1&limit=1`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
        fetch(`${API_BASE_URL}/documents/trash?page=1&limit=1`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
      ]);
      const activeJson = await activeRes.json();
      const trashJson = await trashRes.json();
      if (activeRes.ok && trashRes.ok && activeJson.success && trashJson.success) {
        const activeTotal = activeJson.data?.pagination?.totalDocuments || 0;
        const trashTotal = trashJson.data?.pagination?.totalDocuments || 0;
        setTotalUserDocs(activeTotal + trashTotal);
      }
    } catch {
      // Backend still enforces the 20-file limit directly
    }
  };

  useEffect(() => {
    refreshDocCount();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const resetMessages = () => {
    setError('');
    setSuccess('');
    setDuplicateWarning(null);
    setBulkResult(null);
    setBulkDuplicateFiles([]);
    setProgress(0);
  };

  const switchMode = (nextMode) => {
    if (uploading || nextMode === mode) return;
    setMode(nextMode);
    resetMessages();
  };

  const addBulkFiles = (incomingList) => {
    const incoming = Array.from(incomingList || []);
    if (incoming.length === 0) return;

    resetMessages();
    setBulkFiles((prev) => {
      const combined = [...prev];
      for (const file of incoming) {
        const exists = combined.some(
          (f) => f.name === file.name && f.size === file.size && f.lastModified === file.lastModified
        );
        if (!exists) combined.push(file);
      }
      if (combined.length > MAX_BULK_FILES) {
        setError(`Maximum ${MAX_BULK_FILES} files can be uploaded per batch. Extra files were skipped.`);
        return combined.slice(0, MAX_BULK_FILES);
      }
      return combined;
    });
  };

  const handleFileSelection = (fileList) => {
    if (!fileList || fileList.length === 0) return;
    if (mode === 'single') {
      resetMessages();
      setSingleFile(fileList[0]);
    } else {
      addBulkFiles(fileList);
    }
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    if (uploading) return;
    handleFileSelection(e.dataTransfer.files);
  };

  const runSingleUpload = async (confirmDuplicate = false) => {
    if (!singleFile) {
      setError('Please select a file to upload.');
      return;
    }
    if (singleFile.size === 0) {
      setError('Empty files (0 bytes) cannot be uploaded.');
      return;
    }
    if (singleFile.size > MAX_FILE_BYTES) {
      setError('File exceeds the 10 MB limit.');
      return;
    }
    if (accessPassword && accessPassword.length < 6) {
      setError('Document access password must be at least 6 characters.');
      return;
    }
    if (expiryDate && expiryDate < getTodayDateString()) {
      setError('Expiry date cannot be in the past');
      return;
    }

    const parsedReminder = reminderDays === '' ? 30 : Number(reminderDays);
    if (!Number.isInteger(parsedReminder) || parsedReminder < 0 || parsedReminder > 3650) {
      setError('Reminder days must be a whole number between 0 and 3650.');
      return;
    }

    setUploading(true);
    setError('');
    setSuccess('');
    setDuplicateWarning(null);
    setProgress(0);

    try {
      const formData = new FormData();
      if (confirmDuplicate) {
        formData.append('confirmDuplicate', 'true');
      }
      if (expiryDate) {
        formData.append('expiryDate', expiryDate);
        formData.append('expiryReminderDays', String(parsedReminder));
      }
      if (accessPassword) {
        formData.append('accessPassword', accessPassword);
      }
      formData.append('file', singleFile);

      const result = await sendFormDataWithProgress(
        `${API_BASE_URL}/documents/upload`,
        token,
        formData,
        setProgress
      );

      if (result.status === 409 && result.data?.code === 'DUPLICATE_DOCUMENT') {
        setDuplicateWarning({
          message: result.data.message || 'This document appears to be a duplicate.',
          existingDocument: result.data.data?.existingDocument || null,
          inRecycleBin: Boolean(result.data.data?.inRecycleBin),
        });
        return;
      }

      if (!result.ok || !result.data?.success) {
        setError(getAuthErrorMessage(result.status, result.data?.message || 'Upload failed.'));
        return;
      }

      setSuccess('Upload completed successfully.');
      setSingleFile(null);
      setExpiryDate('');
      setReminderDays('30');
      setAccessPassword('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      refreshDocCount();
      if (onUploaded) onUploaded();
    } catch (err) {
      setError(err.message || 'Could not upload the file.');
    } finally {
      setUploading(false);
    }
  };

  const handleSingleUpload = (e) => {
    e.preventDefault();
    runSingleUpload(false);
  };

  const runBulkUpload = async (filesToSend, confirmDuplicate = false) => {
    if (!filesToSend || filesToSend.length === 0) {
      setError('Please select at least one file to upload.');
      return;
    }

    setUploading(true);
    setError('');
    setSuccess('');
    setBulkResult(null);
    setProgress(0);

    try {
      const formData = new FormData();
      if (confirmDuplicate) {
        formData.append('confirmDuplicate', 'true');
      }
      for (const file of filesToSend) {
        formData.append('files', file);
      }

      const result = await sendFormDataWithProgress(
        `${API_BASE_URL}/documents/bulk-upload`,
        token,
        formData,
        setProgress
      );

      const payload = result.data?.data;
      if (payload && typeof payload.totalReceived === 'number') {
        setBulkResult(payload);

        // Keep references to exact File objects flagged as duplicates so "Upload anyway" can resend them
        const dupEntries = Array.isArray(payload.duplicates) ? payload.duplicates : [];
        if (!confirmDuplicate && dupEntries.length > 0) {
          const dupNames = dupEntries.map((d) => d.fileName);
          const remainingDupFiles = [];
          const pool = [...filesToSend];
          for (const dupName of dupNames) {
            const idx = pool.findIndex((f) => f.name === dupName);
            if (idx !== -1) {
              remainingDupFiles.push(pool.splice(idx, 1)[0]);
            }
          }
          setBulkDuplicateFiles(remainingDupFiles);
        } else {
          setBulkDuplicateFiles([]);
        }

        if (payload.successCount > 0) {
          setBulkFiles([]);
          if (fileInputRef.current) fileInputRef.current.value = '';
          refreshDocCount();
          if (onUploaded) onUploaded();
        }

        if (result.status === 409 && payload.duplicateCount > 0 && payload.failedCount === 0) {
          setError('This document appears to be a duplicate.');
        } else if (result.status === 400 && payload.successCount === 0) {
          setError(result.data?.message || 'Files could not be uploaded.');
        } else if (payload.failedCount > 0 || payload.duplicateCount > 0) {
          setSuccess(`Uploaded ${payload.successCount} of ${payload.totalReceived} files.`);
        } else {
          setSuccess('Upload completed successfully.');
        }
        return;
      }

      if (!result.ok) {
        setError(getAuthErrorMessage(result.status, result.data?.message || 'Bulk upload failed.'));
      }
    } catch (err) {
      setError(err.message || 'Could not complete bulk upload.');
    } finally {
      setUploading(false);
    }
  };

  const handleBulkUpload = (e) => {
    e.preventDefault();
    runBulkUpload(bulkFiles, false);
  };

  const formId = mode === 'single' ? 'single-upload-form' : 'bulk-upload-form';

  return (
    <Modal
      title="Upload Document"
      subtitle={
        totalUserDocs !== null
          ? `${totalUserDocs} of 20 total files used. Delete files permanently from Recycle Bin to free space.`
          : 'Upload up to 20 total files per account.'
      }
      size="md"
      onClose={() => {
        if (!uploading) onClose();
      }}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={uploading}>
            Close
          </button>
          <button
            type="submit"
            form={formId}
            className="btn btn-primary"
            disabled={uploading || (mode === 'single' ? !singleFile : bulkFiles.length === 0)}
          >
            {uploading
              ? 'Uploading...'
              : mode === 'single'
                ? 'Upload Document'
                : `Upload ${bulkFiles.length || ''} ${bulkFiles.length === 1 ? 'File' : 'Files'}`.trim()}
          </button>
        </>
      }
    >
      <div className="segment-toggle" role="tablist" aria-label="Upload mode">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'single'}
          className={`segment-btn ${mode === 'single' ? 'active' : ''}`}
          onClick={() => switchMode('single')}
          disabled={uploading}
        >
          Single Upload
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'bulk'}
          className={`segment-btn ${mode === 'bulk' ? 'active' : ''}`}
          onClick={() => switchMode('bulk')}
          disabled={uploading}
        >
          Bulk Upload
        </button>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          <AlertIcon size={16} />
          <span>{error}</span>
        </div>
      )}

      {success && (
        <div className="alert alert-success" role="status">
          <CheckIcon size={16} />
          <span>{success}</span>
        </div>
      )}

      {mode === 'single' && duplicateWarning && (
        <div className="alert alert-warning" role="alert" style={{ flexDirection: 'column', gap: '0.6rem' }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.5rem' }}>
            <AlertIcon size={16} />
            <div>
              <div style={{ fontWeight: 500 }}>{duplicateWarning.message}</div>
              {duplicateWarning.existingDocument?.originalName && (
                <div className="field-hint" style={{ marginTop: '0.15rem' }}>
                  Existing file: <strong>{duplicateWarning.existingDocument.originalName}</strong>
                  {duplicateWarning.inRecycleBin ? ' (in Recycle Bin)' : ''}
                </div>
              )}
            </div>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={uploading}
              onClick={() => setDuplicateWarning(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={uploading}
              onClick={() => runSingleUpload(true)}
            >
              Upload anyway
            </button>
          </div>
        </div>
      )}

      <form
        id={formId}
        className="form-stack"
        onSubmit={mode === 'single' ? handleSingleUpload : handleBulkUpload}
      >
        <div
          className={`dropzone ${isDragging ? 'dragging' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            if (!uploading) setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          onClick={() => {
            if (!uploading && fileInputRef.current) fileInputRef.current.click();
          }}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple={mode === 'bulk'}
            accept={ACCEPTED_TYPES}
            style={{ display: 'none' }}
            onChange={(e) => handleFileSelection(e.target.files)}
            disabled={uploading}
          />
          <div className="dropzone-icon">
            <UploadIcon size={24} />
          </div>
          <p className="dropzone-title">
            {mode === 'single' ? 'Drop a file here or browse' : 'Drop up to 10 files here or browse'}
          </p>
          <p className="dropzone-sub">
            PDF, TXT, CSV, JSON, PNG, JPG, WEBP, DOC, DOCX · Max 10 MB per file · Max 20 total files
          </p>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={(e) => {
              e.stopPropagation();
              if (fileInputRef.current) fileInputRef.current.click();
            }}
            disabled={uploading}
          >
            Browse Files
          </button>
        </div>

        {mode === 'single' && singleFile && (
          <ul className="file-list">
            <li className="file-list-item">
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: 0 }}>
                <FileIcon size={15} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {singleFile.name}
                </span>
                <span className="muted-cell">({formatFileSize(singleFile.size)})</span>
              </span>
              <button
                type="button"
                className="icon-btn"
                aria-label="Remove file"
                disabled={uploading}
                onClick={() => {
                  setSingleFile(null);
                  setDuplicateWarning(null);
                  if (fileInputRef.current) fileInputRef.current.value = '';
                }}
              >
                <XIcon size={14} />
              </button>
            </li>
          </ul>
        )}

        {mode === 'bulk' && bulkFiles.length > 0 && (
          <div>
            <div className="field-hint" style={{ marginBottom: '0.3rem' }}>
              {bulkFiles.length} of {MAX_BULK_FILES} files selected
            </div>
            <ul className="file-list">
              {bulkFiles.map((file, index) => (
                <li key={`${file.name}-${file.size}-${index}`} className="file-list-item">
                  <span style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: 0 }}>
                    <FileIcon size={15} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {file.name}
                    </span>
                    <span className="muted-cell">({formatFileSize(file.size)})</span>
                  </span>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Remove ${file.name}`}
                    disabled={uploading}
                    onClick={() => setBulkFiles((prev) => prev.filter((_, i) => i !== index))}
                  >
                    <XIcon size={14} />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {mode === 'single' && (
          <>
            <div className="form-row-2">
              <div className="field">
                <label htmlFor="upload-expiry">Expiry Date (optional)</label>
                <input
                  id="upload-expiry"
                  type="date"
                  min={getTodayDateString()}
                  className="input input-full"
                  value={expiryDate}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setExpiryDate(nextVal);
                    if (nextVal && nextVal < getTodayDateString()) {
                      setError('Expiry date cannot be in the past');
                    } else if (error === 'Expiry date cannot be in the past') {
                      setError('');
                    }
                  }}
                  disabled={uploading}
                />
              </div>
              <div className="field">
                <label htmlFor="upload-reminder">Reminder Window (days)</label>
                <input
                  id="upload-reminder"
                  type="number"
                  min="0"
                  max="3650"
                  className="input input-full"
                  value={reminderDays}
                  onChange={(e) => setReminderDays(e.target.value)}
                  disabled={uploading || !expiryDate}
                />
              </div>
            </div>

            <div className="field">
              <label htmlFor="upload-password">Access Password (optional)</label>
              <div className="password-wrap">
                <input
                  id="upload-password"
                  type={showPassword ? 'text' : 'password'}
                  className="input"
                  placeholder="Protect this document with a separate password"
                  value={accessPassword}
                  onChange={(e) => setAccessPassword(e.target.value)}
                  disabled={uploading}
                  autoComplete="new-password"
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
              <p className="field-hint">
                Minimum 6 characters. Stored as a bcrypt hash and separate from your login password.
              </p>
            </div>
          </>
        )}

        {uploading && (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: 'var(--text-muted)' }}>
              <span>Uploading...</span>
              <span>{progress}%</span>
            </div>
            <div className="progress-bar">
              <div className="progress-fill" style={{ width: `${progress}%` }} />
            </div>
          </div>
        )}

        {bulkResult && (
          <div className="bulk-summary">
            {bulkResult.uploaded?.length > 0 && (
              <div className="surface" style={{ padding: '0.7rem 0.85rem' }}>
                <div style={{ fontSize: '12.5px', fontWeight: 600, color: '#3E6B4F', marginBottom: '0.35rem' }}>
                  Uploaded ({bulkResult.uploaded.length})
                </div>
                <ul className="bulk-list">
                  {bulkResult.uploaded.map((item) => (
                    <li key={item._id || item.id || item.originalName}>
                      {item.originalName} · {formatFileSize(item.size)}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {bulkResult.duplicates?.length > 0 && (
              <div className="surface" style={{ padding: '0.7rem 0.85rem', borderColor: 'var(--border-strong)' }}>
                <div style={{ fontSize: '12.5px', fontWeight: 600, color: 'var(--text)', marginBottom: '0.35rem' }}>
                  Duplicates skipped ({bulkResult.duplicates.length})
                </div>
                <ul className="bulk-list">
                  {bulkResult.duplicates.map((item, idx) => (
                    <li key={`${item.fileName}-${idx}`}>
                      <strong>{item.fileName}</strong>: {item.reason}
                    </li>
                  ))}
                </ul>
                {bulkDuplicateFiles.length > 0 && (
                  <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end', marginTop: '0.65rem' }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={uploading}
                      onClick={() => setBulkDuplicateFiles([])}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={uploading}
                      onClick={() => runBulkUpload(bulkDuplicateFiles, true)}
                    >
                      Upload anyway
                    </button>
                  </div>
                )}
              </div>
            )}

            {bulkResult.failed?.length > 0 && (
              <div className="surface" style={{ padding: '0.7rem 0.85rem', borderColor: 'var(--danger-border)' }}>
                <div style={{ fontSize: '12.5px', fontWeight: 600, color: 'var(--danger)', marginBottom: '0.35rem' }}>
                  Failed ({bulkResult.failed.length})
                </div>
                <ul className="bulk-list">
                  {bulkResult.failed.map((item, idx) => (
                    <li key={`${item.fileName}-${idx}`}>
                      <strong>{item.fileName || 'Unknown file'}</strong>: {item.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </form>
    </Modal>
  );
}

export default UploadDialog;
