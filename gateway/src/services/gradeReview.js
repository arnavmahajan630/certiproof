// Human grade-review overlay. The ZK evaluation row is never mutated; these
// fields exist so the UI can show "modified marks" beside the proven score.

function fromDispute(zkScore, dispute) {
  if (!dispute) {
    return {
      zk_score: zkScore,
      modified_score: null,
      display_score: zkScore,
      review_status: null,
      review: null,
    };
  }

  const review = {
    dispute_id: dispute.dispute_id,
    raised_by: dispute.raised_by,
    reason: dispute.reason,
    proposed_score: dispute.proposed_score,
    status: dispute.status,
    assigned_to: dispute.assigned_to || "teacher_2",
    teacher2_id: dispute.teacher2_id,
    teacher2_score: dispute.teacher2_score,
    teacher2_reason: dispute.teacher2_reason,
    raised_at: dispute.raised_at,
    resolved_at: dispute.resolved_at,
  };

  const modified =
    review.status === "resolved" && review.teacher2_score != null ? review.teacher2_score : null;

  return {
    zk_score: zkScore,
    modified_score: modified,
    display_score: modified != null ? modified : zkScore,
    review_status: review.status,
    review,
  };
}

function attachToRow(row) {
  const dispute = row.dispute_id
    ? {
        dispute_id: row.dispute_id,
        raised_by: row.raised_by,
        reason: row.dispute_reason,
        proposed_score: row.proposed_score,
        status: row.dispute_status,
        assigned_to: row.assigned_to,
        teacher2_id: row.teacher2_id,
        teacher2_score: row.teacher2_score,
        teacher2_reason: row.teacher2_reason,
        raised_at: row.disputed_at,
        resolved_at: row.resolved_at,
      }
    : null;

  const overlay = fromDispute(row.final_score, dispute);
  return {
    ...row,
    zk_score: overlay.zk_score,
    modified_score: overlay.modified_score,
    display_score: overlay.display_score,
    review_status: overlay.review_status,
    review: overlay.review,
  };
}

const DISPUTE_JOIN = `
  d.dispute_id, d.raised_by, d.reason AS dispute_reason, d.proposed_score,
  d.status AS dispute_status, d.assigned_to, d.teacher2_id, d.teacher2_score,
  d.teacher2_reason, d.raised_at AS disputed_at, d.resolved_at
`;

module.exports = { fromDispute, attachToRow, DISPUTE_JOIN };
