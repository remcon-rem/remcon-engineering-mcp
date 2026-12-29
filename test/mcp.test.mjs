import test from "node:test";
import assert from "node:assert/strict";
import worker, { TOOLS, runTool } from "../src/index.js";

test("GET discovery manifest exposes 5 read-only tools and security headers", async () => {
  const res = await worker.fetch(new Request("https://mcp.remconequipment.com/", { method: "GET" }));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  assert.equal(res.headers.get("content-security-policy"), "default-src 'none'; frame-ancestors 'none'");
  assert.equal(res.headers.get("cache-control"), "public, max-age=300");
  const body = await res.json();
  assert.equal(body.name, "remcon-conveyor-engineering");
  assert.equal(body.tools.length, 5);
  assert.equal(TOOLS.length, 5);
});

test("JSON-RPC initialize, tools/list, and tools/call work end-to-end", async () => {
  const initRes = await worker.fetch(
    new Request("https://mcp.remconequipment.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    })
  );
  assert.equal(initRes.status, 200);
  assert.equal(initRes.headers.get("cache-control"), "no-store");
  const initBody = await initRes.json();
  assert.equal(initBody.result.serverInfo.name, "remcon-conveyor-engineering");

  const listRes = await worker.fetch(
    new Request("https://mcp.remconequipment.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    })
  );
  const listBody = await listRes.json();
  assert.equal(listBody.result.tools.length, 5);

  const callRes = await worker.fetch(
    new Request("https://mcp.remconequipment.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "size_conveyor_tph",
          arguments: {
            belt_width_in: 48,
            burden_depth_in: 6,
            belt_speed_fpm: 120,
            bulk_density_lb_ft3: 9,
            edge_clearance_total_in: 6,
            role: "baler",
          },
        },
      }),
    })
  );
  const callBody = await callRes.json();
  assert.equal(callBody.result.structuredContent.tons_per_hr, 56.7);
  assert.equal(callBody.result.structuredContent.cubic_yd_per_hr, 466.7);
  assert.equal(callBody.result.structuredContent.belt_load_lb_per_ft, 15.75);
});

test("Hardening rejects oversized payloads, bad content types, scanner paths, and absurd inputs", async () => {
  // 1. Unknown scanner path -> 404
  const scanRes = await worker.fetch(
    new Request("https://mcp.remconequipment.com/wp-login.php", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    })
  );
  assert.equal(scanRes.status, 404);

  // 2. Missing application/json -> 415
  const typeRes = await worker.fetch(
    new Request("https://mcp.remconequipment.com/mcp", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "{}",
    })
  );
  assert.equal(typeRes.status, 415);

  // 3. Declared oversized Content-Length -> 413
  const bigHeaderRes = await worker.fetch(
    new Request("https://mcp.remconequipment.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": "999999" },
      body: "{}",
    })
  );
  assert.equal(bigHeaderRes.status, 413);

  // 4. Actual oversized streamed body without Content-Length -> 413
  const hugePayload = JSON.stringify({ jsonrpc: "2.0", id: 9, method: "ping", pad: "x".repeat(20000) });
  const bigBodyRes = await worker.fetch(
    new Request("https://mcp.remconequipment.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: hugePayload,
    })
  );
  assert.equal(bigBodyRes.status, 413);

  // 5. Out-of-range numeric inputs throw cleanly
  assert.throws(() => runTool("size_conveyor_tph", {
    belt_width_in: 1e9,
    burden_depth_in: 6,
    belt_speed_fpm: 120,
    bulk_density_lb_ft3: 9,
  }));
});

test("All five engineering tools compute accurate outputs with zero em dashes", () => {
  const inc = runTool("check_incline_geometry", { lift_ft: 12, run_ft: 30 });
  assert.equal(inc.angle_deg, 21.8);
  assert.equal(inc.center_to_center_ft, 32.31);

  const hop = runTool("size_hopper_capacity", {
    top_length_ft: 12,
    top_width_ft: 10,
    bottom_length_ft: 8,
    bottom_width_ft: 4,
    depth_ft: 6,
    bulk_density_lb_ft3: 9,
    discharge_tph: 15,
  });
  assert.equal(hop.struck_volume_ft3, 427.9);
  assert.equal(hop.material_capacity_tons, 1.93);
  assert.equal(hop.surge_buffer_minutes, 7.7);

  const diag = runTool("diagnose_conveyor_frame", {
    frame_pumps_under_load: true,
    stringer_permanent_bow: true,
    diagonals_out_of_square: false,
    multiple_weld_cracks: false,
  });
  assert.equal(diag.verdict, "replace");

  const mats = runTool("lookup_recycling_material", { query: "glass" });
  assert.equal(mats.count, 1);
  assert.equal(mats.materials[0].slug, "glass_cullet");

  const serialized = JSON.stringify({ inc, hop, diag, mats });
  assert.equal(serialized.includes("\u2014"), false);
  assert.equal(serialized.includes("\u2013"), false);
});
