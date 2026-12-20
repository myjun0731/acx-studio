#!/bin/bash
# Modified by act from anthropics/skills (Apache-2.0); see THIRD_PARTY_NOTICES.md for what changed.
set -e

echo "📦 Bundling React app to single HTML artifact..."

# Check if we're in a project directory
if [ ! -f "package.json" ]; then
  echo "❌ Error: No package.json found. Run this script from your project root."
  exit 1
fi

# Check if index.html exists
if [ ! -f "index.html" ]; then
  echo "❌ Error: No index.html found in project root."
  echo "   This script requires an index.html entry point."
  exit 1
fi

# Install bundling dependencies
echo "📦 Installing bundling dependencies..."
# pnpm 10+ blocks dependency build scripts by default and pnpm 12 fails the install on it
# (ERR_PNPM_IGNORED_BUILDS). Parcel needs these native builds, so approve exactly them.
PNPM_MAJOR=$(pnpm --version 2>/dev/null | cut -d. -f1)
ALLOW_BUILDS=""
if [ "${PNPM_MAJOR:-0}" -ge 10 ] 2>/dev/null; then
  ALLOW_BUILDS="--allow-build=@parcel/watcher --allow-build=@swc/core --allow-build=lmdb --allow-build=msgpackr-extract"
fi
pnpm add -D $ALLOW_BUILDS parcel @parcel/config-default parcel-resolver-tspaths html-inline \
  || pnpm add -D parcel @parcel/config-default parcel-resolver-tspaths html-inline

# Create Parcel config with tspaths resolver
if [ ! -f ".parcelrc" ]; then
  echo "🔧 Creating Parcel configuration with path alias support..."
  cat > .parcelrc << 'EOF'
{
  "extends": "@parcel/config-default",
  "resolvers": ["parcel-resolver-tspaths", "..."]
}
EOF
fi

# Clean previous build
echo "🧹 Cleaning previous build..."
rm -rf dist bundle.html

# Build with Parcel
echo "🔨 Building with Parcel..."
pnpm exec parcel build index.html --dist-dir dist --no-source-maps

# Inline everything into single HTML
echo "🎯 Inlining all assets into single HTML file..."
pnpm exec html-inline dist/index.html > bundle.html

# Get file size
FILE_SIZE=$(du -h bundle.html | cut -f1)

echo ""
echo "✅ Bundle complete!"
echo "📄 Output: bundle.html ($FILE_SIZE)"
echo ""
echo "You can now use this single HTML file as an artifact in Claude conversations."
echo "To test locally: open bundle.html in your browser"