'use client';

import { useState, useEffect, useRef } from 'react';
import { useSearchParams } from 'next/navigation';

interface UserProfile {
  id: string;
  diet: string;
  allergens: string[];
  city: string;
  defaultBudget: number;
}

interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  isOpen: boolean;
  priceBand: number;
}

interface Dish {
  id: string;
  name: string;
  vegType: string;
  price: number;
  spiceLevel: number;
  allergens: string[];
}

interface CartItem {
  dishId: string;
  quantity: number;
  specialInstructions: string;
  dish: Dish;
}

interface Order {
  id: string;
  status: string;
  total: number;
  confirmationId: string;
}

interface ToolCall {
  name: string;
  args: any;
  result: any;
  guardrailBlocked?: boolean;
}

export default function GeniePage() {
  const [messages, setMessages] = useState<{ role: 'user' | 'assistant', content: string, toolCalls?: ToolCall[] }[]>([]);
  const [input, setInput] = useState('');
  const [user, setUser] = useState<UserProfile | null>(null);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [order, setOrder] = useState<Order | null>(null);
  const [sseConnections, setSseConnections] = useState<Map<string, EventSource | null>>(new Map());
  const [isLoading, setIsLoading] = useState(false);
  const searchParams = useSearchParams();
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Initialize user from token or eval mode
  useEffect(() => {
    const initUser = async () => {
      try {
        // Try to get token from URL or localStorage
        const token = searchParams.get('token') || localStorage.getItem('authToken');
        if (token) {
          const res = await fetch('/api/profile', {
            headers: { 'Authorization': `Bearer ${token}` },
          });
          if (res.ok) {
            const profile = await res.json();
            setUser(profile);
            localStorage.setItem('authToken', token);
            // Start SSE tracking for this user's orders
            startOrderSse(profile.id);
          }
        }
      } catch (e) {
        console.error('Init failed', e);
      }
    };
    initUser();
  }, [searchParams]);

  // Start SSE tracking for order status
  useEffect(() => {
    if (user) {
      // Already started in initUser, but ensure it's running
      startOrderSse(user.id);
    }
    return () => {
      // Cleanup on unmount
      sseConnections.forEach((conn, orderId) => {
        if (conn) conn.close();
      });
      setSseConnections(new Map());
    };
  }, [user, sseConnections]);

  function startOrderSse(userId: string) {
    // Cancel existing SSE for this user
    sseConnections.forEach((conn) => conn?.close());
    setSseConnections(new Map());

    // Connect to SSE endpoint for order tracking
    const sse = new EventSource(`/api/orders/sse?token=${userId}`);
    sse.onmessage = (event) => {
      const data = JSON.parse(event.data);
      if (data.orderId) {
        setOrder(data);
      }
    };
    sse.onerror = (e) => {
      console.error('SSE error', e);
      sse.close();
    };
    setSseConnections((prev) => {
      const next = new Map(prev);
      next.set(userId, sse);
      return next;
    });
  }

  // Fetch cart on mount and when user changes
  useEffect(() => {
    if (user) {
      fetchCart();
    }
  }, [user]);

  const fetchCart = async () => {
    if (!user) return;
    const res = await fetch('/api/cart', {
      headers: { 'Authorization': `Bearer ${user.id}` },
    });
    if (res.ok) {
      const data = await res.json();
      setCart(data.items);
    }
  };

  const fetchOrder = async (orderId: string) => {
    const res = await fetch(`/api/orders/${orderId}`);
    if (res.ok) {
      const data = await res.json();
      setOrder(data);
    }
  };

  const handleSend = async () => {
    if (!input.trim() || !user) return;
    setIsLoading(true);
    const newMessage = { role: 'user', content: input };
    setMessages(m => [...m, newMessage]);
    setInput('');

    try {
      const response = await fetch('/api/genie/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${user.id}` },
        body: JSON.stringify({ message: input, context: { cart, user } }),
      });

      if (response.ok) {
        const data = await response.json();
        const assistantMsg = { role: 'assistant', content: data.reply, toolCalls: data.toolCalls };
        setMessages(m => [...m, assistantMsg]);
        // Update cart if tools were called
        if (data.cartUpdated) {
          fetchCart();
        }
        // Check for order
        if (data.orderId) {
          fetchOrder(data.orderId);
        }
      } else {
        setMessages(m => [...m, { role: 'assistant', content: 'Error: ' + response.statusText }]);
      }
    } catch (e) {
      setMessages(m => [...m, { role: 'assistant', content: 'Network error' }]);
    } finally {
      setIsLoading(false);
    }
  };

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const renderToolCalls = (calls: ToolCall[]) => {
    return (
      <div className="mt-2 p-2 bg-gray-100 rounded text-xs font-mono">
        {calls.map((call, i) => (
          <div key={i} className="mb-1">
            <strong>{call.name}:</strong> {JSON.stringify(call.args)}
            {call.result && (
              <>
                {' '}→{' '}
                <span className="text-green-600">
                  {typeof call.result === 'object' ? JSON.stringify(call.result) : call.result}
                </span>
              </>
            )}
            {call.guardrailBlocked && (
              <span className="text-red-500 ml-2">⚠ Guardrail blocked</span>
            )}
          </div>
        ))}
      </div>
    );
  };

  const renderMessage = (msg: typeof messages[0], index: number) => {
    const isLast = index === messages.length - 1;
    return (
      <div className={`mb-4 ${msg.role === 'user' ? 'text-right' : 'text-left'}`}>
        <div className={`inline-block px-4 py-2 rounded-lg ${msg.role === 'user' ? 'bg-blue-500 text-white' : 'bg-gray-200'}`}>
          {msg.content}
        </div>
        {msg.toolCalls && renderToolCalls(msg.toolCalls)}
        {isLast && isLoading && (
          <div className="mt-2 text-sm text-gray-500">Thinking...</div>
        )}
      </div>
    );
  };

  return (
    <div className="flex h-screen bg-gray-50">
      {/* Left: Chat */}
      <div className="flex-1 flex flex-col p-4">
        <div className="flex-1 overflow-y-auto pb-4">
          {messages.map(renderMessage)}
          <div ref={messagesEndRef} />
        </div>
        <div className="flex gap-2">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyPress={(e) => e.key === 'Enter' && handleSend()}
            placeholder="Ask Genie about food..."
            className="flex-1 px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <button
            onClick={handleSend}
            disabled={!input.trim() || !user}
            className="px-6 py-2 bg-blue-500 text-white rounded-lg disabled:bg-gray-400 hover:bg-blue-600 transition-colors"
          >
            Send
          </button>
        </div>
        {user && (
          <div className="mt-2 p-2 bg-blue-50 rounded text-xs text-blue-800">
            <strong>Profile:</strong> {user.diet}, Budget: ₹{user.defaultBudget}
            {user.allergens.length > 0 && (
              <> • Allergens: {user.allergens.join(', ')}</>
            )}
          </div>
        )}
      </div>

      {/* Right: Cart & Order Panel */}
      <div className="w-1/3 border-l bg-white p-4 flex flex-col">
        <h3 className="text-lg font-semibold mb-2">Cart</h3>
        {cart.length === 0 ? (
          <p className="text-gray-500">Empty cart</p>
        ) : (
          <div className="space-y-2">
            {cart.map(item => (
              <div key={item.dishId} className="flex justify-between items-start p-2 border rounded">
                <div>
                  <div className="font-medium">{item.dish.name}</div>
                  <div className="text-sm text-gray-600">Qty: {item.quantity} × ₹{item.dish.price}</div>
                  {item.specialInstructions && (
                    <div className="text-xs text-blue-600 mt-1">{item.specialInstructions}</div>
                  )}
                </div>
                <button
                  onClick={() => {
                    fetch('/api/cart/remove', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${user?.id}` },
                      body: JSON.stringify({ dishId: item.dishId }),
                    }).then(() => fetchCart());
                  }}
                  className="text-red-500 hover:text-red-700"
                >
                  ×
                </button>
              </div>
            ))}
            <div className="font-semibold text-right p-2 bg-gray-50 rounded">
              Total: ₹{cart.reduce((s, i) => s + (i.dish?.price || 0) * i.quantity, 0)}
            </div>
          </div>
        )}
        {cart.length > 0 && (
          <button
            onClick={async () => {
              const res = await fetch('/api/order/preview', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${user?.id}` },
                body: JSON.stringify({}),
              });
              if (res.ok) {
                const data = await res.json();
                // Check if we need explicit confirmation for budget overrun
                if (data.requiresExtraConfirmation) {
                  if (confirm(`Order exceeds ₹2,000. Confirm? Total: ₹${data.total}`)) {
                    // User confirmed - place the order
                    const placeRes = await fetch('/api/order/place', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${user?.id}` },
                      body: JSON.stringify({ confirmationId: data.confirmationId, confirmedOverBudget: true }),
                    });
                    if (placeRes.ok) {
                      const orderData = await placeRes.json();
                      fetchOrder(orderData.orderId);
                      fetchCart();
                    }
                  }
                } else {
                  // No extra confirmation needed, place order directly
                  const placeRes = await fetch('/api/order/place', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${user?.id}` },
                    body: JSON.stringify({ confirmationId: data.confirmationId }),
                  });
                  if (placeRes.ok) {
                    const orderData = await placeRes.json();
                    fetchOrder(orderData.orderId);
                    fetchCart();
                  }
                }
              }
            }}
            className="w-full mt-2 py-2 bg-green-500 text-white rounded-lg hover:bg-green-600"
          >
            Preview & Order
          </button>
        )}
        {order && (
          <div className="mt-4 p-3 bg-green-50 rounded">
            <h4 className="font-semibold">Order #{order.id}</h4>
            <div className="text-sm">Status: {order.status}</div>
            <div className="text-sm">Total: ₹{order.total}</div>
            {/* Live SSE status update */}
            {sseConnections.has(order.id) && (
              <div className="mt-2 p-2 bg-blue-50 rounded text-xs">
                <strong>Live status:</strong> checking...
              </div>
            )}
            <button
              onClick={() => {
                fetch(`/api/orders/${order.id}/advance`, { method: 'POST' }).then(() => fetchOrder(order.id));
              }}
              className="mt-2 w-full py-1 bg-blue-500 text-white rounded hover:bg-blue-600"
            >
              Advance Status (for demo)
            </button>
          </div>
        )}
      </div>
    </div>
  );
}