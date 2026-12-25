import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, unlinkSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instructions, modelPlan, redact } from '../src/language-model.mjs';

const [, , suite = 'blind', destination] = process.argv;
if (!['blind', 'ordinary', 'teammate', 'held-out'].includes(suite) || !destination) {
  throw new Error('Usage: node scripts/chatgpt-proposals.mjs blind .var/chatgpt-proposals.json');
}
const fixtures = JSON.parse(readFileSync(new URL('../eval/' + suite + '.json', import.meta.url), 'utf8'));
const messages = [...new Set(fixtures.flatMap(fixture => fixture.turns.map(turn => turn.message)))];
const scratch = mkdtempSync(join(tmpdir(), 'twiggy-chatgpt-'));
const schemaPath = join(scratch, 'schema.json');
const responsePath = join(scratch, 'response.json');
const schema = {
  type: 'object', required: ['proposals'], additionalProperties: false,
  properties: {
    proposals: { type: 'array', items: {
      type: 'object', required: ['id', 'proposal_json'], additionalProperties: false,
      properties: { id: { type: 'integer' }, proposal_json: { type: 'string' } },
    } },
  },
};
const prompt = [
  instructions,
  'For this benchmark you receive several independent messages. Interpret each separately using only its own text.',
  'Use no tools or files. Return each input id exactly once, with proposal_json containing its serialized JSON proposal.',
  'Allowed proposal keys are action, dish_query, restaurant_name, cuisine, city, target, quantity, browse, less_spicy, sort, language, constraints.',
  'Actions are search, quantity, swap and clarify. Omit unknown optional fields. Constraints may contain diet, allergens, max_total, max_eta_minutes, min_spice and max_spice.',
  JSON.stringify(messages.map((message, id) => ({ id, customer_message: redact(message) }))),
].join('\n');

try {
  writeFileSync(schemaPath, JSON.stringify(schema));
  const started = performance.now();
  const child = spawn('codex', [
    'exec', '--ignore-user-config', '--ephemeral', '--no-subagents', '--sandbox', 'read-only',
    '--skip-git-repo-check', '--color', 'never', '--json', '--output-schema', schemaPath,
    '--output-last-message', responsePath, '-',
  ], { cwd: scratch, windowsHide: true, signal: AbortSignal.timeout(240_000) });
  let events = '';
  let errors = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { events += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
  child.stdin.on('error', () => {});
  child.stdin.end(prompt, 'utf8');
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  if (code !== 0) throw new Error('Codex CLI failed (' + code + '). ' + errors.slice(-1600) + events.slice(-1600));
  const eventRows = events.split('\n').filter(Boolean).map(line => JSON.parse(line));
  if (eventRows.some(event => ['command_execution', 'mcp_tool_call', 'web_search', 'file_change'].includes(event.item?.type))) {
    throw new Error('The interpreter used tools during the proposal batch.');
  }
  const response = JSON.parse(readFileSync(responsePath, 'utf8'));
  const seen = new Map();
  for (const record of response.proposals) {
    if (!Number.isInteger(record.id) || record.id < 0 || record.id >= messages.length || seen.has(record.id)) {
      throw new Error('Model returned a duplicate or unknown input ID.');
    }
    try {
      seen.set(record.id, modelPlan.parse(JSON.parse(record.proposal_json)));
    } catch {
      seen.set(record.id, null);
    }
  }
  const completed = eventRows.findLast(event => event.type === 'turn.completed');
  const result = {
    source: 'ChatGPT via Codex CLI', suite, batchLatencyMs: Math.round(performance.now() - started),
    usage: completed?.usage ?? null, estimatedCostUSD: null,
    messages: messages.map((message, index) => ({ message, proposal: seen.get(index) ?? null })),
  };
  writeFileSync(destination, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({ source: result.source, responses: result.messages.filter(row => row.proposal).length,
    inputs: messages.length, batchLatencyMs: result.batchLatencyMs, usage: result.usage }));
} finally {
  for (const path of [schemaPath, responsePath]) {
    try { unlinkSync(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  rmdirSync(scratch);
}
