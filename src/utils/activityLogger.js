const DocumentActivity = require('../models/DocumentActivity');

// Records a document activity without throwing up to break an already-completed document action.
// Returns { recorded: true, activity } on success or { recorded: false, error } on failure.
const recordActivity = async ({
  documentId,
  documentName,
  documentOwnerId = null,
  userId,
  action,
  details = '',
  metadata = {},
}) => {
  try {
    const activity = await DocumentActivity.create({
      documentId,
      documentName,
      documentOwnerId,
      userId,
      action,
      details,
      metadata,
    });

    return { recorded: true, activity };
  } catch (error) {
    console.error(`[ERROR] Activity log failed (${action} for doc ${documentId}): ${error.message}`);
    return { recorded: false, error: error.message };
  }
};

// Formats a DocumentActivity record into a clean API response object (never exposes passwords)
const formatActivityResponse = (activity) => {
  const performer =
    activity.userId && typeof activity.userId === 'object' && activity.userId.email
      ? {
          id: activity.userId._id,
          name: activity.userId.name,
          email: activity.userId.email,
          role: activity.userId.role,
        }
      : null;

  return {
    id: activity._id,
    documentId: activity.documentId,
    documentName: activity.documentName,
    action: activity.action,
    details: activity.details || '',
    metadata: activity.metadata || {},
    performedBy: performer,
    createdAt: activity.createdAt,
  };
};

module.exports = {
  ALLOWED_ACTIONS: DocumentActivity.ALLOWED_ACTIONS,
  recordActivity,
  formatActivityResponse,
};
