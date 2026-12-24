#!/bin/bash
# For the Mac that plays Spotify, when the AVL app runs on a different Mac.
cd "$(dirname "$0")" || exit 1
export AVL_RUN=helper.js
exec /bin/bash "Start AVL (Mac).command"
