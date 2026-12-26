const mongoose = require('mongoose');

const SHARE_PERMISSIONS = ['view', 'download', 'view_and_download'];
const SHARE_STATUSES = ['pending', 'accepted', 'rejected', 'revoked'];

const documentShareSchema = new mongoose.Schema(
  {
    documentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Document',
      required: true,
      index: true,
    },
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    recipientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    permissions: {
      type: String,
      required: true,
      enum: SHARE_PERMISSIONS,
    },
    status: {
      type: String,
      required: true,
      enum: SHARE_STATUSES,
      default: 'pending',
      index: true,
    },
    expiresAt: {
      type: Date,
      default: null,
    },
    respondedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Prevent duplicate pending or accepted shares for the same document and recipient.
// Rejected and revoked shares do not block creating a new request later.
documentShareSchema.index(
  { documentId: 1, recipientId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ['pending', 'accepted'] } },
  }
);

documentShareSchema.statics.SHARE_PERMISSIONS = SHARE_PERMISSIONS;
documentShareSchema.statics.SHARE_STATUSES = SHARE_STATUSES;

module.exports = mongoose.model('DocumentShare', documentShareSchema);
