#!/bin/bash
# electron-builder fills in the two names in braces. Nothing here needs the network or another package.
app='/opt/${sanitizedProductName}'
if type update-alternatives >/dev/null 2>&1; then
  update-alternatives --install '/usr/bin/${executable}' '${executable}' "$app/${executable}" 100 || ln -sf "$app/${executable}" '/usr/bin/${executable}'
else
  ln -sf "$app/${executable}" '/usr/bin/${executable}'
fi
# The SUID sandbox helper only where user namespaces do not work.
if { [ -L /proc/self/ns/user ] && unshare --user true; } 2>/dev/null; then chmod 0755 "$app/chrome-sandbox"; else chmod 4755 "$app/chrome-sandbox"; fi
sh "$app/resources/linux/link-libs.sh" || true
if type update-desktop-database >/dev/null 2>&1; then update-desktop-database /usr/share/applications || true; fi
if type fc-cache >/dev/null 2>&1; then fc-cache /usr/share/fonts/magenta-cowork || true; fi
exit 0
