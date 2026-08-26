#!/usr/bin/env bash
# Builds the two pre-cached demo records for the Break-It act (docs/demo_script.md):
# one clean, verifiably valid record, and one deliberately tampered record whose
# specific failure reason is meant to be shown live. Proving happens here, ahead of
# time — the demo itself only ever calls the fast /verify path, per doc 00 Appendix 8.3.
#
# Usage: ./seed_demo_data.sh
# Requires: gateway on :4000, ml-worker on :8001, both already running.
set -euo pipefail

GW=http://127.0.0.1:4000
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/fixtures/demo_records.json"

RUBRIC='{"rubric":{"reference":"Green plants prepare food by photosynthesis using carbon dioxide and water.","protected_terms":["CO2","O2"],"criteria":[
  {"expectation":"Identifies carbon dioxide and water as the raw materials of photosynthesis."},
  {"expectation":"States that chlorophyll absorbs sunlight or is required to capture light energy."},
  {"expectation":"States that sunlight or light energy is essential for photosynthesis."},
  {"expectation":"Identifies glucose or carbohydrate as the food product formed."},
  {"expectation":"Identifies oxygen as a by-product that is released."}
]},"certifiedBy":"demo_seed"}'

echo "=== Certifying demo batch (Biology — photosynthesis) ==="
BATCH=$(curl -s -X POST $GW/teacher/batches -H 'Content-Type: application/json' -H 'X-Role: teacher' \
  -d "$RUBRIC")
BATCH_ID=$(echo "$BATCH" | python3 -c "import json,sys;print(json.load(sys.stdin)['batch_id'])")
echo "batch_id=$BATCH_ID"

echo ""
echo "=== Record 1: CLEAN — genuine answer, untouched after proving ==="
CLEAN_ANSWER="Plants make food by photosynthesis. They use carbon dioxide from air and water from the soil. Chlorophyll in leaves absorbs sunlight, and light energy is necessary. The food produced is glucose, and oxygen is released as a by-product."
CLEAN_SUB=$(curl -s -X POST $GW/student/submissions -H 'Content-Type: application/json' -H 'X-Role: student' \
  -d "$(python3 -c "import json;print(json.dumps({'batch_id':'$BATCH_ID','student_id':'demo_clean_student','answer_text':'''$CLEAN_ANSWER'''}))")")
CLEAN_EVAL_ID=$(echo "$CLEAN_SUB" | python3 -c "import json,sys;print(json.load(sys.stdin)['evaluation_id'])")
CLEAN_SCORE=$(echo "$CLEAN_SUB" | python3 -c "import json,sys;print(json.load(sys.stdin)['evaluation']['final_score'])")
echo "clean evaluation_id=$CLEAN_EVAL_ID final_score=$CLEAN_SCORE"
curl -s "$GW/verify?evaluation_id=$CLEAN_EVAL_ID" | python3 -m json.tool

echo ""
echo "=== Record 2: TAMPERED — witness-substitution vector (the one worth naming in the demo) ==="
TAMPER_ANSWER="Plants take in sunlight and water to make food for themselves. They also release oxygen into the air while doing this."
TAMPER_SUB=$(curl -s -X POST $GW/student/submissions -H 'Content-Type: application/json' -H 'X-Role: student' \
  -d "$(python3 -c "import json;print(json.dumps({'batch_id':'$BATCH_ID','student_id':'demo_tampered_student','answer_text':'''$TAMPER_ANSWER'''}))")")
TAMPER_EVAL_ID=$(echo "$TAMPER_SUB" | python3 -c "import json,sys;print(json.load(sys.stdin)['evaluation_id'])")
ORIG_SCORE=$(echo "$TAMPER_SUB" | python3 -c "import json,sys;print(json.load(sys.stdin)['evaluation']['final_score'])")

DB="$HERE/../gateway/data/certiproof.db"
sqlite3 "$DB" "UPDATE evaluations SET grade_result_json = '{\"score\":5,\"decisions\":[],\"missing\":[]}' WHERE evaluation_id = '$TAMPER_EVAL_ID';"

echo "tampered evaluation_id=$TAMPER_EVAL_ID (original genuine final_score was $ORIG_SCORE; grade_result_json now fabricated)"
curl -s "$GW/verify?evaluation_id=$TAMPER_EVAL_ID" | python3 -m json.tool

python3 -c "
import json
json.dump({
    'batch_id': '$BATCH_ID',
    'clean': {'evaluation_id': '$CLEAN_EVAL_ID', 'final_score': $CLEAN_SCORE, 'note': 'untouched, verifies clean'},
    'tampered': {'evaluation_id': '$TAMPER_EVAL_ID', 'original_final_score': $ORIG_SCORE, 'note': 'witness-substitution vector: grade_result_json fabricated after proving; proof itself still structurally valid, witness_hash check catches it'}
}, open('$OUT', 'w'), indent=2)
"
echo ""
echo "=== Wrote demo record manifest -> $OUT ==="
echo "Use these two evaluation_ids directly in the Auditor view for Act 4 (Break-It) of docs/demo_script.md."
