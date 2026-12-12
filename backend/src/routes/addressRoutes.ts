import { Router } from "express";
import { pool } from "../config/db.js";

const router = Router();

router.get("/pincode/:pincode", async (req, res) => {
  const { pincode } = req.params;
  if (!/^[1-9][0-9]{5}$/.test(pincode)) {
    return res.status(400).json({ success: false, message: "Enter a valid six-digit PIN Code." });
  }
  try {
    const result = await pool.query(
      `SELECT id::text, post_office_name, locality, taluka, district, state
       FROM postal_address_master WHERE pincode = $1
       ORDER BY post_office_name, district, state, id`,
      [pincode]
    );
    res.set("Cache-Control", "no-store");
    return res.json({ success: true, records: result.rows });
  } catch (error) {
    console.error("PIN Code lookup failed:", error);
    return res.status(500).json({ success: false, message: "PIN Code lookup is unavailable. Enter the address manually." });
  }
});

export default router;
