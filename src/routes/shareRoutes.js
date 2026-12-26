const express = require('express');
const { protect } = require('../middleware/authMiddleware');
const {
  createShareRequest,
  listIncomingRequests,
  listSharedWithMe,
  listOutgoingShares,
  acceptShareRequest,
  rejectShareRequest,
  updateSharePermissions,
  revokeShare,
} = require('../controllers/shareController');

const router = express.Router();

// Every sharing route requires authentication
router.use(protect);

router.post('/', createShareRequest);
router.get('/incoming', listIncomingRequests);
router.get('/shared-with-me', listSharedWithMe);
router.get('/outgoing', listOutgoingShares);
router.put('/:id/accept', acceptShareRequest);
router.put('/:id/reject', rejectShareRequest);
router.put('/:id/permissions', updateSharePermissions);
router.put('/:id/revoke', revokeShare);

module.exports = router;
