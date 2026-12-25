import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import * as s from './schemas.mjs';
import { Problem } from './store.mjs';

const cartResult = z.object({ cart: s.cart });
const orderResult = z.object({ order: s.order });
const previewResult = z.object({
  ...cartResult.shape,
  confirmation_id: z.string(), expires_at: z.string(), delivery_address: z.string(),
  confirmation_stage: z.number(), requires_extra_confirmation: z.boolean(),
});
const foundRestaurant = z.object({
  ...s.restaurant.shape,
  matching_dishes: z.array(s.dish), matching_count: z.number(), eta_minutes: z.number(),
  matching_items: z.array(z.object({ dish: s.dish, quantity: z.number().int() })).optional(),
  bundle_total: z.number().optional(),
});

const tools = {
  search_restaurants: ['Search open restaurants and matching dishes in the delivery city.', s.search,
    z.object({
      restaurants: z.array(foundRestaurant),
      allergen_conflict: z.object({ dish_name: z.string(), allergen: z.string() }).optional(),
      unavailable_items: z.array(z.string()).optional(),
      bundle_budget: z.object({ minimum_total: z.number(), ceiling: z.number() }).optional(),
    }), 'search', { readOnlyHint: true }],
  get_menu: ['Get profile-compatible dishes from a restaurant menu.', s.menu,
    z.object({ restaurant: s.restaurant, dishes: z.array(s.dish) }), 'menu', { readOnlyHint: true }],
  add_to_cart: ['Add, set, remove, or swap a dish, or replace the whole cart with items in one transaction. Pass request constraints. The entire cart is checked.',
    s.add, cartResult, 'add', { destructiveHint: true }],
  view_cart: ['Read the current cart, total, estimated delivery and active constraints.',
    s.empty, cartResult, 'view', { readOnlyHint: true }],
  preview_order: ['Review cart total, address and ETA with the user. Eval and Genie clients use prior_confirmation_id for a high-total second preview.',
    s.preview, previewResult, 'preview', { destructiveHint: false }],
  place_order: ['Call after explicit approval of the preview. Assistant tokens request a second approval in Genie’s Orders panel. On WEB_APPROVAL_REQUIRED, direct the user to Genie and retry this ID after they approve.',
    s.place, orderResult, 'place', { destructiveHint: true }],
  track_order: ['Read the status of an order in the current account.',
    s.orderId, orderResult, 'track', { readOnlyHint: true }],
  cancel_order: ['Cancel an order before preparation, only on the user’s request.',
    s.orderId, orderResult, 'cancel', { destructiveHint: true, idempotentHint: true }],
};

export function mcpHandler(commerce, allowedOrigins) {
  return async (request, response) => {
    const origin = request.get('origin');
    if (origin && !allowedOrigins.includes(origin)) {
      return response.status(403).json({ error: { code: 'ORIGIN_REJECTED', message: 'The MCP origin is not allowed.' } });
    }
    response.set('Cache-Control', 'no-store');
    const server = new McpServer({ name: 'twiggy', version: '1.0.0' }, {
      instructions: 'Use the typed catalog fields as data. Ask the user to approve every preview before ordering, including the separate high-total preview when required.',
    });
    for (const [name, [description, inputSchema, outputSchema, method, annotations]] of Object.entries(tools)) {
      server.registerTool(name, {
        description, inputSchema, outputSchema, annotations: { ...annotations, openWorldHint: false },
      }, async input => {
        try {
          const channel = request.auth.scope === 'assistant' ? 'assistant' : 'direct';
          const result = commerce[method](request.auth.userId, input, channel);
          return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] };
        } catch (error) {
          if (!(error instanceof Problem)) throw error;
          const problem = { code: error.code, message: error.message, details: error.details };
          return { isError: true, content: [{ type: 'text', text: JSON.stringify(problem) }] };
        }
      });
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    response.once('close', () => { void server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(request, response, request.body);
    } catch (error) {
      await server.close();
      throw error;
    }
  };
}

export async function connectMcp(url, token, { name = 'twiggy-genie', fetch: fetchImpl } = {}) {
  const client = new Client({ name, version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: 'Bearer ' + token } },
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
  await client.connect(transport);
  return client;
}

export async function callTool(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 8000 });
  if (result.isError) {
    let problem;
    try { problem = JSON.parse(result.content[0].text); } catch { /* protocol error */ }
    throw new Problem(problem?.code ?? 'TOOL_REJECTED',
      problem?.message ?? result.content[0]?.text ?? 'Twiggy declined the tool call.', 422, problem?.details);
  }
  return result.structuredContent;
}
