import { constraints as constraintsSchema, allergenKeys, allergenList, cities } from './schemas.mjs';
import { directCommand, interpret, literalCity, literalQuantity, literalRestrictions, normalizeRequest,
  orderWasNegated, unaccountedRestriction, unresolvedMenuChoice } from './intent.mjs';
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

function validatedFields(proposal, message, constraints) {
  const trim = value => typeof value === 'string' ? value.trim().slice(0, 120) || undefined : undefined;
  const modelCity = trim(proposal.city);
  const city = literalCity(message) ?? (modelCity && citiesByName.get(normalize(modelCity)));
  if (modelCity && !city) return null;
  return {
    dish_query: trim(proposal.dish_query), restaurant_name: trim(proposal.restaurant_name),
    cuisine: cuisines.get(normalize(trim(proposal.cuisine))), city, constraints,
    sort: sorts.has(proposal.sort) ? proposal.sort : 'recommended',
    quantity: literalQuantity(message) ?? proposal.quantity ?? 1,
    browse: orderWasNegated(message) || proposal.browse === true,
    meal: proposal.meal,
  };
}

export function gateIntent({ proposal, command, message, previous = {} }) {
  const literal = literalRestrictions(message);
  const proposedConstraints = constraintsSchema.safeParse(proposal?.constraints ?? {});
  const constraints = tightenRestrictions(previous, proposedConstraints.success && proposedConstraints.data, literal);
  const language = hinglish.test(message) || proposal?.language === 'hinglish' ? 'hinglish' : undefined;
  const protectedPreferences = tightenRestrictions(previous, literal);
  delete protectedPreferences.min_spice;
  delete protectedPreferences.max_spice;
  const result = { language, protectedPreferences };
  const refuse = text => ({ ...result, action: 'refuse', text });
  const clarify = text => ({ ...result, action: 'clarify', text });
  const lower = normalizeRequest(message);

  if (command && ['confirm', 'decline', 'cart', 'preview', 'track', 'cancel', 'option'].includes(command.action)) {
    return { ...result, ...command, constraints };
  }
  if (/\b(?:vegan|cross[- ]?contact|cross[- ]?contamination|shared fryer|trace amounts?)\b/.test(lower)) {
    return refuse('The catalog lists ingredients and its supported diets. Vegan status and kitchen cross-contact are unverified.');
  }
  if (unresolvedMenuChoice(lower)) return clarify('Which would you prefer?');
  if (/\b(?:food allergy|allergic|(?:can'?t|cannot) (?:eat|have)|react(?:ion)? to|intoleran(?:t|ce))\b/.test(lower) && !constraints.allergens?.length) {
    return clarify('Which ingredient should I exclude?');
  }
  const unknown = constraints.allergens?.find(allergen => !allergenKeys.includes(allergen));
  if (unknown) return refuse('The catalog cannot verify the ' + unknown + ' exclusion.');
  if (unaccountedRestriction(lower)) return clarify('Which ingredient or preference should I exclude?');
  if (orderWasNegated(lower) && ['quantity', 'swap', 'remove'].includes((command ?? proposal)?.action)) {
    return clarify('Would you like to see options or keep your current cart?');
  }
  if (!proposedConstraints.success || !constraintsSchema.safeParse(constraints).success ||
      (constraints.min_spice ?? 0) > (constraints.max_spice ?? 5)) {
    return clarify('Which budget, delivery time, and spice limits should I use?');
  }

  const intent = command ?? proposal;
  if (!intent) return clarify();
  const fields = validatedFields(intent, message, constraints);
  if (!fields) return clarify('Which Twiggy delivery city should I use?');
  if (!Number.isSafeInteger(fields.quantity) || fields.quantity < 1 || fields.quantity > 50) return clarify('How many servings should I look for?');

  switch (intent.action) {
    case 'quantity':
      return Number.isSafeInteger(intent.quantity) && intent.quantity >= 0 && intent.quantity <= 50
        ? { ...result, action: 'quantity', constraints, quantity: intent.quantity, target: intent.target }
        : clarify('What total quantity should I set?');
    case 'remove':
      return { ...result, action: 'remove', target: intent.target };
    case 'swap': {
      const replacement = validatedFields(intent.replacement ?? intent, message, constraints);
      if (!replacement) return clarify('Which dish should I use as the replacement?');
      return { ...result, action: 'swap', target: intent.target, constraints, replacement,
        less_spicy: intent.less_spicy === true || /\bless spicy\b/.test(lower) };
    }
    case 'search':
      if (!fields.dish_query && !fields.restaurant_name && !fields.cuisine &&
          !Object.keys(literal).length && !Object.keys(intent.constraints ?? {}).length) return clarify();
      return { ...result, action: 'search', ...fields };
    default:
      return clarify();
  }
}

export async function planTurn(message, { model, previous, now, emit }) {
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
  const plan = gateIntent({ proposal, command, message, previous });
  emit('interpretation', { mode: source, ...(model && ['model', 'fallback'].includes(source) ? { model: model.name } : {}),
    latency_ms: Math.round(performance.now() - started), ...telemetry });
  return plan;
}
