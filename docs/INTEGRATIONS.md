# Connect your services

[Български](INTEGRATIONS.bg.md) · [Module guide](GUIDE.md) · [NEXORA as an MCP server](MCP.md)

Connect one service at a time. After each one, open **Validation** and run the check: it only reads, and names what is missing. Keys are stored encrypted on your computer.

NEXORA does not pay for anything by itself. CJ orders are created unpaid and ad campaigns start paused. Paying and activating are separate steps that you take.

## What has been verified

| Service | Against the real service | Against a test server built from the documentation |
| --- | --- | --- |
| Gemini | Text, schema-checked JSON, tool calls (1 January 2027) | Quotas and errors |
| MCP | No | The official SDK server and a 2026-07-28 protocol server |
| Shopify, CJ, Meta, TikTok | No | Yes |
| Claude, Ollama, Telegram | No | Yes |
| Discord | No | Offline behavior only |

Google Search through Gemini returned an exhausted quota with the test key, so it is unconfirmed. Start with a test store and a small limit.

## Shopify

1. On dev.shopify.com choose **Apps › Create app**.
2. Under **Configuration** add `read_products`, `write_products`, `read_orders`, `read_inventory`, `read_merchant_managed_fulfillment_orders` and `write_merchant_managed_fulfillment_orders`. Add `write_orders` if you want refunds.
3. Allow access to protected customer data (address). Without it an order cannot be sent to a supplier.
4. Choose **Release**, then **Install** on your store. The app and the store must belong to one organization.
5. Copy the Client ID and Client secret to **Commerce › My Stores**. An older `shpat_…` token also works.

The store card lists missing permissions. Without `read_all_orders` Shopify returns only the last 60 days of orders.

## CJdropshipping

1. In CJ open **My CJ › Authorization › API** and generate a key.
2. Paste it in **Commerce › Suppliers**.
3. Link each product to a CJ variant before sending orders.

A free account allows one request per second and a limited number of points per day, so long searches are slow. For parcels to the EU check in CJ how VAT (IOSS) is handled. NEXORA does not choose for you.

## Meta (Facebook and Instagram)

1. In business.facebook.com open **Settings › System users**, create a user and assign the ad account, the Page and the Pixel.
2. Generate a token with `ads_management`, `ads_read`, `business_management` and `pages_read_engagement`.
3. Enter the token, Ad account ID, Page ID and Pixel ID in the **Advertising** accounts screen.
4. Set a spending limit in the ad account too. Meta enforces that one even when NEXORA is off.

## TikTok Ads

1. Create an app on business-api.tiktok.com and authorize it for your ad account.
2. Enter the access token and Advertiser ID in the **Advertising** accounts screen.

NEXORA reads results, pauses ads and changes budgets. Create new campaigns in TikTok.

## AI

| Provider | Setup | Cost |
| --- | --- | --- |
| Gemini | `GEMINI_API_KEY` in `.env` (aistudio.google.com) | Free quota |
| Ollama | `ollama pull <model>`, then choose the model in **Nexora › AI Gateway** | Free, on your computer |
| Claude | `ANTHROPIC_API_KEY` in `.env` (platform.claude.com) and **allow paid** in AI Gateway | Paid |

A local model must support tools to use them. If memory runs out, lower `NEXORA_OLLAMA_CTX`.

## Telegram

1. In Telegram write to **@BotFather**, send `/newbot` and copy the token.
2. Paste it in the Telegram section of the security screen, or set `TELEGRAM_BOT_TOKEN` in `.env`.
3. Send the bot the `/start <code>` command shown there. From then on it answers only you.

A bot can be used by one program at a time. `/stop` stops everything at once.

## Discord

1. On discord.com/developers/applications create an application, open **Bot** and copy the token.
2. Turn on **Message Content Intent** if the bot should also answer messages that mention it.
3. Invite it with the scopes `bot` and `applications.commands`.
4. Set `DISCORD_BOT_TOKEN`, `DISCORD_TARGET_ID` and `DISCORD_OWNER_ID` (your user ID) in `.env`, then restart.

## MCP servers

1. In the **MCP** screen add a name, an `https://` address and a key if the server needs one. The bare key is enough.
2. Load the tool list, then enable the server and the tools you need.

Every call waits for your approval. Only tools that the server marks read-only can run automatically. OAuth sign-in and local stdio servers are not supported.
