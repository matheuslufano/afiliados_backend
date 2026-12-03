const express = require('express');
const authController = require('../controllers/authController');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.get('/auth/me', requireAuth, authController.me);
router.patch('/auth/me/sidebar-preference', requireAuth, authController.updateSidebarPreference);

router.post(
  '/auth/login',
  authController.login
);

module.exports = router;
