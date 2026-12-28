const User = require('../models/User');
const Document = require('../models/Document');
const DocumentShare = require('../models/DocumentShare');
const { isValidEmail, isValidObjectId } = require('../utils/validation');
const { recordActivity } = require('../utils/activityLogger');
const { calculateValidityStatus } = require('../utils/expiry');

const SHARE_PERMISSIONS = DocumentShare.SHARE_PERMISSIONS;

const isShareExpired = (share) => {
  return Boolean(share.expiresAt && new Date(share.expiresAt).getTime() <= Date.now());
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
  return {
    id: user._id,
    name: user.name,
    email: user.email,
  };
};

const formatShareResponse = (share) => {
  const doc = share.documentId && typeof share.documentId === 'object' && share.documentId.originalName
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

// POST /api/shares - Owner initiates a sharing request by recipient email
const createShareRequest = async (req, res, next) => {
  try {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      const error = new Error('Request body must be a JSON object');
      error.statusCode = 400;
      return next(error);
    }

    const { documentId, recipientEmail, expiresAt } = req.body;
    const requestedPermission = req.body.permissions === undefined ? 'view' : req.body.permissions;

    if (!isValidObjectId(documentId)) {
      const error = new Error('Invalid document ID');
      error.statusCode = 400;
      return next(error);
    }

    if (typeof recipientEmail !== 'string' || !isValidEmail(recipientEmail)) {
      const error = new Error('A valid recipient email address is required');
      error.statusCode = 400;
      return next(error);
    }

    if (requestedPermission !== 'view') {
      const error = new Error('Shared documents can only be granted view-only access');
      error.statusCode = 400;
      return next(error);
    }

    const permissions = 'view';

    const parsedExpiration = parseShareExpiration(expiresAt);
    if (!parsedExpiration.valid) {
      const error = new Error(parsedExpiration.error);
      error.statusCode = 400;
      return next(error);
    }

    const document = await Document.findById(documentId);
    if (!document) {
      const error = new Error('Document not found');
      error.statusCode = 404;
      return next(error);
    }

    // Only the actual document owner can initiate sharing
    if (document.owner.toString() !== req.user._id.toString()) {
      const error = new Error('Only the document owner can share this document');
      error.statusCode = 403;
      return next(error);
    }

    if (document.isDeleted) {
      const error = new Error('Cannot share a document in the Recycle Bin');
      error.statusCode = 400;
      return next(error);
    }

    if (calculateValidityStatus(document.expiryDate, document.expiryReminderDays) === 'Expired') {
      const error = new Error('This document has expired and cannot be shared');
      error.statusCode = 400;
      return next(error);
    }

    const normalizedEmail = recipientEmail.trim().toLowerCase();
    const recipient = await User.findOne({ email: normalizedEmail }).select('name email role');
    if (!recipient) {
      const error = new Error('No registered user found with that email');
      error.statusCode = 404;
      return next(error);
    }

    if (recipient._id.toString() === req.user._id.toString()) {
      const error = new Error('You cannot share a document with yourself');
      error.statusCode = 400;
      return next(error);
    }

    const existingShare = await DocumentShare.findOne({
      documentId: document._id,
      recipientId: recipient._id,
      status: { $in: ['pending', 'accepted'] },
    });

    if (existingShare) {
      const error = new Error(
        existingShare.status === 'pending'
          ? 'A pending sharing request already exists for this recipient'
          : 'This document is already shared with this recipient'
      );
      error.statusCode = 409;
      return next(error);
    }

    const share = await DocumentShare.create({
      documentId: document._id,
      ownerId: req.user._id,
      recipientId: recipient._id,
      permissions,
      status: 'pending',
      expiresAt: parsedExpiration.date,
    });

    const populated = await DocumentShare.findById(share._id)
      .populate('documentId', 'originalName mimeType size isPasswordProtected isDeleted expiryDate expiryReminderDays')
      .populate('ownerId', 'name email')
      .populate('recipientId', 'name email');

    const logResult = await recordActivity({
      documentId: document._id,
      documentName: document.originalName,
      documentOwnerId: document.owner,
      userId: req.user._id,
      action: 'SHARE_REQUESTED',
      details: `Requested to share "${document.originalName}" with ${recipient.email} (${permissions})`,
      metadata: {
        recipientEmail: recipient.email,
        permissions,
        expiresAt: parsedExpiration.date ? parsedExpiration.date.toISOString() : null,
      },
    });

    const responseBody = {
      success: true,
      message: 'Sharing request sent successfully',
      data: formatShareResponse(populated),
    };
    if (!logResult.recorded) {
      responseBody.activityRecorded = false;
      responseBody.warning = 'Sharing request created, but activity history could not be recorded.';
    }

    res.status(201).json(responseBody);
  } catch (error) {
    if (error.code === 11000) {
      const dupErr = new Error('An active sharing request already exists for this recipient');
      dupErr.statusCode = 409;
      return next(dupErr);
    }
    next(error);
  }
};

// GET /api/shares/incoming - Recipient's incoming pending requests (non-expired, active docs)
const listIncomingRequests = async (req, res, next) => {
  try {
    const shares = await DocumentShare.find({
      recipientId: req.user._id,
      status: 'pending',
      $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
    })
      .sort({ createdAt: -1 })
      .populate('documentId', 'originalName mimeType size isPasswordProtected isDeleted expiryDate expiryReminderDays')
      .populate('ownerId', 'name email')
      .populate('recipientId', 'name email');

    const activeShares = shares.filter(
      (s) => s.documentId && !s.documentId.isDeleted
    );

    res.status(200).json({
      success: true,
      message: 'Incoming sharing requests fetched successfully',
      data: activeShares.map(formatShareResponse),
    });
  } catch (error) {
    next(error);
  }
};

// GET /api/shares/shared-with-me - Recipient's accepted, non-expired shares for active docs
const listSharedWithMe = async (req, res, next) => {
  try {
    const shares = await DocumentShare.find({
      recipientId: req.user._id,
      status: 'accepted',
      $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
    })
      .sort({ respondedAt: -1, createdAt: -1 })
      .populate('documentId', 'originalName mimeType size isPasswordProtected isDeleted expiryDate expiryReminderDays')
      .populate('ownerId', 'name email')
      .populate('recipientId', 'name email');

    const activeShares = shares.filter(
      (s) => s.documentId && !s.documentId.isDeleted
    );

    res.status(200).json({
      success: true,
      message: 'Shared documents fetched successfully',
      data: activeShares.map(formatShareResponse),
    });
  } catch (error) {
    next(error);
  }
};

// GET /api/shares/outgoing - Owner's pending and accepted outgoing shares
const listOutgoingShares = async (req, res, next) => {
  try {
    const filter = {
      ownerId: req.user._id,
      status: { $in: ['pending', 'accepted'] },
    };

    const shares = await DocumentShare.find(filter)
      .sort({ createdAt: -1 })
      .populate('documentId', 'originalName mimeType size isPasswordProtected isDeleted expiryDate expiryReminderDays')
      .populate('ownerId', 'name email')
      .populate('recipientId', 'name email');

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
    if (!isValidObjectId(req.params.id)) {
      const error = new Error('Invalid share ID');
      error.statusCode = 400;
      return next(error);
    }

    const share = await DocumentShare.findById(req.params.id);
    if (!share) {
      const error = new Error('Sharing request not found');
      error.statusCode = 404;
      return next(error);
    }

    if (share.recipientId.toString() !== req.user._id.toString()) {
      const error = new Error('Access forbidden: only the intended recipient can accept this request');
      error.statusCode = 403;
      return next(error);
    }

    if (share.status !== 'pending') {
      const error = new Error(`Sharing request cannot be accepted (current status: ${share.status})`);
      error.statusCode = 400;
      return next(error);
    }

    if (isShareExpired(share)) {
      const error = new Error('This sharing request has expired');
      error.statusCode = 400;
      return next(error);
    }

    const document = await Document.findById(share.documentId);
    if (!document || document.isDeleted) {
      const error = new Error('This document is no longer available');
      error.statusCode = 404;
      return next(error);
    }

    if (calculateValidityStatus(document.expiryDate, document.expiryReminderDays) === 'Expired') {
      const error = new Error('This document has expired and can no longer be viewed');
      error.statusCode = 403;
      return next(error);
    }

    const updated = await DocumentShare.findOneAndUpdate(
      { _id: share._id, recipientId: req.user._id, status: 'pending' },
      { $set: { status: 'accepted', respondedAt: new Date() } },
      { new: true }
    )
      .populate('documentId', 'originalName mimeType size isPasswordProtected isDeleted expiryDate expiryReminderDays')
      .populate('ownerId', 'name email')
      .populate('recipientId', 'name email');

    if (!updated) {
      const error = new Error('Sharing request has already been processed');
      error.statusCode = 400;
      return next(error);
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

    const responseBody = {
      success: true,
      message: 'Sharing request accepted',
      data: formatShareResponse(updated),
    };
    if (!logResult.recorded) {
      responseBody.activityRecorded = false;
      responseBody.warning = 'Sharing request accepted, but activity history could not be recorded.';
    }

    res.status(200).json(responseBody);
  } catch (error) {
    next(error);
  }
};

// PUT /api/shares/:id/reject - Intended recipient rejects a pending request
const rejectShareRequest = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      const error = new Error('Invalid share ID');
      error.statusCode = 400;
      return next(error);
    }

    const share = await DocumentShare.findById(req.params.id);
    if (!share) {
      const error = new Error('Sharing request not found');
      error.statusCode = 404;
      return next(error);
    }

    if (share.recipientId.toString() !== req.user._id.toString()) {
      const error = new Error('Access forbidden: only the intended recipient can reject this request');
      error.statusCode = 403;
      return next(error);
    }

    if (share.status !== 'pending') {
      const error = new Error(`Sharing request cannot be rejected (current status: ${share.status})`);
      error.statusCode = 400;
      return next(error);
    }

    const updated = await DocumentShare.findOneAndUpdate(
      { _id: share._id, recipientId: req.user._id, status: 'pending' },
      { $set: { status: 'rejected', respondedAt: new Date() } },
      { new: true }
    )
      .populate('documentId', 'originalName mimeType size isPasswordProtected isDeleted expiryDate expiryReminderDays')
      .populate('ownerId', 'name email')
      .populate('recipientId', 'name email');

    if (!updated) {
      const error = new Error('Sharing request has already been processed');
      error.statusCode = 400;
      return next(error);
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

    const responseBody = {
      success: true,
      message: 'Sharing request rejected',
      data: formatShareResponse(updated),
    };
    if (!logResult.recorded) {
      responseBody.activityRecorded = false;
      responseBody.warning = 'Sharing request rejected, but activity history could not be recorded.';
    }

    res.status(200).json(responseBody);
  } catch (error) {
    next(error);
  }
};

// PUT /api/shares/:id/permissions - Owner updates permissions / expiration on pending or accepted share
const updateSharePermissions = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      const error = new Error('Invalid share ID');
      error.statusCode = 400;
      return next(error);
    }

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      const error = new Error('Request body must be a JSON object');
      error.statusCode = 400;
      return next(error);
    }

    const { permissions, expiresAt } = req.body;
    const hasPermissions = Object.prototype.hasOwnProperty.call(req.body, 'permissions');
    const hasExpiration = Object.prototype.hasOwnProperty.call(req.body, 'expiresAt');

    if (!hasPermissions && !hasExpiration) {
      const error = new Error('Provide permissions and/or expiresAt to update');
      error.statusCode = 400;
      return next(error);
    }

    if (hasPermissions && permissions !== 'view') {
      const error = new Error('Shared documents can only be granted view-only access');
      error.statusCode = 400;
      return next(error);
    }

    let parsedExpiration = null;
    if (hasExpiration) {
      parsedExpiration = parseShareExpiration(expiresAt);
      if (!parsedExpiration.valid) {
        const error = new Error(parsedExpiration.error);
        error.statusCode = 400;
        return next(error);
      }
    }

    const share = await DocumentShare.findById(req.params.id);
    if (!share) {
      const error = new Error('Sharing record not found');
      error.statusCode = 404;
      return next(error);
    }

    if (share.ownerId.toString() !== req.user._id.toString()) {
      const error = new Error('Access forbidden: only the document owner can update sharing permissions');
      error.statusCode = 403;
      return next(error);
    }

    if (share.status !== 'pending' && share.status !== 'accepted') {
      const error = new Error(`Cannot update permissions for a ${share.status} share`);
      error.statusCode = 400;
      return next(error);
    }

    const previousPermissions = share.permissions;
    const updateFields = {};
    if (hasPermissions) updateFields.permissions = permissions;
    if (hasExpiration) updateFields.expiresAt = parsedExpiration.date;

    const updated = await DocumentShare.findOneAndUpdate(
      {
        _id: share._id,
        ownerId: req.user._id,
        status: { $in: ['pending', 'accepted'] },
      },
      { $set: updateFields },
      { new: true }
    )
      .populate('documentId', 'originalName mimeType size isPasswordProtected isDeleted expiryDate expiryReminderDays')
      .populate('ownerId', 'name email')
      .populate('recipientId', 'name email');

    if (!updated) {
      const error = new Error('Share is no longer active');
      error.statusCode = 400;
      return next(error);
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
        previousPermissions,
        newPermissions: updated.permissions,
        expiresAt: updated.expiresAt ? updated.expiresAt.toISOString() : null,
      },
    });

    const responseBody = {
      success: true,
      message: 'Sharing permissions updated',
      data: formatShareResponse(updated),
    };
    if (!logResult.recorded) {
      responseBody.activityRecorded = false;
      responseBody.warning = 'Permissions updated, but activity history could not be recorded.';
    }

    res.status(200).json(responseBody);
  } catch (error) {
    next(error);
  }
};

// PUT /api/shares/:id/revoke - Owner revokes a pending or accepted share immediately
const revokeShare = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      const error = new Error('Invalid share ID');
      error.statusCode = 400;
      return next(error);
    }

    const share = await DocumentShare.findById(req.params.id);
    if (!share) {
      const error = new Error('Sharing record not found');
      error.statusCode = 404;
      return next(error);
    }

    if (share.ownerId.toString() !== req.user._id.toString()) {
      const error = new Error('Access forbidden: only the document owner can revoke sharing');
      error.statusCode = 403;
      return next(error);
    }

    if (share.status !== 'pending' && share.status !== 'accepted') {
      const error = new Error(`Sharing record is already ${share.status}`);
      error.statusCode = 400;
      return next(error);
    }

    const updated = await DocumentShare.findOneAndUpdate(
      {
        _id: share._id,
        ownerId: req.user._id,
        status: { $in: ['pending', 'accepted'] },
      },
      { $set: { status: 'revoked' } },
      { new: true }
    )
      .populate('documentId', 'originalName mimeType size isPasswordProtected isDeleted expiryDate expiryReminderDays')
      .populate('ownerId', 'name email')
      .populate('recipientId', 'name email');

    if (!updated) {
      const error = new Error('Sharing record is no longer active');
      error.statusCode = 400;
      return next(error);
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

    const responseBody = {
      success: true,
      message: 'Sharing access revoked',
      data: formatShareResponse(updated),
    };
    if (!logResult.recorded) {
      responseBody.activityRecorded = false;
      responseBody.warning = 'Sharing revoked, but activity history could not be recorded.';
    }

    res.status(200).json(responseBody);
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
