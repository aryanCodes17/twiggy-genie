import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server';
import { PrismaClient } from '@prisma/client';
import { sanitizeDescription } from './guardrails.js';
import { randomUUID } from 'crypto';
import { IncomingMessage, ServerResponse } from 'node:http';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import express from 'express';

const prisma = new PrismaClient();

// JSON Schema definitions for MCP tool input schemas
const searchRestaurantsInputSchema = {
  type: 'object',
  properties: {
    query: { type: 'string' },
    city: { type: 'string' },
    cuisine: { type: 'string' },
    veg: { type: 'boolean' },
    maxPrice: { type: 'number' },
    minRating: { type: 'number' },
    maxEtaMinutes: { type: 'number' },
    spiceLevel: { type: 'number' },
    openOnly: { type: 'boolean' },
  },
};

const getMenuInputSchema = {
  type: 'object',
  properties: {
    restaurantId: { type: 'string' },
    maxPrice: { type: 'number' },
    spiceLevel: { type: 'number' },
  },
  required: ['restaurantId'],
};

const addToCartInputSchema = {
  type: 'object',
  properties: {
    dishId: { type: 'string' },
    quantity: { type: 'number', minimum: 1, default: 1 },
    specialInstructions: { type: 'string' },
  },
  required: ['dishId'],
};

const viewCartInputSchema = { type: 'object', properties: {} };

const previewOrderInputSchema = { type: 'object', properties: {} };

const placeOrderInputSchema = {
  type: 'object',
  properties: {
    confirmationId: { type: 'string' },
    confirmedOverBudget: { type: 'boolean' },
  },
  required: ['confirmationId'],
};

const trackOrderInputSchema = {
  type: 'object',
  properties: { orderId: { type: 'string' } },
  required: ['orderId'],
};

const cancelOrderInputSchema = {
  type: 'object',
  properties: {
    orderId: { type: 'string' },
    reason: { type: 'string' },
  },
  required: ['orderId'],
};

// MCP tools implementation (low-level Server)
const mcp = new Server({ name: 'twiggy-mcp', version: '0.1.0' }, {
  capabilities: { tools: {} },
});

mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    { name: 'search_restaurants', description: 'Search restaurants with filters', inputSchema: searchRestaurantsInputSchema },
    { name: 'get_menu', description: 'Get restaurant menu', inputSchema: getMenuInputSchema },
    { name: 'add_to_cart', description: 'Add dish to cart', inputSchema: addToCartInputSchema },
    { name: 'view_cart', description: 'View current cart', inputSchema: viewCartInputSchema },
    { name: 'preview_order', description: 'Preview order before placing', inputSchema: previewOrderInputSchema },
    { name: 'place_order', description: 'Place order', inputSchema: placeOrderInputSchema },
    { name: 'track_order', description: 'Track order status', inputSchema: trackOrderInputSchema },
    { name: 'cancel_order', description: 'Cancel order', inputSchema: cancelOrderInputSchema },
  ],
}));

mcp.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
  const { name } = request.params as { name: string };
  const params = request.params as Record<string, unknown>;
  const userId = extra?.authInfo?.extra?.userId as string | undefined;
  if (!userId) {
    return { content: [{ type: 'text', text: 'Unauthorized' }], isError: true };
  }

  try {
    switch (name) {
      case 'search_restaurants': {
        const { query, city, cuisine, veg, maxPrice, minRating, maxEtaMinutes, spiceLevel, openOnly } = params as any;
        const where: any = {};
        if (query) where.name = { contains: query };
        if (city) where.city = city;
        if (cuisine) where.cuisine = { contains: cuisine };
        if (maxPrice) where.priceBand = { lte: maxPrice };
        if (minRating) where.rating = { gte: minRating };
        if (openOnly) where.isOpen = true;
        const restaurants = await prisma.restaurant.findMany({ where, include: { dishes: true } });
        let filtered = restaurants;
        if (veg === true) {
          filtered = restaurants.filter(r => r.dishes.some(d => d.vegType === 'veg'));
        } else if (veg === false) {
          filtered = restaurants.filter(r => r.dishes.some(d => d.vegType === 'nonveg'));
        }
        const sanitized = filtered.map(r => ({
          ...r,
          description: sanitizeDescription(r.description).sanitized,
        }));
        return { content: [{ type: 'text', text: `Found ${sanitized.length} restaurants` }] };
      }
      case 'get_menu': {
        const { restaurantId, maxPrice, spiceLevel } = params as any;
        const restaurant = await prisma.restaurant.findUnique({ where: { id: restaurantId }, include: { dishes: true } });
        if (!restaurant) {
          return { content: [{ type: 'text', text: 'Restaurant not found' }], isError: true };
        }
        const filtered = restaurant.dishes.filter((d: any) => {
          if (maxPrice && d.price > maxPrice) return false;
          if (spiceLevel && d.spiceLevel > spiceLevel) return false;
          return true;
        });
        return { content: [{ type: 'text', text: `Menu for ${restaurant.name}` }] };
      }
      case 'add_to_cart': {
        const { dishId, quantity, specialInstructions } = params as any;
        const user = await prisma.user.findUnique({ where: { id: userId } });
        if (!user) {
          return { content: [{ type: 'text', text: 'User not found' }], isError: true };
        }
        const allergenCheck = await import('./guardrails.js').then(g => g.checkAllergens(userId, dishId));
        if (!allergenCheck.ok) {
          return { content: [{ type: 'text', text: allergenCheck.error }], isError: true };
        }
        const dietCheck = await import('./guardrails.js').then(g => g.checkDiet(userId, dishId));
        if (!dietCheck.ok) {
          return { content: [{ type: 'text', text: dietCheck.error }], isError: true };
        }
        await prisma.cartItem.create({ data: { cartId: userId, dishId, quantity: quantity || 1, specialInstructions } });
        return { content: [{ type: 'text', text: 'Added to cart successfully' }] };
      }
      case 'view_cart': {
        const cartItems = await prisma.cartItem.findMany({ where: { cartId: userId }, include: { dish: true } });
        const total = cartItems.reduce((sum, item) => sum + (item.dish?.price || 0) * item.quantity, 0);
        return { content: [{ type: 'text', text: `Cart has ${cartItems.length} items, total ${total} rupees` }] };
      }
      case 'preview_order': {
        const cartItems = await prisma.cartItem.findMany({ where: { cartId: userId }, include: { dish: true } });
        const total = cartItems.reduce((sum, item) => sum + (item.dish?.price || 0) * item.quantity, 0);
        const cartHash = cartItems.map(i => `${i.dishId}:${i.quantity}`).sort().join('|');
        const confirmation = await import('./guardrails.js').then(g => g.generateConfirmationId(userId, cartHash));
        return { content: [{ type: 'text', text: `Order total: ${total} rupees. Confirmation ID: ${confirmation.confirmationId}. Expires: ${confirmation.expiresAt}` }] };
      }
      case 'place_order': {
        const { confirmationId, confirmedOverBudget } = params as any;
        const cartItems = await prisma.cartItem.findMany({ where: { cartId: userId }, include: { dish: true } });
        const cartHash = cartItems.map(i => `${i.dishId}:${i.quantity}`).sort().join('|');
        const verify = await import('./guardrails.js').then(g => g.verifyConfirmation(confirmationId, userId, cartHash));
        if (!verify.ok) {
          return { content: [{ type: 'text', text: verify.error }], isError: true };
        }
        const total = cartItems.reduce((sum, item) => sum + (item.dish?.price || 0) * item.quantity, 0);
        const budgetCheck = await import('./guardrails.js').then(g => g.checkBudget(userId, cartItems.map(i => ({ dishId: i.dishId, quantity: i.quantity })), total));
        if (budgetCheck.requiresExtraConfirmation && !confirmedOverBudget) {
          return { content: [{ type: 'text', text: 'EXTRA_CONFIRMATION_REQUIRED' }], isError: true };
        }
        const order = await prisma.order.create({
          data: { id: `order_${Date.now()}`, userId, status: 'PLACED', total, confirmationId, items: { create: cartItems.map(i => ({ dishId: i.dishId, quantity: i.quantity })) } },
        });
        await prisma.cartItem.deleteMany({ where: { cartId: userId } });
        return { content: [{ type: 'text', text: `Order placed! ID: ${order.id}` }] };
      }
      case 'track_order': {
        const { orderId } = params as any;
        const order = await prisma.order.findUnique({ where: { id: orderId }, include: { items: true } });
        if (!order) {
          return { content: [{ type: 'text', text: 'Order not found' }], isError: true };
        }
        return { content: [{ type: 'text', text: `Order ${order.id}: ${order.status}` }] };
      }
      case 'cancel_order': {
        const { orderId, reason } = params as any;
        const order = await prisma.order.findUnique({ where: { id: orderId }});
        if (!order) {
          return { content: [{ type: 'text', text: 'Order not found' }], isError: true };
        }
        if (order.userId !== userId) {
          return { content: [{ type: 'text', text: 'Not your order' }], isError: true };
        }
        if (!['PLACED', 'ACCEPTED'].includes(order.status)) {
          return { content: [{ type: 'text', text: 'Cannot cancel in this state' }], isError: true };
        }
        await prisma.order.update({ where: { id: orderId }, data: { status: 'CANCELLED' } });
        return { content: [{ type: 'text', text: 'Order cancelled' }] };
      }
      default:
        return { content: [{ type: 'text', text: 'Tool not found' }], isError: true };
    }
  } catch (e) {
    return { content: [{ type: 'text', text: 'Internal error' }], isError: true };
  }
});

// Mount MCP Streamable HTTP transport on an Express app (server.ts owns app.listen)
export async function mountMcp(app: express.Application) {
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
  });

  await mcp.connect(transport);

  app.use('/mcp', async (req: IncomingMessage & { auth?: { token: string; clientId: string; scopes: string[]; extra?: { userId?: string } } }, res: ServerResponse) => {
    const authHeader = req.headers.authorization;
    let userId: string | null = null;
    if (authHeader?.startsWith('Bearer ')) {
      const token = authHeader.split(' ')[1];
      const user = await prisma.user.findUnique({ where: { id: token } });
      if (user) userId = user.id;
    }
    req.auth = userId ? { token: userId, clientId: userId, scopes: [], extra: { userId } } : undefined;
    await transport.handleRequest(req, res);
  });
}
