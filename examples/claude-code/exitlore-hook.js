#!/usr/bin/env node
// PostToolUseFailure hook for Claude Code: adds one line that explains the exit
// code of a failed Bash command. It never blocks, hides or changes anything.
// The line is built from texts in data/ only. Nothing is copied from the command
// or its output, because both can hold text that was written to mislead a model.
import { classify, data } from '../../src/exitlore.js';

const known = (name) => data.toolByName.has(name) || data.wrapperByName.has(name);
const describe = (c) => `${known(c.program) ? c.program : 'the command'} (${c.class}: ${c.meaning})`;

function explain(result, silent) {
  const start = `exitlore: exit ${result.exit}`;
  const facts = result.candidates.filter((c) => c.rule !== null || c.reason === 'negated');
  if (!facts.length) return null;
  if (result.class === 'answer' && !silent) {
    return `${start} can be an ordinary answer here, but the command also printed something. Check the output before you decide. Possible: ${facts.map(describe).join('; ')}`;
  }
  if (result.candidates.length === 1) return `${start} is "${result.class}". ${result.meaning}${result.next ? ` Next: ${result.next}` : ''}`;
  const others = facts.length < result.candidates.length ? '; or another part of the command' : '';
  return `${start} is "${result.class}". It can come from: ${facts.map(describe).join('; ')}${others}. Check the output.`;
}

function contextFor(input, shell) {
  if (input?.hook_event_name !== 'PostToolUseFailure' || input.tool_name !== 'Bash' || input.is_interrupt) return null;
  const { error, tool_input: toolInput } = input;
  if (typeof error !== 'string' || typeof toolInput?.command !== 'string') return null;
  const [firstLine, ...rest] = error.split('\n');
  const match = /^Exit code ([0-9]{1,3})$/.exec(firstLine.trim());
  // When Claude Code stopped the command itself, the code says nothing about the program.
  if (!match || /^Command timed out/m.test(error)) return null;
  const line = explain(classify(toolInput.command, Number(match[1]), { shell }), rest.join('').trim() === '');
  return line && line.replace(/\s+/g, ' ').slice(0, 900);
}

async function main() {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  const context = contextFor(JSON.parse(text), process.env.EXITLORE_SHELL || process.env.SHELL);
  if (context) {
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUseFailure', additionalContext: context } }));
  }
}

main().catch(() => {}); // stay silent: a broken explanation must not disturb the session
