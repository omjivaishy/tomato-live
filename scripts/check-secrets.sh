#!/bin/sh
# Searches the whole Git history for common secret formats. Run before submitting.
found=$(git log -p --all -- . ':!scripts/check-secrets.sh' |
  grep -E 'whsec_[A-Za-z0-9]|AIza[0-9A-Za-z_-]{20,}|eyJ[0-9A-Za-z_-]{20,}\.|(postgres(ql)?|rediss?)://[^ :/"]+:[^ @"]+@' |
  grep -v 'user:password@localhost')
if [ -n "$found" ]; then
  echo 'Possible secrets in history:'
  echo "$found" | cut -c1-80
  exit 1
fi
echo 'No known secret formats found.'
