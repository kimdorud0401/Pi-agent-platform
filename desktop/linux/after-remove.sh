#!/bin/bash
# An upgrade runs this after the new version's after-install.sh ($1 is 1 then): only the last removal (0) undoes what that script did.
[ "$1" = 0 ] || exit 0
app='/opt/${sanitizedProductName}'
if type update-alternatives >/dev/null 2>&1; then update-alternatives --remove '${executable}' "$app/${executable}"; else rm -f '/usr/bin/${executable}'; fi
for f in "$app"/*; do [ -L "$f" ] && case $(readlink "$f") in resources/linux/lib/*) rm -f "$f";; esac; done
rm -rf "$app/resources/linux/share" # what link-libs.sh generated there
rmdir "$app/resources/linux" "$app/resources" "$app" 2>/dev/null
rm -f /usr/share/fonts/magenta-cowork/.uuid # fontconfig leaves this file
rmdir /usr/share/fonts/magenta-cowork 2>/dev/null
exit 0
