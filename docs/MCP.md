# Connect NEXORA to an MCP client

The server runs locally over standard input and output with Node.js 22.13 or later. It does not start the dashboard or require an AI key. It uses no database, network APIs, file inputs or order execution. The client itself may send tool arguments and results to a model provider. Use synthetic data when testing.

## Setup

From the repository root run `npm run setup`, then `node --test tests/unit/mcp-stdio.test.js`. For a client that accepts a JSON map of local stdio servers, merge the following entry into your existing configuration. Replace the example path with the absolute path to this checkout. If your client cannot find Node, set command to the absolute path of the Node executable.

~~~json
{
  "mcpServers": {
    "nexora": {
      "command": "node",
      "args": ["/absolute/path/to/NEXORA/scripts/mcp.mjs"]
    }
  }
}
~~~

Windows paths can use forward slashes, for example `C:/Projects/NEXORA/scripts/mcp.mjs`. Restart the client and check the tool list. For a terminal client use `node scripts/mcp.mjs` directly. The process waits for JSON-RPC messages on stdin. The dashboard's MCP settings are for connecting to other servers.

## Tool reference

| Tool | Input example | Result |
| --- | --- | --- |
| backtest | `{"strategy":"donchian","riskPct":0.5}` | Summary statistics from the seeded sample or inline CSV |
| strategy_report | `{"strategy":"ema","riskPct":0.25}` | Markdown table in the response |
| analyze_csv | `{"csv":"time,open,high,low,close\n2026-01-01,2,3,1,2"}` | Row count, timestamps, low, high and last close |
| position_size | `{"symbol":"EURUSD","entry":1.1,"stopLoss":1.09,"riskAmount":100}` | Estimated lots using sample contracts |
| validate_workflow | `{"definition":{"trigger":{"type":"manual"},"steps":[{"id":"check","type":"approval","config":{"title":"Review result"}}]}}` | Validation status and errors without running steps |

CSV must be inline comma-separated text with columns time, open, high, low, close and optionally volume in that order. Use ascending ISO dates, timestamps with explicit time zones, Unix seconds or milliseconds. Limit input to 10,000 rows and 1,500,000 characters. Backtests require at least 200 rows. Strategies are ema, rsi and donchian. Omitting csv uses 2,400 seeded hourly bars.

Try asking Claude to compare EMA and Donchian on the built-in sample at 0.5% simulated risk per trade and explain why a small trade count matters. The Donchian run should return 79 closed trades. These are synthetic illustrations, not forecasts.
