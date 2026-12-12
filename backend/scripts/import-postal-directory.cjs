// Run on the database server/admin workstation, never inside the Electron installer.
// Usage: node scripts/import-postal-directory.cjs "../datasets/directory.csv"
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const crypto = require("node:crypto");
require("dotenv").config();
const { Pool } = require("pg");

const csvPath = process.argv[2];
if (!csvPath) {
  console.error("Usage: node scripts/import-postal-directory.cjs <path-to-csv>");
  process.exit(1);
}
const pool = new Pool({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), database: process.env.DB_NAME, user: process.env.DB_USER, password: process.env.DB_PASSWORD });
const headersExpected = ["officename", "pincode", "officeType", "Deliverystatus", "divisionname", "regionname", "circlename", "Taluk", "Districtname", "statename", "Telephone", "RelatedSuboffice", "RelatedHeadoffice"];

// Handles quoted commas, escaped quotes and quoted newlines without a CSV dependency.
async function* parseCsv(file) {
  const lines = readline.createInterface({ input: fs.createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  let record = [], field = "", quoted = false, started = false;
  for await (const line of lines) {
    if (started && quoted) field += "\n";
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') { field += '"'; i++; }
        else if (ch === '"') quoted = false;
        else field += ch;
      } else if (ch === '"' && field === "") quoted = true;
      else if (ch === ",") { record.push(field); field = ""; }
      else field += ch;
    }
    started = true;
    if (!quoted) { record.push(field); yield record; record = []; field = ""; started = false; }
  }
  if (quoted) throw new Error("CSV ends inside a quoted field");
}

const clean = (value) => String(value ?? "").trim().replace(/\s+/g, " ");
const optional = (value) => { const result = clean(value); return /^(?:|NA|N\/A|NIL|NULL|NOT AVAILABLE)$/i.test(result) ? null : result; };

async function main() {
  const client = await pool.connect();
  let rows = 0, invalid = 0, inserted = 0, headers, batch = [];
  try {
    await client.query(fs.readFileSync(path.join(__dirname, "../sql/migrations/20261212_postal_address_master.sql"), "utf8"));
    await client.query("BEGIN");
    const flush = async () => {
      if (!batch.length) return;
      const result = await client.query(`
        INSERT INTO postal_address_master (source_key, pincode, post_office_name, locality, taluka, district, state, source_name, source_data)
        SELECT source_key, pincode, post_office_name, NULL, taluka, district, state, 'india_post_csv', source_data
        FROM jsonb_to_recordset($1::jsonb) AS x(source_key text, pincode text, post_office_name text, taluka text, district text, state text, source_data jsonb)
        ON CONFLICT (source_key) DO NOTHING`, [JSON.stringify(batch)]);
      inserted += result.rowCount; batch = [];
    };
    for await (const values of parseCsv(csvPath)) {
      if (!headers) {
        headers = values.map((v) => v.replace(/^\uFEFF/, "").trim());
        if (headers.length !== headersExpected.length || headers.some((h, i) => h !== headersExpected[i])) throw new Error("Unexpected CSV columns: " + headers.join(", "));
        continue;
      }
      if (values.length !== headers.length) throw new Error(`CSV record ${rows + 2} has ${values.length} columns, expected ${headers.length}`);
      rows++;
      const source = Object.fromEntries(headers.map((header, i) => [header, clean(values[i])]));
      if (!/^[1-9][0-9]{5}$/.test(source.pincode) || !source.officename) { invalid++; continue; }
      const identity = headers.map((key) => source[key].toLocaleLowerCase("en-IN"));
      batch.push({ source_key: crypto.createHash("sha256").update(JSON.stringify(identity)).digest("hex"), pincode: source.pincode, post_office_name: source.officename, taluka: optional(source.Taluk), district: optional(source.Districtname), state: optional(source.statename), source_data: source });
      if (batch.length >= 500) await flush();
    }
    if (!headers) throw new Error("CSV is empty");
    await flush();
    await client.query("COMMIT");
    const totals = await client.query(`SELECT count(*)::int AS records, count(DISTINCT pincode)::int AS unique_pins, count(*) FILTER (WHERE taluka IS NULL)::int AS missing_taluka, count(*) FILTER (WHERE district IS NULL)::int AS missing_district, count(*) FILTER (WHERE state IS NULL)::int AS missing_state FROM postal_address_master`);
    const states = await client.query("SELECT COALESCE(state, '(missing)') AS state, count(*)::int AS records FROM postal_address_master GROUP BY state ORDER BY state");
    console.log(JSON.stringify({ csv_rows: rows, invalid_rows: invalid, inserted, already_present_or_duplicates: rows - invalid - inserted, totals: totals.rows[0], states: states.rows }, null, 2));
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); await pool.end(); }
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
