const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");

const DB_PATH = process.env.DB_PATH || path.join(__dirname, "..", "..", "data", "certiproof.db");

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

const schema = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
db.exec(schema);

function columnExists(table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}
function addColumnIfMissing(table, column, definition) {
  if (!columnExists(table, column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

// Breaking demo schema: new installs get grade_result_json from schema.sql.
// Existing DBs that still have criterion_scores_json keep that column; new rows
// write grade_result_json (and criterion_scores_json if it is NOT NULL).
addColumnIfMissing("evaluations", "grade_result_json", "TEXT");
addColumnIfMissing("evaluations", "packed_inputs_hash", "TEXT");
addColumnIfMissing("evaluations", "rubric_binding_hash", "TEXT");

function evaluationsHasLegacyScoresColumn() {
  return columnExists("evaluations", "criterion_scores_json");
}

function gradeResultSelectSql(alias = "e") {
  if (evaluationsHasLegacyScoresColumn()) {
    return `COALESCE(${alias}.grade_result_json, ${alias}.criterion_scores_json) AS grade_result_json`;
  }
  return `${alias}.grade_result_json`;
}

module.exports = db;
module.exports.evaluationsHasLegacyScoresColumn = evaluationsHasLegacyScoresColumn;
module.exports.gradeResultSelectSql = gradeResultSelectSql;
