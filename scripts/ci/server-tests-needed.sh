#!/usr/bin/env bash
# Can this change make a server test fail? Prints `true` or `false`.
#
# `false` only for a pull request whose every file is under client/ or docs/.
# That is safe because CI deletes client/ before it runs the server suite on
# every other run (ci.yml, `test-server`): a server test that needs a client
# file cannot pass there, so none of them can depend on one. The one test that
# does read the client on purpose, flag-client-contract, runs in `test client`,
# on every run.
#
# Anything unclear (another event, no parent commit, an empty diff) is `true`.
#
#   server-tests-needed.sh <event name>
set -uo pipefail

if [ "${1:-}" != "pull_request" ]; then
  echo true
  exit 0
fi

# HEAD is GitHub's merge of the pull request into main; its first parent is
# main, so this is what the pull request changes and nothing else. Both names of
# a renamed file count, so a file moved out of server/ is a server change.
if ! files="$(git diff --name-only --no-renames HEAD^1 HEAD 2>/dev/null)" || [ -z "$files" ]; then
  echo true
  exit 0
fi

if printf '%s\n' "$files" | grep -qvE '^(client|docs)/'; then
  echo true
else
  echo false
fi
