// Run on the central backend only. Keep this key with the server's private .env.
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const file = path.resolve(__dirname, "../.env");
const existing = require("dotenv").parse(fs.readFileSync(file));
if (existing.CHECKOUT_EMAIL_KEY || process.env.CHECKOUT_EMAIL_KEY) {
  console.log("Checkout email key already configured. No changes made.");
} else {
  fs.appendFileSync(file, "\nCHECKOUT_EMAIL_KEY=" + randomBytes(32).toString("hex") + "\n");
  console.log("Checkout email key configured. Keep the server .env private and backed up.");
}
