import { allergenList, allergenTerm, cities, mentionedAllergens } from './schemas.mjs';
import { cuisineNames, dishNameMentions, dishWords, normalize } from './commerce.mjs';

const numberWords = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const quantities = String.raw`(\d{1,2}|zero|one|two|three|four|five|six|seven|eight|nine|ten|ek|do|teen)`;
const asQuantity = raw => /^\d+$/.test(raw) ? Number(raw) : ({ ek: 1, do: 2, teen: 3 })[raw] ?? numberWords.indexOf(raw);
const quantityEdit = new RegExp(String.raw`^(?:make (?:it|that|them) |change (?:it|that|them) to |quantity (?:to )?|kar do )` + quantities + String.raw`(?:\b|$)`, 'i');
const requestedQuantity = new RegExp(String.raw`\b(?:for |x\s*|qty\s*)` + quantities + String.raw`(?: people| servings| portions)?\b`, 'i');
const leadingQuantity = new RegExp(String.raw`^(?:please\s+)?(?:(?:order|add|get me|give me|can (?:i|you) get(?: me)?|can i have|i want(?: to (?:eat|have|order))?|i(?:'d| would) like|i'll have|mujhe)\s+)?`
  + quantities + String.raw`\s+(?!minutes?\b|mins?\b|hours?\b|rupees?\b)(?:(?:plates?|servings?|portions?|orders?)\s+of\s+)?`, 'i');
const exclusionPrefix = String.raw`(?:no |without |avoid(?:ing)? |allergic to |free (?:of|from) |(?:can'?t|cannot) (?:eat|have) |react(?:ion)? to |intolerant to )`;
const namedList = allergenTerm
  + String.raw`(?:(?:\s*,\s*(?:(?:and|or)\s+)?|\s+(?:and|or)\s+|\s*[&/]\s*)` + allergenTerm + ')*';
const namedAvoid = new RegExp(String.raw`\b` + exclusionPrefix + '(?:any )?(' + namedList
  + String.raw`)(?![\p{L}\p{N}])(?:\s+wala\b)?`, 'giu');
const suffixAvoid = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:i (?:have|have got) (?:an? )?)?(`
  + allergenTerm + String.raw`)\s*[- ]\s*(?:free|allerg(?:y|ies)|intolerance)\b`, 'giu');
const unknownAvoid = /\b(?:no\s+(?!(?:wait|problem|thanks|rush|spice)\b)|(?:without|avoid|allergic to)\s+)(?:any )?([a-z][a-z-]{1,30})(?=\s*(?:[,.;!?]|$)|\s+(?:please|under|within)\b)/gi;
const negativeOrder = /\b(?:do not|don't|never)\s+(?:order|add|pick|choose|bring me|give me)\s+(?:anything|any dishes|dishes|food|meals?|items?|any meal)\s+(?:with|containing|that (?:contains?|has|have))\s+([a-z][a-z ,_/-]{0,75}?)(?=\s+(?:under|within|for|and (?:show|find|suggest)|but)\b|[,.;!?](?:\s+(?:show|find|suggest)\b|$)|$)/gi;
const budgetPattern = /(?:\b(?:under|below|less than|at most|up to|within(?: a budget of)?|budget(?: of)?|cap(?: of)?|ceiling(?: of)?|max(?:imum)?)\s*(?:₹|rs\.?|inr)?\s*|₹\s*)(\d+(?:,\d+)*(?:\.\d{1,2})?)(?![\d]|,\d|\.\d)(?:\s*(?:rupees?|rs\.?|inr))?\b(?!\s*(?:min|hour))/gi;
const etaPattern = /\b(?:(?:within|under|in|by|around|arrives? in|delivery in|at most)\s*)?(\d{1,3})\s*[- ]?\s*(?:minutes?|mins?(?![a-z]))\b/gi;
const zeroSpice = /\b(?:no spice|zero[- ]spice|spice(?: level)?\s*(?:(?:of|at)\s*|[:=]\s*)?0(?:\s*\/\s*5)?|bina mirch)\b/i;
const cuisineAliases = [...cuisineNames.map(c => [c.toLowerCase(), c]), ['dessert', 'Desserts'], ['sweet', 'Desserts'], ['sweets', 'Desserts'],
  ['snack', 'Street Food'], ['snacks', 'Street Food']];
const generic = /\b(?:a|an|the|some|something|anything|food|dish|dishes|meal|lunch|dinner|breakfast|snack|snacks|nice|good|best|tasty|filling|favourite|favorite|recommendations?|please|me|now|today|tonight|order|want|i|am|can|you|could|would|like|eat|hungry|mujhe|chahiye|kuch|koi|khana|deliver|delivery|arrives|that|is|and|with|for|but)\b/g;
const knownFood = /\b(?:dosa|idli|upma|biryani|paneer|fried rice|noodles|prawn|fish|chicken|mutton|thali|vada|dal|roti|naan|curry|chole|burger|pizza|paratha|chana|rice|salad|soup|samosa|sandwich|uttapam|kebab|tikka|cake|halwa|lassi|kulfi|ice cream|brownie|pav|chaat|manchurian|hakka|papdi|puri|rabri|rasmalai|kheer|momos|roll|poha|khichdi|pulao|chops|pakora|smoothie|dabeli|vadai|adai|cheesecake|sev|lemonade|shakes?|mousse|jalebi|ladoo|barfi|gulab jamun|payasam)\b/;
const browse = /\b(?:show|find|suggest|recommend|options|browse|list|what can|what are)\b/i;
const cityPhrase = new RegExp(String.raw`\b(?:(?:in|to|around)\s+)?(` + Object.keys(cities).join('|')
  + String.raw`)\b(?:\s+mein\b)?`, 'i');

function allergenPhrases(message) {
  const avoid = [];
  for (const [, label] of message.matchAll(namedAvoid)) avoid.push(...mentionedAllergens(label));
  for (const [, label] of message.matchAll(suffixAvoid)) avoid.push(...allergenList([label]));
  const remainder = message.replace(namedAvoid, ' ').replace(suffixAvoid, ' ').replace(zeroSpice, ' ');
  for (const pattern of [negativeOrder, unknownAvoid]) {
    for (const [, raw] of remainder.matchAll(pattern)) {
      avoid.push(...allergenList(raw.split(/\s+and\s+|\s+or\s+|&|\/|,/)));
    }
  }
  return [...new Set(avoid)];
}

export function normalizeRequest(message) {
  return message.normalize('NFKC').toLowerCase().trim().replace(/[’‘]/g, "'")
    .replace(/^(?:no problem|no wait|actually|okay|ok)\s*[,.;!]\s*(?=\S)/, '')
    .replace(/^no problem\s+(?=(?:order|get|add|show|find)\b)/, '')
    .replace(/\b(?:no rush|no food allergies|no allergies)\b/g, ' ')
    .replace(/\b(biryanis|dosas|samosas|curries|noodle)\b/g,
      term => ({ biryanis: 'biryani', dosas: 'dosa', samosas: 'samosa', curries: 'curry', noodle: 'noodles' })[term])
    .replace(/\brotis\b/g, 'roti')
    .replace(/((?:₹\s*)?\b\d[\d,]*)\s*(?:rupaye\s*)?ke andar\b/g, 'under $1')
    .replace(/\b(\d{1,3})\s*(?:minutes?|mins?)\s*(?:mein|me)\b/g, 'within $1 minutes')
    .replace(/\bbina (?!mirch\b)/g, 'without ');
}

export function directCommand(message) {
  const raw = normalizeRequest(message);
  const plain = normalize(raw);
  const uuid = raw.match(/\b[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\b/)?.[0];
  if (/^(yes|y|yeah|yep|confirm|place order|go ahead|haan|han|ha)( please)?( (confirm|go ahead|place (it|the order|my order)|order it|kar do))?$/.test(plain)) {
    return { action: 'confirm' };
  }
  if (/^sure (?:order it|place (?:it|the order))$/.test(plain)) return { action: 'confirm' };
  if (/^(no|no wait|wait|no thanks|not now|don t order|do not order|decline|reject|stop|nahi)$/.test(plain)) return { action: 'decline' };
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
  else if (/\bmedium (?:spicy|spice)\b/.test(plain)) constraints.min_spice = constraints.max_spice = 3;
  else if (/\b(?:less spicy|not (?:too )?(?:spicy|hot)|mild|low spice|kam teekha)\b/.test(plain)) constraints.max_spice = 2;
  else if (/\b(?:spicy|hot|teekha|tikha)\b/.test(plain)) constraints.min_spice = 4;
  if (/\b(?:light|healthy)\b/.test(plain) && !constraints.min_spice) constraints.max_spice ??= 3;
  return constraints;
}

export function literalCity(message) {
  const city = normalizeRequest(message).match(cityPhrase)?.[1];
  return Object.keys(cities).find(name => name.toLowerCase() === city);
}

export function literalQuantity(message) {
  const raw = normalizeRequest(message).replace(cityPhrase, '').replace(/^[,.;!\s]+/, '');
  const quantity = raw.match(requestedQuantity)?.[1] ?? raw.match(leadingQuantity)?.[1];
  return quantity === undefined ? undefined : asQuantity(quantity);
}

export function unresolvedMenuChoice(message) {
  const choices = withoutExclusions(normalizeRequest(message));
  return /\b(?:should i|which (?:would|should)|deciding between)\b[^?!.]*\bor\b/.test(choices) &&
    !/\b(?:you (?:choose|decide|pick)|(?:choose|decide|pick) for me|either is fine)\b/.test(choices);
}

function withoutExclusions(raw, keepSpice = false) {
  const remaining = raw.replace(namedAvoid, ' ').replace(suffixAvoid, ' ').replace(negativeOrder, ' ')
    .replace(unknownAvoid, ' ');
  return keepSpice ? remaining : remaining.replace(zeroSpice, ' ');
}

export function orderWasNegated(message) {
  return /\b(?:do not|don't|never)\s+(?:order|add|pick|choose|bring me|give me)\b/i.test(normalizeRequest(message));
}

const restaurantPhrase = /\bfrom\s+(.+?)(?=\s*(?:[,;.!?]|$)|\s+(?:under|within|with|without|for \d|whatever|no |in \d|please))/i;
const dietWords = /\b(?:non[- ]?veg|vegetarian|veg|jain|eggetarian|eggitarian|shakahari)\b/g;
const spiceWords = /\b(?:not (?:too )?(?:spicy|hot)|less spicy|low spice|medium (?:spicy|spice)|kam teekha|spicy|mild|hot|light|healthy|teekha|tikha)\b/g;
const orderWords = /\b(?:get me|give me|can i have|show me|find me|show|find|recommend|suggest|options|suggestions|ideas|browse|list|what (?:can|are|should)|get|add|pick|bhej do|de do)\b/g;
const pricePreference = /\b(?:cheap(?:er|est)?|low(?:est)?[- ]price|inexpensive|affordable)\b/i;
const preferenceWords = /\b(?:what(?:ever)? they recommend|for the office|for a party|right now|fastest|quickest|highest rated|jo abhi mil jaaye|if possible)\b/g;
const requestOpening = /\bi(?:(?: want| would like|'d like) to (?:eat|have|order)| would like|'d like|'ll have)\b/g;
const schedulingPhrase = /(?:[,;]\s*)?(?:but\s+)?\b(?:(?:deliver(?:y|ed)?|arriv(?:e|es))\s+(?:it\s+)?(?:tomorrow\b|later\b|tonight\b)|(?:(?:deliver(?:y|ed)?|arriv(?:e|es))\s+(?:it\s+)?)?(?:at|after|around|by|before|for)\s+(?:\d{1,2}(?::[0-5]\d)?\s*(?:[ap]\.?m\.?|tonight|tomorrow|this evening)|noon\b|midnight\b))/i;
const restrictionWording = /\b(?:no|not|never|without|avoid\w*|except|exclude\w*|omit\w*|skip|hold|leave out|remove|minus|free from|bina|nahi|nahin|nhi|mat|don'?t|can'?t|cannot|(?:must|should|would|does|did|is|are|have)n'?t|won'?t|only|must|unless|if|provided|with|containing|contains?|ingredients?|allerg\w*|intoleran\w*|react\w*|anaphylax\w*|celiac|coeliac|diabet\w*|asthma\w*|sick|ill|hives|rashes?|migraine\w*|vomit\w*|swelling|hospital|doctor|medications?|stomach|trigger\w*|sensitive|health|medical|dietary|restrict\w*|vegan|keto|halal|kosher)\b/i;
const unresolvedLimit = /\b(?:under|over|below|above|within|before|after|later|tomorrow|deadline|sharp|hours?|minutes?|mins?|seconds?|am|pm|half|quarter|hundred|thousand|lakh|rupees?|rupaye|inr|budget|cap|maximum|minimum|total|at most|at least|between|less|more|enough|around|near|address|servings?|portions?|plates?|pieces?|qty|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|ek|teen|chaar|paanch|aadha|crispy|steamed|oily|oils?|fried|roasted|cooked|raw|freshly|spice|sugar|salt|sauce|chutney|garnish|toppings?|separate|side|extra|dry|substitute|instead|cancel|track|confirm|approve|peenuts?|peanutz|seseme|glutin)\b/i;

// The caller supplies a dish, restaurant, cuisine, or bounded browse request.
// These checks do not infer or remove any dietary or commerce constraints.
export function ignorableWording(message, parts, quantity, context = message) {
  const normalized = message.normalize('NFKC').toLowerCase().replace(/[’‘]/g, "'");
  const safetyContext = context.normalize('NFKC').toLowerCase().replace(/[’‘]/g, "'");
  if (parts.allergenMentions.length || restrictionWording.test(safetyContext)) return;
  if (/\b(?:and|aur|or|plus)\b|[+&$€£<>]/.test(normalized)) return;

  let remaining = parts.unaccounted;
  if (quantity === 1 && parts.dish) {
    const dish = parts.dish.split(' ').map(RegExp.escape).join(String.raw`\s+`);
    const oneServing = new RegExp(String.raw`\b(?:one|ek)\s+` + dish + String.raw`\b`);
    if (oneServing.test(normalized)) remaining = normalize(remaining.replace(/\b(?:one|ek)\b/, ' '));
  }
  if (/[^a-z\s]/i.test(remaining) || unresolvedLimit.test(remaining) || knownFood.test(remaining) ||
      remaining.split(' ').some(word => dishWords.has(word))) return;
  return remaining;
}

export function scheduledDelivery(message) {
  const raw = normalizeRequest(message);
  const schedule = raw.match(schedulingPhrase);
  if (schedule) return { immediate: raw.replace(schedule[0], ' ').trim() };
  if (/\b(?:schedule (?:it|delivery|the delivery|my delivery|the order)|delivery slot|pre[- ]?order)\b/.test(raw)) {
    return {};
  }
}

export function requestParts(message) {
  const raw = normalizeRequest(message);
  const restaurant = raw.match(restaurantPhrase);
  const requested = withoutExclusions(raw).replace(restaurant?.[0] ?? '\u0000', ' ');
  const named = dishNameMentions(requested);
  let remainder = requested;
  let allergenText = raw;
  for (const dish of named) remainder = remainder.replace(dish, ' ');
  for (const dish of named) allergenText = allergenText.replace(dish, ' ');
  remainder = remainder.replace(cityPhrase, ' ')
    .replace(budgetPattern, ' ').replace(etaPattern, ' ')
    .replace(/^[,.;!\s]+/, '')
    .replace(requestedQuantity, ' ').replace(leadingQuantity, ' ')
    .replace(/\b(?:i'm|plates? of|servings? of|portions? of|orders? of)\b/g, ' ').replace(dietWords, ' ').replace(spiceWords, ' ')
    .replace(requestOpening, ' ').replace(new RegExp(pricePreference.source, 'g'), ' ')
    .replace(preferenceWords, ' ').replace(orderWords, ' ').replace(generic, ' ');
  const cuisine = cuisineAliases.find(([name]) => (' ' + normalize(named.length ? remainder : requested) + ' ').includes(' ' + name + ' '))?.[1];
  let dish = named.length === 1 ? normalize(named[0]) : '';
  let unaccounted = normalize(remainder);
  if (cuisine && (named.length || !knownFood.test(unaccounted))) {
    for (const [alias, category] of cuisineAliases) {
      if (category === cuisine) unaccounted = normalize(unaccounted.replace(new RegExp('\\b' + RegExp.escape(alias) + '\\b', 'g'), ' '));
    }
  }
  if (!named.length && knownFood.test(unaccounted) && unaccounted.split(' ').every(word => dishWords.has(word) || /^(?:curry|chicken)$/.test(word))) {
    dish = unaccounted;
    unaccounted = '';
    // A partial name can exempt an allergen only when the words are together in the request.
    if (requested.includes(dish)) allergenText = allergenText.replace(dish, ' ');
  }
  return {
    dish, cuisine, restaurant_name: restaurant?.[1].trim(),
    unaccounted, named: named.map(normalize), multipleDishes: named.length > 1,
    allergenMentions: mentionedAllergens(allergenText),
  };
}

export function orderList(message) {
  const raw = normalizeRequest(message);
  const request = withoutExclusions(raw, true);
  const segments = request
    .split(/(?<!\d),|,(?!\d)|[+&]|\b(?:and|aur)\b/)
    .map(part => part.trim()).filter(Boolean)
    .map(part => ({ ...requestParts(part), message: part, quantity: literalQuantity(part), restrictions: literalRestrictions(part) }));
  const items = segments.filter(part => part.dish).map(part => ({
    dish_query: part.dish, quantity: part.quantity ?? 1,
  }));
  if (items.length < 2) return;
  return {
    items,
    remainders: segments.filter(part => part.unaccounted),
    ambiguousQuantity: segments.some(part => !part.dish && part.quantity !== undefined),
    restaurants: [...new Set(segments.map(part => part.restaurant_name).filter(Boolean))],
    cities: [...request.matchAll(new RegExp(cityPhrase.source, 'gi'))].map(match => match[1]),
    restrictions: segments.map(part => part.restrictions),
  };
}

export function preferredDish(message) {
  const raw = normalizeRequest(message);
  const match = raw.match(/^(.+),\s*(?:maybe|preferably)\s+([^;!?]+)[.!?]*$/);
  if (!match || !/\b(?:something|anything)\b/.test(match[1])) return;
  const request = requestParts(match[1]);
  const preference = requestParts(match[2]);
  if (request.dish && preference.dish && !request.unaccounted && !preference.unaccounted) {
    return { request, preference };
  }
}

export function interpret(message) {
  const command = directCommand(message);
  if (command) return command;
  const raw = normalizeRequest(message);
  const plain = normalize(raw);
  const constraints = literalRestrictions(raw);
  const edit = raw.match(quantityEdit);
  if (edit) return { action: 'quantity', quantity: asQuantity(edit[1]), constraints, details: raw.slice(edit[0].length) };
  const swap = raw.match(/^(?:swap|replace|change)\s+(?:the\s+)?(.+?)\s+(?:for|with|to)\s+(.+)$/);
  if (swap) return { action: 'swap', target: swap[1], constraints, replacementText: swap[2], replacement: interpret(swap[2]) };
  const remove = raw.match(/^(?:remove|take out|delete)\s+(?:the\s+)?(.+?)[.!?]*$/);
  if (remove) return { action: 'remove', target: remove[1] };
  const { dish, restaurant_name, cuisine } = requestParts(raw);
  const quantity = literalQuantity(raw) ?? 1;
  const request = withoutExclusions(raw);
  return {
    action: 'search', dish_query: dish, restaurant_name, cuisine, quantity, constraints, city: literalCity(raw),
    sort: /\b(?:fastest|quickest)\b/.test(plain) ? 'fastest' : pricePreference.test(plain) ? 'price'
      : /\bhighest rated\b/.test(plain) ? 'rating' : 'recommended',
    browse: (browse.test(request) && !/\b(?:order|add)\b/.test(request)) || orderWasNegated(raw),
    explicitOrder: /\b(?:order|add|get me|give me|can (?:you|i) (?:get|pick)|can i have|bhej do|de do)\b/.test(request) ||
      request.search(requestOpening) !== -1,
  };
}
