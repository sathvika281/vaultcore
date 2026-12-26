const express = require('express');
const { protect } = require('../middleware/authMiddleware');
const { createRateLimiter } = require('../middleware/rateLimitMiddleware');

const docPasswordRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  maxAttempts: 15,
  message: 'Too many password attempts. Please try again later.',
});
const {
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
} = require('../controllers/documentController');

const router = express.Router();

// Every document route requires a valid JWT
router.use(protect);

// Static routes must come before /:id routes
router.post('/upload', uploadDocument);
router.post('/bulk-upload', bulkUploadDocuments);
router.get('/trash', listTrashDocuments);
router.get('/activity/me', getMyActivity);
router.get('/activity', missingDocumentId);
router.put('/restore', missingDocumentId);
router.put('/favourite', missingDocumentId);
router.put('/expiry', missingDocumentId);
router.post('/password', missingDocumentId);
router.put('/password', missingDocumentId);
router.delete('/password', missingDocumentId);
router.post('/verify-password', missingDocumentId);
router.delete('/permanent', missingDocumentId);

router.get('/', listDocuments);
router.delete('/', missingDocumentId);
router.get('/:id/view', viewDocument);
router.get('/:id/download', downloadDocument);
router.get('/:id/activity', getDocumentActivity);
router.post('/:id/password', enableDocumentPassword);
router.put('/:id/password', changeDocumentPassword);
router.delete('/:id/password', removeDocumentPassword);
router.post('/:id/verify-password', docPasswordRateLimiter, verifyDocumentPassword);
router.put('/:id/restore', restoreDocument);
router.put('/:id/favourite', updateDocumentFavourite);
router.put('/:id/expiry', updateDocumentExpiry);
router.delete('/:id/permanent', permanentlyDeleteDocument);
router.get('/:id', getDocumentById);
router.put('/:id', updateDocument);
router.delete('/:id', deleteDocument);

module.exports = router;
