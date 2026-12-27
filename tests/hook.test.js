import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const hook = fileURLToPath(new URL('../examples/claude-code/exitlore-hook.js', import.meta.url));
const event = (command, error, extra = {}) => ({
  session_id: 'abc123', cwd: '/tmp', permission_mode: 'default', hook_event_name: 'PostToolUseFailure', tool_name: 'Bash',
  tool_input: { command, description: 'x' }, tool_use_id: 'toolu_1', error, is_interrupt: false, duration_ms: 5, ...extra,
});
const run = (input) => {
  const text = typeof input === 'string' ? input : JSON.stringify(input);
  const result = spawnSync(process.execPath, [hook], { input: text, encoding: 'utf8', env: { ...process.env, EXITLORE_SHELL: 'bash' } });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput : null;
};

test('explains a known code in one line', () => {
  const output = run(event('/usr/bin/grep -c zz /etc/hosts', 'Exit code 1\n0'));
  assert.equal(output.hookEventName, 'PostToolUseFailure');
  assert.match(output.additionalContext, /^exitlore: exit 1 is "answer"\. No line was selected\./);
  assert.ok(!output.additionalContext.includes('\n'));
  assert.match(run(event('cd x && grep zz f', 'Exit code 1')).additionalContext, /"unknown".*cd.*grep/);
});

test('stays silent when there is nothing to add', () => {
  assert.equal(run(event('./mystery', 'Exit code 1\nboom')), null);
  assert.equal(run(event('grep zz f', 'could not start the shell')), null);
  assert.equal(run(event('sleep 500; grep zz f', 'Exit code 143\nCommand timed out after 2m 0s')), null);
  assert.equal(run(event('grep zz f', 'Exit code 1', { is_interrupt: true })), null);
  assert.equal(run(event('grep zz f', 'Exit code 1', { tool_name: 'PowerShell' })), null);
  assert.equal(run('not json'), null);
});
