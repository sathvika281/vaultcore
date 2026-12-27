const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const bcrypt = require('bcrypt');
const Busboy = require('busboy');
const Document = require('../models/Document');
const DocumentActivity = require('../models/DocumentActivity');
const DocumentShare = require('../models/DocumentShare');
const { isValidObjectId } = require('../utils/validation');
const { recordActivity, formatActivityResponse } = require('../utils/activityLogger');
const {
  generateDocumentAccessToken,
  verifyDocumentAccessToken,
} = require('../utils/token');
const {
  DEFAULT_REMINDER_DAYS,
  MIN_REMINDER_DAYS,
  MAX_REMINDER_DAYS,
  VALID_FILTER_VALUES,
  getTodayUTC,
  parseExpiryDate,
  parseReminderDays,
  calculateValidityStatus,
  formatDocumentResponse,
  buildValidityFilter,
} = require('../utils/expiry');
const {
  SIGNATURE_BYTES_TO_CAPTURE,
  sanitizeOriginalFilename,
  validateExtensionAndMime,
  verifyFileSignature,
} = require('../utils/fileValidation');

const STORAGE_DIR = path.join(__dirname, '..', '..', 'storage');
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB per uploaded file
const MAX_BULK_FILES = 10; // Maximum files accepted per bulk-upload request
const MAX_USER_DOCUMENTS = 20; // Maximum total documents a user can store in VaultCore
const VIEWABLE_MIME_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'text/plain',
];
const MIN_ACCESS_PASSWORD_LENGTH = 6;
const MAX_ACCESS_PASSWORD_BYTES = 72; // bcrypt hashes at most 72 UTF-8 bytes

// Returns true if the logged-in user is an admin or owns the document
const canAccessDocument = (document, user) => {
  return user.role === 'admin' || document.owner.toString() === user._id.toString();
};

// Checks whether a user has an accepted, non-expired share with the required permission
const getActiveShareForUser = async (documentId, userId, requiredPermission = null) => {
  const share = await DocumentShare.findOne({
    documentId,
    recipientId: userId,
    status: 'accepted',
  });

  if (!share) {
    return { allowed: false, share: null, message: 'Access forbidden: you do not have access to this document' };
  }

  if (share.expiresAt && new Date(share.expiresAt).getTime() <= Date.now()) {
    return { allowed: false, share, message: 'Sharing access has expired' };
  }

  if (requiredPermission === 'download') {
    return { allowed: false, share, message: 'Only the document owner can download this document' };
  }

  return { allowed: true, share, message: null };
};

// Generates a unique safe storage filename inside storage/ using only a UUID and safe extension
const generateStorageName = (originalName) => {
  const rawExt = path.extname(originalName).toLowerCase();
  const safeExt = /^\.[a-z0-9]{1,10}$/.test(rawExt) ? rawExt : '';
  return `${crypto.randomUUID()}${safeExt}`;
};

// Validates a document access password (never logs the password)
const validateAccessPassword = (password) => {
  if (typeof password !== 'string' || password.trim() === '') {
    return 'Document password is required';
  }
  if (password.length < MIN_ACCESS_PASSWORD_LENGTH) {
    return `Document password must be at least ${MIN_ACCESS_PASSWORD_LENGTH} characters long`;
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_ACCESS_PASSWORD_BYTES) {
    return `Document password must not exceed ${MAX_ACCESS_PASSWORD_BYTES} bytes`;
  }
  return null;
};

// Always build file paths strictly inside storage/; returns null if unsafe
const getSafeFilePath = (storageName) => {
  if (typeof storageName !== 'string' || storageName.trim() === '') {
    return null;
  }

  if (
    storageName.includes('/') ||
    storageName.includes('\\') ||
    storageName.includes('..') ||
    storageName.includes('\0')
  ) {
    return null;
  }

  const resolvedStorageDir = path.resolve(STORAGE_DIR);
  const resolvedPath = path.resolve(resolvedStorageDir, storageName);

  if (!resolvedPath.startsWith(resolvedStorageDir + path.sep)) {
    return null;
  }

  return resolvedPath;
};

// Safely deletes a physical file; ignores ENOENT (file already missing)
const removeFileIfExists = async (filePath) => {
  try {
    await fs.promises.unlink(filePath);
    return { deleted: true, missing: false };
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { deleted: false, missing: true };
    }
    throw error;
  }
};

// Parses and validates page & limit query params
const parsePagination = (query) => {
  const page = query.page === undefined ? 1 : Number(query.page);
  const limit = query.limit === undefined ? 10 : Number(query.limit);

  if (!Number.isInteger(page) || page < 1) {
    const error = new Error('page must be a positive integer');
    error.statusCode = 400;
    return { error };
  }

  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    const error = new Error('limit must be an integer between 1 and 100');
    error.statusCode = 400;
    return { error };
  }

  return { page, limit };
};

// Used when a client calls a document-ID endpoint without providing an ID
const missingDocumentId = (req, res, next) => {
  const error = new Error('Document ID is required');
  error.statusCode = 400;
  next(error);
};

// Finds an existing document owned by the same user with identical SHA-256 content.
// Prefers an active document over a Recycle Bin match.
const findUserDuplicateByHash = async (ownerId, contentHash) => {
  if (!contentHash) return null;

  const activeMatch = await Document.findOne({
    owner: ownerId,
    contentHash,
    isDeleted: { $ne: true },
  })
    .sort({ createdAt: -1 })
    .select('originalName isDeleted createdAt');

  if (activeMatch) {
    return activeMatch;
  }

  return Document.findOne({
    owner: ownerId,
    contentHash,
    isDeleted: true,
  })
    .sort({ deletedAt: -1, createdAt: -1 })
    .select('originalName isDeleted createdAt');
};

// POST /api/documents/upload - Stream one uploaded file to storage/ and save metadata
const uploadDocument = async (req, res, next) => {
  const contentType = req.headers['content-type'] || '';

  if (!contentType.includes('multipart/form-data')) {
    const error = new Error('Content-Type must be multipart/form-data');
    error.statusCode = 400;
    return next(error);
  }

  try {
    await fs.promises.mkdir(STORAGE_DIR, { recursive: true });
  } catch (error) {
    return next(error);
  }

  let busboy;
  try {
    busboy = Busboy({
      headers: req.headers,
      limits: {
        files: 1,
        fileSize: MAX_FILE_SIZE,
      },
    });
  } catch (error) {
    error.statusCode = 400;
    return next(error);
  }

  let fileReceived = false;
  let fileTooLarge = false;
  let earlyValidationError = null;
  let activeFileStream = null;
  let savedFilePath = null;
  let fileMeta = null;
  let uploadPromise = null;
  let handled = false;
  let rawExpiryDate;
  let rawReminderDays;
  let rawAccessPassword;
  let confirmDuplicate = false;

  const fail = async (error) => {
    if (handled) return;
    handled = true;

    if (activeFileStream && !activeFileStream.destroyed) {
      activeFileStream.destroy(error);
    }

    if (uploadPromise) {
      await uploadPromise.catch(() => {});
    }

    if (savedFilePath) {
      await removeFileIfExists(savedFilePath).catch(() => {});
    }

    next(error);
  };

  busboy.on('field', (fieldname, value) => {
    if (fieldname === 'expiryDate') {
      rawExpiryDate = value;
    } else if (fieldname === 'expiryReminderDays') {
      rawReminderDays = value;
    } else if (fieldname === 'accessPassword') {
      rawAccessPassword = value;
    } else if (fieldname === 'confirmDuplicate') {
      confirmDuplicate = String(value).trim().toLowerCase() === 'true';
    }
  });

  busboy.on('file', (fieldname, fileStream, info) => {
    if (fileReceived) {
      fileStream.resume(); // Discard any extra file
      return;
    }

    fileReceived = true;
    activeFileStream = fileStream;

    const nameCheck = sanitizeOriginalFilename(info.filename);
    if (!nameCheck.valid) {
      earlyValidationError = nameCheck.error;
      fileStream.resume();
      return;
    }

    const typeCheck = validateExtensionAndMime(nameCheck.originalName, info.mimeType);
    if (!typeCheck.valid) {
      earlyValidationError = typeCheck.error;
      fileStream.resume();
      return;
    }

    const storageName = generateStorageName(nameCheck.originalName);
    savedFilePath = getSafeFilePath(storageName);
    if (!savedFilePath) {
      earlyValidationError = 'Could not create a safe storage path';
      fileStream.resume();
      return;
    }

    let size = 0;
    const hash = crypto.createHash('sha256');
    const headChunks = [];
    let headBytes = 0;

    fileStream.on('data', (chunk) => {
      size += chunk.length;
      hash.update(chunk);

      if (headBytes < SIGNATURE_BYTES_TO_CAPTURE) {
        const remaining = SIGNATURE_BYTES_TO_CAPTURE - headBytes;
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        headChunks.push(slice);
        headBytes += slice.length;
      }
    });

    fileStream.on('limit', () => {
      fileTooLarge = true;
    });

    const writeStream = fs.createWriteStream(savedFilePath);

    // Stream chunks directly from the HTTP request to disk while computing SHA-256 incrementally
    uploadPromise = pipeline(fileStream, writeStream).then(() => {
      fileMeta = {
        originalName: nameCheck.originalName,
        ext: typeCheck.ext,
        storageName,
        mimeType: typeCheck.mimeType,
        size,
        contentHash: hash.digest('hex'),
        headBuffer: Buffer.concat(headChunks),
      };
    });
    uploadPromise.catch(() => {}); // Prevent unhandled rejection; awaited in 'finish' or 'fail'
  });

  busboy.on('error', async (error) => {
    error.statusCode = error.statusCode || 400;
    await fail(error);
  });

  busboy.on('finish', async () => {
    if (handled) return;

    if (!fileReceived) {
      const error = new Error('No file uploaded. Send one file using form-data');
      error.statusCode = 400;
      return fail(error);
    }

    if (earlyValidationError) {
      const error = new Error(earlyValidationError);
      error.statusCode = 400;
      return fail(error);
    }

    if (fileTooLarge) {
      const error = new Error('File exceeds the 10 MB limit.');
      error.statusCode = 413;
      return fail(error);
    }

    const parsedExpiry = parseExpiryDate(rawExpiryDate);
    if (!parsedExpiry.valid) {
      const error = new Error('Invalid expiryDate. Use a valid YYYY-MM-DD calendar date');
      error.statusCode = 400;
      return fail(error);
    }

    if (parsedExpiry.date && parsedExpiry.date.getTime() < getTodayUTC().getTime()) {
      const error = new Error('Expiry date cannot be in the past');
      error.statusCode = 400;
      return fail(error);
    }

    const parsedReminder = parseReminderDays(rawReminderDays);
    if (!parsedReminder.valid) {
      const error = new Error(
        `expiryReminderDays must be an integer between ${MIN_REMINDER_DAYS} and ${MAX_REMINDER_DAYS}`
      );
      error.statusCode = 400;
      return fail(error);
    }

    const hasPasswordInput = rawAccessPassword !== undefined && rawAccessPassword !== '';
    if (hasPasswordInput) {
      const passwordError = validateAccessPassword(rawAccessPassword);
      if (passwordError) {
        const error = new Error(passwordError);
        error.statusCode = 400;
        return fail(error);
      }
    }

    try {
      await uploadPromise;

      if (fileMeta.size === 0) {
        const error = new Error('Empty files (0 bytes) cannot be uploaded.');
        error.statusCode = 400;
        return fail(error);
      }

      const signatureCheck = verifyFileSignature(fileMeta.ext, fileMeta.headBuffer);
      if (!signatureCheck.valid) {
        const error = new Error(signatureCheck.error);
        error.statusCode = 400;
        return fail(error);
      }

      // Check for duplicate content belonging strictly to this user
      if (!confirmDuplicate) {
        const existing = await findUserDuplicateByHash(req.user._id, fileMeta.contentHash);
        if (existing) {
          await removeFileIfExists(savedFilePath).catch(() => {});
          handled = true;
          const inRecycleBin = Boolean(existing.isDeleted);
          return res.status(409).json({
            success: false,
            code: 'DUPLICATE_DOCUMENT',
            message: inRecycleBin
              ? 'An identical document already exists in your Recycle Bin.'
              : 'This document appears to be a duplicate.',
            data: {
              isDuplicate: true,
              inRecycleBin,
              existingDocument: {
                id: existing._id,
                originalName: existing.originalName,
                createdAt: existing.createdAt,
                isDeleted: inRecycleBin,
              },
            },
          });
        }
      }

      // Enforce total per-user storage limit (active + Recycle Bin documents)
      const userDocCount = await Document.countDocuments({ owner: req.user._id });
      if (userDocCount >= MAX_USER_DOCUMENTS) {
        const error = new Error('20 files limit is exceeded');
        error.statusCode = 400;
        return fail(error);
      }

      const hashedAccessPassword = hasPasswordInput
        ? await bcrypt.hash(rawAccessPassword, 10)
        : null;

      const document = await Document.create({
        originalName: fileMeta.originalName,
        storageName: fileMeta.storageName,
        mimeType: fileMeta.mimeType,
        size: fileMeta.size,
        contentHash: fileMeta.contentHash,
        owner: req.user._id,
        expiryDate: parsedExpiry.date,
        expiryReminderDays: parsedReminder.days,
        isPasswordProtected: hasPasswordInput,
        accessPassword: hashedAccessPassword,
        accessPasswordVersion: hasPasswordInput ? 1 : 0,
      });

      const logResult = await recordActivity({
        documentId: document._id,
        documentName: document.originalName,
        documentOwnerId: document.owner,
        userId: req.user._id,
        action: 'UPLOAD',
        details: confirmDuplicate
          ? `Uploaded "${document.originalName}" (confirmed duplicate)`
          : `Uploaded "${document.originalName}"`,
        metadata: {
          mimeType: document.mimeType,
          size: document.size,
          expiryDate: document.expiryDate ? document.expiryDate.toISOString().slice(0, 10) : null,
          isPasswordProtected: hasPasswordInput,
        },
      });

      let pwLogRecorded = true;
      if (hasPasswordInput) {
        const pwLog = await recordActivity({
          documentId: document._id,
          documentName: document.originalName,
          documentOwnerId: document.owner,
          userId: req.user._id,
          action: 'PASSWORD_PROTECTION_ENABLED',
          details: `Enabled password protection on "${document.originalName}"`,
        });
        pwLogRecorded = pwLog.recorded;
      }

      const responseBody = {
        success: true,
        message: 'Document uploaded successfully',
        data: formatDocumentResponse(document),
      };
      if (!logResult.recorded || !pwLogRecorded) {
        responseBody.activityRecorded = false;
        responseBody.warning = 'Document uploaded, but activity history could not be recorded.';
      }

      handled = true;
      res.status(201).json(responseBody);
    } catch (error) {
      await fail(error);
    }
  });

  req.on('aborted', async () => {
    const error = new Error('File upload was interrupted');
    error.statusCode = 400;
    await fail(error);
  });

  req.on('error', async (error) => {
    await fail(error);
  });

  req.pipe(busboy);
};

// POST /api/documents/bulk-upload - Stream multiple files independently with partial success
const bulkUploadDocuments = async (req, res, next) => {
  const contentType = req.headers['content-type'] || '';

  if (!contentType.includes('multipart/form-data')) {
    const error = new Error('Content-Type must be multipart/form-data');
    error.statusCode = 400;
    return next(error);
  }

  try {
    await fs.promises.mkdir(STORAGE_DIR, { recursive: true });
  } catch (error) {
    return next(error);
  }

  let busboy;
  try {
    busboy = Busboy({
      headers: req.headers,
      limits: {
        files: MAX_BULK_FILES,
        fileSize: MAX_FILE_SIZE,
      },
    });
  } catch (error) {
    error.statusCode = 400;
    return next(error);
  }

  let totalReceived = 0;
  let filesLimitExceeded = false;
  let confirmDuplicate = false;
  let aborted = false;
  let responded = false;

  const uploaded = [];
  const failed = [];
  const duplicates = [];
  const pendingCandidates = [];
  const seenHashesInBatch = new Set();
  const fileTasks = [];
  const activeStreams = new Set();

  const sendErrorOnce = (error) => {
    if (responded) return;
    responded = true;
    next(error);
  };

  busboy.on('field', (fieldname, value) => {
    if (fieldname === 'confirmDuplicate') {
      confirmDuplicate = String(value).trim().toLowerCase() === 'true';
    }
  });

  busboy.on('filesLimit', () => {
    filesLimitExceeded = true;
  });

  busboy.on('file', (fieldname, fileStream, info) => {
    totalReceived += 1;

    const nameCheck = sanitizeOriginalFilename(info.filename);
    if (!nameCheck.valid) {
      fileStream.resume();
      failed.push({ fileName: '(invalid)', reason: nameCheck.error });
      return;
    }

    const originalName = nameCheck.originalName;
    const typeCheck = validateExtensionAndMime(originalName, info.mimeType);
    if (!typeCheck.valid) {
      fileStream.resume();
      failed.push({ fileName: originalName, reason: typeCheck.error });
      return;
    }

    const storageName = generateStorageName(originalName);
    const filePath = getSafeFilePath(storageName);
    if (!filePath) {
      fileStream.resume();
      failed.push({ fileName: originalName, reason: 'Could not create a safe storage path' });
      return;
    }

    let size = 0;
    let tooLarge = false;
    const hash = crypto.createHash('sha256');
    const headChunks = [];
    let headBytes = 0;
    activeStreams.add(fileStream);

    fileStream.on('data', (chunk) => {
      size += chunk.length;
      hash.update(chunk);

      if (headBytes < SIGNATURE_BYTES_TO_CAPTURE) {
        const remaining = SIGNATURE_BYTES_TO_CAPTURE - headBytes;
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        headChunks.push(slice);
        headBytes += slice.length;
      }
    });

    fileStream.on('limit', () => {
      tooLarge = true;
    });

    const writeStream = fs.createWriteStream(filePath);

    const task = (async () => {
      try {
        await pipeline(fileStream, writeStream);
      } catch (streamError) {
        await removeFileIfExists(filePath).catch(() => {});
        failed.push({
          fileName: originalName,
          reason: aborted ? 'Upload interrupted' : 'Failed to write file to storage',
        });
        console.error(`[ERROR] Bulk upload stream failed (${originalName}): ${streamError.message}`);
        return;
      } finally {
        activeStreams.delete(fileStream);
      }

      if (aborted) {
        await removeFileIfExists(filePath).catch(() => {});
        failed.push({ fileName: originalName, reason: 'Upload interrupted' });
        return;
      }

      if (tooLarge) {
        await removeFileIfExists(filePath).catch(() => {});
        failed.push({
          fileName: originalName,
          reason: 'File exceeds the 10 MB limit.',
        });
        return;
      }

      if (size === 0) {
        await removeFileIfExists(filePath).catch(() => {});
        failed.push({ fileName: originalName, reason: 'Empty files (0 bytes) cannot be uploaded.' });
        return;
      }

      const headBuffer = Buffer.concat(headChunks);
      const signatureCheck = verifyFileSignature(typeCheck.ext, headBuffer);
      if (!signatureCheck.valid) {
        await removeFileIfExists(filePath).catch(() => {});
        failed.push({ fileName: originalName, reason: signatureCheck.error });
        return;
      }

      const contentHash = hash.digest('hex');

      // Defer duplicate check & DB insert until 'finish' so confirmDuplicate works regardless of field order
      pendingCandidates.push({
        originalName,
        storageName,
        filePath,
        mimeType: typeCheck.mimeType,
        size,
        contentHash,
      });
    })();

    task.catch(() => {});
    fileTasks.push(task);
  });

  busboy.on('error', async (error) => {
    aborted = true;
    for (const stream of activeStreams) {
      if (!stream.destroyed) {
        stream.destroy(error);
      }
    }
    await Promise.allSettled(fileTasks);
    error.statusCode = error.statusCode || 400;
    sendErrorOnce(error);
  });

  req.on('aborted', async () => {
    aborted = true;
    for (const stream of activeStreams) {
      if (!stream.destroyed) {
        stream.destroy(new Error('Client disconnected during upload'));
      }
    }
    await Promise.allSettled(fileTasks);
  });

  req.on('error', async (error) => {
    aborted = true;
    for (const stream of activeStreams) {
      if (!stream.destroyed) {
        stream.destroy(error);
      }
    }
    await Promise.allSettled(fileTasks);
    sendErrorOnce(error);
  });

  busboy.on('finish', async () => {
    await Promise.allSettled(fileTasks);
    if (responded || aborted) return;

    if (totalReceived === 0) {
      const error = new Error('No files uploaded. Send one or more files using form-data');
      error.statusCode = 400;
      return sendErrorOnce(error);
    }

    const existingUserDocCount = await Document.countDocuments({ owner: req.user._id });
    let remainingSlots = Math.max(0, MAX_USER_DOCUMENTS - existingUserDocCount);
    let userLimitExceeded = false;

    for (const candidate of pendingCandidates) {
      if (remainingSlots <= 0) {
        userLimitExceeded = true;
        await removeFileIfExists(candidate.filePath).catch(() => {});
        failed.push({
          fileName: candidate.originalName,
          reason: '20 files limit is exceeded',
        });
        continue;
      }

      if (!confirmDuplicate) {
        if (seenHashesInBatch.has(candidate.contentHash)) {
          await removeFileIfExists(candidate.filePath).catch(() => {});
          duplicates.push({
            fileName: candidate.originalName,
            inSameBatch: true,
            inRecycleBin: false,
            reason: 'Identical file already included in this batch.',
          });
          continue;
        }
        seenHashesInBatch.add(candidate.contentHash);

        const existing = await findUserDuplicateByHash(req.user._id, candidate.contentHash);
        if (existing) {
          await removeFileIfExists(candidate.filePath).catch(() => {});
          const inRecycleBin = Boolean(existing.isDeleted);
          duplicates.push({
            fileName: candidate.originalName,
            inSameBatch: false,
            inRecycleBin,
            existingDocumentName: existing.originalName,
            reason: inRecycleBin
              ? `Identical content exists in your Recycle Bin (${existing.originalName}).`
              : `Identical content already exists (${existing.originalName}).`,
          });
          continue;
        }
      }

      let document;
      try {
        document = await Document.create({
          originalName: candidate.originalName,
          storageName: candidate.storageName,
          mimeType: candidate.mimeType,
          size: candidate.size,
          contentHash: candidate.contentHash,
          owner: req.user._id,
          expiryDate: null,
          expiryReminderDays: DEFAULT_REMINDER_DAYS,
        });
      } catch (dbError) {
        await removeFileIfExists(candidate.filePath).catch(() => {});
        failed.push({
          fileName: candidate.originalName,
          reason: 'Failed to save document metadata to database',
        });
        console.error(`[ERROR] Bulk upload DB insert failed (${candidate.originalName}): ${dbError.message}`);
        continue;
      }

      const logResult = await recordActivity({
        documentId: document._id,
        documentName: document.originalName,
        documentOwnerId: document.owner,
        userId: req.user._id,
        action: 'UPLOAD',
        details: confirmDuplicate
          ? `Uploaded "${document.originalName}" (bulk upload, confirmed duplicate)`
          : `Uploaded "${document.originalName}" (bulk upload)`,
        metadata: {
          mimeType: document.mimeType,
          size: document.size,
          bulkUpload: true,
        },
      });

      const entry = formatDocumentResponse(document);
      if (!logResult.recorded) {
        entry.activityRecorded = false;
        entry.warning = 'Document uploaded, but activity history could not be recorded.';
      }
      uploaded.push(entry);
      remainingSlots -= 1;
    }

    if (filesLimitExceeded) {
      failed.push({
        fileName: 'Additional files',
        reason: `Maximum of ${MAX_BULK_FILES} files allowed per bulk upload`,
      });
    }

    const totalCount = uploaded.length + failed.length + duplicates.length;
    const statusCode =
      uploaded.length === 0
        ? duplicates.length > 0 && failed.length === 0
          ? 409
          : 400
        : failed.length > 0 || duplicates.length > 0
          ? 207
          : 201;

    const message =
      userLimitExceeded
        ? '20 files limit is exceeded'
        : failed.length === 0 && duplicates.length === 0
          ? 'Upload completed successfully.'
          : uploaded.length === 0 && duplicates.length > 0 && failed.length === 0
            ? 'This document appears to be a duplicate.'
            : uploaded.length === 0
              ? 'Files could not be uploaded.'
              : 'Some files could not be uploaded.';

    responded = true;
    res.status(statusCode).json({
      success: uploaded.length > 0,
      code:
        uploaded.length === 0 && duplicates.length > 0 && failed.length === 0
          ? 'DUPLICATE_DOCUMENT'
          : undefined,
      message,
      data: {
        totalReceived,
        successCount: uploaded.length,
        failedCount: failed.length,
        duplicateCount: duplicates.length,
        maxFilesPerRequest: MAX_BULK_FILES,
        uploaded,
        duplicates,
        failed,
      },
    });
  });

  req.pipe(busboy);
};

// GET /api/documents - List active (non-deleted) documents with search, filter, sort, pagination
const listDocuments = async (req, res, next) => {
  try {
    const allowedSortFields = ['createdAt', 'originalName', 'size'];
    const sortBy = req.query.sortBy || 'createdAt';
    const order = (req.query.order || 'desc').toLowerCase();

    if (!allowedSortFields.includes(sortBy)) {
      const error = new Error('Invalid sortBy field. Allowed values: createdAt, originalName, size');
      error.statusCode = 400;
      return next(error);
    }

    if (order !== 'asc' && order !== 'desc') {
      const error = new Error('Invalid order. Allowed values: asc, desc');
      error.statusCode = 400;
      return next(error);
    }

    const { page, limit, error: pageError } = parsePagination(req.query);
    if (pageError) {
      return next(pageError);
    }

    // Exclude Recycle Bin documents (isDeleted: { $ne: true } supports older docs without the field)
    const filter =
      req.user.role === 'admin'
        ? { isDeleted: { $ne: true } }
        : { owner: req.user._id, isDeleted: { $ne: true } };

    if (req.query.search && req.query.search.trim() !== '') {
      const escapedSearch = req.query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.originalName = { $regex: escapedSearch, $options: 'i' };
    }

    if (req.query.mimeType && req.query.mimeType.trim() !== '') {
      filter.mimeType = req.query.mimeType.trim();
    }

    if (req.query.validityStatus && req.query.validityStatus.trim() !== '') {
      const statusParam = req.query.validityStatus.trim();
      if (!VALID_FILTER_VALUES.includes(statusParam)) {
        const error = new Error(
          `Invalid validityStatus. Allowed values: ${VALID_FILTER_VALUES.join(', ')}`
        );
        error.statusCode = 400;
        return next(error);
      }

      Object.assign(filter, buildValidityFilter(statusParam));
    }

    if (req.query.favourite !== undefined && req.query.favourite !== '') {
      const favParam = String(req.query.favourite).trim().toLowerCase();
      if (favParam !== 'true' && favParam !== 'false') {
        const error = new Error('favourite must be true or false');
        error.statusCode = 400;
        return next(error);
      }
      // Favourites are private to each user
      filter.owner = req.user._id;
      filter.isFavourite = favParam === 'true';
    }

    const sortOptions = { [sortBy]: order === 'asc' ? 1 : -1 };
    const skip = (page - 1) * limit;

    const totalDocuments = await Document.countDocuments(filter);
    const totalPages = Math.ceil(totalDocuments / limit);
    const documents = await Document.find(filter)
      .sort(sortOptions)
      .skip(skip)
      .limit(limit);

    res.status(200).json({
      success: true,
      message: 'Documents fetched successfully',
      data: {
        documents: documents.map((doc) => formatDocumentResponse(doc)),
        pagination: {
          currentPage: page,
          totalPages,
          totalDocuments,
          limit,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

// GET /api/documents/trash - List deleted documents (Recycle Bin), newest deleted first
const listTrashDocuments = async (req, res, next) => {
  try {
    const { page, limit, error: pageError } = parsePagination(req.query);
    if (pageError) {
      return next(pageError);
    }

    const filter =
      req.user.role === 'admin'
        ? { isDeleted: true }
        : { owner: req.user._id, isDeleted: true };

    const allowedTrashSortFields = ['deletedAt', 'originalName', 'size', 'createdAt'];
    const sortBy = req.query.sortBy || 'deletedAt';
    const order = (req.query.order || 'desc').toLowerCase();

    if (!allowedTrashSortFields.includes(sortBy)) {
      const error = new Error('Invalid sortBy field. Allowed values: deletedAt, originalName, size, createdAt');
      error.statusCode = 400;
      return next(error);
    }

    if (order !== 'asc' && order !== 'desc') {
      const error = new Error('Invalid order. Allowed values: asc, desc');
      error.statusCode = 400;
      return next(error);
    }

    const sortOptions = { [sortBy]: order === 'asc' ? 1 : -1 };
    const skip = (page - 1) * limit;
    const totalDocuments = await Document.countDocuments(filter);
    const totalPages = Math.ceil(totalDocuments / limit);
    const documents = await Document.find(filter)
      .sort(sortOptions)
      .skip(skip)
      .limit(limit);

    res.status(200).json({
      success: true,
      message: 'Recycle Bin documents fetched successfully',
      data: {
        documents: documents.map((doc) => formatDocumentResponse(doc)),
        pagination: {
          currentPage: page,
          totalPages,
          totalDocuments,
          limit,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

// GET /api/documents/:id - Get one active document's details
const getDocumentById = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      const error = new Error('Invalid document ID');
      error.statusCode = 400;
      return next(error);
    }

    const document = await Document.findById(req.params.id);

    if (!document) {
      const error = new Error('Document not found');
      error.statusCode = 404;
      return next(error);
    }

    let isSharedAccess = false;
    let activeShare = null;
    if (!canAccessDocument(document, req.user)) {
      const shareCheck = await getActiveShareForUser(document._id, req.user._id);
      if (!shareCheck.allowed) {
        const error = new Error(shareCheck.message);
        error.statusCode = 403;
        return next(error);
      }
      isSharedAccess = true;
      activeShare = shareCheck.share;
    }

    if (document.isDeleted) {
      const error = new Error('Document is in the Recycle Bin');
      error.statusCode = 404;
      return next(error);
    }

    const formatted = formatDocumentResponse(document);
    if (isSharedAccess && activeShare) {
      formatted.sharedPermissions = 'view';
    }

    res.status(200).json({
      success: true,
      message: 'Document fetched successfully',
      data: formatted,
    });
  } catch (error) {
    next(error);
  }
};

// GET /api/documents/:id/view - Stream browser-friendly document inline (owner/admin or shared view)
const viewDocument = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      const error = new Error('Invalid document ID');
      error.statusCode = 400;
      return next(error);
    }

    const document = await Document.findById(req.params.id).select('+accessPasswordVersion');

    if (!document) {
      const error = new Error('Document not found');
      error.statusCode = 404;
      return next(error);
    }

    let isSharedAccess = false;
    if (!canAccessDocument(document, req.user)) {
      const shareCheck = await getActiveShareForUser(document._id, req.user._id, 'view');
      if (!shareCheck.allowed) {
        const error = new Error(shareCheck.message);
        error.statusCode = 403;
        return next(error);
      }
      isSharedAccess = true;
    }

    if (document.isDeleted) {
      const error = new Error('Cannot view a deleted document. Restore it from the Recycle Bin first');
      error.statusCode = 400;
      return next(error);
    }

    if (calculateValidityStatus(document.expiryDate, document.expiryReminderDays) === 'Expired') {
      const error = new Error('This document has expired and can no longer be viewed');
      error.statusCode = 403;
      return next(error);
    }

    if (!VIEWABLE_MIME_TYPES.includes(document.mimeType)) {
      const error = new Error(`Inline preview is not supported for ${document.mimeType}`);
      error.statusCode = 415;
      return next(error);
    }

    // Enforce document-specific access password verification (sharing never bypasses it)
    if (document.isPasswordProtected) {
      const accessToken = req.headers['x-document-access-token'];

      if (!accessToken) {
        const error = new Error('Document is password protected. Please verify the document password first');
        error.statusCode = 403;
        return next(error);
      }

      const isTokenValid = verifyDocumentAccessToken(
        accessToken,
        req.user._id,
        document._id,
        document.accessPasswordVersion || 0
      );

      if (!isTokenValid) {
        const error = new Error('Invalid or expired document access token. Please verify the document password again');
        error.statusCode = 403;
        return next(error);
      }
    }

    const filePath = getSafeFilePath(document.storageName);
    if (!filePath) {
      const error = new Error('Invalid stored filename');
      error.statusCode = 400;
      return next(error);
    }

    let fileStats;
    try {
      fileStats = await fs.promises.stat(filePath);
    } catch (err) {
      if (err.code === 'ENOENT') {
        const error = new Error('File not found in storage');
        error.statusCode = 404;
        return next(error);
      }
      const error = new Error('Unable to access file in storage');
      error.statusCode = 500;
      return next(error);
    }

    const safeViewName = path.basename(document.originalName).replace(/["\r\n]/g, '_');

    res.setHeader('Content-Type', document.mimeType);
    res.setHeader('Content-Length', fileStats.size);
    res.setHeader('Content-Disposition', `inline; filename="${safeViewName}"`);

    const readStream = fs.createReadStream(filePath);
    await pipeline(readStream, res);

    await recordActivity({
      documentId: document._id,
      documentName: document.originalName,
      documentOwnerId: document.owner,
      userId: req.user._id,
      action: isSharedAccess ? 'SHARED_DOCUMENT_VIEWED' : 'VIEW',
      details: isSharedAccess
        ? `${req.user.email} viewed shared document "${document.originalName}"`
        : `Viewed "${document.originalName}"`,
      metadata: { mimeType: document.mimeType },
    });
  } catch (error) {
    if (!res.headersSent) {
      next(error);
    } else {
      console.error(`[ERROR] View stream interrupted: ${error.message}`);
    }
  }
};

// GET /api/documents/:id/download - Stream stored file back to client (active docs only)
const downloadDocument = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      const error = new Error('Invalid document ID');
      error.statusCode = 400;
      return next(error);
    }

    const document = await Document.findById(req.params.id).select('+accessPasswordVersion');

    if (!document) {
      const error = new Error('Document not found');
      error.statusCode = 404;
      return next(error);
    }

    // Only the user who uploaded (owns) the document can download it
    if (document.owner.toString() !== req.user._id.toString()) {
      const error = new Error('Only the document owner can download this document');
      error.statusCode = 403;
      return next(error);
    }

    const isSharedAccess = false;

    if (document.isDeleted) {
      const error = new Error('Cannot download a deleted document. Restore it from the Recycle Bin first');
      error.statusCode = 400;
      return next(error);
    }

    if (calculateValidityStatus(document.expiryDate, document.expiryReminderDays) === 'Expired') {
      const error = new Error('This document has expired and can no longer be accessed');
      error.statusCode = 403;
      return next(error);
    }

    // Enforce document-specific access password verification
    if (document.isPasswordProtected) {
      const accessToken = req.headers['x-document-access-token'];

      if (!accessToken) {
        const error = new Error('Document is password protected. Please verify the document password first');
        error.statusCode = 403;
        return next(error);
      }

      const isTokenValid = verifyDocumentAccessToken(
        accessToken,
        req.user._id,
        document._id,
        document.accessPasswordVersion || 0
      );

      if (!isTokenValid) {
        const error = new Error('Invalid or expired document access token. Please verify the document password again');
        error.statusCode = 403;
        return next(error);
      }
    }

    const filePath = getSafeFilePath(document.storageName);
    if (!filePath) {
      const error = new Error('Invalid stored filename');
      error.statusCode = 400;
      return next(error);
    }

    let fileStats;
    try {
      fileStats = await fs.promises.stat(filePath);
    } catch (err) {
      if (err.code === 'ENOENT') {
        const error = new Error('File not found in storage');
        error.statusCode = 404;
        return next(error);
      }
      const error = new Error('Unable to access file in storage');
      error.statusCode = 500;
      return next(error);
    }

    const safeDownloadName = path.basename(document.originalName).replace(/["\r\n]/g, '_');

    res.setHeader('Content-Type', document.mimeType);
    res.setHeader('Content-Length', fileStats.size);
    res.setHeader('Content-Disposition', `attachment; filename="${safeDownloadName}"`);

    const readStream = fs.createReadStream(filePath);
    await pipeline(readStream, res);

    // Record only after the full stream download succeeds
    await recordActivity({
      documentId: document._id,
      documentName: document.originalName,
      documentOwnerId: document.owner,
      userId: req.user._id,
      action: isSharedAccess ? 'SHARED_DOCUMENT_DOWNLOADED' : 'DOWNLOAD',
      details: isSharedAccess
        ? `${req.user.email} downloaded shared document "${document.originalName}"`
        : `Downloaded "${document.originalName}"`,
      metadata: {
        mimeType: document.mimeType,
        size: fileStats.size,
      },
    });
  } catch (error) {
    if (!res.headersSent) {
      next(error);
    } else {
      console.error(`[ERROR] Download stream interrupted: ${error.message}`);
    }
  }
};

// PUT /api/documents/:id - Update allowed metadata only (originalName, active docs only)
const updateDocument = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      const error = new Error('Invalid document ID');
      error.statusCode = 400;
      return next(error);
    }

    const document = await Document.findById(req.params.id);

    if (!document) {
      const error = new Error('Document not found');
      error.statusCode = 404;
      return next(error);
    }

    if (!canAccessDocument(document, req.user)) {
      const error = new Error('Access forbidden: you do not own this document');
      error.statusCode = 403;
      return next(error);
    }

    if (document.isDeleted) {
      const error = new Error('Cannot rename a deleted document. Restore it from the Recycle Bin first');
      error.statusCode = 400;
      return next(error);
    }

    const originalName = req.body && req.body.originalName;

    if (typeof originalName !== 'string' || originalName.trim() === '') {
      const error = new Error('originalName is required and must be a non-empty string');
      error.statusCode = 400;
      return next(error);
    }

    const nameCheck = sanitizeOriginalFilename(originalName);
    if (!nameCheck.valid) {
      const error = new Error(nameCheck.error);
      error.statusCode = 400;
      return next(error);
    }

    const previousName = document.originalName;
    const newName = nameCheck.originalName;
    const oldExt = path.extname(previousName).toLowerCase();
    const newExt = path.extname(newName).toLowerCase();

    if (oldExt && newExt !== oldExt) {
      const error = new Error(`Cannot change file extension while renaming (expected ${oldExt}).`);
      error.statusCode = 400;
      return next(error);
    }

    // Only allow updating originalName; ignore owner, storageName, size, isDeleted, etc.
    document.originalName = newName;
    await document.save();

    const responseBody = {
      success: true,
      message: 'Document updated successfully',
      data: formatDocumentResponse(document),
    };

    if (previousName !== newName) {
      const logResult = await recordActivity({
        documentId: document._id,
        documentName: newName,
        documentOwnerId: document.owner,
        userId: req.user._id,
        action: 'RENAME',
        details: `Renamed from "${previousName}" to "${newName}"`,
        metadata: { previousName, newName },
      });

      if (!logResult.recorded) {
        responseBody.activityRecorded = false;
        responseBody.warning = 'Document renamed, but activity history could not be recorded.';
      }
    }

    res.status(200).json(responseBody);
  } catch (error) {
    next(error);
  }
};

// PUT /api/documents/:id/favourite - Star or unstar the owner's active document (idempotent)
const updateDocumentFavourite = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      const error = new Error('Invalid document ID');
      error.statusCode = 400;
      return next(error);
    }

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      const error = new Error('Request body must be a JSON object');
      error.statusCode = 400;
      return next(error);
    }

    const { isFavourite } = req.body;
    if (typeof isFavourite !== 'boolean') {
      const error = new Error('isFavourite must be a boolean');
      error.statusCode = 400;
      return next(error);
    }

    const document = await Document.findById(req.params.id);

    if (!document) {
      const error = new Error('Document not found');
      error.statusCode = 404;
      return next(error);
    }

    // Favourites are private: only the document owner can star/unstar their document
    if (document.owner.toString() !== req.user._id.toString()) {
      const error = new Error('Only the document owner can favourite this document');
      error.statusCode = 403;
      return next(error);
    }

    if (document.isDeleted) {
      const error = new Error('Cannot favourite a deleted document. Restore it from the Recycle Bin first');
      error.statusCode = 400;
      return next(error);
    }

    if (Boolean(document.isFavourite) !== isFavourite) {
      document.isFavourite = isFavourite;
      await document.save();
    }

    res.status(200).json({
      success: true,
      message: isFavourite ? 'Added to favourites' : 'Removed from favourites',
      data: formatDocumentResponse(document),
    });
  } catch (error) {
    next(error);
  }
};

// PUT /api/documents/:id/expiry - Add, update, or remove expiryDate & reminderDays
const updateDocumentExpiry = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      const error = new Error('Invalid document ID');
      error.statusCode = 400;
      return next(error);
    }

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      const error = new Error('Request body must be a JSON object');
      error.statusCode = 400;
      return next(error);
    }

    const hasExpiryDate = Object.prototype.hasOwnProperty.call(req.body, 'expiryDate');
    const hasReminderDays = Object.prototype.hasOwnProperty.call(req.body, 'expiryReminderDays');

    if (!hasExpiryDate && !hasReminderDays) {
      const error = new Error('Provide expiryDate and/or expiryReminderDays to update');
      error.statusCode = 400;
      return next(error);
    }

    const document = await Document.findById(req.params.id);

    if (!document) {
      const error = new Error('Document not found');
      error.statusCode = 404;
      return next(error);
    }

    if (!canAccessDocument(document, req.user)) {
      const error = new Error('Access forbidden: you do not own this document');
      error.statusCode = 403;
      return next(error);
    }

    if (document.isDeleted) {
      const error = new Error('Cannot update expiry for a deleted document. Restore it from the Recycle Bin first');
      error.statusCode = 400;
      return next(error);
    }

    const previousExpiryStr = document.expiryDate
      ? document.expiryDate.toISOString().slice(0, 10)
      : null;
    const previousReminderDays =
      typeof document.expiryReminderDays === 'number'
        ? document.expiryReminderDays
        : DEFAULT_REMINDER_DAYS;

    if (hasExpiryDate) {
      const parsedExpiry = parseExpiryDate(req.body.expiryDate);
      if (!parsedExpiry.valid) {
        const error = new Error('Invalid expiryDate. Use a valid YYYY-MM-DD calendar date or null to remove it');
        error.statusCode = 400;
        return next(error);
      }
      if (parsedExpiry.date && parsedExpiry.date.getTime() < getTodayUTC().getTime()) {
        const error = new Error('Expiry date cannot be in the past');
        error.statusCode = 400;
        return next(error);
      }
      document.expiryDate = parsedExpiry.date;
    }

    if (hasReminderDays) {
      if (req.body.expiryReminderDays === null || req.body.expiryReminderDays === '') {
        document.expiryReminderDays = DEFAULT_REMINDER_DAYS;
      } else {
        const parsedReminder = parseReminderDays(req.body.expiryReminderDays);
        if (!parsedReminder.valid) {
          const error = new Error(
            `expiryReminderDays must be an integer between ${MIN_REMINDER_DAYS} and ${MAX_REMINDER_DAYS}`
          );
          error.statusCode = 400;
          return next(error);
        }
        document.expiryReminderDays = parsedReminder.days;
      }
    }

    const newExpiryStr = document.expiryDate
      ? document.expiryDate.toISOString().slice(0, 10)
      : null;
    const newReminderDays = document.expiryReminderDays;

    const expiryChanged = previousExpiryStr !== newExpiryStr;
    const reminderChanged = previousReminderDays !== newReminderDays;

    await document.save();

    const responseBody = {
      success: true,
      message: 'Document expiry updated successfully',
      data: formatDocumentResponse(document),
    };

    // Only record an activity if a value actually changed
    if (expiryChanged || reminderChanged) {
      const parts = [];
      if (expiryChanged) {
        parts.push(
          newExpiryStr === null
            ? `Removed expiry date (was ${previousExpiryStr})`
            : previousExpiryStr === null
              ? `Set expiry date to ${newExpiryStr}`
              : `Changed expiry date from ${previousExpiryStr} to ${newExpiryStr}`
        );
      }
      if (reminderChanged) {
        parts.push(`Reminder window changed from ${previousReminderDays} to ${newReminderDays} days`);
      }

      const logResult = await recordActivity({
        documentId: document._id,
        documentName: document.originalName,
        documentOwnerId: document.owner,
        userId: req.user._id,
        action: 'UPDATE_EXPIRY',
        details: parts.join('. '),
        metadata: {
          previousExpiryDate: previousExpiryStr,
          newExpiryDate: newExpiryStr,
          previousReminderDays,
          newReminderDays,
        },
      });

      if (!logResult.recorded) {
        responseBody.activityRecorded = false;
        responseBody.warning = 'Expiry updated, but activity history could not be recorded.';
      }
    }

    res.status(200).json(responseBody);
  } catch (error) {
    next(error);
  }
};

// DELETE /api/documents/:id - Soft delete (move to Recycle Bin, keep physical file)
const deleteDocument = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      const error = new Error('Invalid document ID');
      error.statusCode = 400;
      return next(error);
    }

    const document = await Document.findById(req.params.id);

    if (!document) {
      const error = new Error('Document not found');
      error.statusCode = 404;
      return next(error);
    }

    if (!canAccessDocument(document, req.user)) {
      const error = new Error('Access forbidden: you do not own this document');
      error.statusCode = 403;
      return next(error);
    }

    if (document.isDeleted) {
      const error = new Error('Document is already in the Recycle Bin');
      error.statusCode = 400;
      return next(error);
    }

    // Atomic conditional update protects against simultaneous delete requests
    const updated = await Document.findOneAndUpdate(
      { _id: document._id, isDeleted: { $ne: true } },
      {
        $set: {
          isDeleted: true,
          deletedAt: new Date(),
          deletedBy: req.user._id,
        },
      },
      { new: true }
    );

    if (!updated) {
      const error = new Error('Document is already in the Recycle Bin');
      error.statusCode = 400;
      return next(error);
    }

    const logResult = await recordActivity({
      documentId: updated._id,
      documentName: updated.originalName,
      documentOwnerId: updated.owner,
      userId: req.user._id,
      action: 'DELETE',
      details: `Moved "${updated.originalName}" to Recycle Bin`,
    });

    const responseBody = {
      success: true,
      message: 'Document moved to Recycle Bin',
      data: formatDocumentResponse(updated),
    };
    if (!logResult.recorded) {
      responseBody.activityRecorded = false;
      responseBody.warning = 'Document moved to Recycle Bin, but activity history could not be recorded.';
    }

    res.status(200).json(responseBody);
  } catch (error) {
    next(error);
  }
};

// PUT /api/documents/:id/restore - Restore a deleted document from Recycle Bin
const restoreDocument = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      const error = new Error('Invalid document ID');
      error.statusCode = 400;
      return next(error);
    }

    const document = await Document.findById(req.params.id);

    if (!document) {
      const error = new Error('Document not found');
      error.statusCode = 404;
      return next(error);
    }

    if (!canAccessDocument(document, req.user)) {
      const error = new Error('Access forbidden: you do not own this document');
      error.statusCode = 403;
      return next(error);
    }

    if (!document.isDeleted) {
      const error = new Error('Document is not in the Recycle Bin');
      error.statusCode = 400;
      return next(error);
    }

    const filePath = getSafeFilePath(document.storageName);
    if (!filePath) {
      const error = new Error('Cannot restore document: invalid stored filename');
      error.statusCode = 400;
      return next(error);
    }

    // Verify the physical file still exists before restoring
    try {
      await fs.promises.stat(filePath);
    } catch (err) {
      if (err.code === 'ENOENT') {
        const error = new Error('Cannot restore document: file is missing from storage');
        error.statusCode = 404;
        return next(error);
      }
      const error = new Error('Unable to access file in storage');
      error.statusCode = 500;
      return next(error);
    }

    // Atomic conditional update protects against simultaneous restore requests
    const restored = await Document.findOneAndUpdate(
      { _id: document._id, isDeleted: true },
      {
        $set: {
          isDeleted: false,
          deletedAt: null,
          deletedBy: null,
        },
      },
      { new: true }
    );

    if (!restored) {
      const error = new Error('Document is not in the Recycle Bin');
      error.statusCode = 400;
      return next(error);
    }

    const logResult = await recordActivity({
      documentId: restored._id,
      documentName: restored.originalName,
      documentOwnerId: restored.owner,
      userId: req.user._id,
      action: 'RESTORE',
      details: `Restored "${restored.originalName}" from Recycle Bin`,
    });

    const responseBody = {
      success: true,
      message: 'Document restored successfully',
      data: formatDocumentResponse(restored),
    };
    if (!logResult.recorded) {
      responseBody.activityRecorded = false;
      responseBody.warning = 'Document restored, but activity history could not be recorded.';
    }

    res.status(200).json(responseBody);
  } catch (error) {
    next(error);
  }
};

// DELETE /api/documents/:id/permanent - Permanently delete physical file and metadata
const permanentlyDeleteDocument = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      const error = new Error('Invalid document ID');
      error.statusCode = 400;
      return next(error);
    }

    const document = await Document.findById(req.params.id);

    if (!document) {
      const error = new Error('Document not found');
      error.statusCode = 404;
      return next(error);
    }

    if (!canAccessDocument(document, req.user)) {
      const error = new Error('Access forbidden: you do not own this document');
      error.statusCode = 403;
      return next(error);
    }

    if (!document.isDeleted) {
      const error = new Error('Move the document to the Recycle Bin before permanently deleting it');
      error.statusCode = 400;
      return next(error);
    }

    const filePath = getSafeFilePath(document.storageName);
    if (!filePath) {
      const error = new Error('Invalid stored filename; cannot safely delete file');
      error.statusCode = 400;
      return next(error);
    }

    // Step 1: Delete physical file first (so if FS fails, DB record stays intact for retry)
    try {
      const fileResult = await removeFileIfExists(filePath);
      if (fileResult.missing) {
        console.warn(`[WARN] Physical file already missing during permanent delete for document ${document._id}`);
      }
    } catch (fsError) {
      console.error(`[ERROR] Filesystem delete failed for document ${document._id}: ${fsError.code || fsError.message}`);
      const error = new Error('Failed to delete file from storage. Document was kept in Recycle Bin so you can retry');
      error.statusCode = 500;
      return next(error);
    }

    // Step 2: Record PERMANENT_DELETE before removing the document metadata so history survives
    const logResult = await recordActivity({
      documentId: document._id,
      documentName: document.originalName,
      documentOwnerId: document.owner,
      userId: req.user._id,
      action: 'PERMANENT_DELETE',
      details: `Permanently deleted "${document.originalName}"`,
    });

    // Step 3: Delete MongoDB metadata atomically (only if still in Recycle Bin)
    let deletedRecord;
    try {
      deletedRecord = await Document.findOneAndDelete({
        _id: document._id,
        isDeleted: true,
      });
    } catch (dbError) {
      // Remove the just-created PERMANENT_DELETE record so a failed deletion leaves no false record
      if (logResult.recorded && logResult.activity) {
        await DocumentActivity.deleteOne({ _id: logResult.activity._id }).catch(() => {});
      }
      console.error(`[ERROR] Metadata delete failed after file removal for document ${document._id}: ${dbError.message}`);
      const error = new Error('File was removed from storage, but failed to delete document metadata. Retry permanent deletion to clean up the record');
      error.statusCode = 500;
      return next(error);
    }

    if (!deletedRecord) {
      // Remove duplicate activity created by a losing concurrent permanent-delete request
      if (logResult.recorded && logResult.activity) {
        await DocumentActivity.deleteOne({ _id: logResult.activity._id }).catch(() => {});
      }
      const error = new Error('Document is no longer in the Recycle Bin');
      error.statusCode = 404;
      return next(error);
    }

    // Clean up any lingering share records pointing to the purged document
    // (DocumentActivity records are intentionally preserved)
    await DocumentShare.deleteMany({ documentId: deletedRecord._id }).catch((shareErr) => {
      console.error(`[ERROR] Share cleanup failed for purged document ${deletedRecord._id}: ${shareErr.message}`);
    });

    const responseBody = {
      success: true,
      message: 'Document permanently deleted',
      data: { id: deletedRecord._id },
    };
    if (!logResult.recorded) {
      responseBody.activityRecorded = false;
      responseBody.warning = 'Document permanently deleted, but activity history could not be recorded.';
    }

    res.status(200).json(responseBody);
  } catch (error) {
    next(error);
  }
};

// GET /api/documents/:id/activity - Activity history for one document (active, deleted, or purged)
const getDocumentActivity = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      const error = new Error('Invalid document ID');
      error.statusCode = 400;
      return next(error);
    }

    const { page, limit, error: pageError } = parsePagination(req.query);
    if (pageError) {
      return next(pageError);
    }

    const document = await Document.findById(req.params.id);

    if (document) {
      if (!canAccessDocument(document, req.user)) {
        const error = new Error('Access forbidden: you do not own this document');
        error.statusCode = 403;
        return next(error);
      }
    } else {
      // Document may have been permanently deleted — check preserved activity records
      const sampleActivity = await DocumentActivity.findOne({ documentId: req.params.id });
      if (!sampleActivity) {
        const error = new Error('Document not found');
        error.statusCode = 404;
        return next(error);
      }

      const isOwner =
        sampleActivity.documentOwnerId &&
        sampleActivity.documentOwnerId.toString() === req.user._id.toString();

      if (req.user.role !== 'admin' && !isOwner) {
        const error = new Error('Access forbidden: you do not own this document');
        error.statusCode = 403;
        return next(error);
      }
    }

    const filter = { documentId: req.params.id };
    const skip = (page - 1) * limit;
    const totalActivities = await DocumentActivity.countDocuments(filter);
    const totalPages = Math.ceil(totalActivities / limit);
    const activities = await DocumentActivity.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .populate('userId', 'name email role');

    res.status(200).json({
      success: true,
      message: 'Document activity fetched successfully',
      data: {
        activities: activities.map(formatActivityResponse),
        pagination: {
          currentPage: page,
          totalPages,
          totalActivities,
          limit,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

// GET /api/documents/activity/me - Logged-in user's activity across their own documents
const getMyActivity = async (req, res, next) => {
  try {
    const { page, limit, error: pageError } = parsePagination(req.query);
    if (pageError) {
      return next(pageError);
    }

    const filter = { documentOwnerId: req.user._id };
    const skip = (page - 1) * limit;
    const totalActivities = await DocumentActivity.countDocuments(filter);
    const totalPages = Math.ceil(totalActivities / limit);
    const activities = await DocumentActivity.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .populate('userId', 'name email role');

    res.status(200).json({
      success: true,
      message: 'Activity history fetched successfully',
      data: {
        activities: activities.map(formatActivityResponse),
        pagination: {
          currentPage: page,
          totalPages,
          totalActivities,
          limit,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

// POST /api/documents/:id/password - Enable password protection on a document
const enableDocumentPassword = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      const error = new Error('Invalid document ID');
      error.statusCode = 400;
      return next(error);
    }

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      const error = new Error('Request body must be a JSON object');
      error.statusCode = 400;
      return next(error);
    }

    const passwordError = validateAccessPassword(req.body.password);
    if (passwordError) {
      const error = new Error(passwordError);
      error.statusCode = 400;
      return next(error);
    }

    const document = await Document.findById(req.params.id);

    if (!document) {
      const error = new Error('Document not found');
      error.statusCode = 404;
      return next(error);
    }

    if (document.owner.toString() !== req.user._id.toString()) {
      const error = new Error('Only the document owner can enable password protection');
      error.statusCode = 403;
      return next(error);
    }

    if (document.isDeleted) {
      const error = new Error('Cannot enable password protection on a deleted document');
      error.statusCode = 400;
      return next(error);
    }

    if (document.isPasswordProtected) {
      const error = new Error('Password protection is already enabled on this document');
      error.statusCode = 400;
      return next(error);
    }

    const hashedPassword = await bcrypt.hash(req.body.password, 10);

    const updated = await Document.findOneAndUpdate(
      {
        _id: document._id,
        isDeleted: { $ne: true },
        isPasswordProtected: { $ne: true },
      },
      {
        $set: {
          isPasswordProtected: true,
          accessPassword: hashedPassword,
        },
        $inc: { accessPasswordVersion: 1 },
      },
      { new: true }
    );

    if (!updated) {
      const error = new Error('Password protection is already enabled on this document');
      error.statusCode = 400;
      return next(error);
    }

    const logResult = await recordActivity({
      documentId: updated._id,
      documentName: updated.originalName,
      documentOwnerId: updated.owner,
      userId: req.user._id,
      action: 'PASSWORD_PROTECTION_ENABLED',
      details: `Enabled password protection on "${updated.originalName}"`,
    });

    const responseBody = {
      success: true,
      message: 'Password protection enabled successfully',
      data: formatDocumentResponse(updated),
    };
    if (!logResult.recorded) {
      responseBody.activityRecorded = false;
      responseBody.warning = 'Password protection enabled, but activity history could not be recorded.';
    }

    res.status(200).json(responseBody);
  } catch (error) {
    next(error);
  }
};

// PUT /api/documents/:id/password - Change an existing document password
const changeDocumentPassword = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      const error = new Error('Invalid document ID');
      error.statusCode = 400;
      return next(error);
    }

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      const error = new Error('Request body must be a JSON object');
      error.statusCode = 400;
      return next(error);
    }

    const passwordError = validateAccessPassword(req.body.password);
    if (passwordError) {
      const error = new Error(passwordError);
      error.statusCode = 400;
      return next(error);
    }

    const document = await Document.findById(req.params.id);

    if (!document) {
      const error = new Error('Document not found');
      error.statusCode = 404;
      return next(error);
    }

    if (document.owner.toString() !== req.user._id.toString()) {
      const error = new Error('Only the document owner can change the document password');
      error.statusCode = 403;
      return next(error);
    }

    if (document.isDeleted) {
      const error = new Error('Cannot change password on a deleted document');
      error.statusCode = 400;
      return next(error);
    }

    if (!document.isPasswordProtected) {
      const error = new Error('Password protection is not enabled on this document');
      error.statusCode = 400;
      return next(error);
    }

    const hashedPassword = await bcrypt.hash(req.body.password, 10);

    // Incrementing accessPasswordVersion invalidates previously issued access tokens
    const updated = await Document.findOneAndUpdate(
      {
        _id: document._id,
        isDeleted: { $ne: true },
        isPasswordProtected: true,
      },
      {
        $set: { accessPassword: hashedPassword },
        $inc: { accessPasswordVersion: 1 },
      },
      { new: true }
    );

    if (!updated) {
      const error = new Error('Password protection is not enabled on this document');
      error.statusCode = 400;
      return next(error);
    }

    const logResult = await recordActivity({
      documentId: updated._id,
      documentName: updated.originalName,
      documentOwnerId: updated.owner,
      userId: req.user._id,
      action: 'PASSWORD_CHANGED',
      details: `Changed access password on "${updated.originalName}"`,
    });

    const responseBody = {
      success: true,
      message: 'Document password changed successfully',
      data: formatDocumentResponse(updated),
    };
    if (!logResult.recorded) {
      responseBody.activityRecorded = false;
      responseBody.warning = 'Password changed, but activity history could not be recorded.';
    }

    res.status(200).json(responseBody);
  } catch (error) {
    next(error);
  }
};

// DELETE /api/documents/:id/password - Remove password protection from a document
const removeDocumentPassword = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      const error = new Error('Invalid document ID');
      error.statusCode = 400;
      return next(error);
    }

    const document = await Document.findById(req.params.id);

    if (!document) {
      const error = new Error('Document not found');
      error.statusCode = 404;
      return next(error);
    }

    if (document.owner.toString() !== req.user._id.toString()) {
      const error = new Error('Only the document owner can remove password protection');
      error.statusCode = 403;
      return next(error);
    }

    if (document.isDeleted) {
      const error = new Error('Cannot remove password protection from a deleted document');
      error.statusCode = 400;
      return next(error);
    }

    if (!document.isPasswordProtected) {
      const error = new Error('Password protection is not enabled on this document');
      error.statusCode = 400;
      return next(error);
    }

    const updated = await Document.findOneAndUpdate(
      {
        _id: document._id,
        isDeleted: { $ne: true },
        isPasswordProtected: true,
      },
      {
        $set: {
          isPasswordProtected: false,
          accessPassword: null,
        },
        $inc: { accessPasswordVersion: 1 },
      },
      { new: true }
    );

    if (!updated) {
      const error = new Error('Password protection is not enabled on this document');
      error.statusCode = 400;
      return next(error);
    }

    const logResult = await recordActivity({
      documentId: updated._id,
      documentName: updated.originalName,
      documentOwnerId: updated.owner,
      userId: req.user._id,
      action: 'PASSWORD_PROTECTION_REMOVED',
      details: `Removed password protection from "${updated.originalName}"`,
    });

    const responseBody = {
      success: true,
      message: 'Password protection removed successfully',
      data: formatDocumentResponse(updated),
    };
    if (!logResult.recorded) {
      responseBody.activityRecorded = false;
      responseBody.warning = 'Password protection removed, but activity history could not be recorded.';
    }

    res.status(200).json(responseBody);
  } catch (error) {
    next(error);
  }
};

// POST /api/documents/:id/verify-password - Verify document password & issue short-lived access token
const verifyDocumentPassword = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      const error = new Error('Invalid document ID');
      error.statusCode = 400;
      return next(error);
    }

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      const error = new Error('Request body must be a JSON object');
      error.statusCode = 400;
      return next(error);
    }

    const password = req.body.password;
    if (typeof password !== 'string' || password === '') {
      const error = new Error('Document password is required');
      error.statusCode = 400;
      return next(error);
    }

    const document = await Document.findById(req.params.id).select(
      '+accessPassword +accessPasswordVersion'
    );

    if (!document) {
      const error = new Error('Document not found');
      error.statusCode = 404;
      return next(error);
    }

    if (!canAccessDocument(document, req.user)) {
      const shareCheck = await getActiveShareForUser(document._id, req.user._id);
      if (!shareCheck.allowed) {
        const error = new Error(shareCheck.message);
        error.statusCode = 403;
        return next(error);
      }
    }

    if (document.isDeleted) {
      const error = new Error('Cannot access a deleted document. Restore it from the Recycle Bin first');
      error.statusCode = 400;
      return next(error);
    }

    if (!document.isPasswordProtected || !document.accessPassword) {
      const error = new Error('This document is not password protected');
      error.statusCode = 400;
      return next(error);
    }

    const isMatch = await bcrypt.compare(password, document.accessPassword);

    if (!isMatch) {
      const error = new Error('incorrect password try again');
      error.statusCode = 401;
      return next(error);
    }

    const accessToken = generateDocumentAccessToken(
      req.user._id,
      document._id,
      document.accessPasswordVersion || 0
    );

    res.status(200).json({
      success: true,
      message: 'Document password verified',
      data: {
        accessToken,
        expiresIn: '10m',
      },
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  uploadDocument,
  bulkUploadDocuments,
  listDocuments,
  listTrashDocuments,
  getDocumentById,
  viewDocument,
  downloadDocument,
  updateDocument,
  updateDocumentFavourite,
  updateDocumentExpiry,
  deleteDocument,
  restoreDocument,
  permanentlyDeleteDocument,
  getDocumentActivity,
  getMyActivity,
  enableDocumentPassword,
  changeDocumentPassword,
  removeDocumentPassword,
  verifyDocumentPassword,
  missingDocumentId,
};
