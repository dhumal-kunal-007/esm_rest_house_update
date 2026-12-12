// Run a reviewed, transactional migration using the backend's configured database.
const fs = require("node:fs");
require("dotenv").config({ quiet: true });
const { Pool } = require("pg");
const file = process.argv[2];
if (!file) { console.error("Usage: node scripts/apply-sql-migration.cjs <migration.sql>"); process.exit(1); }
const pool = new Pool({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), database: process.env.DB_NAME, user: process.env.DB_USER, password: process.env.DB_PASSWORD });
(async () => {
  try { await pool.query(fs.readFileSync(file, "utf8")); console.log(`Applied ${file}`); }
  finally { await pool.end(); }
})().catch((error) => { console.error(error.message); process.exitCode = 1; });
