#!/bin/bash
# Starts the emulator "galley", drawing with $GPU, and waits until it's ready to be
# tested on. For CI.
set -e

"$ANDROID_HOME/emulator/emulator" -avd galley -no-window -no-audio -no-boot-anim \
  -no-snapshot -wipe-data -no-metrics -cores 4 -memory 4096 \
  -gpu "$GPU" -feature -Vulkan `# Android 16 has frozen with it` \
  >> "$RUNNER_TEMP/emulator.log" 2>&1 &
timeout 400 adb wait-for-device shell \
  'until [ "$(getprop sys.boot_completed)" = 1 ]; do sleep 1; done'

# It has a lot to do still. Until that's done it's slow, and may drop its connection.
for _ in $(seq 20); do
  load=$(adb shell cat /proc/loadavg || echo 99)
  echo "Load: $load"
  [ "${load%%.*}" -lt 5 ] && break
  sleep 6
done
