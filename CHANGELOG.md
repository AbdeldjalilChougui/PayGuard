# Changelog

## 0.1.1 (2026-12-27)

The on-chain program did not change. These fixes are in `@payguard/sdk` and the dashboard.

### Fixed
- When a vendor posted its receipt but the response was lost or was an HTTP error, `agent.fetch` reported `refunded` although the vendor was going to be paid. It now disputes the escrow. A refund that fails is reported as `failed` (#1).
- Headers passed as a `Headers` object or an array were dropped from the paid request (#2).
- A malformed invoice made `agent.fetch` throw. It now returns `failed` with the code `InvalidInvoice`, before any payment (#3).
- The paywall threw when the payment header pointed at an account that is not an escrow, or when the RPC failed. It now answers 402 and 503 (#4).
- After 24 hours the budget still showed yesterday's spending, in the SDK, the MCP server and the dashboard (#5).
- The default response check refused good responses that contain `"error": null`, so the vendor was not paid (#6).

### Added
- MIT license, SDK unit tests (`pnpm test`) and CI.

## 0.1.0 (2026-11-09)

First public version: program on devnet, SDK, server, MCP server and dashboard.
