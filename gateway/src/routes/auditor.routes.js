const express = require("express");
const db = require("../db/client");
const verifyService = require("../services/verifyService");
const auditChain = require("../services/auditChain");

const router = express.Router();

// GET /verify?evaluation_id=...
router.get("/verify", async (req, res) => {
  const { evaluation_id } = req.query;
  if (!evaluation_id) {
    return res.status(422).json({ error: "missing_evaluation_id" });
  }
  const result = await verifyService.runVerification(evaluation_id);
  res.json(result);
});

// GET /audit-chain
router.get("/audit-chain", (req, res) => {
  const entries = db.prepare("SELECT * FROM audit_chain ORDER BY entry_id ASC").all();
  const integrity = auditChain.verifyChainIntegrity();
  res.json({ entries, integrity });
});

module.exports = router;
