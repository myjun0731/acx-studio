# Option A setup — agentpay-mcp (Base)

Moved from SKILL.md (MCP Integration, Option A). The MCP server config and the tools it exposes.

## Server config

`agentwallet-sdk` is a library with no executable, so it cannot be the MCP server command. Its MCP server is the separate `agentpay-mcp` package, which reads `AGENT_PRIVATE_KEY` and `AGENT_WALLET_ADDRESS` (and optionally `CHAIN_ID`, `8453` or `84532`) from its environment.

```json
{
  "mcpServers": {
    "agentpay": {
      "command": "npx",
      "args": ["-y", "agentpay-mcp@4.3.0"],
      "env": {
        "AGENT_PRIVATE_KEY": "${AGENT_PRIVATE_KEY}",
        "AGENT_WALLET_ADDRESS": "${AGENT_WALLET_ADDRESS}",
        "CHAIN_ID": "84532"
      }
    }
  }
}
```

Values use `${VAR}` expansion, which Claude Code applies to `.mcp.json`: set `AGENT_PRIVATE_KEY` and `AGENT_WALLET_ADDRESS` (the deployed wallet's `0x` address) in the orchestrator's environment or secret store, never as literals in a committed `.mcp.json`. An unset variable is passed through as the literal `${VAR}` text with a warning in `claude mcp list`, so check that both are set before starting.

## Available tools (agent-callable)

| Tool | Purpose |
|------|---------|
| `get_balances` | Check agent wallet token balances |
| `send_payment` | Send payment to an address |
| `x402_pay` | Pay a 402-gated URL |
| `check_budget` | Query the wallet's on-chain per-tx limit and remaining period budget (plus the scope's policy config) |
| `get_transaction_history` | Audit trail of wallet contract events |

> **Note**: Spending policy is set by the **orchestrator** before delegating to the agent — not by the agent itself. This prevents agents from escalating their own spending limits. Configure policy via `set_spend_policy` in your orchestration layer or pre-task hook, and do not expose it to the agent as a callable tool.
