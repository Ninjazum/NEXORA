#!/bin/sh
# Starts NEXORA on macOS and Linux. The first run installs the dependencies and creates .env.
# Stop it with Ctrl+C or ./stop.sh. NEXORA_NO_BROWSER=1 leaves the browser closed.
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "NEXORA needs Node.js 22.13 or newer, with npm: https://nodejs.org"
  exit 1
fi
if ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)'; then
  echo "NEXORA needs Node.js 22.13 or newer. This is $(node -v). Get it from https://nodejs.org"
  exit 1
fi
# npm writes this file last, so an interrupted install is repeated
if [ ! -f node_modules/.package-lock.json ]; then
  echo "Installing dependencies..."
  npm run setup || exit 1
fi
[ -f .env ] || cp .env.example .env

port=${PORT:-$(sed -n 's/^PORT=\([0-9][0-9]*\).*/\1/p' .env | tail -n 1)}
url="http://localhost:${port:-7777}"
open_browser() {
  case "$(uname -s)" in
    Darwin) open "$url" ;;
    *) if [ -n "$DISPLAY$WAYLAND_DISPLAY" ] && command -v xdg-open >/dev/null 2>&1; then xdg-open "$url" >/dev/null 2>&1; fi ;;
  esac
}
if [ -z "$NEXORA_NO_BROWSER" ]; then
  # wait until the server answers, then open the page
  (node -e 'const u=process.argv[1]+"/api/health";let n=0;const t=()=>fetch(u).then(r=>process.exit(r.ok?0:1),()=>++n>60?process.exit(1):setTimeout(t,500));t()' "$url" && open_browser) &
fi
exec node --disable-warning=ExperimentalWarning server/index.js
