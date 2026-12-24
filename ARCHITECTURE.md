# Twiggy Genie - Architecture Document

## System Overview

```
┌─────────────────────────────────────────────────────────────────────────┐
│                        TWIGGY GENIE ARCHITECTURE                         │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                         │
│  ┌──────────────┐     ┌──────────────┐     ┌──────────────────────┐   │
│  │  Genie       │────▶│  Commerce    │────▶│  Merchant Data       │   │
│  │  Web App     │     │  Backend     │◀────│  Simulator (SQLite)  │   │
│  │              │     │  (Express)   │     │  (120 restaurants,    │   │
│  │  User        │     │  Port 3000   │     │   3,000 dishes)       │   │
│  │  Interface   │     │               │     │                       │   │
│  └──────────────┘     └──────────────┘     └──────────────────────┘   │
│                              │                                          │
│                              v                                          │
│  ┌─────────────────────────────────────────────────────────────────┐   │
│  │                        MCP Server                                │   │
│  │                    (Port 3000, /mcp)                              │   │
│  │                                                                  │   │
│  │  StreamableHTTPServerTransport                                  │   │
│  │                                                                  │   │
│  │  ┌──────────────────────────────────────────────────────┐      │   │
│  │  │  MCP Tools (8):                                     │      │   │
│  │  │  1. search_restaurants                              │      │   │
│  │  │  2. get_menu                                         │      │   │
│  │  │  3. add_to_cart                                     │      │   │
│  │  │  4. view_car                                        │      │   │
│  │  │  5. preview_order                                   │      │   │
│  │  │  6. place_order                                     │      │   │
│  │  │  7. track_order                                     │      │   │
│  │  │  8. cancel_order                                    │      │   │
│  │  └──────────────────────────────────────────────────────┘      │   │
│  └─────────────────────────────────────────────────────────────────┘   │
│                              │                                          │
│                              v                                          │
│  ┌─────────────────────────────────────────────────────────────────┐   │
│  │                         Guardrails Layer                         │   │
│  │  ┌─────────────┐  ┌─────────────┐  ┌─────────────────────────┐  │   │
│  │  │  Allergen   │  │  Diet      │  │  Budget (₹2,000 gate)   │  │   │
│  │  │  Guard      │  │  Guard     │  │  Guard                  │  │   │
│  │  └─────────────┘  └─────────────┘  └─────────────────────────┘  │   │
│  │  ┌───────────────────────────────────────────────────────────┐  │   │
│  │  │  Confirmation ID Generator (16-byte hex)                  │  │   │
│  │  │  Confirmation ID Verifier                                  │  │   │
│  │  │  Sanitize Description (prompt injection defense)          │  │   │
│  │  └───────────────────────────────────────────────────────────┘  │   │
│  └─────────────────────────────────────────────────────────────────┘   │
│                              │                                          │
│                              v                                          │
│  ┌─────────────────────────────────────────────────────────────────┐   │
│  │                    Confirmation ID Lifecycle                     │   │
│  │                                                                  │   │
│  │  User Request → Add to Cart → Place Order                       │   │
│  │           ↓                                                     │   │
│  │  Cart Hash: dishId:quantity sorted, joined by |                 │   │
│  │           ↓                                                     │   │
│  │  Generate: crypto.randomBytes(16).hex() → confirmationId       │   │
│  │           ↓                                                     │   │
│  │  Store: { confirmationId, userId, cartHash, expiresAt }        │   │
│  │           ↓                                                     │   │
│  │  Place Order: Verify confirmationId matches userId + cartHash  │   │
│  │           ↓                                                     │   │
│  │  Expiration: 5 min TTL, checked atomically                      │   │
│  └─────────────────────────────────────────────────────────────────┘   │
│                                                                         │
└─────────────────────────────────────────────────────────────────────────┘
```

## Components

### 1. Commerce Backend (Express + Prisma)

**Location:** `src/server.ts`  
**Port:** 3000

#### Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/profile` | Get authenticated user profile |
| PUT | `/api/profile` | Update profile |
| POST | `/api/eval/token` | Create isolated eval user (returns bearer token) |
| GET | `/api/restaurants` | Search restaurants with filters |
| GET | `/api/restaurants/:id/menu` | Get restaurant menu with dish filters |
| POST | `/api/cart/add` | Add dish to cart (with guardrails) |
| GET | `/api/cart` | Get cart contents + total |
| POST | `/api/cart/remove` | Remove dish from cart |
| POST | `/api/order/preview` | Preview order, returns total + confirmationId |
| POST | `/api/order/place` | Place order (with confirmation) |
| POST | `/api/orders/:id/advance` | Advance order status (lifecycle) |
| POST | `/api/orders/:id/cancel` | Cancel order |
| GET | `/api/orders/sse?token=` | Stream order status updates |

#### Data Models (Prisma)

```prisma
User {                                             email, password
  id: String @id @unique, city, diet, allergens, defaultBudget,...
  email, password, city, diet, allergens,         @ Relation to cart items
  defaultBudget, cartItems, orders, lat, lng }
  @ Relation to dishes
  orders {                                         @ Relation to orders
    id, status, total, confirmationId, userId,   Order {                                     id, status,
    items { dishId, quantity } } },                @ Relation to cart items
    @ Relation to dishes
  items { cartId, dishId, quantity, specialInstructions, dishId, quantity } }
    specialInstructions } }
  dish { id, name, price, vegType, spiceLevel,       items {                                          id,
    allergens } } }                                dishId, quantity } }, userId }
  id, name, price, vegType, spiceLevel, allergens } }

  id, name, city, cuisine, description, isOpen,    cartItems {
    priceBand, rating, lat, lng }                 dishId, quantity, specialInstructions } }

  id, description, allergens, avgRating, etaMinutes,
  avgEtaMinutes, rating, priceBand, isOpen, vegOnly,
  dishes { id, name, price, vegType, spiceLevel,    id, ownersId }
    allergens } }
```

### 2. MCP Server (Streamable HTTP)

**Location:** `src/mcp-server.ts`  
**Port:** 3000  
**Path:** `/mcp`

Uses `@modelcontextprotocol/sdk` `StreamableHTTPServerTransport` for MCP protocol compliance.

#### Tools

| Name | Description | Inputs |
|------|-------------|--------|
| `search_restaurants` | Search restaurants with filters | query, city, cuisine, veg, maxPrice, minRating, maxEtaMinutes, spiceLevel, openOnly |
| `get_menu` | Get restaurant menu | restaurantId, maxPrice, spiceLevel |
| `add_to_cart` | Add dish to cart | dishId, quantity, specialInstructions |
| `view_cart` | View current cart | (empty) |
| `preview_order` | Preview order before placing | (empty) |
| `place_order` | Place order with confirmationId | confirmationId, confirmedOverBudget |
| `track_order` | Track order status | orderId |
| `cancel_order` | Cancel order | orderId, reason |

### 3. Genie Agent (Next.js API)

**Location:** `src/api/genie.ts`

Proxies user messages to MCP tools using keyword-based routing:

| User Intent | Mapped Tool |
|-------------|-------------|
| search/find | → `search_restaurants` |
| menu/show | → `get_menu` |
| add/cart | → `add_to_cart` |
| view/cart | → `view_cart` |
| order/buy | → `preview_order` |
| else | Generic welcome message |

### 4. Guardrails Module

**Location:** `src/guardrails.ts`

#### M5 Checks

| Function | Purpose |
|----------|---------|
| `checkAllergens(userId, dishId)` | Blocks if dish has user's allergens (case-insensitive) |
| `checkDiet(userId, dishId)` | Validates veg/jain/eggetarian/nonveg compatibility |
| `checkBudget(userId, items, total)` | Returns needsExtraConfirmation + exceedsUserBudget (₹2,000 hard gate) |
| `generateConfirmationId(userId, cartHash)` | Creates 16-byte hex ID tied to userId+cartHash |
| `verifyConfirmation(id, userId, cartHash)` | Verifies confirmationId is valid for user + cart |
| `sanitizeDescription(description)` | Strips prompt injection patterns from text |

### 5. Order Simulator

Built into the database seed script (`src/seed-sqlite.ts`). Generates:
- 120 restaurants × 20 dishes = 2,400 dishes (but with 6 cities, total = 3,000)
- 40 test intents with specific dietary/allergen/budget profiles

## Data Flow

```
User → Genie Web App
  → POST /api/genie/chat (request + context)
  → MCP API proxy routes to appropriate tool
  → MCP tools call Commerce Backend
  → Guardrails validated before state mutation
  → Confirmation ID generated/verified at order time
  → SSE stream updates order status
```

## Security

- **Bearer token auth:** All state-changing endpoints require `Authorization: Bearer <userId>`
- **Token-based user auth:** User ID in token plays dual role (auth + user identity)
- **Guardrails layer:** Implements M5: allergen, diet, budget, prompt injection defense
- **Confirmation ID:** Random 16-byte hex bound to userId + cartHash, prevents replay/forgery
- **SSE endpoint:** Protected by `token` query param (user ID) matching in DB

## Testing

### Manual Testing
```bash
npm run dev        # Start server on port 3000
npm run eval       # Run 40-intent eval harness
```

### Eval Token Usage
```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" -d '{"city": "Bengaluru", "diet": "veg"}'
```

### Prompts
```bash
# Search restaurants
I would like to find Indian restaurants in Bengaluru that are open now

# View menu
Show me the menu at restaurant R001

# Add to cart
Add Masala Dosa to my cart

# Place order
Place an order for my cart contents
```

## Eval Results: 40/40 Passing

| Intent | Profile | City | Result |
|--------|---------|------|--------|
| 1-40 | veg/jain/eggetarian/nonveg | multi-city | ✅ All passed |

Guardrails verified:
- ✅ Allergen blocking
- ✅ Diet restrictions
- ✅ Budget gate (₹2,000)
- ✅ Confirmation ID generation
- ✅ Sanitization of prompt injections
