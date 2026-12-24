import { constraints as constraintsSchema, allergenKeys, allergenList, cities } from './schemas.mjs';
import { directCommand, interpret, literalCity, literalQuantity, literalRestrictions, normalizeRequest,
  orderWasNegated, requestParts, unresolvedMenuChoice } from './intent.mjs';
import { cuisineNames, normalize } from './commerce.mjs';

const dietsByStrictness = ['jain', 'veg', 'eggetarian', 'nonveg'];
const cuisines = new Map(cuisineNames.map(name => [normalize(name), name]));
const citiesByName = new Map(Object.keys(cities).map(name => [normalize(name), name]));
const sorts = new Set(['fastest', 'price', 'rating', 'recommended']);
const localTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: 'numeric', hourCycle: 'h23' });
const hinglish = /\b(?:chahiye|bina|teekha|tikha|rupaye|haan|nahi|kuch|khana|kar do|ke andar)\b/i;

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
    browse: literal.browse || proposal.browse === true,
    meal: proposal.meal,
  };
}

export function gateIntent({ proposal, command, message, previous = {}, profileAllergens = [], unconfirmedAllergens = [] }) {
  const literal = command ? {} : literalRestrictions(message);
  const proposedConstraints = constraintsSchema.safeParse(proposal?.constraints ?? {});
  const constraints = tightenRestrictions(previous, proposedConstraints.success && proposedConstraints.data, literal);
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
  const mentions = offline.action === 'swap' || offline.action === 'remove'
    ? [...requestParts(offline.target).allergenMentions, ...requestParts(offline.replacementText ?? '').allergenMentions]
    : parts.allergenMentions;
  const covered = new Set([...profileAllergens, ...(protectedPreferences.allergens ?? [])]);
  result.unconfirmedAllergens = [...new Set([...unconfirmedAllergens, ...mentions])]
    .filter(allergen => !covered.has(allergen));
  if (result.unconfirmedAllergens.length) {
    const names = result.unconfirmedAllergens.map(name => name.replaceAll('_', ' ')).join(', ');
    if (command?.action === 'confirm') {
      result.protectedPreferences = tightenRestrictions(protectedPreferences, { allergens: result.unconfirmedAllergens });
      result.unconfirmedAllergens = [];
      return clarify('I’ll exclude ' + names + '. Which dish should I look for?');
    }
    return clarify('Should I exclude ' + names + '?');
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
  if (unresolvedMenuChoice(lower)) return clarify('Which would you prefer?');
  if (/\b(?:food allergy|allergic|(?:can'?t|cannot) (?:eat|have)|react(?:ion)? to|intoleran(?:t|ce))\b/.test(lower) && !constraints.allergens?.length) {
    return clarify('Which ingredient should I exclude?');
  }
  if (orderWasNegated(lower) && ['quantity', 'swap', 'remove'].includes(offline.action)) {
    return clarify('Would you like to see options or keep your current cart?');
  }
  if (!proposedConstraints.success || !constraintsSchema.safeParse(constraints).success ||
      (constraints.min_spice ?? 0) > (constraints.max_spice ?? 5)) {
    return clarify('Which budget, delivery time, and spice limits should I use?');
  }

  const askAbout = words => clarify('What should I do with this part of your request: “' + words.slice(0, 90) + '”?');
  if (offline.action === 'quantity') {
    const details = requestParts(offline.details ?? '');
    if (details.unaccounted || details.dish || details.cuisine || details.restaurant_name) {
      return askAbout(offline.details.trim());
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
    if (replacement.unaccounted) return askAbout(replacement.unaccounted);
    const fields = validatedFields(proposal ?? offline.replacement, offline.replacementText, replacement, constraints);
    if (!fields) return clarify('Which Twiggy delivery city should I use?');
    if (!fields.dish_query && !fields.cuisine && !fields.restaurant_name && !Object.keys(literal).length) {
      return clarify('Which dish should I use as the replacement?');
    }
    return { ...result, action: 'swap', target: target.dish, constraints, replacement: fields, less_spicy: /\bless spicy\b/.test(lower) };
  }
  if (parts.multipleDishes) return clarify('Which dish should I look for first?');
  if (parts.unaccounted) return askAbout(parts.unaccounted);
  if (proposal?.action !== 'search' && offline.action !== 'search') return clarify();
  const fields = validatedFields(proposal?.action === 'search' ? proposal : offline, message, parts, constraints);
  if (!fields) return clarify('Which Twiggy delivery city should I use?');
  if (!Number.isSafeInteger(fields.quantity) || fields.quantity < 1 || fields.quantity > 50) {
    return clarify('How many servings should I look for?');
  }

  if (!fields.dish_query && !fields.restaurant_name && !fields.cuisine && !Object.keys(literal).length &&
      !Object.keys(proposal?.constraints ?? {}).length) return clarify();
  return { ...result, action: 'search', ...fields };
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
