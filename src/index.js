// Public Read-Only Remcon Equipment Conveyor Engineering MCP Server (Cloudflare Worker)
// Endpoint: https://mcp.remconequipment.com/mcp (Streamable HTTP JSON-RPC 2.0 MCP, zero auth, read-only)
//
// Security hardening:
//   - Zero bindings (no D1, KV, R2, secrets, or outbound fetch calls)
//   - Strict 16 KB request body limit enforced on both Content-Length and streamed chunks
//   - Strict path allowlist (/ and /mcp) and application/json Content-Type enforcement on POST
//   - Strict security response headers (nosniff, DENY framing, CSP default-src 'none')
//   - Strict finite numeric bounds on all tool inputs
//
// Tools exposed:
//   1. size_conveyor_tph         - Volumetric flow (yd3/hr), mass throughput (TPH), belt load (lb/ft)
//   2. check_incline_geometry    - Solve lift/run/angle + center-to-center length + belt surface guidance
//   3. size_hopper_capacity      - Rectangular frustum volume, loose material capacity inside hopper, surge mins
//   4. diagnose_conveyor_frame   - Four-check structural rebuild vs replace test
//   5. lookup_recycling_material - Recycling & MRF material bulk density, speed, and incline reference ranges

const SERVER_INFO = {
  name: "remcon-conveyor-engineering",
  version: "1.0.1",
};

const PROTOCOL_VERSION = "2025-03-26";
const MAX_BODY_BYTES = 16 * 1024;
const ALLOWED_PATHS = new Set(["/", "/mcp"]);

const SECURITY_HEADERS = {
  "access-control-allow-origin": "*",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
};

export const MATERIALS = [
  { slug: "loose_occ", name: "Loose OCC cardboard", density_lb_ft3: [5, 6, 8], smooth_incline_max_deg: 18, cleated_incline_max_deg: 30, speed_fpm: [60, 150], notes: "Wet corrugated loses friction fast; cleated belts standard above 18 degrees." },
  { slug: "single_stream_mrf", name: "Single-stream commingled MRF", density_lb_ft3: [7, 9, 12], smooth_incline_max_deg: 18, cleated_incline_max_deg: 32, speed_fpm: [50, 900], notes: "Manual sort belts run 50 to 80 FPM; optical sorting acceleration belts run 450 to 900 FPM." },
  { slug: "pet_hdpe_bottles", name: "Loose PET / HDPE containers", density_lb_ft3: [3, 4, 5], smooth_incline_max_deg: 15, cleated_incline_max_deg: 30, speed_fpm: [60, 900], notes: "Cylindrical bottles roll rather than slide; keep smooth inclines shallow or cleat the belt." },
  { slug: "aluminum_ubc", name: "Loose aluminum UBC cans", density_lb_ft3: [4, 5, 6], smooth_incline_max_deg: 16, cleated_incline_max_deg: 30, speed_fpm: [80, 400], notes: "Light cylindrical load; watch air drafts and eddy-current head pulley spacing." },
  { slug: "glass_cullet", name: "Crushed glass cullet", density_lb_ft3: [80, 85, 95], smooth_incline_max_deg: 18, cleated_incline_max_deg: 28, speed_fpm: [100, 250], notes: "High density and severe abrasion; fines act like bearings under mixed streams." },
  { slug: "crushed_aggregate", name: "Crushed stone / C&D aggregate", density_lb_ft3: [95, 100, 110], smooth_incline_max_deg: 20, cleated_incline_max_deg: 28, speed_fpm: [150, 350], notes: "Use impact beds or impact idlers at load zones and conservative CEMA idler spacing." },
  { slug: "shredded_wood", name: "Shredded wood / mulch / biomass", density_lb_ft3: [15, 18, 22], smooth_incline_max_deg: 20, cleated_incline_max_deg: 32, speed_fpm: [60, 250], notes: "Moisture swings bulk density sharply; size drives for wet peak loads." },
  { slug: "scrap_tire_wire", name: "Shredded tire chips & steel wire", density_lb_ft3: [28, 35, 45], smooth_incline_max_deg: 18, cleated_incline_max_deg: 28, speed_fpm: [60, 180], notes: "Exposed bead wire slices rubber belts; steel-flight beltless drag chains avoid punctures." },
];

export const TOOLS = [
  {
    name: "size_conveyor_tph",
    description: "Estimate flat or slider-bed conveyor throughput (short TPH), volumetric flow (yd3/hr), and belt load (lb/ft) for recycling, MRF, baler feed, or optical acceleration lines.",
    inputSchema: {
      type: "object",
      required: ["belt_width_in", "burden_depth_in", "belt_speed_fpm", "bulk_density_lb_ft3"],
      properties: {
        belt_width_in: { type: "number", description: "Nominal belt width in inches (typically 12 to 96)" },
        burden_depth_in: { type: "number", description: "Average material burden depth on belt in inches" },
        belt_speed_fpm: { type: "number", description: "Belt speed in feet per minute (60 to 900 FPM)" },
        bulk_density_lb_ft3: { type: "number", description: "Loose material bulk density in lb/ft3" },
        edge_clearance_total_in: { type: "number", description: "Combined left+right skirt/edge clearance in inches (default 6)" },
        role: { type: "string", enum: ["sort", "baler", "optical", "bulk"], description: "Conveyor operating role" },
      },
    },
  },
  {
    name: "check_incline_geometry",
    description: "Solve any one of vertical lift (ft), horizontal run (ft), or slope angle (deg) from the other two, plus straight center-to-center belt length and belt surface guidance.",
    inputSchema: {
      type: "object",
      properties: {
        lift_ft: { type: "number", description: "Vertical lift in feet" },
        run_ft: { type: "number", description: "Horizontal run in feet" },
        angle_deg: { type: "number", description: "Incline angle in degrees (between 0 and 90)" },
      },
    },
  },
  {
    name: "size_hopper_capacity",
    description: "Compute rectangular frustum feed hopper struck volume (ft3, yd3), loose material capacity held inside the hopper (lb, tons), and surge buffer minutes.",
    inputSchema: {
      type: "object",
      required: ["top_length_ft", "top_width_ft", "bottom_length_ft", "bottom_width_ft", "depth_ft", "bulk_density_lb_ft3"],
      properties: {
        top_length_ft: { type: "number" },
        top_width_ft: { type: "number" },
        bottom_length_ft: { type: "number" },
        bottom_width_ft: { type: "number" },
        depth_ft: { type: "number" },
        bulk_density_lb_ft3: { type: "number" },
        discharge_tph: { type: "number", description: "Optional discharge conveyor rate in short TPH for surge minutes" },
      },
    },
  },
  {
    name: "diagnose_conveyor_frame",
    description: "Run Remcon Equipment's four-check structural conveyor frame test to decide between rebuilding wear parts on a sound frame versus replacing an undersized or yielded frame.",
    inputSchema: {
      type: "object",
      required: ["frame_pumps_under_load", "stringer_permanent_bow", "diagonals_out_of_square", "multiple_weld_cracks"],
      properties: {
        frame_pumps_under_load: { type: "boolean" },
        stringer_permanent_bow: { type: "boolean" },
        diagonals_out_of_square: { type: "boolean" },
        multiple_weld_cracks: { type: "boolean" },
        wear_parts_worn: { type: "boolean", description: "Whether belt, slats, wear strips, lagging, or bearings are worn (default true)" },
      },
    },
  },
  {
    name: "lookup_recycling_material",
    description: "Look up practical loose bulk density (lb/ft3), smooth vs cleated incline limits, and typical belt speed ranges for recycling and MRF material streams.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional keyword filter such as 'occ', 'glass', 'pet', 'single', 'tire', or leave empty to return all materials" },
      },
    },
  },
];

const r2 = (n) => Math.round(n * 100) / 100;
const r1 = (n) => Math.round(n * 10) / 10;

function finiteInRange(val, minExclusive, maxInclusive, label) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= minExclusive || n > maxInclusive) {
    throw new Error(`${label} must be a finite number between ${minExclusive} and ${maxInclusive}`);
  }
  return n;
}

export function runTool(name, args = {}) {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("Tool arguments must be a JSON object");
  }

  if (name === "size_conveyor_tph") {
    const w = finiteInRange(args.belt_width_in, 0, 240, "belt_width_in");
    const d = finiteInRange(args.burden_depth_in, 0, 120, "burden_depth_in");
    const fpm = finiteInRange(args.belt_speed_fpm, 0, 5000, "belt_speed_fpm");
    const dens = finiteInRange(args.bulk_density_lb_ft3, 0, 500, "bulk_density_lb_ft3");
    const edge = args.edge_clearance_total_in == null ? 6 : Number(args.edge_clearance_total_in);
    if (!Number.isFinite(edge) || edge < 0 || edge > 120) {
      throw new Error("edge_clearance_total_in must be a finite number between 0 and 120");
    }
    const role = typeof args.role === "string" ? args.role : "baler";
    const usableW = Math.max(4, w - Math.max(0, edge));
    const cfh = (usableW / 12) * (d / 12) * fpm * 60;
    const ydh = cfh / 27;
    const tph = (cfh * dens) / 2000;
    const lbf = (usableW / 12) * (d / 12) * dens;
    const warnings = [];
    if (role === "optical" && fpm < 450) warnings.push("Optical sorting acceleration belts normally run 450 to 900 FPM for monolayer singulation.");
    if (role === "sort" && fpm > 90) warnings.push("Above 80 to 90 FPM manual pickers struggle to pull contaminants cleanly.");
    if (role === "baler" && fpm > 200) warnings.push("Baler feed conveyors normally stay under 180 FPM to prevent charge-box bridging.");
    return {
      usable_width_in: r2(usableW),
      cubic_ft_per_hr: r1(cfh),
      cubic_yd_per_hr: r1(ydh),
      tons_per_hr: r2(tph),
      belt_load_lb_per_ft: r2(lbf),
      warnings,
      provider: "Remcon Equipment, Inc. (Airway Heights, WA) | https://www.remconequipment.com/conveyor-calculators",
    };
  }

  if (name === "check_incline_geometry") {
    let L = args.lift_ft != null ? finiteInRange(args.lift_ft, 0, 500, "lift_ft") : null;
    let R = args.run_ft != null ? finiteInRange(args.run_ft, 0, 5000, "run_ft") : null;
    let A = args.angle_deg != null ? finiteInRange(args.angle_deg, 0, 89.9, "angle_deg") : null;
    const count = [L, R, A].filter((v) => v !== null).length;
    if (count < 2) throw new Error("Provide at least two of lift_ft, run_ft, or angle_deg.");
    if (A === null) A = (Math.atan(L / R) * 180) / Math.PI;
    else if (R === null) R = L / Math.tan((A * Math.PI) / 180);
    else if (L === null) L = R * Math.tan((A * Math.PI) / 180);
    const len = Math.hypot(L, R);
    let surface = "Corrugated sidewall pocket belt or horizontal-to-incline elbow-up redesign recommended";
    if (A <= 18) surface = "Smooth belt typically workable on dry material (confirm wet/rolling streams)";
    else if (A <= 25) surface = "Rough-top or cleated belt recommended; smooth belts roll back wet or cylindrical loads";
    else if (A <= 35) surface = "Cleated belt required for recycling/waste lines (check minimum pulley diameter and cleat return clearance)";
    return {
      lift_ft: r2(L),
      run_ft: r2(R),
      angle_deg: r2(A),
      center_to_center_ft: r2(len),
      surface_guidance: surface,
      provider: "Remcon Equipment, Inc. | https://www.remconequipment.com/guide-conveyor-incline-angle",
    };
  }

  if (name === "size_hopper_capacity") {
    const tl = finiteInRange(args.top_length_ft, 0, 200, "top_length_ft");
    const tw = finiteInRange(args.top_width_ft, 0, 200, "top_width_ft");
    const bl = finiteInRange(args.bottom_length_ft, 0, 200, "bottom_length_ft");
    const bw = finiteInRange(args.bottom_width_ft, 0, 200, "bottom_width_ft");
    const d = finiteInRange(args.depth_ft, 0, 100, "depth_ft");
    const dens = finiteInRange(args.bulk_density_lb_ft3, 0, 500, "bulk_density_lb_ft3");
    const a1 = tl * tw, a2 = bl * bw;
    const cf = (d / 3) * (a1 + a2 + Math.sqrt(a1 * a2));
    const yd = cf / 27;
    const lb = cf * dens;
    const tons = lb / 2000;
    const tph = args.discharge_tph != null ? finiteInRange(args.discharge_tph, 0, 10000, "discharge_tph") : null;
    const mins = tph !== null ? (tons / tph) * 60 : null;
    return {
      struck_volume_ft3: r1(cf),
      struck_volume_yd3: r2(yd),
      material_capacity_lb: Math.round(lb),
      material_capacity_tons: r2(tons),
      weight_basis: "Loose material capacity held inside the hopper (not steel structure weight)",
      surge_buffer_minutes: mins !== null ? r1(mins) : null,
      provider: "Remcon Equipment, Inc. | https://www.remconequipment.com/storage-bins-bunkers-and-hoppers",
    };
  }

  if (name === "diagnose_conveyor_frame") {
    const checks = {
      frame_pumps_under_load: Boolean(args.frame_pumps_under_load),
      stringer_permanent_bow: Boolean(args.stringer_permanent_bow),
      diagonals_out_of_square: Boolean(args.diagonals_out_of_square),
      multiple_weld_cracks: Boolean(args.multiple_weld_cracks),
    };
    const failed = Object.entries(checks).filter(([, v]) => v).map(([k]) => k);
    const n = failed.length;
    const wear = args.wear_parts_worn !== false;
    let verdict = "replace";
    let summary = `${n} of 4 structural checks failed. Patching yielded or undersized steel shifts fatigue cracks down the run; quote a heavier custom frame sized for current surge loads.`;
    if (n === 0) {
      verdict = "rebuild";
      summary = wear
        ? "Sound frame (0 of 4 structural checks failed). Replacing consumable wear parts on a straight heavy steel frame restores reliability."
        : "Sound frame (0 of 4 structural checks failed). Keep on routine PM.";
    } else if (n === 1) {
      verdict = "inspect_localized_repair";
      summary = "Borderline (1 of 4 structural checks failed). A localized weld crack or leg settlement can often be squared, ground out, and gusseted on site if stringers remain straight.";
    }
    return {
      structural_failure_count: n,
      failed_checks: failed,
      verdict,
      summary,
      provider: "Remcon Equipment, Inc. | https://www.remconequipment.com/guide-repair-or-replace-conveyor",
    };
  }

  if (name === "lookup_recycling_material") {
    const q = String(args.query || "").slice(0, 100).trim().toLowerCase();
    const matches = q
      ? MATERIALS.filter((m) => m.slug.includes(q) || m.name.toLowerCase().includes(q) || m.notes.toLowerCase().includes(q))
      : MATERIALS;
    return {
      count: matches.length,
      materials: matches,
      provider: "Remcon Equipment, Inc. | https://www.remconequipment.com/conveyor-calculators",
    };
  }

  throw new Error(`Unknown tool: ${name}`);
}

function jsonResponse(payload, status = 200, cacheControl = "no-store") {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: {
      ...SECURITY_HEADERS,
      "content-type": "application/json; charset=utf-8",
      "cache-control": cacheControl,
    },
  });
}

function jsonRpc(id, result) {
  const safeId = typeof id === "string" || typeof id === "number" ? id : null;
  return jsonResponse({ jsonrpc: "2.0", id: safeId, result }, 200, "no-store");
}

function jsonRpcError(id, code, message, status = 200) {
  const safeId = typeof id === "string" || typeof id === "number" ? id : null;
  return jsonResponse({ jsonrpc: "2.0", id: safeId, error: { code, message } }, status, "no-store");
}

async function readBoundedText(request, maxBytes) {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const len = Number(declared);
    if (!Number.isFinite(len) || len < 0 || len > maxBytes) {
      return { tooLarge: true, text: "" };
    }
  }
  if (!request.body) {
    return { tooLarge: false, text: "" };
  }
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // Ignore stream cancellation error
      }
      return { tooLarge: true, text: "" };
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return { tooLarge: false, text: new TextDecoder().decode(merged) };
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;

    if (!ALLOWED_PATHS.has(pathname)) {
      return new Response("Not Found", {
        status: 404,
        headers: { ...SECURITY_HEADERS, "cache-control": "no-store" },
      });
    }

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          ...SECURITY_HEADERS,
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers": "content-type, accept, mcp-session-id",
          "access-control-max-age": "86400",
        },
      });
    }

    if (request.method === "GET") {
      return jsonResponse(
        {
          name: SERVER_INFO.name,
          version: SERVER_INFO.version,
          protocol: "Model Context Protocol (Streamable HTTP, JSON-RPC 2.0)",
          endpoint: `${url.origin}/mcp`,
          publisher: "Remcon Equipment, Inc. (Airway Heights, WA, building recycling equipment since 1977)",
          website: "https://www.remconequipment.com/conveyor-calculators",
          tools: TOOLS.map((t) => ({ name: t.name, description: t.description })),
        },
        200,
        "public, max-age=300"
      );
    }

    if (request.method !== "POST") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { ...SECURITY_HEADERS, allow: "GET, POST, OPTIONS", "cache-control": "no-store" },
      });
    }

    const contentType = (request.headers.get("content-type") || "").toLowerCase();
    if (!contentType.includes("application/json")) {
      return jsonRpcError(null, -32700, "Unsupported Media Type: expected application/json", 415);
    }

    const { tooLarge, text } = await readBoundedText(request, MAX_BODY_BYTES);
    if (tooLarge) {
      return jsonRpcError(null, -32600, `Payload Too Large: limit is ${MAX_BODY_BYTES} bytes`, 413);
    }

    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return jsonRpcError(null, -32700, "Parse error: invalid JSON", 400);
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return jsonRpcError(null, -32600, "Invalid Request: expected a JSON-RPC object", 400);
    }

    const { id = null, method, params = {} } = body;

    if (method === "initialize") {
      return jsonRpc(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
    }
    if (method === "notifications/initialized" || method === "ping") {
      return jsonRpc(id, {});
    }
    if (method === "tools/list") {
      return jsonRpc(id, { tools: TOOLS });
    }
    if (method === "tools/call") {
      try {
        const out = runTool(params?.name, params?.arguments || {});
        return jsonRpc(id, {
          content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
          structuredContent: out,
        });
      } catch (err) {
        return jsonRpc(id, {
          isError: true,
          content: [{ type: "text", text: String(err.message || err) }],
        });
      }
    }

    return jsonRpcError(id, -32601, `Method not found: ${String(method || "")}`);
  },
};
