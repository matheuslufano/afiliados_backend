const express = require('express');
const { requireAuth, requireManager } = require('../middleware/auth');
const controller = require('../controllers/institutionalSiteContentController');

const router = express.Router();
router.get('/site/content/institutional', controller.readPublic);
router.get('/admin/site/content/institutional', requireAuth, controller.readDraft);
router.put('/admin/site/content/institutional', requireAuth, requireManager, controller.saveDraft);
router.post('/admin/site/content/institutional/publication', requireAuth, requireManager, controller.publish);

module.exports = router;
