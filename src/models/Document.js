const mongoose = require('mongoose');

const documentSchema = new mongoose.Schema(
  {
    originalName: {
      type: String,
      required: true,
      trim: true,
    },
    storageName: {
      type: String,
      required: true,
      unique: true,
    },
    mimeType: {
      type: String,
      required: true,
    },
    size: {
      type: Number,
      required: true,
    },
    contentHash: {
      type: String,
      default: null, // SHA-256 hex digest of file bytes (scoped per owner for duplicate detection)
    },
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User', // Links this document to a User
      required: true,
    },
    isDeleted: {
      type: Boolean,
      default: false,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
    deletedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    expiryDate: {
      type: Date,
      default: null,
    },
    expiryReminderDays: {
      type: Number,
      default: 30,
      min: 0,
      max: 3650,
    },
    isPasswordProtected: {
      type: Boolean,
      default: false,
    },
    isFavourite: {
      type: Boolean,
      default: false,
    },
    accessPassword: {
      type: String,
      default: null,
      select: false, // Never returned in normal queries
    },
    accessPasswordVersion: {
      type: Number,
      default: 0,
      select: false, // Incremented on password change/remove to invalidate old access tokens
    },
  },
  {
    timestamps: true, // Automatically adds createdAt and updatedAt
  }
);

// Fast per-user duplicate detection lookup (non-unique so confirmed duplicates are allowed)
documentSchema.index({ owner: 1, contentHash: 1 });
documentSchema.index({ owner: 1, isDeleted: 1, isFavourite: 1 });

module.exports = mongoose.model('Document', documentSchema);
