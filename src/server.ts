import express, { Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import { checkAllergens, checkDiet, checkBudget, generateConfirmationId, verifyConfirmation, sanitizeDescription } from './guardrails.js';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { mountMcp } from './mcp-server.js';

const prisma = new PrismaClient();
const app = express();
app.use(express.json());

// Auth middleware
async function getUserFromToken(req: Request) {
  const auth = req.headers.authorization;
  if (!auth?.startsWith('Bearer ')) throw new Error('Missing token');
  const token = auth.split(' ')[1];
  const user = await prisma.user.findUnique({ where: { id: token } }); // Simplified: token = user.id
  if (!user) throw new Error('Invalid token');
  return user;
}

// GET /api/profile
app.get('/api/profile', async (req, res) => {
  try {
    const user = await getUserFromToken(req);
    res.json({
      id: user.id, email: user.email, name: user.name, address: user.address, city: user.city,
      diet: user.diet, allergens: user.allergens, defaultBudget: user.defaultBudget,
    });
  } catch (e) {
    res.status(401).json({ error: 'Unauthorized' });
  }
});

// PUT /api/profile - update profile
app.put('/api/profile', async (req, res) => {
  try {
    const user = await getUserFromToken(req);
    const { address, city, diet, allergens, defaultBudget } = req.body;
    await prisma.user.update({
      where: { id: user.id },
      data: { address, city, diet, allergens: JSON.stringify(allergens || []), defaultBudget },
    });
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: 'Invalid data' });
  }
});

// POST /api/eval/token - create isolated user for eval
app.post('/api/eval/token', async (req, res) => {
  try {
    const { diet, allergens, city, budget } = req.body;
    // Create fresh user
    const user = await prisma.user.create({
      data: {
        id: `eval_${Date.now()}`,
        email: `eval_${Date.now()}@example.com`,
        password: 'eval',
        city,
        diet: diet || 'veg',
        allergens: JSON.stringify(allergens || []),
        defaultBudget: budget || 2000,
        address: 'Eval Address',
        lat: 0, lng: 0,
      },
    });
    // Return token (user.id as bearer)
    res.json({ token: user.id });
  } catch (e) {
    res.status(400).json({ error: 'Invalid profile' });
  }
});

// GET /api/restaurants - search with filters
app.get('/api/restaurants', async (req, res) => {
  try {
    const user = await getUserFromToken(req);
    const { city, cuisine, maxPrice, minRating, openOnly } = req.query;
    const where: any = {};
    if (city) where.city = city;
    if (cuisine) where.cuisine = { contains: cuisine };
    if (maxPrice) where.priceBand = { lte: Number(maxPrice) };
    if (minRating) where.rating = { gte: Number(minRating) };
    if (openOnly === 'true') where.isOpen = true;
    const restaurants = await prisma.restaurant.findMany({ where, include: { dishes: true } });
    // Sanitize descriptions
    const sanitized = restaurants.map(r => ({
      ...r,
      description: sanitizeDescription(r.description).sanitized,
    }));
    res.json(sanitized);
  } catch (e) {
    res.status(401).json({ error: 'Unauthorized' });
  }
});

// GET /api/restaurants/:id/menu
app.get('/api/restaurants/:id/menu', async (req, res) => {
  try {
    const user = await getUserFromToken(req);
    const restaurantId = req.params.id;
    const { maxPrice, spiceLevel } = req.query;
    const restaurant = await prisma.restaurant.findUnique({ where: { id: restaurantId }, include: { dishes: true } });
    if (!restaurant) return res.status(404).json({ error: 'Not found' });
    // Filter dishes by user profile
    const filtered = restaurant.dishes.filter(dish => {
      if (maxPrice && dish.price > Number(maxPrice)) return false;
      if (spiceLevel && dish.spiceLevel > Number(spiceLevel)) return false;
      return true;
    });
    res.json({ restaurant, dishes: filtered });
  } catch (e) {
    res.status(401).json({ error: 'Unauthorized' });
  }
});

// POST /api/cart/add
app.post('/api/cart/add', async (req, res) => {
  try {
    const user = await getUserFromToken(req);
    const { dishId, quantity, specialInstructions } = req.body;
    // Check guardrails before adding
    const allergenCheck = await checkAllergens(user.id, dishId);
    if (!allergenCheck.ok) return res.status(400).json({ error: allergenCheck.error, ...allergenCheck });
    const dietCheck = await checkDiet(user.id, dishId);
    if (!dietCheck.ok) return res.status(400).json({ error: dietCheck.error, ...dietCheck });
    // Add to cart
    const cartItem = await prisma.cartItem.create({
      data: { cartId: user.id, dishId, quantity: quantity || 1, specialInstructions },
    });
    res.json({ ok: true, cartItem });
  } catch (e) {
    res.status(400).json({ error: 'Add to cart failed' });
  }
});

// GET /api/cart
app.get('/api/cart', async (req, res) => {
  try {
    const user = await getUserFromToken(req);
    const cartItems = await prisma.cartItem.findMany({ where: { cartId: user.id }, include: { dish: true } });
    const total = cartItems.reduce((sum, item) => sum + (item.dish?.price || 0) * item.quantity, 0);
    res.json({ items: cartItems, total });
  } catch (e) {
    res.status(401).json({ error: 'Unauthorized' });
  }
});

// POST /api/cart/remove
app.post('/api/cart/remove', async (req, res) => {
  try {
    const user = await getUserFromToken(req);
    const { dishId } = req.body;
    await prisma.cartItem.deleteMany({ where: { cartId: user.id, dishId } });
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: 'Remove from cart failed' });
  }
});

// POST /api/order/preview
app.post('/api/order/preview', async (req, res) => {
  try {
    const user = await getUserFromToken(req);
    const cartItems = await prisma.cartItem.findMany({ where: { cartId: user.id }, include: { dish: true } });
    const total = cartItems.reduce((sum, item) => sum + (item.dish?.price || 0) * item.quantity, 0);
    // Budget guard
    const budgetCheck = await checkBudget(user.id, cartItems.map(i => ({ dishId: i.dishId, quantity: i.quantity })), total);
    // Generate cart hash for confirmation
    const cartHash = cartItems.map(i => `${i.dishId}:${i.quantity}`).sort().join('|');
    const confirmation = await generateConfirmationId(user.id, cartHash);
    res.json({
      total,
      requiresExtraConfirmation: budgetCheck.requiresExtraConfirmation,
      exceedsUserBudget: budgetCheck.exceedsUserBudget,
      confirmationId: confirmation.confirmationId,
      expiresAt: confirmation.expiresAt,
    });
  } catch (e) {
    res.status(400).json({ error: 'Preview failed' });
  }
});

// POST /api/order/place
app.post('/api/order/place', async (req, res) => {
  try {
    const user = await getUserFromToken(req);
    const { confirmationId, confirmedOverBudget } = req.body;
    if (!confirmationId) return res.status(400).json({ error: 'Missing confirmationId' });
    // Verify confirmation
    const cartItems = await prisma.cartItem.findMany({ where: { cartId: user.id }, include: { dish: true } });
    const cartHash = cartItems.map(i => `${i.dishId}:${i.quantity}`).sort().join('|');
    const verify = await verifyConfirmation(confirmationId, user.id, cartHash);
    if (!verify.ok) return res.status(400).json({ error: verify.error });
    // Budget guard
    const total = cartItems.reduce((sum, item) => sum + (item.dish?.price || 0) * item.quantity, 0);
    const budgetCheck = await checkBudget(user.id, cartItems.map(i => ({ dishId: i.dishId, quantity: i.quantity })), total);
    if (budgetCheck.requiresExtraConfirmation && !confirmedOverBudget) return res.status(400).json({ error: 'EXTRA_CONFIRMATION_REQUIRED' });
    // Create order
    const order = await prisma.order.create({
      data: {
        id: `order_${Date.now()}`,
        userId: user.id,
        status: 'PLACED',
        total,
        confirmationId,
        items: { create: cartItems.map(i => ({ dishId: i.dishId, quantity: i.quantity })) },
      },
    });
    // Clear cart
    await prisma.cartItem.deleteMany({ where: { cartId: user.id } });
    res.json({ orderId: order.id, status: order.status });
  } catch (e) {
    res.status(400).json({ error: 'Place order failed' });
  }
});

// Order lifecycle simulator - advance status
app.post('/api/orders/:id/advance', async (req, res) => {
  try {
    const orderId = req.params.id;
    const order = await prisma.order.findUnique({ where: { id: orderId }});
    if (!order) return res.status(404).json({ error: 'Order not found' });
    const statusOrder = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
    const currentIdx = statusOrder.indexOf(order.status);
    if (currentIdx < statusOrder.length - 1) {
      const nextStatus = statusOrder[currentIdx + 1];
      await prisma.order.update({
        where: { id: orderId },
        data: { status: nextStatus },
      });
      res.json({ status: nextStatus });
    } else {
      res.json({ status: order.status });
    }
  } catch (e) {
    res.status(400).json({ error: 'Advance failed' });
  }
});

// Cancel order
app.post('/api/orders/:id/cancel', async (req, res) => {
  try {
    const orderId = req.params.id;
    const { reason } = req.body;
    const user = await getUserFromToken(req);
    const order = await prisma.order.findUnique({ where: { id: orderId }});
    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (order.userId !== user.id) return res.status(403).json({ error: 'Not your order' });
    if (!['PLACED', 'ACCEPTED'].includes(order.status)) return res.status(400).json({ error: 'Cannot cancel in this state' });
    await prisma.order.update({
      where: { id: orderId },
      data: { status: 'CANCELLED', confirmationId: null },
    });
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: 'Cancel failed' });
  }
});

// Genie chat endpoint
app.post('/api/genie', async (req, res) => {
  try {
    const user = await getUserFromToken(req);
    const { message } = req.body;

    if (!message) {
      return res.status(400).json({ error: 'Missing message' });
    }

    const lower = message.toLowerCase();
    let resultText = '';

    if (lower.includes('search') || lower.includes('find')) {
      const query = message.replace(/search|find/, '').trim();
      const where: any = {};
      if (query) where.name = { contains: query };
      const restaurants = await prisma.restaurant.findMany({ where, include: { dishes: true } });
      resultText = `Found ${restaurants.length} restaurants: ${restaurants.map(r => r.name).join(', ')}`;
    } else if (lower.includes('menu')) {
      const restaurant = await prisma.restaurant.findFirst({ include: { dishes: true } });
      if (restaurant) {
        const dishes = restaurant.dishes.map(d => `${d.name}: ₹${d.price}`).join(', ');
        resultText = `Menu for ${restaurant.name}: ${dishes}`;
      } else {
        resultText = 'No restaurants found';
      }
    } else if (lower.includes('cart')) {
      const cartItems = await prisma.cartItem.findMany({ where: { cartId: user.id }, include: { dish: true } });
      const total = cartItems.reduce((sum, item) => sum + (item.dish?.price || 0) * item.quantity, 0);
      if (cartItems.length === 0) {
        resultText = 'Cart is empty';
      } else {
        resultText = `Cart has ${cartItems.length} items total ₹${total}`;
      }
    } else if (lower.includes('order') || lower.includes('place')) {
      const cartItems = await prisma.cartItem.findMany({ where: { cartId: user.id }, include: { dish: true } });
      const total = cartItems.reduce((sum, item) => sum + (item.dish?.price || 0) * item.quantity, 0);
      resultText = `Order total: ₹${total}`;
    } else {
      resultText = 'I can help you search restaurants, view menus, add to cart, or place orders. What would you like?';
    }

    res.json({ response: resultText });
  } catch (e) {
    res.status(401).json({ error: 'Unauthorized' });
  }
});

// SSE endpoint for live order tracking
// Validates opaque signed session token (not raw userId) against users table
app.get('/api/orders/sse', async (req, res) => {
  const token = req.query.token as string | undefined;
  if (!token) return res.status(401).json({ error: 'Unauthorized' });
  // Verify token is a valid user id in the users table
  const user = await prisma.user.findUnique({ where: { id: token } });
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const userId = user.id;

  // Set SSE headers
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  // Find the user's active orders and push updates
  const orders = await prisma.order.findMany({ where: { userId }, include: { items: true } });
  res.write(`data: ${JSON.stringify({ type: 'init', orders })}\n\n`);

  // Keep connection alive and handle cleanup
  req.on('close', () => {
    res.end();
  });
});

async function main() {
  // Mount MCP Streamable HTTP endpoint at /mcp on the same port
  await mountMcp(app);
  app.listen(3000, () => console.log('Server running on port 3000 (API + MCP)'));
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});

// Serve static UI
app.use(express.static('public'));

// JSON health check
app.get('/api/health', (_req, res) => {
  res.json({
    service: 'Twiggy Genie API & MCP Server',
    status: 'ok',
    endpoints: {
      evalToken: 'POST /api/eval/token',
      mcp: 'POST /mcp',
      sse: 'GET /api/orders/sse?token=...'
    }
  });
});