import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import test from "node:test";

import checkInRoutes from "../src/routes/checkInRoutes.js";
import checkOutRoutes from "../src/routes/checkOutRoutes.js";

test("room check-in rejects an explicitly empty guest selection", async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.authUser = { id: "55555555-5555-4555-8555-555555555555", role: "RECEPTIONIST" };
    next();
  });
  app.use("/api/check-ins", checkInRoutes);
  const server = createServer(app);

  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const response = await fetch(`http://127.0.0.1:${address.port}/api/check-ins/room`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        booking_id: "11111111-1111-4111-8111-111111111111",
        room_id: "22222222-2222-4222-8222-222222222222",
        checked_in_by: "55555555-5555-4555-8555-555555555555",
        guest_ids: [],
      }),
    });

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { message: "Select at least one guest to check in." });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});

test("room check-out rejects an explicitly empty guest selection", async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.authUser = { id: "55555555-5555-4555-8555-555555555555", role: "RECEPTIONIST" };
    next();
  });
  app.use("/api/check-outs", checkOutRoutes);
  const server = createServer(app);

  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const response = await fetch(`http://127.0.0.1:${address.port}/api/check-outs/room`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        booking_id: "11111111-1111-4111-8111-111111111111",
        room_id: "22222222-2222-4222-8222-222222222222",
        checkout_type: "SCHEDULED",
        guest_ids: [],
      }),
    });

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { message: "Select at least one guest to check out." });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});
