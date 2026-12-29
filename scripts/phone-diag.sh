#!/usr/bin/env bash
# Records what the phone is doing for 40 seconds while you play. It only reads information.
# Usage: bash scripts/phone-diag.sh app     (game opened from the app)
#        bash scripts/phone-diag.sh pc      (game opened from the PC address)
cd "$(dirname "$0")/.." || exit 1
LABEL="$(printf '%s' "${1:-test}" | tr -cd 'a-zA-Z0-9_-')"
OUT="phone-diag-$LABEL.log"
if ! adb get-state >/dev/null 2>&1; then echo "Phone not found. Connect it by USB and allow USB debugging."; exit 1; fi
echo "Recording 40 seconds to $OUT. Keep playing..."
{
  echo "label=$LABEL"
  adb shell 'getprop ro.product.model; getprop ro.build.version.release; getprop ro.mi.os.version.name'
  adb shell 'dumpsys package com.android.chrome | grep -m1 versionName'
  adb shell 'settings get system peak_refresh_rate; settings get system min_refresh_rate; settings get secure user_refresh_rate; settings get global low_power'
  adb shell 'dumpsys activity services com.aegis.fps | grep -E "ServiceRecord|isForeground" | head -4'
  for i in 1 2 3 4 5 6 7 8; do
    echo "=== sample $i"
    adb shell 'dumpsys window | grep -m1 mCurrentFocus
      dumpsys display | grep -oE "(mActiveRenderFrameRate|renderFrameRate|mActiveModeId|mRefreshRateInHighZone)[= ][0-9.]+" | sort | uniq -c | head -8
      dumpsys SurfaceFlinger | grep -iE "refresh-rate|activeMode|renderRate|vsyncRate" | head -6
      dumpsys thermalservice | grep -m1 "Thermal Status"
      dumpsys battery | grep temperature
      cat /sys/devices/system/cpu/cpufreq/policy*/scaling_cur_freq 2>/dev/null | tr "\n" " "; echo
      top -b -n 1 -m 9 -o %CPU,ARGS 2>/dev/null | tail -9 | cut -c1-90'
    sleep 3
  done
} > "$OUT" 2>&1
echo "Done: $OUT"
