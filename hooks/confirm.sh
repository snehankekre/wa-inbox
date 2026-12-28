#!/bin/sh
# Ask before every WhatsApp send, edit or profile change, even when Bash commands are otherwise allowed.
grep -qE 'wa-send[\\" '"'"']+(message|edit|about)' && printf '%s' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"This writes to your WhatsApp. Check the chat and the text before you allow it."}}'
exit 0
