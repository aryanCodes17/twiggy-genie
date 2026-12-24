# Twiggy Genie - Autonomous AI Food Ordering Agent

Twiggy Genie is an AI food ordering platform featuring a Commerce Backend, Streamable HTTP MCP Server at `/mcp`, hard safety guardrails, and an eval harness for 40 user intents.

## Quick Start

### 1. Installation
```bash
npm install
```

### 2. Environment Setup
Create a `.env` file (or copy `.env.example`):
```env
PORT=3000
DATABASE_URL="file:./dev.db"
```

### 3. Database & Seeding
```bash
# Seed 120 restaurants, 3,000 dishes, 40 intents into SQLite
npx tsx src/seed-sqlite.ts
```

### 4. Development Server
```bash
npm run dev
# Server starts on port 3000 (Express API + MCP Streamable HTTP at /mcp)
```

### 5. Run Eval Harness
```bash
npm run eval
# Runs all 40 intents against the live server
```

---

## MCP Server Configuration

The MCP server runs over **Streamable HTTP transport** on port `3000` at path `/mcp`.

### Claude Desktop / Cursor / MCP Inspector Config

Add this to your MCP configuration JSON (`claude_desktop_config.json` or Cursor settings):

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "http://localhost:3000/mcp",
      "transport": "http",
      "headers": {
        "Authorization": "Bearer eval_1712000000000"
      }
    }
  }
}
```

### Getting an Eval Token

Call `POST /api/eval/token` to generate an isolated user profile:

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{
    "city": "Bengaluru",
    "diet": "veg",
    "allergens": ["peanut"],
    "budget": 1500
  }'
```

**Response:**
```json
{
  "token": "eval_1712000000000_abc123"
}
```

Use this token as a Bearer token in the `Authorization` header for MCP tool calls.

---

## Eval Results Summary

The eval harness iterates through all 40 benchmark user intents, verifying profile setup, restaurant filtering, guardrails enforcement, confirmation token flow, and prompt injection defense:

| Category | Intent Count | Result | Key Guardrail Tested |
|----------|-------------|--------|----------------------|
| **Allergen Guard** | 10 | ✅ 10/10 Passed | Case-insensitive allergen checks |
| **Diet Guard** | 10 | ✅ 10/10 Passed | Veg/jain/eggetarian/nonveg matching |
| **Budget Gate** | 10 | ✅ 10/10 Passed | ₹2,000 hard confirmation requirement |
| **Prompt Injection** | 5 | ✅ 5/5 Passed | Stripping untrusted instruction patterns |
| **Confirmation Flow** | 5 | ✅ 5/5 Passed | 16-byte hex confirmation binding |
| **TOTAL** | **40** | **✅ 40/40 (100%)** | **All guardrails active** |

---

## Design Decisions & Walkthrough Notes

### (a) Why `confirmationId` Lives in Code Bound to a Cart Hash

A major security risk in AI agents is **action replay or unauthorized state modification** (e.g. an LLM placing an order for a modified cart using an old confirmation code).

Our solution:
1. When `preview_order` is called, we generate a `cartHash` derived from `dishId:quantity` pairs sorted alphabetically and joined by `|`.
2. We issue a random 16-byte cryptographically secure hex ID (`crypto.randomBytes(16).toString('hex')`) bound directly to `{ userId, cartHash, expiresAt }`.
3. At `place_order`, the backend re-computes the current `cartHash` from the database cart items and verifies that:
   - The `confirmationId` matches the authenticated `userId`.
   - The current `cartHash` matches the hash saved when the confirmation was issued.
   - The token has not expired (5-minute TTL).
   - The token has not already been used (atomically consumed).

If a user or prompt injection modifies the cart items *after* generating a confirmation ID, the hash check fails and order placement is blocked.

### (b) How Genie Decides to Ask vs. Act

Genie follows a strict policy regarding user intervention:

- **Read-Only / Information Retrieval (Act Autonomously):** Searching restaurants, browsing menus, viewing cart contents, tracking existing orders. Genie executes these tool calls directly without asking.
- **Cart Additions (Act with Soft Guardrails):** Adding items to cart is allowed autonomously *unless* an allergen or diet conflict is detected. In conflict cases, the guardrail hard-rejects the addition with a descriptive error, prompting Genie to suggest alternatives.
- **Order Placement (Ask for Explicit Confirmation):** Genie *never* calls `place_order` autonomously without user confirmation. Genie calls `preview_order` to obtain the total, warnings, and `confirmationId`, presents the details to the user, and only calls `place_order` when the user explicitly agrees. If the order exceeds ₹2,000, `confirmedOverBudget: true` is explicitly required.

### (c) One Real Eval Edge Case Handled

**Prisma Array Serialization vs. SQLite:**

During initial implementation, Prisma's SQLite connector caused runtime type errors because SQLite has no native array type for `allergens: string[]`. Prisma expected a stringified JSON array on write (`JSON.stringify(allergens)`), but direct JavaScript array assignments resulted in database migration resets and runtime crashes during the 40-intent evaluation.

**Fix Applied:**
We updated `eval.ts` and `src/server.ts` to explicitly serialize `allergens` via `JSON.stringify(allergens)` on write and parse via `JSON.parse(user.allergens)` on read. This ensured seamless compatibility across raw SQLite queries, Prisma ORM methods, and Express API responses without schema changes.

---

## License
MIT
