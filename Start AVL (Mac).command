#!/bin/bash
# Starts the app. The first time, it downloads its own copy of Node.js into
# this folder (from nodejs.org), so nothing has to be installed on the Mac.
cd "$(dirname "$0")" || exit 1

VERSION=v24.24.0
case "$(uname -m)" in
  arm64) ARCH=arm64; SUM=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14 ;;
  *)     ARCH=x64;   SUM=584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272 ;;
esac
NAME="node-$VERSION-darwin-$ARCH"
NODE="runtime/$NAME/bin/node"

stop() { echo; echo "$1"; read -r -p "Press Return to close."; exit 1; }

if [ ! -x "$NODE" ]; then
  echo "First-time setup: downloading Node.js (about 50 MB)..."
  rm -rf runtime.tmp && mkdir runtime.tmp || stop "Can't write to this folder. Move church-avl to your Desktop and try again."
  curl -fL --progress-bar -o runtime.tmp/node.tar.gz "https://nodejs.org/dist/$VERSION/$NAME.tar.gz" || stop "The download failed. Check the internet connection and try again."
  echo "$SUM  runtime.tmp/node.tar.gz" | shasum -a 256 -c - >/dev/null 2>&1 || stop "The download was damaged. Please try again."
  tar -xzf runtime.tmp/node.tar.gz -C runtime.tmp || stop "Couldn't unpack the download. Please try again."
  mkdir -p runtime && rm -rf "runtime/$NAME" && mv "runtime.tmp/$NAME" runtime/ || stop "Couldn't finish setup. Please try again."
  rm -rf runtime.tmp
fi

"$NODE" update.js

# caffeinate keeps the Mac awake while the app runs
caffeinate -i "$NODE" "${AVL_RUN:-server.js}"
stop "The app has stopped."
