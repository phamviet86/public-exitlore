# Hook for Claude Code

`exitlore-hook.js` adds one line of context when a Bash command ends with a
non-zero code that exitlore can explain:

```text
exitlore: exit 1 is "answer". No line was selected. Next: Report that nothing matched. Do not retry the same search.
```

When the command also printed something, the hook does not state an answer. It says
that the code can be an ordinary answer and asks to check the output. The line holds
only texts from the data set. Nothing is copied from the command or its output.

## Install

1. Clone this repository. The hook needs Node.js 22 or later.
2. Add this to `~/.claude/settings.json`, with your own path:

   ```json
   {
     "hooks": {
       "PostToolUseFailure": [
         {
           "matcher": "Bash",
           "hooks": [
             { "type": "command", "command": "node /path/to/public-exitlore/examples/claude-code/exitlore-hook.js" }
           ]
         }
       ]
     }
   }
   ```

3. Try the hook without Claude Code:

   ```sh
   echo '{"hook_event_name":"PostToolUseFailure","tool_name":"Bash","tool_input":{"command":"/usr/bin/grep -q zzz /etc/hosts"},"error":"Exit code 1"}' |
     node examples/claude-code/exitlore-hook.js
   ```

The hook takes the shell name from `SHELL`. Set `EXITLORE_SHELL` when Claude Code
uses another shell.

## Why PostToolUseFailure and not PostToolUse

The [hooks reference](https://code.claude.com/docs/en/hooks), read in December
2026, says that `PostToolUse` runs after a tool call succeeds and
`PostToolUseFailure` after it fails. For a Bash command that ran and ended, the
`error` field starts with the line `Exit code N`. The hook reads the code there.

The [tools reference](https://code.claude.com/docs/en/tools-reference) says that
exit 1 of `grep`, `rg`, `egrep`, `fgrep`, `find`, `diff`, `test`, `[`, `git diff`
and `git grep` can be accepted as a valid result. By that description such calls do
not reach this hook. This is not guaranteed for every form of these commands: see the
issues linked in the main README.

## What was not tested

- The hook was tested with the example input from the documentation. It was not
  tested in a live Claude Code session.
- The hook cannot undo what Claude Code does with a failed call. The call is still
  shown as failed, its output is still cut as for a failure, and other calls that
  were cancelled stay cancelled.
- The hook gives no line when Claude Code stopped the command because of its own
  time limit.
