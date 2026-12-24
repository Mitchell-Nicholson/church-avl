#!/bin/bash
# Starts the Broadcast app: ATEM, cameras, online mix and livestream picture.
cd "$(dirname "$0")" || exit 1
export AVL_RUN=broadcast/server.js
exec /bin/bash "Start AVL (Mac).command"
