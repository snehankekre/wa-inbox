#!/bin/sh
# Ask before every WhatsApp send, edit, reaction, deletion or profile change, even when Bash commands are otherwise allowed.
# The plugin's "Ask before every send" setting turns this off, and Claude Code's usual permission rules then decide.
[ "$CLAUDE_PLUGIN_OPTION_CONFIRM_SENDS" = false ] && exit 0
grep -qE 'wa-send[\\" '"'"']+(message|edit|react|forward|unsend|about)' && printf '%s' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"This writes to your WhatsApp. Check the chat and the text before you allow it."}}'
exit 0
