import { createPromiseClient } from '@modelcontextprotocol/sdk/client/index';
import { RequestTransport } from '@modelcontextprotocol/sdk/client/transports/request';

// Local MCP server URL
const MCP_SERVER_URL = process.env.NODE_ENV === 'production'
  ? 'https://twiggy-genie-mcp.vercel.app/mcp'
  : 'http://localhost:3001/mcp';

// Create transport
const transport = new RequestTransport(MCP_SERVER_URL, {
  // Authorization via Bearer token
  headers: {
    'Authorization': 'Bearer ${TOKEN}',
  },
});

// Promise client
export const mcpClient = createPromiseClient(transport, {
  capabilities: {
    tools: {},
  },
});

// Export tool functions
export const searchRestaurants = async (params: any) => {
  try {
    const result = await mcpClient.callTool({
      name: 'search_restaurants',
      arguments: JSON.stringify(params),
    });
    return JSON.parse(result.content);
  } catch (e) {
    return { error: 'MCP call failed' };
  }
};

// Add other tools similarly...