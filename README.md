# ⚡ MiniTools Precision Calculators MCP Server

[![mcptry](https://mcptry.com/badge/com.getminitools/minitools)](https://mcptry.com/servers/com.getminitools/minitools)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

> Public, free, zero-auth **Model Context Protocol (MCP)** server (`Streamable HTTP · JSON-RPC 2.0`) deployed on Cloudflare Workers exposing 6 deterministic financial, calendar, VAT, and Spain 2026 payroll/SEPE calculators from [getminitools.com](https://getminitools.com/).

- **Endpoint:** `https://getminitools.com/mcp`
- **Discovery:** `https://getminitools.com/.well-known/mcp.json`
- **Documentation:** [https://getminitools.com/mcp-tools/](https://getminitools.com/mcp-tools/)
- **Official MCP Registry ID:** `com.getminitools/minitools`

## Available Tools

| Tool | Description | Interactive Web Version |
| :--- | :--- | :--- |
| `calculate_business_days` | Count working days between dates or add/subtract business days (with custom holidays). | [Business Days Calculator](https://getminitools.com/business-days-calculator/) |
| `calculate_mortgage` | Exact monthly payment, total interest, early payoff savings, and amortization summary. | [Mortgage Calculator](https://getminitools.com/mortgage-calculator/) |
| `calculate_compound_interest` | Compound growth projections, effective APY, and recurring monthly contributions. | [Compound Interest Calculator](https://getminitools.com/compound-interest-calculator/) |
| `calculate_vat` | Add VAT to net amounts or extract net base and VAT cleanly rounded to 2 decimals. | [VAT Calculator](https://getminitools.com/vat-calculator/) |
| `calculate_spain_net_salary` | Spain 2026 net salary (12/14 payments), SS + MEI max base cap, Art. 19/20 LIRPF & brackets. | [Calculadora Sueldo Neto](https://getminitools.com/es/calculadora-sueldo-neto/) |
| `calculate_spain_paro_sepe` | Spain 2026 SEPE contributory unemployment benefit (70%/60%), duration & IPREM caps. | [Calculadora Paro SEPE](https://getminitools.com/es/calculadora-paro-sepe/) |

## Connect in 10 Seconds

```json
{
  "mcpServers": {
    "minitools": {
      "type": "streamable-http",
      "url": "https://getminitools.com/mcp"
    }
  }
}
```

Or via Claude Code CLI:

```bash
claude mcp add --transport http minitools https://getminitools.com/mcp
```

## Security & Architecture

- **100% stateless & read-only:** Zero database storage, zero user tracking in tool responses, `Cache-Control: no-store`.
- **Rate limited:** Lightweight per-IP rate limiting (`60 req/min`).
- **Auditable single file:** Full source in [`mcp-worker.js`](mcp-worker.js) under the MIT License.

## License

MIT License — see [`LICENSE`](LICENSE).
