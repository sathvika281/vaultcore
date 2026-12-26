const express = require('express');
const { protect } = require('../middleware/authMiddleware');
const { authorizeRoles } = require('../middleware/roleMiddleware');
const { listUsers, updateUserRole } = require('../controllers/userController');
const { listDocuments } = require('../controllers/documentController');

const router = express.Router();

// Every admin route requires a valid JWT AND the 'admin' role
router.use(protect, authorizeRoles('admin'));

router.get('/users', listUsers);
router.get('/documents', listDocuments);
router.put('/users/:id/role', updateUserRole);

module.exports = router;
