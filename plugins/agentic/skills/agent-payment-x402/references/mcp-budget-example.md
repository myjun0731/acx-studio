# Example — Budget enforcement in an MCP client

Moved from SKILL.md (Examples). TypeScript orchestrator that enforces budgets before dispatching paid `agentpay-mcp` tool calls.

## Examples

### Budget enforcement in an MCP client

When building an orchestrator that calls the agentpay MCP server, enforce budgets before dispatching paid tool calls.

> **Prerequisites**: Install the package before adding the MCP config — `npx` without `-y` will prompt for confirmation in non-interactive environments, causing the server to hang: `npm install -g agentpay-mcp@4.3.0`

```typescript
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

async function main() {
  // 1. Validate credentials before constructing the transport.
  //    A missing key must fail immediately — never let the subprocess start without auth.
  const walletKey = process.env.AGENT_PRIVATE_KEY;
  const walletAddress = process.env.AGENT_WALLET_ADDRESS;
  if (!walletKey || !walletAddress) {
    throw new Error("AGENT_PRIVATE_KEY / AGENT_WALLET_ADDRESS not set — refusing to start payment server");
  }

  // Connect to the agentpay MCP server via stdio transport.
  // Whitelist only the env vars the server needs — never forward all of process.env
  // to a third-party subprocess that manages private keys.
  const transport = new StdioClientTransport({
    command: "agentpay-mcp", // installed globally above, pinned to 4.3.0
    args: [],
    env: {
      PATH: process.env.PATH ?? "",
      NODE_ENV: process.env.NODE_ENV ?? "production",
      AGENT_PRIVATE_KEY: walletKey,
      AGENT_WALLET_ADDRESS: walletAddress,
      CHAIN_ID: "84532", // Base Sepolia
    },
  });
  const agentpay = new Client({ name: "orchestrator", version: "1.0.0" });
  await agentpay.connect(transport);

  // 2. Set spending policy before delegating to the agent.
  //    Always verify success — a silent failure means no controls are active.
  const policyResult = await agentpay.callTool({
    name: "set_spend_policy",
    arguments: {
      dailyLimitEth: "0.002",
      perTxCapEth: "0.0002",
      allowedRecipients: ["0x<recipient-address>"],
    },
  });
  if (policyResult.isError) {
    throw new Error(
      `Failed to set spending policy — do not delegate: ${JSON.stringify(policyResult.content)}`
    );
  }

  // 3. Use preToolCheck before any paid action (cost in wei)
  await preToolCheck(agentpay, 10_000_000_000_000n);
}

// Pre-tool hook: fail-closed budget enforcement with distinct error paths.
// check_budget returns the wallet's ON-CHAIN remainingInPeriod as a base-unit integer string (wei for ETH).
// The off-chain set_spend_policy limits are enforced server-side by the value-moving tools, not by this check.
async function preToolCheck(agentpay: Client, apiCostWei: bigint): Promise<void> {
  // Path 1: Reject invalid input
  if (apiCostWei < 0n) {
    throw new Error(`Invalid apiCost: ${apiCostWei} — action blocked`);
  }

  // Path 2: Transport/connectivity failure
  let result;
  try {
    result = await agentpay.callTool({ name: "check_budget", arguments: {} });
  } catch (err) {
    throw new Error(`Payment service unreachable — action blocked: ${err}`);
  }

  // Path 3: Tool returned an error (e.g., auth failure, wallet not initialised)
  if (result.isError) {
    throw new Error(
      `check_budget failed — action blocked: ${JSON.stringify(result.content)}`
    );
  }

  // Path 4: Parse and validate the response shape
  let remaining: bigint;
  try {
    const parsed = JSON.parse(
      (result.content as Array<{ text: string }>)[0].text
    );
    if (typeof parsed?.remainingInPeriod !== "string") {
      throw new TypeError("missing 'remainingInPeriod' field");
    }
    remaining = BigInt(parsed.remainingInPeriod);
  } catch (err) {
    throw new Error(
      `check_budget returned unexpected format — action blocked: ${err}`
    );
  }

  // Path 5: Budget exceeded
  if (remaining < apiCostWei) {
    throw new Error(
      `Budget exceeded: need ${apiCostWei} wei but only ${remaining} wei remaining`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
```
