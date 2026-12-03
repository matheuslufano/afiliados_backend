const express = require('express');

const router = express.Router();
const { requireAuth } = require('../middleware/auth');

const affiliateController =
  require(
    '../controllers/affiliateController'
  );
const affiliateCoverController = require('../controllers/affiliateCoverController');

router.get('/affiliate/covers', requireAuth, affiliateCoverController.search);

router.post(
  '/affiliate',
  requireAuth,
  affiliateController.create
);

router.get(
  '/affiliate',
  requireAuth,
  affiliateController.list
);

router.put(
  '/affiliate/:id',
  requireAuth,
  affiliateController.update
);

router.delete(
  '/affiliate/:id',
  requireAuth,
  affiliateController.delete
);

module.exports = router;
