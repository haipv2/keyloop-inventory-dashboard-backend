#!/usr/bin/env bash
# One-time (and re-runnable) environment setup for iOS builds/archives.
# Gets a fresh machine from "nothing installed" to "ready to open
# ios/Crowdsav.xcworkspace and hit Archive" (or run the fastlane lanes in
# deploy_ios.txt / the manual Xcode path in deploy_ios_manual.txt).
#
# Safe to re-run any time (e.g. after `git pull` changed package.json,
# Gemfile, or a native dependency) - every step skips if already satisfied.
#
# Usage:
#   bash deploy_ios_lib.sh
#
# Requires Homebrew (https://brew.sh) already installed.

set -e
cd "$(dirname "$0")"

echo "== 1/7: JS dependencies (pnpm install) =="
if ! command -v pnpm >/dev/null 2>&1; then
  echo "pnpm not found on PATH - install it first (e.g. via nvm/corepack) and re-run." >&2
  exit 1
fi
# The project's own package.json postinstall opportunistically runs `pod install`
# assuming `pod` is already on PATH (true in a normal dev shell with rbenv/bundler
# already initialized persistently). In this fresh script that's not true yet -
# rbenv/bundler are set up in steps 2-4 below, and step 6 runs the real, authoritative
# `bundle exec pod install`. So tolerate that one known sub-failure here.
pnpm install || echo "(ignoring: postinstall's opportunistic 'pod install' failed because" \
  "rbenv/bundler aren't on PATH yet in this script - step 6 below runs the real one)"

echo "== 2/7: rbenv + ruby-build (Ruby version manager) =="
if ! command -v rbenv >/dev/null 2>&1; then
  brew install rbenv ruby-build
else
  echo "rbenv already installed, skipping."
fi
eval "$(rbenv init -)"

echo "== 3/7: Ruby (version pinned in .ruby-version / Gemfile) =="
RUBY_VERSION_WANTED=$(cat .ruby-version | sed 's/^ruby-//')
if ! rbenv versions --bare | grep -qx "$RUBY_VERSION_WANTED"; then
  rbenv install "$RUBY_VERSION_WANTED"
else
  echo "Ruby $RUBY_VERSION_WANTED already installed, skipping."
fi
rbenv rehash

echo "== 4/7: bundler + project gems (CocoaPods, fastlane, ...) =="
gem list bundler -i >/dev/null 2>&1 || gem install bundler
bundle check >/dev/null 2>&1 || bundle install

echo "== 5/7: xcode-select must point at full Xcode.app, not Command Line Tools =="
XCODE_SELECT_PATH=$(xcode-select -p)
if [[ "$XCODE_SELECT_PATH" == *"CommandLineTools"* ]]; then
  echo "xcode-select currently points to: $XCODE_SELECT_PATH"
  echo "Run this manually (needs your password, can't be done non-interactively):"
  echo "  sudo xcode-select -s /Applications/Xcode.app/Contents/Developer"
  echo "Then re-run this script."
  exit 1
else
  echo "xcode-select OK: $XCODE_SELECT_PATH"
fi

echo "== 6/7: pod install (generates ios/Pods + ios/Crowdsav.xcworkspace) =="
export LANG=en_US.UTF-8
export LC_ALL=en_US.UTF-8
(cd ios && bundle exec pod install)

echo "== 7/7: verify JS bundling (catches 'Cannot find module' errors in seconds, without Xcode) =="
# This runs the exact same command Xcode's "Bundle React Native code and images"
# build phase runs (via @sentry/react-native's sentry-xcode.sh -> react-native-xcode.sh
# -> expo export:embed). If this fails, fix it here first - an Xcode Archive attempt
# would fail at the same spot but take 5-10x longer to tell you.
BUNDLE_CHECK_DIR=$(mktemp -d)
ENTRY_FILE=$(node -e "require('expo/scripts/resolveAppEntry')" "$(pwd)" ios absolute | tail -n 1)
CLI_PATH=$(node --print "require.resolve('@expo/cli', { paths: [require.resolve('expo/package.json')] })")
RN_CLI_PATH=$(node --print "require.resolve('react-native/cli.js')")
if node "$CLI_PATH" export:embed \
    --entry-file "$ENTRY_FILE" \
    --platform ios \
    --dev false \
    --reset-cache \
    --bundle-output "$BUNDLE_CHECK_DIR/main.jsbundle" \
    --assets-dest "$BUNDLE_CHECK_DIR/assets" \
    --sourcemap-output "$BUNDLE_CHECK_DIR/main.jsbundle.map" \
    --minify false \
    --config-cmd "node $RN_CLI_PATH config" > "$BUNDLE_CHECK_DIR/bundle.log" 2>&1; then
  echo "JS bundle OK - any remaining Xcode failure is native (CocoaPods/Clang/Swift), not JS."
  rm -rf "$BUNDLE_CHECK_DIR"
else
  echo "JS bundling FAILED - fix this before opening Xcode, Archive would fail the same way:"
  tail -60 "$BUNDLE_CHECK_DIR/bundle.log"
  echo
  echo "Log kept at: $BUNDLE_CHECK_DIR/bundle.log"
  echo "See the pnpm/Expo gotcha checklist in .claude/agents/mobile-devops.md if this is a"
  echo "'Cannot find module' / 'Unable to resolve module' error - it's almost always a package"
  echo "missing from package.json's direct dependencies (pnpm doesn't hoist transitive deps)."
  exit 1
fi

echo
if ! grep -q "^SENTRY_AUTH_TOKEN=.\+" .env 2>/dev/null; then
  echo "NOTE: no SENTRY_AUTH_TOKEN found in .env - the Sentry source-map/debug-symbol upload"
  echo "build phases will fail during Archive unless ios/.xcode.env.local sets"
  echo "SENTRY_DISABLE_AUTO_UPLOAD=true (already the case on this machine if you hit that error"
  echo "before). Add a real token later to re-enable source map upload."
fi
echo "Done. Open ios/Crowdsav.xcworkspace in Xcode (NOT the .xcodeproj) and Archive,"
echo "or continue with the fastlane lanes in deploy_ios.txt / deploy_ios_manual.txt."
