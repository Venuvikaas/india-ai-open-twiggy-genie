import { z } from 'zod';

export const cities = {
  Bengaluru: [12.9716, 77.5946], Mumbai: [19.076, 72.8777],
  Delhi: [28.6139, 77.209], Hyderabad: [17.385, 78.4867],
  Chennai: [13.0827, 80.2707], Pune: [18.5204, 73.8567],
};
export const diets = ['veg', 'jain', 'eggetarian', 'nonveg'];
const allergenAliases = {
  peanut: /ground[\s_-]?nuts?|pea[\s_-]?nuts?|pnuts?|m(?:oo|u)ng(?:ph|f)ali|मूंगफली/,
  tree_nut: /tree[\s_-]?nuts?|cashews?|kaju|almonds?|badam|walnuts?|pistachios?|hazelnuts?|pecans?|macadamias?|nuts?/,
  dairy: /dairy|milk|doodh|dudh|दूध|lactose|cheese|paneer|butter|cream|ghee|yogurt|curd/,
  gluten: /gluten|wheat|maida|seitan/,
  soy: /soya?|tofu|edamame/,
  shellfish: /shellfish|prawns?|shrimps?|crabs?|lobsters?|oysters?|mussels?|scallops?/,
  egg: /eggs?/,
};
const wholeTerm = term => String.raw`(?<![\p{L}\p{N}])(?:${term})(?![\p{L}\p{N}])`;
const allergenNames = Object.fromEntries(Object.entries(allergenAliases)
  .map(([key, pattern]) => [key, new RegExp(wholeTerm(pattern.source), 'u')]));
export const allergenKeys = Object.keys(allergenNames);
export const allergenTerm = '(?:' + [...Object.values(allergenAliases).map(pattern => pattern.source),
  'sesame', 'mustard', 'celery', 'lupin', 'sulphites', 'sulfites'].join('|') + ')';
const namedAllergen = new RegExp(wholeTerm(allergenTerm), 'gu');

export function mentionedAllergens(text) {
  return allergenList([...text.matchAll(namedAllergen)].map(([name]) => name));
}
export function allergenList(input) {
  const values = [];
  for (const raw of input) {
    const label = raw.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!label) continue;
    const matches = allergenKeys.filter(key => allergenNames[key].test(label));
    values.push(...(matches.length ? matches : [label]));
    if (label === 'nuts' || label === 'nut') values.push('peanut');
  }
  return [...new Set(values)].sort();
}

export const city = z.string().trim()
  .transform(v => Object.keys(cities).find(c => c.toLowerCase() === v.toLowerCase()) ?? v)
  .pipe(z.enum(Object.keys(cities)));
export const diet = z.enum(diets);
export const allergens = z.array(z.string().trim().min(1).max(60)).max(30);
const money = z.number().int().min(1).max(100_000);
const point = z.object({ lat: z.number(), lng: z.number() });
const address = z.string().trim().max(300);
export const profile = z.object({
  city,
  diet,
  allergens: allergens.default([]),
  budget: money.default(500),
  address: address.default(''),
  lat: point.shape.lat.min(-90).max(90).optional(),
  lng: point.shape.lng.min(-180).max(180).optional(),
}).refine(p => (p.lat === undefined) === (p.lng === undefined), 'Provide both coordinates');
export const credentials = z.object({
  email: z.string().trim().email().max(254).transform(s => s.toLowerCase()),
  password: z.string().min(8).max(128),
});
export const signUp = credentials.extend({ profile });
export const text = z.string().trim().min(1).max(1500);
const id = z.string().trim().min(1).max(100);
const limit = z.number().int().min(1).max(50);
const qty = z.number().int().min(0).max(50);
const minutes = z.number().int().min(1).max(240);
const spice = z.number().int().min(0).max(5);

export const constraints = z.object({
  diet: diet.optional(),
  allergens: allergens.optional(),
  max_total: money.optional(),
  max_eta_minutes: minutes.optional(),
  min_spice: spice.optional(),
  max_spice: spice.optional(),
}).strict();

const filters = {
  ...constraints.shape,
  max_price: money.optional().describe('Maximum rupees per dish'),
  veg: z.boolean().optional().describe('true filters for vegetarian dishes'),
  veg_type: z.enum(['veg', 'egg', 'nonveg']).optional(),
  jain_friendly: z.boolean().optional(),
  exclude_allergens: allergens.optional(),
  min_rating: z.number().min(0).max(5).optional(),
  max_delivery_minutes: minutes.optional(),
  max_eta: minutes.optional(),
};

export const search = z.object({
  ...filters,
  query: z.string().trim().max(200).optional().describe('Restaurant name, dish name or cuisine'),
  restaurant_name: z.string().trim().max(200).optional(),
  dish_query: z.string().trim().max(200).optional(),
  items: z.array(z.object({ dish_query: z.string().trim().min(1).max(200), quantity: qty.min(1) }))
    .min(2).max(12).optional().describe('Dishes and quantities that must be available together from one restaurant'),
  city: city.optional(),
  cuisine: z.string().trim().max(100).optional(),
  quantity: qty.min(1).optional(),
  limit: limit.optional(),
  sort: z.enum(['recommended', 'fastest', 'price', 'rating']).optional(),
});
export const menu = z.object({ ...filters, restaurant_id: id, limit: limit.optional() });
export const add = z.object({
  dish_id: id.optional().describe('Required for a single-dish add, set or swap'),
  items: z.array(z.object({ dish_id: id, quantity: qty.min(1) })).min(1).max(12)
    .optional().describe('Complete new cart. Use mode replace and omit dish_id and replace_dish_id'),
  quantity: qty.default(1),
  mode: z.enum(['add', 'set', 'replace']).default('add')
    .describe('add increments, set replaces the quantity (0 removes), replace starts a new cart with this dish'),
  replace_dish_id: id.optional().describe('Atomically swap an existing line for dish_id'),
  constraints: constraints.optional(),
});
export const preview = z.object({ prior_confirmation_id: id.optional(), constraints: constraints.optional() });
export const place = z.object({ confirmation_id: id });
export const decideApproval = place.extend({
  decision: z.enum(['approve', 'decline']),
  stage: z.union([z.literal(1), z.literal(2)]),
});
export const orderId = z.object({ order_id: id });
export const empty = z.object({});
export const chat = z.object({ message: text, interpreter: z.enum(['offline', 'gemini']).optional() });

export const dish = z.object({
  id, restaurant_id: id, name: z.string(), veg_type: z.enum(['veg', 'egg', 'nonveg']),
  jain_friendly: z.boolean(), spice_level: spice, allergens: z.array(z.string()),
  price: z.number(), prep_minutes: z.number(), rating: z.number(), eta_minutes: z.number(),
});
export const restaurant = z.object({
  id, name: z.string(), city: z.string(), cuisine: z.string(), rating: z.number(),
  is_open: z.boolean(), open_hours: z.string(), price_band: z.number(),
  distance_km: z.number(),
});
const line = z.object({ ...dish.shape, quantity: z.number(), line_total: z.number() });
export const cart = z.object({
  items: z.array(line), total: z.number(), subtotal: z.number(), currency: z.literal('INR'),
  restaurant: restaurant.nullable(), eta_minutes: z.number().nullable(), revision: z.number(),
  requires_extra_confirmation: z.boolean(), budget: z.number(), constraints,
});
export const order = z.object({
  order_id: id, status: z.enum(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED']),
  placed_at: z.string(), delivery_address: z.string(), cart, can_cancel: z.boolean(),
});
