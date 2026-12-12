#!/bin/sh
set -eu

package_id=berlin.spengler.aftertouch.app
packages=$(adb shell pm list packages -U --user current "$package_id")
uids=$(printf '%s\n' "$packages" | awk -v package="package:$package_id" '
    { sub(/\r$/, "") }
    ($1 == package || $1 == package ".test") && $2 ~ /^uid:[0-9]+$/ {
        uid = substr($2, 5)
        if (!seen[uid]++) {
            uids = uids (uids == "" ? "" : ",") uid
        }
    }
    END { print uids }
')

if [ -z "$uids" ]; then
    echo "Aftertouch is not installed for the current Android user on the selected device." >&2
    exit 1
fi

exec adb logcat -b all "--uid=$uids" '*:I'
