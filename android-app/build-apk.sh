#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$APP_DIR/.." && pwd)"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-/home/faris/Android/Sdk}}"

if [ -d "$SDK/build-tools/35.0.0" ]; then
  BUILD_TOOLS="$SDK/build-tools/35.0.0"
else
  BUILD_TOOLS="$(ls -d "$SDK"/build-tools/* 2>/dev/null | sort -V | tail -n 1)"
fi

if [ -f "$SDK/platforms/android-35/android.jar" ]; then
  PLATFORM_JAR="$SDK/platforms/android-35/android.jar"
elif [ -f "$SDK/platforms/android-36/android.jar" ]; then
  PLATFORM_JAR="$SDK/platforms/android-36/android.jar"
else
  PLATFORM_JAR="$(ls "$SDK"/platforms/android-*/android.jar 2>/dev/null | sort -V | tail -n 1)"
fi

if [ -z "${BUILD_TOOLS:-}" ] || [ ! -f "${PLATFORM_JAR:-}" ]; then
  echo "Error: Android SDK build-tools or platform jar not found under $SDK" >&2
  exit 1
fi

BUILD_DIR="$APP_DIR/build"
rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR/compiled_res" "$BUILD_DIR/gen" "$BUILD_DIR/classes" "$BUILD_DIR/dex" "$APP_DIR/res/drawable" "$APP_DIR/assets"

# Sync latest web app & active game assets into APK staging
rm -rf "$APP_DIR/assets/public"
cp -r "$ROOT_DIR/public" "$APP_DIR/assets/public"

# Prune unreferenced assets and unselectable legacy/preview maps from APK staging (keeps public/ intact)
node -e '
const fs = require("fs");
const path = require("path");
const pubDir = process.argv[1];
const forceDrop = new Set([
  "assets/maps/guardian_lightmapped.glb",
  "assets/maps/guardian_lightmap.png",
  "assets/maps/guardian_halo3_material_preview.glb",
  "assets/maps/halo_onlineguardian_colored.glb",
  "assets/maps/halo_3multiplayermythicorbital_colored.glb",
  "assets/models/characters/master_chief_animated.glb",
  "textures/guardian/leaf_broad.png",
  "textures/guardian/leaf_tall.png",
  "textures/guardian/leaf_lance.png",
  "img/bg-fps-theme.webp"
]);
function walk(d) {
  let out = [];
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}
const code = walk(pubDir)
  .filter(f => /\.(js|html|css|webmanifest)$/i.test(f) && !f.includes(path.sep + "vendor" + path.sep) && !f.endsWith("sw.js"))
  .map(f => fs.readFileSync(f, "utf8"))
  .join("\n");
let removed = 0, savedBytes = 0;
for (const sub of ["assets", "models", "img", "textures", "sfx", "icons", "fonts"]) {
  for (const f of walk(path.join(pubDir, sub))) {
    const rel = path.relative(pubDir, f).split(path.sep).join("/");
    const base = path.basename(f);
    if (forceDrop.has(rel) || (!code.includes(rel) && !code.includes(base))) {
      savedBytes += fs.statSync(f).size;
      fs.unlinkSync(f);
      removed++;
    }
  }
}
function rmEmpty(d) {
  if (!fs.existsSync(d)) return;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) rmEmpty(path.join(d, e.name));
  }
  if (fs.readdirSync(d).length === 0) fs.rmdirSync(d);
}
["assets", "models", "img", "textures", "sfx", "icons", "fonts"].forEach(s => rmEmpty(path.join(pubDir, s)));
console.log(`Pruned ${removed} unused/legacy asset files (${(savedBytes / 1048576).toFixed(2)} MB) from APK staging.`);
' "$APP_DIR/assets/public"

# Sync latest app icon
cp -f "$ROOT_DIR/public/icons/icon-512.png" "$APP_DIR/res/drawable/ic_launcher.png"

echo "1. Compiling Android resources with aapt2..."
"$BUILD_TOOLS/aapt2" compile --dir "$APP_DIR/res" -o "$BUILD_DIR/compiled_res/res.zip"

echo "2. Linking resources into base APK..."
"$BUILD_TOOLS/aapt2" link \
  -o "$BUILD_DIR/unaligned.apk" \
  -I "$PLATFORM_JAR" \
  --manifest "$APP_DIR/AndroidManifest.xml" \
  --java "$BUILD_DIR/gen" \
  --min-sdk-version 24 \
  --target-sdk-version 35 \
  "$BUILD_DIR/compiled_res/res.zip"

echo "3. Compiling Java sources..."
find "$APP_DIR/src" "$BUILD_DIR/gen" -name "*.java" > "$BUILD_DIR/sources.txt"
javac --release 11 \
  -classpath "$PLATFORM_JAR" \
  -d "$BUILD_DIR/classes" \
  -encoding UTF-8 \
  @"$BUILD_DIR/sources.txt"

echo "4. Converting bytecode to Android DEX with d8..."
"$BUILD_TOOLS/d8" \
  --min-api 24 \
  --lib "$PLATFORM_JAR" \
  --output "$BUILD_DIR/dex" \
  $(find "$BUILD_DIR/classes" -name "*.class")

echo "5. Packaging classes.dex & bundled game assets into APK..."
(cd "$BUILD_DIR/dex" && zip -q -u "$BUILD_DIR/unaligned.apk" classes.dex)
(cd "$APP_DIR" && zip -q -r -0 "$BUILD_DIR/unaligned.apk" assets/public)

echo "6. Zipaligning APK..."
"$BUILD_TOOLS/zipalign" -f -p 4 "$BUILD_DIR/unaligned.apk" "$BUILD_DIR/aligned.apk"

echo "7. Signing APK..."
KEYSTORE="$APP_DIR/aegis-debug.keystore"
if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair -v \
    -keystore "$KEYSTORE" \
    -storepass android123 \
    -keypass android123 \
    -alias aegis \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Aegis FPS, O=LAN Game, C=SD" >/dev/null 2>&1
fi

OUT_APK="$ROOT_DIR/aegis-fps.apk"
"$BUILD_TOOLS/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-pass pass:android123 \
  --key-pass pass:android123 \
  --ks-key-alias aegis \
  --out "$OUT_APK" \
  "$BUILD_DIR/aligned.apk"

"$BUILD_TOOLS/apksigner" verify --verbose "$OUT_APK" | head -n 6
ls -lh "$OUT_APK"
echo "✅ APK built successfully: $OUT_APK"
