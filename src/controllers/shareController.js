const User = require('../models/User');
const Document = require('../models/Document');
const DocumentShare = require('../models/DocumentShare');
const { isValidEmail, isValidObjectId } = require('../utils/validation');
const { recordActivity } = require('../utils/activityLogger');
const { calculateValidityStatus } = require('../utils/expiry');

const SHARE_DOC_FIELDS = 'originalName mimeType size isPasswordProtected isDeleted expiryDate expiryReminderDays';
const SHARE_USER_FIELDS = 'name email';

const createError = (message, statusCode) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

const isShareExpired = (share) => {
  return Boolean(share.expiresAt && new Date(share.expiresAt).getTime() <= Date.now());
};

const populateShare = (query) =>
  query
    .populate('documentId', SHARE_DOC_FIELDS)
    .populate('ownerId', SHARE_USER_FIELDS)
    .populate('recipientId', SHARE_USER_FIELDS);

const respondWithActivity = (res, statusCode, message, data, logResult, warning) => {
  const responseBody = { success: true, message, data };
  if (logResult && !logResult.recorded) {
    responseBody.activityRecorded = false;
    responseBody.warning = warning;
  }
  return res.status(statusCode).json(responseBody);
};

// Finds a share by ID and verifies the caller matches roleField ('ownerId' or 'recipientId')
const findAuthorizedShare = async (shareId, userId, roleField, { notFoundMessage, forbiddenMessage }) => {
  if (!isValidObjectId(shareId)) {
    return { error: createError('Invalid share ID', 400) };
  }

  const share = await DocumentShare.findById(shareId);
  if (!share) {
    return { error: createError(notFoundMessage, 404) };
  }

  if (share[roleField].toString() !== userId.toString()) {
    return { error: createError(forbiddenMessage, 403) };
  }

  return { share };
};

// Parses optional share expiration in UTC (YYYY-MM-DD -> end of day UTC, or ISO datetime)
const parseShareExpiration = (value) => {
  if (value === undefined || value === null || value === '') {
    return { valid: true, date: null };
  }

  if (typeof value !== 'string') {
    return { valid: false, error: 'Invalid expiration date format' };
  }

  const trimmed = value.trim();
  if (trimmed === '') {
    return { valid: true, date: null };
  }

  let parsedDate;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [year, month, day] = trimmed.split('-').map(Number);
    parsedDate = new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999));
    if (
      parsedDate.getUTCFullYear() !== year ||
      parsedDate.getUTCMonth() !== month - 1 ||
      parsedDate.getUTCDate() !== day
    ) {
      return { valid: false, error: 'Invalid calendar date for sharing expiration' };
    }
  } else {
    parsedDate = new Date(trimmed);
    if (Number.isNaN(parsedDate.getTime())) {
      return { valid: false, error: 'Invalid sharing expiration date' };
    }
  }

  if (parsedDate.getTime() <= Date.now()) {
    return { valid: false, error: 'Sharing expiration must be in the future' };
  }

  return { valid: true, date: parsedDate };
};

const formatShareUser = (user) => {
  if (!user || typeof user !== 'object' || !user.email) return null;
  return { id: user._id, name: user.name, email: user.email };
};

const formatShareResponse = (share) => {
  const doc =
    share.documentId && typeof share.documentId === 'object' && share.documentId.originalName
      ? {
          id: share.documentId._id,
          originalName: share.documentId.originalName,
          mimeType: share.documentId.mimeType,
          size: share.documentId.size,
          isPasswordProtected: Boolean(share.documentId.isPasswordProtected),
          isDeleted: Boolean(share.documentId.isDeleted),
          expiryDate: share.documentId.expiryDate ?? null,
          validityStatus: calculateValidityStatus(
            share.documentId.expiryDate ?? null,
            share.documentId.expiryReminderDays ?? 30
          ),
        }
      : null;

  return {
    id: share._id,
    documentId: doc ? doc.id : share.documentId,
    document: doc,
    owner: formatShareUser(share.ownerId),
    recipient: formatShareUser(share.recipientId),
    permissions: 'view',
    status: share.status,
    isExpired: isShareExpired(share),
    expiresAt: share.expiresAt,
    respondedAt: share.respondedAt,
    createdAt: share.createdAt,
  };
};

// POST /api/shares - Owner initiates a view-only sharing request by recipient email
const createShareRequest = async (req, res, next) => {
  try {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return next(createError('Request body must be a JSON object', 400));
    }

    const { documentId, recipientEmail, expiresAt } = req.body;
    const requestedPermission = req.body.permissions === undefined ? 'view' : req.body.permissions;

    if (!isValidObjectId(documentId)) {
      return next(createError('Invalid document ID', 400));
    }
    if (typeof recipientEmail !== 'string' || !isValidEmail(recipientEmail)) {
      return next(createError('A valid recipient email address is required', 400));
    }
    if (requestedPermission !== 'view') {
      return next(createError('Shared documents can only be granted view-only access', 400));
    }

    const parsedExpiration = parseShareExpiration(expiresAt);
    if (!parsedExpiration.valid) {
      return next(createError(parsedExpiration.error, 400));
    }

    const document = await Document.findById(documentId);
    if (!document) {
      return next(createError('Document not found', 404));
    }
    if (document.owner.toString() !== req.user._id.toString()) {
      return next(createError('Only the document owner can share this document', 403));
    }
    if (document.isDeleted) {
      return next(createError('Cannot share a document in the Recycle Bin', 400));
    }
    if (calculateValidityStatus(document.expiryDate, document.expiryReminderDays) === 'Expired') {
      return next(createError('This document has expired and cannot be shared', 400));
    }

    const recipient = await User.findOne({ email: recipientEmail.trim().toLowerCase() }).select(
      'name email role'
    );
    if (!recipient) {
      return next(createError('No registered user found with that email', 404));
    }
    if (recipient._id.toString() === req.user._id.toString()) {
      return next(createError('You cannot share a document with yourself', 400));
    }

    const existingShare = await DocumentShare.findOne({
      documentId: document._id,
      recipientId: recipient._id,
      status: { $in: ['pending', 'accepted'] },
    });
    if (existingShare) {
      return next(
        createError(
          existingShare.status === 'pending'
            ? 'A pending sharing request already exists for this recipient'
            : 'This document is already shared with this recipient',
          409
        )
      );
    }

    const share = await DocumentShare.create({
      documentId: document._id,
      ownerId: req.user._id,
      recipientId: recipient._id,
      permissions: 'view',
      status: 'pending',
      expiresAt: parsedExpiration.date,
    });

    const populated = await populateShare(DocumentShare.findById(share._id));
    const logResult = await recordActivity({
      documentId: document._id,
      documentName: document.originalName,
      documentOwnerId: document.owner,
      userId: req.user._id,
      action: 'SHARE_REQUESTED',
      details: `Requested to share "${document.originalName}" with ${recipient.email} (view)`,
      metadata: {
        recipientEmail: recipient.email,
        permissions: 'view',
        expiresAt: parsedExpiration.date ? parsedExpiration.date.toISOString() : null,
      },
    });

    respondWithActivity(
      res,
      201,
      'Sharing request sent successfully',
      formatShareResponse(populated),
      logResult,
      'Sharing request created, but activity history could not be recorded.'
    );
  } catch (error) {
    if (error.code === 11000) {
      return next(createError('An active sharing request already exists for this recipient', 409));
    }
    next(error);
  }
};

// Shared helper for recipient share listings (incoming pending & accepted shared-with-me)
const listRecipientShares = async (req, res, next, status, sort, message) => {
  try {
    const shares = await populateShare(
      DocumentShare.find({
        recipientId: req.user._id,
        status,
        $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
      }).sort(sort)
    );

    const activeShares = shares.filter((s) => s.documentId && !s.documentId.isDeleted);
    res.status(200).json({
      success: true,
      message,
      data: activeShares.map(formatShareResponse),
    });
  } catch (error) {
    next(error);
  }
};

// GET /api/shares/incoming
const listIncomingRequests = (req, res, next) =>
  listRecipientShares(
    req,
    res,
    next,
    'pending',
    { createdAt: -1 },
    'Incoming sharing requests fetched successfully'
  );

// GET /api/shares/shared-with-me
const listSharedWithMe = (req, res, next) =>
  listRecipientShares(
    req,
    res,
    next,
    'accepted',
    { respondedAt: -1, createdAt: -1 },
    'Shared documents fetched successfully'
  );

// GET /api/shares/outgoing - Owner's pending and accepted outgoing shares
const listOutgoingShares = async (req, res, next) => {
  try {
    const shares = await populateShare(
      DocumentShare.find({
        ownerId: req.user._id,
        status: { $in: ['pending', 'accepted'] },
      }).sort({ createdAt: -1 })
    );

    res.status(200).json({
      success: true,
      message: 'Outgoing shares fetched successfully',
      data: shares.map(formatShareResponse),
    });
  } catch (error) {
    next(error);
  }
};

// PUT /api/shares/:id/accept - Intended recipient accepts a pending request
const acceptShareRequest = async (req, res, next) => {
  try {
    const { share, error } = await findAuthorizedShare(req.params.id, req.user._id, 'recipientId', {
      notFoundMessage: 'Sharing request not found',
      forbiddenMessage: 'Access forbidden: only the intended recipient can accept this request',
    });
    if (error) return next(error);

    if (share.status !== 'pending') {
      return next(createError(`Sharing request cannot be accepted (current status: ${share.status})`, 400));
    }
    if (isShareExpired(share)) {
      return next(createError('This sharing request has expired', 400));
    }

    const document = await Document.findById(share.documentId);
    if (!document || document.isDeleted) {
      return next(createError('This document is no longer available', 404));
    }
    if (calculateValidityStatus(document.expiryDate, document.expiryReminderDays) === 'Expired') {
      return next(createError('This document has expired and can no longer be viewed', 403));
    }

    const updated = await populateShare(
      DocumentShare.findOneAndUpdate(
        { _id: share._id, recipientId: req.user._id, status: 'pending' },
        { $set: { status: 'accepted', respondedAt: new Date() } },
        { returnDocument: 'after' }
      )
    );
    if (!updated) {
      return next(createError('Sharing request has already been processed', 400));
    }

    const logResult = await recordActivity({
      documentId: document._id,
      documentName: document.originalName,
      documentOwnerId: document.owner,
      userId: req.user._id,
      action: 'SHARE_ACCEPTED',
      details: `${req.user.email} accepted sharing request for "${document.originalName}"`,
      metadata: { permissions: updated.permissions },
    });

    respondWithActivity(
      res,
      200,
      'Sharing request accepted',
      formatShareResponse(updated),
      logResult,
      'Sharing request accepted, but activity history could not be recorded.'
    );
  } catch (error) {
    next(error);
  }
};

// PUT /api/shares/:id/reject - Intended recipient rejects a pending request
const rejectShareRequest = async (req, res, next) => {
  try {
    const { share, error } = await findAuthorizedShare(req.params.id, req.user._id, 'recipientId', {
      notFoundMessage: 'Sharing request not found',
      forbiddenMessage: 'Access forbidden: only the intended recipient can reject this request',
    });
    if (error) return next(error);

    if (share.status !== 'pending') {
      return next(createError(`Sharing request cannot be rejected (current status: ${share.status})`, 400));
    }

    const updated = await populateShare(
      DocumentShare.findOneAndUpdate(
        { _id: share._id, recipientId: req.user._id, status: 'pending' },
        { $set: { status: 'rejected', respondedAt: new Date() } },
        { returnDocument: 'after' }
      )
    );
    if (!updated) {
      return next(createError('Sharing request has already been processed', 400));
    }

    const document = await Document.findById(share.documentId);
    const logResult = await recordActivity({
      documentId: share.documentId,
      documentName: document ? document.originalName : 'Deleted Document',
      documentOwnerId: share.ownerId,
      userId: req.user._id,
      action: 'SHARE_REJECTED',
      details: `${req.user.email} rejected sharing request`,
    });

    respondWithActivity(
      res,
      200,
      'Sharing request rejected',
      formatShareResponse(updated),
      logResult,
      'Sharing request rejected, but activity history could not be recorded.'
    );
  } catch (error) {
    next(error);
  }
};

// PUT /api/shares/:id/permissions - Owner updates permissions / expiration on pending or accepted share
const updateSharePermissions = async (req, res, next) => {
  try {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return next(createError('Request body must be a JSON object', 400));
    }

    const { permissions, expiresAt } = req.body;
    const hasPermissions = Object.prototype.hasOwnProperty.call(req.body, 'permissions');
    const hasExpiration = Object.prototype.hasOwnProperty.call(req.body, 'expiresAt');

    if (!hasPermissions && !hasExpiration) {
      return next(createError('Provide permissions and/or expiresAt to update', 400));
    }
    if (hasPermissions && permissions !== 'view') {
      return next(createError('Shared documents can only be granted view-only access', 400));
    }

    let parsedExpiration = null;
    if (hasExpiration) {
      parsedExpiration = parseShareExpiration(expiresAt);
      if (!parsedExpiration.valid) {
        return next(createError(parsedExpiration.error, 400));
      }
    }

    const { share, error } = await findAuthorizedShare(req.params.id, req.user._id, 'ownerId', {
      notFoundMessage: 'Sharing record not found',
      forbiddenMessage: 'Access forbidden: only the document owner can update sharing permissions',
    });
    if (error) return next(error);

    if (share.status !== 'pending' && share.status !== 'accepted') {
      return next(createError(`Cannot update permissions for a ${share.status} share`, 400));
    }

    const updateFields = {};
    if (hasPermissions) updateFields.permissions = permissions;
    if (hasExpiration) updateFields.expiresAt = parsedExpiration.date;

    const updated = await populateShare(
      DocumentShare.findOneAndUpdate(
        { _id: share._id, ownerId: req.user._id, status: { $in: ['pending', 'accepted'] } },
        { $set: updateFields },
        { returnDocument: 'after' }
      )
    );
    if (!updated) {
      return next(createError('Share is no longer active', 400));
    }

    const docName = updated.documentId ? updated.documentId.originalName : 'Document';
    const recipientEmail = updated.recipientId ? updated.recipientId.email : 'recipient';
    const logResult = await recordActivity({
      documentId: share.documentId,
      documentName: docName,
      documentOwnerId: share.ownerId,
      userId: req.user._id,
      action: 'SHARE_PERMISSION_UPDATED',
      details: `Updated sharing permissions for ${recipientEmail} on "${docName}"`,
      metadata: {
        previousPermissions: share.permissions,
        newPermissions: updated.permissions,
        expiresAt: updated.expiresAt ? updated.expiresAt.toISOString() : null,
      },
    });

    respondWithActivity(
      res,
      200,
      'Sharing permissions updated',
      formatShareResponse(updated),
      logResult,
      'Permissions updated, but activity history could not be recorded.'
    );
  } catch (error) {
    next(error);
  }
};

// PUT /api/shares/:id/revoke - Owner revokes a pending or accepted share immediately
const revokeShare = async (req, res, next) => {
  try {
    const { share, error } = await findAuthorizedShare(req.params.id, req.user._id, 'ownerId', {
      notFoundMessage: 'Sharing record not found',
      forbiddenMessage: 'Access forbidden: only the document owner can revoke sharing',
    });
    if (error) return next(error);

    if (share.status !== 'pending' && share.status !== 'accepted') {
      return next(createError(`Sharing record is already ${share.status}`, 400));
    }

    const updated = await populateShare(
      DocumentShare.findOneAndUpdate(
        { _id: share._id, ownerId: req.user._id, status: { $in: ['pending', 'accepted'] } },
        { $set: { status: 'revoked' } },
        { returnDocument: 'after' }
      )
    );
    if (!updated) {
      return next(createError('Sharing record is no longer active', 400));
    }

    const docName = updated.documentId ? updated.documentId.originalName : 'Document';
    const recipientEmail = updated.recipientId ? updated.recipientId.email : 'recipient';
    const logResult = await recordActivity({
      documentId: share.documentId,
      documentName: docName,
      documentOwnerId: share.ownerId,
      userId: req.user._id,
      action: 'SHARE_REVOKED',
      details: `Revoked sharing access for ${recipientEmail} on "${docName}"`,
      metadata: { recipientEmail },
    });

    respondWithActivity(
      res,
      200,
      'Sharing access revoked',
      formatShareResponse(updated),
      logResult,
      'Sharing revoked, but activity history could not be recorded.'
    );
  } catch (error) {
    next(error);
  }
};

module.exports = {
  createShareRequest,
  listIncomingRequests,
  listSharedWithMe,
  listOutgoingShares,
  acceptShareRequest,
  rejectShareRequest,
  updateSharePermissions,
  revokeShare,
};
