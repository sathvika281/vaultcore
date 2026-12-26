const mongoose = require('mongoose');

const ALLOWED_ACTIONS = [
  'UPLOAD',
  'VIEW',
  'DOWNLOAD',
  'RENAME',
  'UPDATE_EXPIRY',
  'DELETE',
  'RESTORE',
  'PERMANENT_DELETE',
  'PASSWORD_PROTECTION_ENABLED',
  'PASSWORD_CHANGED',
  'PASSWORD_PROTECTION_REMOVED',
  'SHARE_REQUESTED',
  'SHARE_ACCEPTED',
  'SHARE_REJECTED',
  'SHARE_REVOKED',
  'SHARE_PERMISSION_UPDATED',
  'SHARED_DOCUMENT_VIEWED',
  'SHARED_DOCUMENT_DOWNLOADED',
];

const documentActivitySchema = new mongoose.Schema(
  {
    documentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Document',
      required: true,
      index: true,
    },
    documentName: {
      type: String,
      required: true,
      trim: true,
    },
    // Preserved so ownership checks still work after permanent document deletion
    documentOwnerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    action: {
      type: String,
      required: true,
      enum: ALLOWED_ACTIONS,
    },
    details: {
      type: String,
      default: '',
      trim: true,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  }
);

documentActivitySchema.statics.ALLOWED_ACTIONS = ALLOWED_ACTIONS;

module.exports = mongoose.model('DocumentActivity', documentActivitySchema);
