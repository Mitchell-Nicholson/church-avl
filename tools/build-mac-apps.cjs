// Rebuilds the two Dock apps: node tools/build-mac-apps.cjs (needs Playwright, to draw the icons)
const { chmodSync, mkdirSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { chromium } = require('playwright');

const ROOT = join(__dirname, '..');
const APPS = [
  { name: 'Church AVL', id: 'avl', start: 'Start AVL (Mac).command', port: 8080, title: 'Church AVL',
    art: '<g stroke="#4a515e" stroke-width="4" stroke-linecap="round"><path d="M17 13v38M32 13v38M47 13v38"/></g><rect x="10" y="33" width="14" height="9" rx="3" fill="#f2b84b"/><rect x="25" y="19" width="14" height="9" rx="3" fill="#5fcf8f"/><rect x="40" y="27" width="14" height="9" rx="3" fill="#7cb4f5"/>' },
  { name: 'Church Broadcast', id: 'broadcast', start: 'Start Broadcast (Mac).command', port: 8090, title: 'Broadcast',
    art: '<rect x="10" y="20" width="31" height="25" rx="6" fill="#7cb4f5"/><path d="M44 29l10-6v19l-10-6z" fill="#7cb4f5"/><circle cx="19" cy="29" r="4" fill="#e5372b"/>' },
];
const SIZES = { ic07: 128, ic08: 256, ic09: 512, ic10: 1024 };

const script = (a) => `#!/bin/bash
# Starts ${a.name} if it isn't running yet, then opens its page.
main() {
  local folder start="${a.start}" url="http://localhost:${a.port}"
  folder="$(cd "$(dirname "$0")/../../.." && pwd)"
  running() { curl -fs --max-time 2 "$url" 2>/dev/null | grep -q "<title>${a.title}</title>"; }
  problem() { osascript -e "display dialog \\"$1\\" with title \\"${a.name}\\" buttons {\\"OK\\"} default button 1 with icon caution" >/dev/null 2>&1; exit 1; }

  if ! running; then
    [ -f "$folder/$start" ] || problem "Keep this app inside the church-avl folder. To have it in the Dock, drag it there from that folder."
    osascript -e 'display notification "Starting. This can take a minute the first time." with title "${a.name}"' >/dev/null 2>&1
    # Terminal does the running, out of sight. It keeps the permissions it already has.
    open -g -j -a Terminal "$folder/$start" || problem "Terminal could not be opened."
    local tries=0
    until running; do
      tries=$((tries + 1))
      [ "$tries" -lt 300 ] || { open -a Terminal; problem "It did not start. The Terminal window shows what went wrong."; }
      sleep 1
    done
  fi
  open "$url"
}
main
exit
`;
const plist = (a) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>${a.name}</string>
  <key>CFBundleDisplayName</key><string>${a.name}</string>
  <key>CFBundleIdentifier</key><string>church.avl.launcher.${a.id}</string>
  <key>CFBundleExecutable</key><string>launch</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>LSUIElement</key><true/>
  <key>LSArchitecturePriority</key><array><string>arm64</string><string>x86_64</string></array>
</dict>
</plist>
`;

(async () => {
  const browser = await chromium.launch();
  for (const a of APPS) {
    const contents = join(ROOT, `${a.name}.app`, 'Contents');
    rmSync(contents, { recursive: true, force: true });
    for (const d of ['MacOS', 'Resources']) mkdirSync(join(contents, d), { recursive: true });
    writeFileSync(join(contents, 'Info.plist'), plist(a));
    writeFileSync(join(contents, 'MacOS', 'launch'), script(a));
    chmodSync(join(contents, 'MacOS', 'launch'), 0o755);
    const parts = [];
    for (const [type, size] of Object.entries(SIZES)) {
      const page = await browser.newPage({ viewport: { width: size, height: size } });
      // Mac icons leave a margin around the rounded square.
      await page.setContent(`<style>*{margin:0}svg{display:block}</style><svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="-6.2 -6.2 76.4 76.4"><rect width="64" height="64" rx="14" fill="#1d222a"/>${a.art}</svg>`);
      const png = await page.screenshot({ omitBackground: true });
      await page.close();
      const head = Buffer.alloc(8);
      head.write(type); head.writeUInt32BE(png.length + 8, 4);
      parts.push(head, png);
    }
    const body = Buffer.concat(parts), head = Buffer.alloc(8);
    head.write('icns'); head.writeUInt32BE(body.length + 8, 4);
    writeFileSync(join(contents, 'Resources', 'icon.icns'), Buffer.concat([head, body]));
  }
  await browser.close();
})();
