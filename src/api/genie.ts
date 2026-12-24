import { NextRequest, NextResponse } from 'next/server';
import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { searchRestaurants, getMenu, addToCart, viewCart, previewOrder, placeOrder, trackOrder, cancelOrder } from './mcp-client';

const prisma = new PrismaClient();

// Helper to get user from token
async function getUserFromToken(req: NextRequest) {
  const auth = req.headers.get('authorization');
  if (!auth?.startsWith('Bearer ')) throw new Error('Missing token');
  const token = auth.split(' ')[1];
  const user = await prisma.user.findUnique({ where: { id: token } });
  if (!user) throw new Error('Invalid token');
  return user;
}

// POST /api/genie/chat - chat endpoint that proxies to MCP tools
export async function POST(req: NextRequest) {
  try {
    const { message, context } = await req.json();
    const user = await getUserFromToken(req);
    const cart = context?.cart || await prisma.cartItem.findMany({ where: { cartId: user.id }, include: { dish: true } });

    // Simple keyword-based routing for demo
    const lower = message.toLowerCase();
    let toolCall = null;

    if (lower.includes('search') || lower.includes('find')) {
      const query = message.replace(/search|find/, '').trim();
      toolCall = { name: 'search_restaurants', args: [{ query }] };
    } else if (lower.includes('menu') || lower.includes('show')) {
      // Get restaurant ID from context or default
      const restaurantId = context?.restaurantId || 'R001';
      toolCall = { name: 'get_menu', args: [{ restaurantId }] };
    } else if (lower.includes('add') || lower.includes('cart')) {
      // Extract dish name from message
      const dishName = message.split(' ').find(w => w.length > 3);
      if (dishName) {
        toolCall = { name: 'add_to_cart', args: [{ dishId: dishName, quantity: 1 }] };
      }
    } else if (lower.includes('cart') && !lower.includes('add')) {
      toolCall = { name: 'view_cart', args: [{}] };
    } else if (lower.includes('order') || lower.includes('buy')) {
      toolCall = { name: 'preview_order', args: [{}] };
    }

    if (!toolCall) {
      return NextResponse.json({ reply: 'I can help you search restaurants, view menus, add to cart, or place orders. What would you like?' });
    }

    // Call appropriate MCP tool
    let result: any;
    switch (toolCall.name) {
      case 'search_restaurants':
        result = await searchRestaurants({ ...toolCall.args[0], userId: user.id });
        break;
      case 'get_menu':
        result = await getMenu({ ...toolCall.args[0] });
        break;
      case 'add_to_cart':
        result = await addToCart({ ...toolCall.args[0] });
        break;
      case 'view_cart':
        result = await viewCart({});
        break;
      case 'preview_order':
        result = await previewOrder({});
        break;
      default:
        result = { error: 'Tool not implemented in API proxy' };
    }

    // Format response
    const reply = result.error ? `Error: ${result.error}` : (
      result.content?.find(c => c.type === 'text')?.text || 'Done'
    );

    return NextResponse.json({
      reply,
      toolCalls: [toolCall],
      cartUpdated: toolCall.name === 'add_to_cart',
    });
  } catch (e) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
}