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
const { generateDocumentAccessToken, verifyDocumentAccessToken } = require('../utils/token');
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
const MAX_USER_DOCUMENTS = 20; // Maximum total documents a user can store in SecureDocs
const VIEWABLE_MIME_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'text/plain',
];
const MIN_ACCESS_PASSWORD_LENGTH = 6;
const MAX_ACCESS_PASSWORD_BYTES = 72; // bcrypt hashes at most 72 UTF-8 bytes

const createError = (message, statusCode) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

const isJsonObject = (body) => Boolean(body && typeof body === 'object' && !Array.isArray(body));
const isOwner = (document, user) => document.owner.toString() === user._id.toString();

const respondWithActivity = (res, statusCode, message, data, logResult, warning) => {
  const responseBody = { success: true, message, data };
  if (logResult && !logResult.recorded) {
    responseBody.activityRecorded = false;
    responseBody.warning = warning;
  }
  return res.status(statusCode).json(responseBody);
};

// Loads a document by ID and enforces owner-only access (plus optional active/deleted checks)
const findOwnerDocument = async (
  id,
  user,
  {
    select = '',
    forbiddenMessage = 'Access forbidden: you do not own this document',
    deletedMessage = null,
    notDeletedMessage = null,
  } = {}
) => {
  if (!isValidObjectId(id)) {
    return { error: createError('Invalid document ID', 400) };
  }

  const query = Document.findById(id);
  const document = await (select ? query.select(select) : query);
  if (!document) {
    return { error: createError('Document not found', 404) };
  }

  if (!isOwner(document, user)) {
    return { error: createError(forbiddenMessage, 403) };
  }

  if (deletedMessage && document.isDeleted) {
    return { error: createError(deletedMessage, 400) };
  }

  if (notDeletedMessage && !document.isDeleted) {
    return { error: createError(notDeletedMessage, 400) };
  }

  return { document };
};

// Checks whether a non-owner has an accepted, non-expired share
const getActiveShareForUser = async (documentId, userId) => {
  const share = await DocumentShare.findOne({
    documentId,
    recipientId: userId,
    status: 'accepted',
  });

  if (!share) {
    return {
      allowed: false,
      share: null,
      message: 'Access forbidden: you do not have access to this document',
    };
  }

  if (share.expiresAt && new Date(share.expiresAt).getTime() <= Date.now()) {
    return { allowed: false, share, message: 'Sharing access has expired' };
  }

  return { allowed: true, share, message: null };
};

// Enforces short-lived document access token when password protection is enabled
const verifyProtectedDocumentAccess = (document, req) => {
  if (!document.isPasswordProtected) return null;

  const accessToken = req.headers['x-document-access-token'];
  if (!accessToken) {
    return createError('Document is password protected. Please verify the document password first', 403);
  }

  const isTokenValid = verifyDocumentAccessToken(
    accessToken,
    req.user._id,
    document._id,
    document.accessPasswordVersion || 0
  );
  if (!isTokenValid) {
    return createError(
      'Invalid or expired document access token. Please verify the document password again',
      403
    );
  }

  return null;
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
  return resolvedPath.startsWith(resolvedStorageDir + path.sep) ? resolvedPath : null;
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

// Streams a Busboy file directly to disk while computing SHA-256 and capturing magic bytes
const streamFileToDisk = (fileStream, filePath, onLimit) => {
  let size = 0;
  let headBytes = 0;
  const hash = crypto.createHash('sha256');
  const headChunks = [];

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

  if (onLimit) fileStream.on('limit', onLimit);

  const writeStream = fs.createWriteStream(filePath);
  return pipeline(fileStream, writeStream).then(() => ({
    size,
    contentHash: hash.digest('hex'),
    headBuffer: Buffer.concat(headChunks),
  }));
};

// Resolves and stats the physical file inside storage/
const getExistingStorageFile = async (storageName) => {
  const filePath = getSafeFilePath(storageName);
  if (!filePath) {
    return { error: createError('Invalid stored filename', 400) };
  }

  try {
    const stats = await fs.promises.stat(filePath);
    return { filePath, stats };
  } catch (err) {
    if (err.code === 'ENOENT') {
      return { error: createError('File not found in storage', 404) };
    }
    return { error: createError('Unable to access file in storage', 500) };
  }
};

// Parses and validates page & limit query params
const parsePagination = (query) => {
  const page = query.page === undefined ? 1 : Number(query.page);
  const limit = query.limit === undefined ? 10 : Number(query.limit);

  if (!Number.isInteger(page) || page < 1) {
    return { error: createError('page must be a positive integer', 400) };
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return { error: createError('limit must be an integer between 1 and 100', 400) };
  }
  return { page, limit };
};

// Parses and validates sortBy & order query params
const parseSort = (query, allowedFields, defaultField) => {
  const sortBy = query.sortBy || defaultField;
  const order = (query.order || 'desc').toLowerCase();

  if (!allowedFields.includes(sortBy)) {
    return {
      error: createError(`Invalid sortBy field. Allowed values: ${allowedFields.join(', ')}`, 400),
    };
  }
  if (order !== 'asc' && order !== 'desc') {
    return { error: createError('Invalid order. Allowed values: asc, desc', 400) };
  }
  return { sortOptions: { [sortBy]: order === 'asc' ? 1 : -1 } };
};

// Used when a client calls a document-ID endpoint without providing an ID
const missingDocumentId = (req, res, next) => {
  next(createError('Document ID is required', 400));
};

// Finds an existing document owned by the same user with identical SHA-256 content (active first)
const findUserDuplicateByHash = async (ownerId, contentHash) => {
  if (!contentHash) return null;

  const activeMatch = await Document.findOne({
    owner: ownerId,
    contentHash,
    isDeleted: { $ne: true },
  })
    .sort({ createdAt: -1 })
    .select('originalName isDeleted createdAt');

  if (activeMatch) return activeMatch;

  return Document.findOne({ owner: ownerId, contentHash, isDeleted: true })
    .sort({ deletedAt: -1, createdAt: -1 })
    .select('originalName isDeleted createdAt');
};

// POST /api/documents/upload - Stream one uploaded file to storage/ and save metadata
const uploadDocument = async (req, res, next) => {
  const contentType = req.headers['content-type'] || '';
  if (!contentType.includes('multipart/form-data')) {
    return next(createError('Content-Type must be multipart/form-data', 400));
  }

  try {
    await fs.promises.mkdir(STORAGE_DIR, { recursive: true });
  } catch (error) {
    return next(error);
  }

  let busboy;
  try {
    busboy = Busboy({ headers: req.headers, limits: { files: 1, fileSize: MAX_FILE_SIZE } });
  } catch (error) {
    error.statusCode = 400;
    return next(error);
  }

  let fileReceived = false;
  let fileTooLarge = false;
  let earlyValidationError = null;
  let activeFileStream = null;
  let savedFilePath = null;
  let pendingInfo = null;
  let uploadPromise = null;
  let handled = false;
  let rawExpiryDate;
  let rawReminderDays;
  let rawAccessPassword;
  let confirmDuplicate = false;

  const fail = async (error) => {
    if (handled) return;
    handled = true;

    if (activeFileStream && !activeFileStream.destroyed) activeFileStream.destroy(error);
    if (uploadPromise) await uploadPromise.catch(() => {});
    if (savedFilePath) await removeFileIfExists(savedFilePath).catch(() => {});
    next(error);
  };

  busboy.on('field', (fieldname, value) => {
    if (fieldname === 'expiryDate') rawExpiryDate = value;
    else if (fieldname === 'expiryReminderDays') rawReminderDays = value;
    else if (fieldname === 'accessPassword') rawAccessPassword = value;
    else if (fieldname === 'confirmDuplicate') {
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

    pendingInfo = {
      originalName: nameCheck.originalName,
      ext: typeCheck.ext,
      storageName,
      mimeType: typeCheck.mimeType,
    };

    uploadPromise = streamFileToDisk(fileStream, savedFilePath, () => {
      fileTooLarge = true;
    });
    uploadPromise.catch(() => {}); // Prevent unhandled rejection; awaited in 'finish' or 'fail'
  });

  busboy.on('error', async (error) => {
    error.statusCode = error.statusCode || 400;
    await fail(error);
  });

  busboy.on('finish', async () => {
    if (handled) return;

    if (!fileReceived) return fail(createError('No file uploaded. Send one file using form-data', 400));
    if (earlyValidationError) return fail(createError(earlyValidationError, 400));
    if (fileTooLarge) return fail(createError('File exceeds the 10 MB limit.', 413));

    const parsedExpiry = parseExpiryDate(rawExpiryDate);
    if (!parsedExpiry.valid) {
      return fail(createError('Invalid expiryDate. Use a valid YYYY-MM-DD calendar date', 400));
    }
    if (parsedExpiry.date && parsedExpiry.date.getTime() < getTodayUTC().getTime()) {
      return fail(createError('Expiry date cannot be in the past', 400));
    }

    const parsedReminder = parseReminderDays(rawReminderDays);
    if (!parsedReminder.valid) {
      return fail(
        createError(`expiryReminderDays must be an integer between ${MIN_REMINDER_DAYS} and ${MAX_REMINDER_DAYS}`, 400)
      );
    }

    const hasPasswordInput = rawAccessPassword !== undefined && rawAccessPassword !== '';
    if (hasPasswordInput) {
      const passwordError = validateAccessPassword(rawAccessPassword);
      if (passwordError) return fail(createError(passwordError, 400));
    }

    try {
      const { size, contentHash, headBuffer } = await uploadPromise;

      if (size === 0) return fail(createError('Empty files (0 bytes) cannot be uploaded.', 400));

      const signatureCheck = verifyFileSignature(pendingInfo.ext, headBuffer);
      if (!signatureCheck.valid) return fail(createError(signatureCheck.error, 400));

      if (!confirmDuplicate) {
        const existing = await findUserDuplicateByHash(req.user._id, contentHash);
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

      // Enforce total per-user limit (active + Recycle Bin documents)
      const userDocCount = await Document.countDocuments({ owner: req.user._id });
      if (userDocCount >= MAX_USER_DOCUMENTS) {
        return fail(createError('20 files limit is exceeded', 400));
      }

      const hashedAccessPassword = hasPasswordInput
        ? await bcrypt.hash(rawAccessPassword, 10)
        : null;

      const document = await Document.create({
        originalName: pendingInfo.originalName,
        storageName: pendingInfo.storageName,
        mimeType: pendingInfo.mimeType,
        size,
        contentHash,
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

      handled = true;
      respondWithActivity(
        res,
        201,
        'Document uploaded successfully',
        formatDocumentResponse(document),
        { recorded: logResult.recorded && pwLogRecorded },
        'Document uploaded, but activity history could not be recorded.'
      );
    } catch (error) {
      await fail(error);
    }
  });

  req.on('aborted', async () => {
    await fail(createError('File upload was interrupted', 400));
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
    return next(createError('Content-Type must be multipart/form-data', 400));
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
      limits: { files: MAX_BULK_FILES, fileSize: MAX_FILE_SIZE },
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

  const abortActiveStreams = async (error) => {
    aborted = true;
    for (const stream of activeStreams) {
      if (!stream.destroyed) stream.destroy(error);
    }
    await Promise.allSettled(fileTasks);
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

    let tooLarge = false;
    activeStreams.add(fileStream);

    const task = (async () => {
      let result;
      try {
        result = await streamFileToDisk(fileStream, filePath, () => {
          tooLarge = true;
        });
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
        failed.push({ fileName: originalName, reason: 'File exceeds the 10 MB limit.' });
        return;
      }
      if (result.size === 0) {
        await removeFileIfExists(filePath).catch(() => {});
        failed.push({ fileName: originalName, reason: 'Empty files (0 bytes) cannot be uploaded.' });
        return;
      }

      const signatureCheck = verifyFileSignature(typeCheck.ext, result.headBuffer);
      if (!signatureCheck.valid) {
        await removeFileIfExists(filePath).catch(() => {});
        failed.push({ fileName: originalName, reason: signatureCheck.error });
        return;
      }

      // Defer duplicate check & DB insert until 'finish' so confirmDuplicate works regardless of field order
      pendingCandidates.push({
        originalName,
        storageName,
        filePath,
        mimeType: typeCheck.mimeType,
        size: result.size,
        contentHash: result.contentHash,
      });
    })();

    task.catch(() => {});
    fileTasks.push(task);
  });

  busboy.on('error', async (error) => {
    await abortActiveStreams(error);
    error.statusCode = error.statusCode || 400;
    sendErrorOnce(error);
  });

  req.on('aborted', async () => {
    await abortActiveStreams(new Error('Client disconnected during upload'));
  });

  req.on('error', async (error) => {
    await abortActiveStreams(error);
    sendErrorOnce(error);
  });

  busboy.on('finish', async () => {
    await Promise.allSettled(fileTasks);
    if (responded || aborted) return;

    if (totalReceived === 0) {
      return sendErrorOnce(createError('No files uploaded. Send one or more files using form-data', 400));
    }

    const existingUserDocCount = await Document.countDocuments({ owner: req.user._id });
    let remainingSlots = Math.max(0, MAX_USER_DOCUMENTS - existingUserDocCount);
    let userLimitExceeded = false;

    for (const candidate of pendingCandidates) {
      if (remainingSlots <= 0) {
        userLimitExceeded = true;
        await removeFileIfExists(candidate.filePath).catch(() => {});
        failed.push({ fileName: candidate.originalName, reason: '20 files limit is exceeded' });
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
        metadata: { mimeType: document.mimeType, size: document.size, bulkUpload: true },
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

    const onlyDuplicates = uploaded.length === 0 && duplicates.length > 0 && failed.length === 0;
    const statusCode =
      uploaded.length === 0
        ? onlyDuplicates
          ? 409
          : 400
        : failed.length > 0 || duplicates.length > 0
          ? 207
          : 201;

    const message = userLimitExceeded
      ? '20 files limit is exceeded'
      : failed.length === 0 && duplicates.length === 0
        ? 'Upload completed successfully.'
        : onlyDuplicates
          ? 'This document appears to be a duplicate.'
          : uploaded.length === 0
            ? 'Files could not be uploaded.'
            : 'Some files could not be uploaded.';

    responded = true;
    res.status(statusCode).json({
      success: uploaded.length > 0,
      code: onlyDuplicates ? 'DUPLICATE_DOCUMENT' : undefined,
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

// GET /api/documents - List user's active documents with search, filter, sort, pagination
const listDocuments = async (req, res, next) => {
  try {
    const { sortOptions, error: sortError } = parseSort(
      req.query,
      ['createdAt', 'originalName', 'size'],
      'createdAt'
    );
    if (sortError) return next(sortError);

    const { page, limit, error: pageError } = parsePagination(req.query);
    if (pageError) return next(pageError);

    // Exclude Recycle Bin documents (isDeleted: { $ne: true } supports older docs without the field)
    const filter = { owner: req.user._id, isDeleted: { $ne: true } };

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
        return next(
          createError(`Invalid validityStatus. Allowed values: ${VALID_FILTER_VALUES.join(', ')}`, 400)
        );
      }
      Object.assign(filter, buildValidityFilter(statusParam));
    }

    if (req.query.favourite !== undefined && req.query.favourite !== '') {
      const favParam = String(req.query.favourite).trim().toLowerCase();
      if (favParam !== 'true' && favParam !== 'false') {
        return next(createError('favourite must be true or false', 400));
      }
      filter.isFavourite = favParam === 'true';
    }

    const totalDocuments = await Document.countDocuments(filter);
    const documents = await Document.find(filter)
      .sort(sortOptions)
      .skip((page - 1) * limit)
      .limit(limit);

    res.status(200).json({
      success: true,
      message: 'Documents fetched successfully',
      data: {
        documents: documents.map((doc) => formatDocumentResponse(doc)),
        pagination: {
          currentPage: page,
          totalPages: Math.ceil(totalDocuments / limit),
          totalDocuments,
          limit,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

// GET /api/documents/trash - List user's deleted documents (Recycle Bin)
const listTrashDocuments = async (req, res, next) => {
  try {
    const { page, limit, error: pageError } = parsePagination(req.query);
    if (pageError) return next(pageError);

    const { sortOptions, error: sortError } = parseSort(
      req.query,
      ['deletedAt', 'originalName', 'size', 'createdAt'],
      'deletedAt'
    );
    if (sortError) return next(sortError);

    const filter = { owner: req.user._id, isDeleted: true };
    const totalDocuments = await Document.countDocuments(filter);
    const documents = await Document.find(filter)
      .sort(sortOptions)
      .skip((page - 1) * limit)
      .limit(limit);

    res.status(200).json({
      success: true,
      message: 'Recycle Bin documents fetched successfully',
      data: {
        documents: documents.map((doc) => formatDocumentResponse(doc)),
        pagination: {
          currentPage: page,
          totalPages: Math.ceil(totalDocuments / limit),
          totalDocuments,
          limit,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

// GET /api/documents/:id - Get one active document's details (owner or accepted share)
const getDocumentById = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return next(createError('Invalid document ID', 400));
    }

    const document = await Document.findById(req.params.id);
    if (!document) {
      return next(createError('Document not found', 404));
    }

    let isSharedAccess = false;
    if (!isOwner(document, req.user)) {
      const shareCheck = await getActiveShareForUser(document._id, req.user._id);
      if (!shareCheck.allowed) return next(createError(shareCheck.message, 403));
      isSharedAccess = true;
    }

    if (document.isDeleted) {
      return next(createError('Document is in the Recycle Bin', 404));
    }

    const formatted = formatDocumentResponse(document);
    if (isSharedAccess) formatted.sharedPermissions = 'view';

    res.status(200).json({
      success: true,
      message: 'Document fetched successfully',
      data: formatted,
    });
  } catch (error) {
    next(error);
  }
};

// GET /api/documents/:id/view - Stream browser-friendly document inline (owner or shared view)
const viewDocument = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return next(createError('Invalid document ID', 400));
    }

    const document = await Document.findById(req.params.id).select('+accessPasswordVersion');
    if (!document) {
      return next(createError('Document not found', 404));
    }

    let isSharedAccess = false;
    if (!isOwner(document, req.user)) {
      const shareCheck = await getActiveShareForUser(document._id, req.user._id);
      if (!shareCheck.allowed) return next(createError(shareCheck.message, 403));
      isSharedAccess = true;
    }

    if (document.isDeleted) {
      return next(createError('Cannot view a deleted document. Restore it from the Recycle Bin first', 400));
    }
    if (calculateValidityStatus(document.expiryDate, document.expiryReminderDays) === 'Expired') {
      return next(createError('This document has expired and can no longer be viewed', 403));
    }
    if (!VIEWABLE_MIME_TYPES.includes(document.mimeType)) {
      return next(createError(`Inline preview is not supported for ${document.mimeType}`, 415));
    }

    const tokenError = verifyProtectedDocumentAccess(document, req);
    if (tokenError) return next(tokenError);

    const { filePath, stats, error: fileError } = await getExistingStorageFile(document.storageName);
    if (fileError) return next(fileError);

    const safeViewName = path.basename(document.originalName).replace(/["\r\n]/g, '_');
    res.setHeader('Content-Type', document.mimeType);
    res.setHeader('Content-Length', stats.size);
    res.setHeader('Content-Disposition', `inline; filename="${safeViewName}"`);

    await pipeline(fs.createReadStream(filePath), res);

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
    if (!res.headersSent) next(error);
    else console.error(`[ERROR] View stream interrupted: ${error.message}`);
  }
};

// GET /api/documents/:id/download - Stream stored file to owner only (active & non-expired docs)
const downloadDocument = async (req, res, next) => {
  try {
    const { document, error } = await findOwnerDocument(req.params.id, req.user, {
      select: '+accessPasswordVersion',
      forbiddenMessage: 'Only the document owner can download this document',
      deletedMessage: 'Cannot download a deleted document. Restore it from the Recycle Bin first',
    });
    if (error) return next(error);

    if (calculateValidityStatus(document.expiryDate, document.expiryReminderDays) === 'Expired') {
      return next(createError('This document has expired and can no longer be accessed', 403));
    }

    const tokenError = verifyProtectedDocumentAccess(document, req);
    if (tokenError) return next(tokenError);

    const { filePath, stats, error: fileError } = await getExistingStorageFile(document.storageName);
    if (fileError) return next(fileError);

    const safeDownloadName = path.basename(document.originalName).replace(/["\r\n]/g, '_');
    res.setHeader('Content-Type', document.mimeType);
    res.setHeader('Content-Length', stats.size);
    res.setHeader('Content-Disposition', `attachment; filename="${safeDownloadName}"`);

    await pipeline(fs.createReadStream(filePath), res);

    // Record only after the full stream download succeeds
    await recordActivity({
      documentId: document._id,
      documentName: document.originalName,
      documentOwnerId: document.owner,
      userId: req.user._id,
      action: 'DOWNLOAD',
      details: `Downloaded "${document.originalName}"`,
      metadata: { mimeType: document.mimeType, size: stats.size },
    });
  } catch (error) {
    if (!res.headersSent) next(error);
    else console.error(`[ERROR] Download stream interrupted: ${error.message}`);
  }
};

// PUT /api/documents/:id - Update allowed metadata only (originalName, active docs only)
const updateDocument = async (req, res, next) => {
  try {
    const { document, error } = await findOwnerDocument(req.params.id, req.user, {
      deletedMessage: 'Cannot rename a deleted document. Restore it from the Recycle Bin first',
    });
    if (error) return next(error);

    const originalName = req.body && req.body.originalName;
    if (typeof originalName !== 'string' || originalName.trim() === '') {
      return next(createError('originalName is required and must be a non-empty string', 400));
    }

    const nameCheck = sanitizeOriginalFilename(originalName);
    if (!nameCheck.valid) return next(createError(nameCheck.error, 400));

    const previousName = document.originalName;
    const newName = nameCheck.originalName;
    const oldExt = path.extname(previousName).toLowerCase();
    const newExt = path.extname(newName).toLowerCase();
    if (oldExt && newExt !== oldExt) {
      return next(createError(`Cannot change file extension while renaming (expected ${oldExt}).`, 400));
    }

    // Only allow updating originalName; ignore protected fields
    document.originalName = newName;
    await document.save();

    let logResult = { recorded: true };
    if (previousName !== newName) {
      logResult = await recordActivity({
        documentId: document._id,
        documentName: newName,
        documentOwnerId: document.owner,
        userId: req.user._id,
        action: 'RENAME',
        details: `Renamed from "${previousName}" to "${newName}"`,
        metadata: { previousName, newName },
      });
    }

    respondWithActivity(
      res,
      200,
      'Document updated successfully',
      formatDocumentResponse(document),
      logResult,
      'Document renamed, but activity history could not be recorded.'
    );
  } catch (error) {
    next(error);
  }
};

// PUT /api/documents/:id/favourite - Star or unstar the owner's active document (idempotent)
const updateDocumentFavourite = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return next(createError('Invalid document ID', 400));
    }
    if (!isJsonObject(req.body)) {
      return next(createError('Request body must be a JSON object', 400));
    }

    const { isFavourite } = req.body;
    if (typeof isFavourite !== 'boolean') {
      return next(createError('isFavourite must be a boolean', 400));
    }

    const { document, error } = await findOwnerDocument(req.params.id, req.user, {
      forbiddenMessage: 'Only the document owner can favourite this document',
      deletedMessage: 'Cannot favourite a deleted document. Restore it from the Recycle Bin first',
    });
    if (error) return next(error);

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
      return next(createError('Invalid document ID', 400));
    }
    if (!isJsonObject(req.body)) {
      return next(createError('Request body must be a JSON object', 400));
    }

    const hasExpiryDate = Object.prototype.hasOwnProperty.call(req.body, 'expiryDate');
    const hasReminderDays = Object.prototype.hasOwnProperty.call(req.body, 'expiryReminderDays');
    if (!hasExpiryDate && !hasReminderDays) {
      return next(createError('Provide expiryDate and/or expiryReminderDays to update', 400));
    }

    const { document, error } = await findOwnerDocument(req.params.id, req.user, {
      deletedMessage: 'Cannot update expiry for a deleted document. Restore it from the Recycle Bin first',
    });
    if (error) return next(error);

    const previousExpiryStr = document.expiryDate ? document.expiryDate.toISOString().slice(0, 10) : null;
    const previousReminderDays =
      typeof document.expiryReminderDays === 'number'
        ? document.expiryReminderDays
        : DEFAULT_REMINDER_DAYS;

    if (hasExpiryDate) {
      const parsedExpiry = parseExpiryDate(req.body.expiryDate);
      if (!parsedExpiry.valid) {
        return next(
          createError('Invalid expiryDate. Use a valid YYYY-MM-DD calendar date or null to remove it', 400)
        );
      }
      if (parsedExpiry.date && parsedExpiry.date.getTime() < getTodayUTC().getTime()) {
        return next(createError('Expiry date cannot be in the past', 400));
      }
      document.expiryDate = parsedExpiry.date;
    }

    if (hasReminderDays) {
      if (req.body.expiryReminderDays === null || req.body.expiryReminderDays === '') {
        document.expiryReminderDays = DEFAULT_REMINDER_DAYS;
      } else {
        const parsedReminder = parseReminderDays(req.body.expiryReminderDays);
        if (!parsedReminder.valid) {
          return next(
            createError(`expiryReminderDays must be an integer between ${MIN_REMINDER_DAYS} and ${MAX_REMINDER_DAYS}`, 400)
          );
        }
        document.expiryReminderDays = parsedReminder.days;
      }
    }

    const newExpiryStr = document.expiryDate ? document.expiryDate.toISOString().slice(0, 10) : null;
    const newReminderDays = document.expiryReminderDays;
    const expiryChanged = previousExpiryStr !== newExpiryStr;
    const reminderChanged = previousReminderDays !== newReminderDays;

    await document.save();

    let logResult = { recorded: true };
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

      logResult = await recordActivity({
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
    }

    respondWithActivity(
      res,
      200,
      'Document expiry updated successfully',
      formatDocumentResponse(document),
      logResult,
      'Expiry updated, but activity history could not be recorded.'
    );
  } catch (error) {
    next(error);
  }
};

// DELETE /api/documents/:id - Soft delete (move to Recycle Bin, keep physical file)
const deleteDocument = async (req, res, next) => {
  try {
    const { document, error } = await findOwnerDocument(req.params.id, req.user, {
      deletedMessage: 'Document is already in the Recycle Bin',
    });
    if (error) return next(error);

    // Atomic conditional update protects against simultaneous delete requests
    const updated = await Document.findOneAndUpdate(
      { _id: document._id, isDeleted: { $ne: true } },
      { $set: { isDeleted: true, deletedAt: new Date(), deletedBy: req.user._id } },
      { returnDocument: 'after' }
    );
    if (!updated) {
      return next(createError('Document is already in the Recycle Bin', 400));
    }

    const logResult = await recordActivity({
      documentId: updated._id,
      documentName: updated.originalName,
      documentOwnerId: updated.owner,
      userId: req.user._id,
      action: 'DELETE',
      details: `Moved "${updated.originalName}" to Recycle Bin`,
    });

    respondWithActivity(
      res,
      200,
      'Document moved to Recycle Bin',
      formatDocumentResponse(updated),
      logResult,
      'Document moved to Recycle Bin, but activity history could not be recorded.'
    );
  } catch (error) {
    next(error);
  }
};

// PUT /api/documents/:id/restore - Restore a deleted document from Recycle Bin
const restoreDocument = async (req, res, next) => {
  try {
    const { document, error } = await findOwnerDocument(req.params.id, req.user, {
      notDeletedMessage: 'Document is not in the Recycle Bin',
    });
    if (error) return next(error);

    const filePath = getSafeFilePath(document.storageName);
    if (!filePath) {
      return next(createError('Cannot restore document: invalid stored filename', 400));
    }

    try {
      await fs.promises.stat(filePath);
    } catch (err) {
      if (err.code === 'ENOENT') {
        return next(createError('Cannot restore document: file is missing from storage', 404));
      }
      return next(createError('Unable to access file in storage', 500));
    }

    const restored = await Document.findOneAndUpdate(
      { _id: document._id, isDeleted: true },
      { $set: { isDeleted: false, deletedAt: null, deletedBy: null } },
      { returnDocument: 'after' }
    );
    if (!restored) {
      return next(createError('Document is not in the Recycle Bin', 400));
    }

    const logResult = await recordActivity({
      documentId: restored._id,
      documentName: restored.originalName,
      documentOwnerId: restored.owner,
      userId: req.user._id,
      action: 'RESTORE',
      details: `Restored "${restored.originalName}" from Recycle Bin`,
    });

    respondWithActivity(
      res,
      200,
      'Document restored successfully',
      formatDocumentResponse(restored),
      logResult,
      'Document restored, but activity history could not be recorded.'
    );
  } catch (error) {
    next(error);
  }
};

// DELETE /api/documents/:id/permanent - Permanently delete physical file and metadata
const permanentlyDeleteDocument = async (req, res, next) => {
  try {
    const { document, error } = await findOwnerDocument(req.params.id, req.user, {
      notDeletedMessage: 'Move the document to the Recycle Bin before permanently deleting it',
    });
    if (error) return next(error);

    const filePath = getSafeFilePath(document.storageName);
    if (!filePath) {
      return next(createError('Invalid stored filename; cannot safely delete file', 400));
    }

    // Step 1: Delete physical file first (so if FS fails, DB record stays intact for retry)
    try {
      const fileResult = await removeFileIfExists(filePath);
      if (fileResult.missing) {
        console.warn(`[WARN] Physical file already missing during permanent delete for document ${document._id}`);
      }
    } catch (fsError) {
      console.error(`[ERROR] Filesystem delete failed for document ${document._id}: ${fsError.code || fsError.message}`);
      return next(
        createError('Failed to delete file from storage. Document was kept in Recycle Bin so you can retry', 500)
      );
    }

    // Step 2: Record PERMANENT_DELETE before removing metadata so activity history survives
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
      deletedRecord = await Document.findOneAndDelete({ _id: document._id, isDeleted: true });
    } catch (dbError) {
      if (logResult.recorded && logResult.activity) {
        await DocumentActivity.deleteOne({ _id: logResult.activity._id }).catch(() => {});
      }
      console.error(`[ERROR] Metadata delete failed after file removal for document ${document._id}: ${dbError.message}`);
      return next(
        createError(
          'File was removed from storage, but failed to delete document metadata. Retry permanent deletion to clean up the record',
          500
        )
      );
    }

    if (!deletedRecord) {
      if (logResult.recorded && logResult.activity) {
        await DocumentActivity.deleteOne({ _id: logResult.activity._id }).catch(() => {});
      }
      return next(createError('Document is no longer in the Recycle Bin', 404));
    }

    // Clean up any lingering share records (DocumentActivity records are intentionally preserved)
    await DocumentShare.deleteMany({ documentId: deletedRecord._id }).catch((shareErr) => {
      console.error(`[ERROR] Share cleanup failed for purged document ${deletedRecord._id}: ${shareErr.message}`);
    });

    respondWithActivity(
      res,
      200,
      'Document permanently deleted',
      { id: deletedRecord._id },
      logResult,
      'Document permanently deleted, but activity history could not be recorded.'
    );
  } catch (error) {
    next(error);
  }
};

// Shared helper to return paginated activity records
const fetchActivityPage = async (res, filter, page, limit, message) => {
  const totalActivities = await DocumentActivity.countDocuments(filter);
  const activities = await DocumentActivity.find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .skip((page - 1) * limit)
    .limit(limit)
    .populate('userId', 'name email role');

  res.status(200).json({
    success: true,
    message,
    data: {
      activities: activities.map(formatActivityResponse),
      pagination: {
        currentPage: page,
        totalPages: Math.ceil(totalActivities / limit),
        totalActivities,
        limit,
      },
    },
  });
};

// GET /api/documents/:id/activity - Activity history for one document (active, deleted, or purged)
const getDocumentActivity = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return next(createError('Invalid document ID', 400));
    }

    const { page, limit, error: pageError } = parsePagination(req.query);
    if (pageError) return next(pageError);

    const document = await Document.findById(req.params.id);
    if (document) {
      if (!isOwner(document, req.user)) {
        return next(createError('Access forbidden: you do not own this document', 403));
      }
    } else {
      // Document may have been permanently deleted — check preserved activity records
      const sampleActivity = await DocumentActivity.findOne({ documentId: req.params.id });
      if (!sampleActivity) {
        return next(createError('Document not found', 404));
      }
      const ownerMatches =
        sampleActivity.documentOwnerId &&
        sampleActivity.documentOwnerId.toString() === req.user._id.toString();
      if (!ownerMatches) {
        return next(createError('Access forbidden: you do not own this document', 403));
      }
    }

    await fetchActivityPage(
      res,
      { documentId: req.params.id },
      page,
      limit,
      'Document activity fetched successfully'
    );
  } catch (error) {
    next(error);
  }
};

// GET /api/documents/activity/me - Logged-in user's activity across their own documents
const getMyActivity = async (req, res, next) => {
  try {
    const { page, limit, error: pageError } = parsePagination(req.query);
    if (pageError) return next(pageError);

    await fetchActivityPage(
      res,
      { documentOwnerId: req.user._id },
      page,
      limit,
      'Activity history fetched successfully'
    );
  } catch (error) {
    next(error);
  }
};

// Shared helper for enable / change / remove document password endpoints
const updatePasswordState = async (req, res, next, config) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return next(createError('Invalid document ID', 400));
    }

    if (config.requiresPassword) {
      if (!isJsonObject(req.body)) {
        return next(createError('Request body must be a JSON object', 400));
      }
      const passwordError = validateAccessPassword(req.body.password);
      if (passwordError) return next(createError(passwordError, 400));
    }

    const { document, error } = await findOwnerDocument(req.params.id, req.user, {
      forbiddenMessage: config.forbiddenMessage,
      deletedMessage: config.deletedMessage,
    });
    if (error) return next(error);

    if (Boolean(document.isPasswordProtected) !== config.expectedProtected) {
      return next(createError(config.stateMismatchMessage, 400));
    }

    const updateSet = config.requiresPassword
      ? {
          isPasswordProtected: true,
          accessPassword: await bcrypt.hash(req.body.password, 10),
        }
      : { isPasswordProtected: false, accessPassword: null };

    const updated = await Document.findOneAndUpdate(
      {
        _id: document._id,
        isDeleted: { $ne: true },
        isPasswordProtected: config.expectedProtected ? true : { $ne: true },
      },
      { $set: updateSet, $inc: { accessPasswordVersion: 1 } },
      { returnDocument: 'after' }
    );
    if (!updated) {
      return next(createError(config.stateMismatchMessage, 400));
    }

    const logResult = await recordActivity({
      documentId: updated._id,
      documentName: updated.originalName,
      documentOwnerId: updated.owner,
      userId: req.user._id,
      action: config.action,
      details: config.details(updated.originalName),
    });

    respondWithActivity(
      res,
      200,
      config.successMessage,
      formatDocumentResponse(updated),
      logResult,
      config.warningMessage
    );
  } catch (error) {
    next(error);
  }
};

// POST /api/documents/:id/password - Enable password protection on a document
const enableDocumentPassword = (req, res, next) =>
  updatePasswordState(req, res, next, {
    requiresPassword: true,
    expectedProtected: false,
    forbiddenMessage: 'Only the document owner can enable password protection',
    deletedMessage: 'Cannot enable password protection on a deleted document',
    stateMismatchMessage: 'Password protection is already enabled on this document',
    action: 'PASSWORD_PROTECTION_ENABLED',
    details: (name) => `Enabled password protection on "${name}"`,
    successMessage: 'Password protection enabled successfully',
    warningMessage: 'Password protection enabled, but activity history could not be recorded.',
  });

// PUT /api/documents/:id/password - Change an existing document password
const changeDocumentPassword = (req, res, next) =>
  updatePasswordState(req, res, next, {
    requiresPassword: true,
    expectedProtected: true,
    forbiddenMessage: 'Only the document owner can change the document password',
    deletedMessage: 'Cannot change password on a deleted document',
    stateMismatchMessage: 'Password protection is not enabled on this document',
    action: 'PASSWORD_CHANGED',
    details: (name) => `Changed access password on "${name}"`,
    successMessage: 'Document password changed successfully',
    warningMessage: 'Password changed, but activity history could not be recorded.',
  });

// DELETE /api/documents/:id/password - Remove password protection from a document
const removeDocumentPassword = (req, res, next) =>
  updatePasswordState(req, res, next, {
    requiresPassword: false,
    expectedProtected: true,
    forbiddenMessage: 'Only the document owner can remove password protection',
    deletedMessage: 'Cannot remove password protection from a deleted document',
    stateMismatchMessage: 'Password protection is not enabled on this document',
    action: 'PASSWORD_PROTECTION_REMOVED',
    details: (name) => `Removed password protection from "${name}"`,
    successMessage: 'Password protection removed successfully',
    warningMessage: 'Password protection removed, but activity history could not be recorded.',
  });

// POST /api/documents/:id/verify-password - Verify document password & issue short-lived access token
const verifyDocumentPassword = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return next(createError('Invalid document ID', 400));
    }
    if (!isJsonObject(req.body)) {
      return next(createError('Request body must be a JSON object', 400));
    }

    const password = req.body.password;
    if (typeof password !== 'string' || password === '') {
      return next(createError('Document password is required', 400));
    }

    const document = await Document.findById(req.params.id).select(
      '+accessPassword +accessPasswordVersion'
    );
    if (!document) {
      return next(createError('Document not found', 404));
    }

    if (!isOwner(document, req.user)) {
      const shareCheck = await getActiveShareForUser(document._id, req.user._id);
      if (!shareCheck.allowed) return next(createError(shareCheck.message, 403));
    }

    if (document.isDeleted) {
      return next(createError('Cannot access a deleted document. Restore it from the Recycle Bin first', 400));
    }
    if (!document.isPasswordProtected || !document.accessPassword) {
      return next(createError('This document is not password protected', 400));
    }

    const isMatch = await bcrypt.compare(password, document.accessPassword);
    if (!isMatch) {
      return next(createError('incorrect password try again', 401));
    }

    const accessToken = generateDocumentAccessToken(
      req.user._id,
      document._id,
      document.accessPasswordVersion || 0
    );

    res.status(200).json({
      success: true,
      message: 'Document password verified',
      data: { accessToken, expiresIn: '10m' },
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
