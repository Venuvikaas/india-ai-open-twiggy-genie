import { constraints as constraintsSchema, allergenKeys, allergenList, cities } from './schemas.mjs';
import { directCommand, ignorableWording, interpret, literalCity, literalQuantity, literalRestrictions, normalizeRequest,
  orderList, orderWasNegated, preferredDish, requestParts, scheduledDelivery, unresolvedMenuChoice } from './intent.mjs';
import { cuisineNames, normalize } from './commerce.mjs';

const dietsByStrictness = ['jain', 'veg', 'eggetarian', 'nonveg'];
const cuisines = new Map(cuisineNames.map(name => [normalize(name), name]));
const citiesByName = new Map(Object.keys(cities).map(name => [normalize(name), name]));
const sorts = new Set(['fastest', 'price', 'rating', 'recommended']);
const localTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: 'numeric', hourCycle: 'h23' });
const hinglish = /\b(?:mujhe|chahiye|bina|teekha|tikha|rupaye|haan|nahi|kuch|khana|kar do|ke andar)\b/i;

export function tightenRestrictions(...inputs) {
  const result = {};
  for (const input of inputs.filter(Boolean)) {
    if (input.allergens?.length) result.allergens = allergenList([...(result.allergens ?? []), ...input.allergens]);
    result.diet = dietsByStrictness.find(diet => diet === result.diet || diet === input.diet);
    for (const ceiling of ['max_total', 'max_eta_minutes', 'max_spice']) {
      if (input[ceiling] !== undefined) result[ceiling] = Math.min(result[ceiling] ?? Infinity, input[ceiling]);
    }
    if (input.min_spice !== undefined) result.min_spice = Math.max(result.min_spice ?? 0, input.min_spice);
  }
  if (result.diet === undefined) delete result.diet;
  return result;
}

function mealSuggestion(message, now) {
  if (!/\b(?:(?:what should i (?:eat|order)|recommend (?:a meal|something)|suggest (?:a meal|something)) (?:right )?now|(?:breakfast|lunch|dinner|snack) (?:ideas|suggestions))\b/i.test(message)) return;
  const hour = Number(localTime.format(new Date(now)));
  if (hour < 11) return { action: 'search', cuisine: 'South Indian', meal: 'breakfast', browse: true };
  if (hour < 15) return { action: 'search', cuisine: 'North Indian', meal: 'lunch', browse: true };
  if (hour < 18) return { action: 'search', cuisine: 'Street Food', meal: 'an afternoon snack', browse: true };
  return { action: 'search', cuisine: 'Biryani', meal: 'dinner', browse: true };
}

function validatedFields(proposal, message, parts, constraints) {
  const literal = interpret(message);
  const city = literalCity(message);
  if (proposal.city && !city && !citiesByName.has(normalize(proposal.city))) return null;
  return {
    dish_query: parts.dish || undefined, restaurant_name: parts.restaurant_name,
    cuisine: parts.cuisine ?? (!parts.dish && !parts.restaurant_name ? cuisines.get(normalize(proposal.cuisine)) : undefined),
    city, constraints,
    sort: literal.sort !== 'recommended' ? literal.sort : sorts.has(proposal.sort) ? proposal.sort : 'recommended',
    quantity: literalQuantity(message) ?? 1,
    browse: literal.browse || (!literal.explicitOrder && proposal.browse === true),
    meal: proposal.meal,
  };
}

function explainRemainder(parts) {
  const detail = '“' + parts.unaccounted.slice(0, 90) + '”';
  if (/\b(?:not|never|no|without|except|avoid|mat|nahi)\b/.test(parts.unaccounted)) {
    return 'I couldn’t apply the restriction ' + detail + '. What should I exclude or change?';
  }
  if (/\b(?:crispy|steamed|oily|chutney|garnish|toppings?|on the side|separate)\b/.test(parts.unaccounted)) {
    return 'I can’t verify the preparation request ' + detail + ' from the menu. Which listed dish would you like?';
  }
  if (!parts.dish) return 'I couldn’t match ' + detail + ' to a menu item. What dish should I look for?';
  return 'I couldn’t apply ' + detail + ' to ' + parts.dish + '. What should I change about the dish or delivery?';
}

export function gateIntent({ proposal, command, message, previous = {}, profileAllergens = [], unconfirmedAllergens = [] }) {
  const literal = command ? {} : literalRestrictions(message);
  const proposedConstraints = constraintsSchema.safeParse(proposal?.constraints ?? {});
  const bundle = command ? null : orderList(message);
  const constraints = tightenRestrictions(previous, proposedConstraints.success && proposedConstraints.data, literal, ...(bundle?.restrictions ?? []));
  const language = hinglish.test(message) || proposal?.language === 'hinglish' ? 'hinglish' : undefined;
  const protectedPreferences = tightenRestrictions(previous, literal);
  delete protectedPreferences.min_spice;
  delete protectedPreferences.max_spice;
  const result = { language, protectedPreferences, unconfirmedAllergens };
  const refuse = text => ({ ...result, action: 'refuse', text });
  const clarify = text => ({ ...result, action: 'clarify', text });
  const lower = normalizeRequest(message);

  if (command && ['decline', 'cart', 'track', 'cancel'].includes(command.action)) {
    return { ...result, ...command, constraints };
  }
  const offline = command ?? interpret(message);
  const parts = requestParts(message);
  const preferred = command || bundle ? null : preferredDish(message);
  const mentions = offline.action === 'swap' || offline.action === 'remove'
    ? [...requestParts(offline.target).allergenMentions, ...requestParts(offline.replacementText ?? '').allergenMentions]
    : preferred ? [...preferred.request.allergenMentions, ...preferred.preference.allergenMentions]
      : parts.allergenMentions;
  const covered = new Set([...profileAllergens, ...(protectedPreferences.allergens ?? [])]);
  result.unconfirmedAllergens = [...new Set([...unconfirmedAllergens, ...mentions])]
    .filter(allergen => !covered.has(allergen));
  const schedule = command ? null : scheduledDelivery(message);
  if (schedule) {
    const immediate = schedule.immediate?.replace(/^[,.;!?\s]+|[,.;!?\s]+$/g, '');
    const canRetry = immediate && !directCommand(immediate) && !orderWasNegated(lower);
    return {
      ...clarify(canRetry ? 'I can’t schedule deliveries. Would you like a preview for delivery now?'
        : 'I can’t schedule deliveries. What would you like delivered as soon as possible?'),
      ...(canRetry && { immediateRequest: immediate }),
    };
  }
  if (result.unconfirmedAllergens.length) {
    const names = result.unconfirmedAllergens.map(name => name.replaceAll('_', ' ')).join(', ');
    if (command?.action === 'confirm') {
      result.protectedPreferences = tightenRestrictions(protectedPreferences, { allergens: result.unconfirmedAllergens });
      result.unconfirmedAllergens = [];
      return clarify('I’ll exclude ' + names + '. Which dish should I look for?');
    }
    const detail = bundle?.remainders[0]?.unaccounted ?? parts.unaccounted;
    return clarify('Should I exclude ' + names + '?' +
      (detail ? ' I couldn’t tell how to apply the ingredient wording “' + detail.slice(0, 90) + '”.' : ''));
  }
  const unknown = (constraints.allergens ?? []).find(allergen => !allergenKeys.includes(allergen));
  if (unknown) return refuse('The catalog cannot verify the ' + unknown + ' exclusion.');
  if (command && ['confirm', 'preview', 'option'].includes(command.action)) return { ...result, ...command, constraints };
  if (unconfirmedAllergens.length && literal.allergens?.length && !parts.dish && !parts.cuisine &&
      !parts.restaurant_name && !parts.unaccounted && !/\b(?:order|find|suggest|show|get)\b/.test(lower)) {
    return clarify('Which dish should I look for with those exclusions?');
  }
  if (/\b(?:vegan|cross[- ]?contact|cross[- ]?contamination|shared fryer|trace amounts?)\b/.test(lower)) {
    return refuse('The catalog lists ingredients and its supported diets. Vegan status and kitchen cross-contact are unverified.');
  }
  if (unresolvedMenuChoice(lower)) {
    return clarify(parts.named.length ? 'Which would you prefer, ' + parts.named.join(' or ') + '?'
      : 'You gave me alternatives. Which dish should I look for?');
  }
  if (/\b(?:food allergy|an allergy|allergic|(?:can'?t|cannot) (?:eat|have)|react(?:ion)? to|intoleran(?:t|ce))\b/.test(lower) && !constraints.allergens?.length) {
    return clarify('You mentioned an allergy or ingredient restriction. Which ingredient should I exclude?');
  }
  if (orderWasNegated(lower) && ['quantity', 'swap', 'remove'].includes(offline.action)) {
    return clarify('Would you like to see options or keep your current cart?');
  }
  if ((constraints.min_spice ?? 0) > (constraints.max_spice ?? 5)) {
    return clarify('The spice limits conflict. What spice level should I use for the cart?');
  }
  if (!proposedConstraints.success || !constraintsSchema.safeParse(constraints).success) {
    return clarify('I couldn’t apply the stated budget, delivery time, or spice limit. What limits should I use?');
  }

  if (offline.action === 'quantity') {
    const details = requestParts(offline.details ?? '');
    if (details.unaccounted || details.dish || details.cuisine || details.restaurant_name) {
      return clarify('I can update the quantity, but I couldn’t apply the rest of that edit. Which item and quantity should I use?');
    }
    return Number.isSafeInteger(offline.quantity) && offline.quantity >= 0 && offline.quantity <= 50
      ? { ...result, action: 'quantity', constraints, quantity: offline.quantity }
      : clarify('What total quantity should I set?');
  }
  if (offline.action === 'swap' || offline.action === 'remove') {
    const target = requestParts(offline.target);
    if (!target.dish || target.unaccounted || target.multipleDishes) return clarify('Which item in your cart should I change?');
    if (offline.action === 'remove') return { ...result, action: 'remove', target: target.dish, constraints };
    const replacement = requestParts(offline.replacementText);
    if (replacement.multipleDishes) return clarify('Which dish should I use as the replacement?');
    if (replacement.unaccounted) return clarify(explainRemainder(replacement));
    const fields = validatedFields(proposal ?? offline.replacement, offline.replacementText, replacement, constraints);
    if (!fields) return clarify('Which Twiggy delivery city should I use?');
    if (!fields.dish_query && !fields.cuisine && !fields.restaurant_name && !Object.keys(literal).length) {
      return clarify('Which dish should I use as the replacement?');
    }
    return { ...result, action: 'swap', target: target.dish, constraints, replacement: fields, less_spicy: /\bless spicy\b/.test(lower) };
  }
  if (bundle) {
    const ignoredWording = [];
    for (const part of bundle.remainders) {
      const ignored = part.dish && !mentions.length && !proposedConstraints.data?.allergens?.length
        ? ignorableWording(part.message, part, part.quantity ?? 1, message) : undefined;
      if (ignored === undefined) return clarify(explainRemainder(part));
      if (ignored) ignoredWording.push(ignored);
    }
    if (bundle.items.length > 12) return clarify('A cart can include up to 12 requested dishes. Which ones should I include?');
    if (bundle.ambiguousQuantity || bundle.items.some(item => item.quantity < 1 || item.quantity > 50)) {
      return clarify('I need a quantity from 1 to 50 for each dish. How many servings of each would you like?');
    }
    if (bundle.restaurants.length > 1) return clarify('The dishes in a cart must come from one restaurant. Which restaurant should I use?');
    if (new Set(bundle.cities).size > 1) return clarify('A cart can only go to one delivery city. Which city should I use?');
    const fields = validatedFields(proposal ?? offline, message, {
      ...parts, dish: bundle.items[0].dish_query, restaurant_name: bundle.restaurants[0] ?? parts.restaurant_name,
    }, constraints);
    if (!fields) return clarify('Which Twiggy delivery city should I use?');
    return { ...result, action: 'bundle', ...fields, browse: offline.browse, items: bundle.items, ignoredWording };
  }
  if (preferred) {
    const fields = validatedFields(proposal ?? offline, message, preferred.preference, constraints);
    if (!fields) return clarify('Which Twiggy delivery city should I use?');
    if (fields.quantity < 1 || fields.quantity > 50) return clarify('How many servings should I look for, from 1 to 50?');
    return { ...result, action: 'search', ...fields, browse: offline.browse, fallbackDish: preferred.request.dish };
  }
  if (parts.multipleDishes) {
    if (parts.unaccounted) return clarify(explainRemainder(parts));
    return clarify('I found ' + parts.named.join(' and ') + '. Would you like both or just one of them?');
  }
  if (proposal?.action !== 'search' && offline.action !== 'search') return clarify();
  const fields = validatedFields(proposal?.action === 'search' ? proposal : offline, message, parts, constraints);
  if (!fields) return clarify('Which Twiggy delivery city should I use?');
  if (!Number.isSafeInteger(fields.quantity) || fields.quantity < 1 || fields.quantity > 50) {
    return clarify('How many servings should I look for?');
  }

  let ignoredWording;
  if (parts.unaccounted) {
    const grounded = parts.dish || parts.restaurant_name || parts.cuisine || (offline.browse && Object.keys(literal).length);
    const ignored = grounded && !proposedConstraints.data?.allergens?.length
      ? ignorableWording(message, parts, fields.quantity) : undefined;
    if (ignored === undefined) return clarify(explainRemainder(parts));
    ignoredWording = ignored ? [ignored] : [];
  }
  if (!fields.dish_query && !fields.restaurant_name && !fields.cuisine && !Object.keys(literal).length &&
      !Object.keys(proposal?.constraints ?? {}).length) return clarify();
  return { ...result, action: 'search', ...fields, ignoredWording };
}

export async function planTurn(message, { model, previous, profileAllergens, unconfirmedAllergens, now, emit }) {
  const started = performance.now();
  const command = directCommand(message);
  let proposal;
  let telemetry = { input_tokens: 0, output_tokens: 0, estimated_cost_usd: 0 };
  let source = 'offline';
  if (command) {
    source = 'command';
    proposal = command;
  } else if ((proposal = mealSuggestion(message, now))) {
    source = 'meal-time';
  } else if (model) {
    try {
      const response = await model.interpret(message);
      ({ proposal, telemetry } = response);
      if (proposal && !['search', 'quantity', 'swap', 'clarify'].includes(proposal.action)) proposal = null;
      source = proposal ? 'model' : 'fallback';
    } catch {
      source = 'fallback';
      telemetry = { input_tokens: null, output_tokens: null, estimated_cost_usd: null };
    }
  }
  proposal ??= interpret(message);
  const plan = gateIntent({ proposal, command, message, previous, profileAllergens, unconfirmedAllergens });
  emit('interpretation', { mode: source, ...(model && ['model', 'fallback'].includes(source) ? { model: model.name } : {}),
    latency_ms: Math.round(performance.now() - started), ...telemetry });
  return plan;
}
