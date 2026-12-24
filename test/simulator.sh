#!/bin/bash
# 启动一台模拟器，在里面跑 safari.mjs，跑完关掉。用法：simulator.sh <iPhone|iPad>
name=$1
UDID=$(xcrun simctl list devices available -j | jq -r --arg n "$name" '[.devices | to_entries[] | select(.key | contains("iOS")) | .value[] | select(.name | startswith($n))][-1].udid')
[ -n "$UDID" ] && [ "$UDID" != null ] || { echo "没有找到 $name 模拟器"; exit 1; }
# 机器忙的时候，模拟器偶尔开机出错（Data Migration Failed）；清空后重开一次
for _ in 1 2; do
  boot=$(xcrun simctl bootstatus "$UDID" -b 2>&1)
  echo "$boot" | tail -3
  echo "$boot" | grep -q Failed || break
  xcrun simctl shutdown "$UDID"
  xcrun simctl erase "$UDID"
done
open -a Simulator --args -CurrentDeviceUDID "$UDID"
# 先打开一次 Safari，否则第一次连接容易超时
for _ in 1 2 3 4 5; do xcrun simctl openurl "$UDID" "https://example.com" && break; sleep 10; done
IOS_UDID=$UDID node test/safari.mjs "$(echo "$name" | tr '[:upper:]' '[:lower:]')"
code=$?
xcrun simctl shutdown "$UDID"
exit $code
