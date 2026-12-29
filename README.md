# Remcon Conveyor Engineering MCP Server (`mcp.remconequipment.com`)

Public, zero-auth, read-only Model Context Protocol (MCP) server on Cloudflare Workers exposing [Remcon Equipment, Inc.](https://www.remconequipment.com) conveyor engineering math directly to AI agents (Claude, ChatGPT, Cursor, Antigravity, and MCP-compatible clients).

Built by **Remcon Equipment, Inc.** (Airway Heights, WA). Building recycling equipment since 1977; incorporated in 1991. More than 1,500 custom heavy-duty conveyor systems produced, including 150+ high-speed optical sorting conveyors since 1998.

## Live Public Endpoint (Streamable HTTP, JSON-RPC 2.0)

- **Endpoint:** `https://mcp.remconequipment.com/mcp`
- **Discovery Manifest (GET):** `https://mcp.remconequipment.com/`
- **Authentication:** None (public, read-only engineering calculations)

## Tools Exposed

1. **`size_conveyor_tph`**: Estimate flat and slider-bed volumetric flow (`yd3/hr`), mass throughput (`short TPH`), belt load (`lb/ft`), and speed range checks for manual sorting (40 to 80 FPM), baler feed (60 to 180 FPM), and optical acceleration (450 to 900 FPM).
2. **`check_incline_geometry`**: Solve any one of vertical lift (ft), horizontal run (ft), or incline angle (deg) from the other two, plus straight center-to-center belt length and smooth vs. cleated belt guidance.
3. **`size_hopper_capacity`**: Compute rectangular frustum feed hopper struck volume (`ft3` / `yd3`), loose **material weight capacity inside the hopper**, and surge buffer minutes.
4. **`diagnose_conveyor_frame`**: Apply Remcon Equipment's four-check structural frame test to evaluate rebuild vs. replacement.
5. **`lookup_recycling_material`**: Look up loose bulk density (`lb/ft3`), smooth and cleated incline ceilings, and operating belt speed windows across 8 recycling and MRF material streams.

## Connect in Any MCP Client

```json
{
  "mcpServers": {
    "remcon-conveyor-engineering": {
      "url": "https://mcp.remconequipment.com/mcp"
    }
  }
}
```

## Run Tests and Deploy Locally

```bash
node --test test/mcp.test.mjs
npx wrangler deploy
```

## Glama MCP Registry Listing

Browse all 5 tools, inspect the server score, or test the server online with [MCP Inspector](https://glama.ai/mcp/inspector) on our [Glama MCP Server Listing](https://glama.ai/mcp/servers/remcon-rem/remcon-engineering-mcp).

## Related Resources
- Interactive browser calculators: [remconequipment.com/conveyor-calculators](https://www.remconequipment.com/conveyor-calculators)
- CSI Division 41 MRF bid specs: [remconequipment.com/rfp-conveyor-specifications](https://www.remconequipment.com/rfp-conveyor-specifications)
- Open-source Python library and dataset: [github.com/remcon-rem/remcon-conveyor-math](https://github.com/remcon-rem/remcon-conveyor-math)
