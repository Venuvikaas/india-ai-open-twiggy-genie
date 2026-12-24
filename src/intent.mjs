import { allergenList, cities } from './schemas.mjs';
import { cuisineNames, normalize } from './commerce.mjs';

const numberWords = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const quantities = String.raw`(\d{1,2}|zero|one|two|three|four|five|six|seven|eight|nine|ten|do|teen)`;
const asQuantity = raw => /^\d+$/.test(raw) ? Number(raw) : raw === 'do' ? 2 : raw === 'teen' ? 3 : numberWords.indexOf(raw);
const quantityEdit = new RegExp(String.raw`^(?:make (?:it|that|them) |change (?:it|that|them) to |quantity (?:to )?|kar do )` + quantities + String.raw`(?:\b|$)`, 'i');
const requestedQuantity = new RegExp(String.raw`\b(?:for |x\s*|qty\s*)` + quantities + String.raw`(?: people| servings| portions)?\b`, 'i');
const leadingQuantity = new RegExp(String.raw`^(?:please\s+)?(?:(?:order|add|get me|give me|i want|i(?:'d| would) like)\s+)?` + quantities + String.raw`\s+(?!minutes?\b|mins?\b|hours?\b|rupees?\b)`, 'i');
const exclusionPrefix = String.raw`(?:no |without |avoid(?:ing)? |allergic to |free (?:of|from) |(?:can'?t|cannot) (?:eat|have) |react(?:ion)? to |intolerant to )`;
const aliasPhrase = new RegExp(String.raw`\b` + exclusionPrefix
  + String.raw`(?:any )?([a-z][a-z _-]{1,75}?)(?=\s+(?:under|below|within|in \d+|arrives|i am|i'm|for|please|food|dish|meal|and order|and get)\b|[,.;!?]|$)`, 'gi');
const allergenTerm = String.raw`(?:tree[ _-]?nuts?|groundnuts?|peanuts?|nuts?|cashews?|almonds?|dairy|milk|gluten|wheat|soy(?:a)?|shellfish|prawns?|shrimps?|eggs?|sesame)`;
const listedAvoid = new RegExp(String.raw`\b(?:no |without |avoid(?:ing)? |allergic to |free of )(` + allergenTerm
  + String.raw`(?:(?:\s*,\s*(?:(?:and|or)\s+)?|\s+(?:and|or)\s+|\s*[&/]\s*)` + allergenTerm + String.raw`)+)\b`, 'gi');
const suffixAvoid = new RegExp(String.raw`\b(` + allergenTerm + String.raw`)\s*[- ]\s*(?:free|allerg(?:y|ies)|intolerance)\b`, 'gi');
const negativeOrder = /\b(?:do not|don't|never)\s+(?:order|add|pick|choose|bring me|give me)\s+(?:anything|any dishes|dishes|food|meals?|items?|any meal)\s+(?:with|containing|that (?:contains?|has|have))\s+([a-z][a-z ,_/-]{0,75}?)(?=\s+(?:under|within|for|and (?:show|find|suggest)|but)\b|[,.;!?](?:\s+(?:show|find|suggest)\b|$)|$)/gi;
const budgetPattern = /(?:\b(?:under|below|less than|at most|up to|within(?: a budget of)?|budget(?: of)?|cap(?: of)?|ceiling(?: of)?|max(?:imum)?)\s*(?:₹|rs\.?|inr)?\s*|₹\s*)(\d+(?:,\d+)*(?:\.\d{1,2})?)(?![\d]|,\d|\.\d)(?:\s*(?:rupees?|rs\.?|inr))?\b(?!\s*(?:min|hour))/gi;
const etaPattern = /\b(?:(?:within|under|in|by|around|arrives? in|delivery in|at most)\s*)?(\d{1,3})\s*[- ]?\s*(?:minutes?|mins?(?![a-z]))\b/gi;
const zeroSpice = /\b(?:no spice|zero[- ]spice|spice(?: level)?\s*(?:(?:of|at)\s*|[:=]\s*)?0(?:\s*\/\s*5)?|bina mirch)\b/i;
const cuisineAliases = [...cuisineNames.map(c => [c.toLowerCase(), c]), ['dessert', 'Desserts'], ['sweet', 'Desserts'], ['sweets', 'Desserts']];
const generic = /\b(?:a|an|the|some|something|anything|food|dish|dishes|meal|lunch|dinner|breakfast|snack|snacks|nice|good|best|tasty|favourite|favorite|recommendation|recommendations|special|please|me|now|today|tonight|my|order|want|i|am|for|office|party|people|servings|portions|can|you|could|would|like|eat|hungry|chahiye|kuch|koi|khana|deliver|delivery|arrives|that|is|and|with|from)\b/g;
const knownFood = /\b(?:dosa|idli|upma|biryani|paneer|fried rice|noodles|prawn|fish|chicken|mutton|thali|vada|dal|roti|naan|curry|chole|burger|pizza|paratha|chana|rice|salad|soup|samosa|sandwich|uttapam|kebab|tikka|cake|halwa|lassi|kulfi|ice cream|brownie|pav|chaat|manchurian|hakka|papdi|puri|rabri|rasmalai|kheer|momos|roll|poha|khichdi|pulao|chops|pakora|smoothie|dabeli|vadai|adai|cheesecake|sev|lemonade|shakes?|mousse|jalebi|ladoo|barfi|gulab jamun|payasam)\b/;
const browse = /\b(?:show|find|suggest|recommend|options|browse|list|what can|what are)\b/i;
const cityPhrase = new RegExp(String.raw`\b(?:in|to|around)\s+(` + Object.keys(cities).join('|') + String.raw`)\b`, 'i');

function allergenPhrases(message) {
  const avoid = [];
  for (const pattern of [listedAvoid, aliasPhrase, suffixAvoid, negativeOrder]) {
    for (const [, raw] of message.matchAll(pattern)) {
      const labels = raw.split(/\s+and\s+|\s+or\s+|&|\/|,/).map(s => s.trim().replace(/^(?:and|or) /, ''));
      avoid.push(...allergenList(labels.filter(s => !/^(?:spice|spiciness|rush)$/.test(s))));
    }
  }
  return [...new Set(avoid)];
}

export function normalizeRequest(message) {
  return message.toLowerCase().trim().replace(/[’‘]/g, "'")
    .replace(/(₹?\s*\d[\d,]*)\s*(?:rupaye\s*)?ke andar\b/g, 'under $1')
    .replace(/\b(\d{1,3})\s*(?:minutes?|mins?)\s*(?:mein|me)\b/g, 'within $1 minutes')
    .replace(/\bbina (?!mirch\b)([a-z][a-z_-]*)\b/g, 'without $1');
}

export function directCommand(message) {
  const raw = normalizeRequest(message);
  const plain = normalize(raw);
  const uuid = raw.match(/\b[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\b/)?.[0];
  if (/^(yes|y|yeah|yep|confirm|place order|go ahead|haan|han|ha)( please)?( (confirm|go ahead|place (it|the order|my order)|order it|kar do))?$/.test(plain)) {
    return { action: 'confirm' };
  }
  if (/^sure (?:order it|place (?:it|the order))$/.test(plain)) return { action: 'confirm' };
  if (/^(no|no thanks|not now|don t order|do not order|decline|reject|stop|nahi)$/.test(plain)) return { action: 'decline' };
  const orderCommand = normalize(uuid ? raw.replace(uuid, ' ') : raw);
  if (/^(?:track(?: (?:my |the )?order)?|order status|status|where (?:is|s) my order)$/.test(orderCommand)) {
    return { action: 'track', order_id: uuid };
  }
  if (/^cancel(?: (?:my |the )?(?:last )?order)?$/.test(orderCommand)) return { action: 'cancel', order_id: uuid };
  if (/^(cart|show (?:me )?(?:my |the )?cart|view cart|what s in my cart)$/.test(plain)) return { action: 'cart' };
  if (/^(checkout|preview (?:my )?(?:cart|order)|order what s in my cart)$/.test(plain)) return { action: 'preview' };
  const editText = raw.replace(/^(?:yes|sure|okay),?\s+but\s+/, '');
  const edit = editText.match(quantityEdit);
  if (edit && normalize(editText.slice(edit[0].length)) === '') return { action: 'quantity', quantity: asQuantity(edit[1]) };
  const option = plain.match(/^(?:(?:add|order|choose|pick|select|take|i ll have)(?: me)? (?:the )?|(?:the ))?(?:option )?(first|second|third|[1-3])(?: one)?$/);
  if (option) return { action: 'option', index: ({ first: 1, second: 2, third: 3 })[option[1]] ?? Number(option[1]) };
}

export function literalRestrictions(message) {
  const raw = normalizeRequest(message);
  const plain = normalize(raw);
  const constraints = {};
  const budgets = [...raw.matchAll(budgetPattern)].map(match => {
    const amount = Number(match[1].replaceAll(',', ''));
    const exclusive = /^(?:under|below|less than)\b/i.test(match[0]);
    return exclusive ? Math.ceil(amount) - 1 : Math.floor(amount);
  });
  if (budgets.length) constraints.max_total = Math.min(100_000, ...budgets);
  const etas = [...raw.matchAll(etaPattern)].map(match => Number(match[1]));
  if (etas.length) constraints.max_eta_minutes = Math.min(240, ...etas);
  const avoid = allergenPhrases(raw);
  if (avoid.length) constraints.allergens = avoid;
  if (/\bjain\b/.test(plain)) constraints.diet = 'jain';
  else if (/\b(?:eggetarian|eggitarian)\b/.test(plain)) constraints.diet = 'eggetarian';
  else if (/\b(?:vegetarian|veg|shakahari)\b/.test(plain) && !/\bnon veg\b/.test(plain)) constraints.diet = 'veg';
  if (zeroSpice.test(raw)) constraints.max_spice = 0;
  else if (/\b(?:less spicy|not spicy|mild|low spice|kam teekha)\b/.test(plain)) constraints.max_spice = 2;
  else if (/\b(?:spicy|hot|teekha|tikha)\b/.test(plain)) constraints.min_spice = 4;
  if (/\b(?:light|healthy)\b/.test(plain) && !constraints.min_spice) constraints.max_spice ??= 3;
  return constraints;
}

export function literalCity(message) {
  const city = normalizeRequest(message).match(cityPhrase)?.[1];
  return Object.keys(cities).find(name => name.toLowerCase() === city);
}

export function literalQuantity(message) {
  const raw = normalizeRequest(message);
  const quantity = raw.match(requestedQuantity)?.[1] ?? raw.match(leadingQuantity)?.[1];
  return quantity === undefined ? undefined : asQuantity(quantity);
}

export function unresolvedMenuChoice(message) {
  const choices = withoutExclusions(normalizeRequest(message));
  return /\b(?:should i|which (?:would|should)|deciding between)\b[^?!.]*\bor\b/.test(choices) &&
    !/\b(?:you (?:choose|decide|pick)|(?:choose|decide|pick) for me|either is fine)\b/.test(choices);
}

function withoutExclusions(raw) {
  return raw.replace(listedAvoid, ' ').replace(aliasPhrase, ' ').replace(suffixAvoid, ' ').replace(negativeOrder, ' ');
}

export function orderWasNegated(message) {
  return /\b(?:do not|don't|never)\s+(?:order|add|pick|choose|bring me|give me)\b/i.test(normalizeRequest(message));
}

export function unaccountedRestriction(message) {
  const raw = withoutExclusions(normalizeRequest(message)).replace(zeroSpice, ' ')
    .replace(/\b(?:not (?:too )?(?:spicy|hot)|no rush|less spicy)\b/g, ' ')
    .replace(/\b(?:do not|don't|never)\s+(?:order|add|pick|choose|bring me|give me)\b/g, ' ');
  return /\b(?:without|avoid(?:ing)?|except|exclude|allerg(?:y|ies|ic)|intoleran(?:t|ce)|cannot|can't|bina|nahi|no|not)\b/i.test(raw);
}

export function interpret(message) {
  const command = directCommand(message);
  if (command) return command;
  const raw = normalizeRequest(message);
  const plain = normalize(raw);
  const constraints = literalRestrictions(raw);
  const edit = raw.match(quantityEdit);
  if (edit) return { action: 'quantity', quantity: asQuantity(edit[1]), constraints };
  const swap = raw.match(/^(?:swap|replace|change)\s+(?:the\s+)?(.+?)\s+(?:for|with|to)\s+(.+)$/);
  if (swap) return { action: 'swap', target: swap[1], constraints, replacement: interpret(swap[2]) };
  const remove = raw.match(/^(?:remove|take out|delete)\s+(?:the\s+)?(.+?)[.!?]*$/);
  if (remove) return { action: 'remove', target: remove[1] };
  const restaurantMatch = raw.match(/\bfrom\s+(.+?)(?=\s*(?:[,;.!?]|$)|\s+(?:under|within|with|without|for \d|whatever|no |in \d|please))/i);
  const restaurant_name = restaurantMatch?.[1].trim();
  const cuisine = cuisineAliases.find(([name]) => (' ' + plain + ' ').includes(' ' + name + ' '))?.[1];
  const quantity = literalQuantity(raw) ?? 1;
  const request = withoutExclusions(raw);
  let dish = request.replace(restaurantMatch?.[0] ?? '\u0000', ' ').replace(zeroSpice, ' ')
    .replace(cityPhrase, ' ')
    .replace(budgetPattern, ' ').replace(etaPattern, ' ')
    .replace(requestedQuantity, ' ').replace(leadingQuantity, ' ')
    .replace(/\b(?:i am|i'm|a|an)\s+(?=(?:veg(?:etarian)?|jain|eggetarian)\b)/g, ' ')
    .replace(/\b(?:what(?:ever)? they recommend|more|less|not|non[- ]?veg|vegetarian|veg|jain|eggetarian|shakahari|spicy|spice|mild|hot|light|healthy|teekha|tikha|kam|allergic|free|cheapest|fastest|quickest|highest rated)\b/g, ' ')
    .replace(/\b(?:get me|give me|show me|find me|show|find|recommend|suggest|options|browse|list|what can|what are)\b/g, ' ')
    .replace(generic, ' ');
  if (cuisine && !knownFood.test(dish)) dish = '';
  if (/^\s*(hi|hello|hey|help|thanks|thank you)\s*[!?.]*\s*$/.test(raw)) dish = '';
  dish = normalize(dish).replace(/\b(biryanis|dosas|samosas|curries|noodle)\b/g,
    term => ({ biryanis: 'biryani', dosas: 'dosa', samosas: 'samosa', curries: 'curry', noodle: 'noodles' })[term]);
  if (/^\d+$/.test(dish) || dish.length <= 2) dish = '';
  if (dish && !knownFood.test(dish)) return { action: 'clarify' };
  return {
    action: 'search', dish_query: dish, restaurant_name, cuisine, quantity, constraints, city: literalCity(raw),
    sort: /\b(?:fastest|quickest)\b/.test(plain) ? 'fastest' : /\b(?:cheapest|lowest price)\b/.test(plain) ? 'price' : 'recommended',
    browse: (browse.test(request) && !/\b(?:order|add)\b/.test(request)) || orderWasNegated(raw),
  };
}
