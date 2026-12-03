var express = require('express');
var router = express.Router();

/* GET health check. */
router.get('/', function(req, res) {
  res.status(200).json({ status: 'ok', service: 'ai-workspace-backend' });
});

router.get('/health', function(req, res) {
  res.status(200).json({ status: 'ok', service: 'ai-workspace-backend' });
});

module.exports = router;
