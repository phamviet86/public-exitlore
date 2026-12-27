#!/usr/bin/env node
// PostToolUseFailure hook for Claude Code: adds one line that explains the exit
// code of a failed Bash command. It never blocks, hides or changes anything.
import { classify } from '../../src/exitlore.js';

function contextFor(input, shell) {
  if (input?.hook_event_name !== 'PostToolUseFailure' || input.tool_name !== 'Bash' || input.is_interrupt) return null;
  const [firstLine] = String(input.error ?? '').split('\n', 1);
  const match = /^Exit code ([0-9]{1,3})$/.exec(firstLine.trim());
  // When Claude Code stopped the command itself, the code says nothing about the program.
  if (!match || /^Command timed out/m.test(input.error)) return null;
  const result = classify(input.tool_input?.command, Number(match[1]), { shell });
  const explained = result.rule !== null || result.reason === 'negated' || result.candidates.some((c) => c.rule !== null);
  if (!explained) return null;
  const next = result.next ? ` Next: ${result.next}` : '';
  return `exitlore: exit ${result.exit} is "${result.class}". ${result.meaning}${next}`.replace(/\s+/g, ' ').slice(0, 900);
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
