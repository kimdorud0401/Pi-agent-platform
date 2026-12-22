#!/bin/sh
# Gives the app the system libraries this PC lacks: a link in the app folder (the app's own library path, searched first) to the copy in resources/linux/lib.
# A library the PC has is left to the PC, so its input method, theme and security updates apply. Run by the package after an install or upgrade;
# run it again as root after removing or installing desktop packages:  sudo "/opt/MAGENTA Cowork/resources/linux/link-libs.sh"
# usage: link-libs.sh [--remove]
here=$(dirname "$(readlink -f "$0")")
app=$(dirname "$(dirname "$here")")
for f in "$app"/*; do
  [ -L "$f" ] && case $(readlink "$f") in resources/linux/lib/*) rm -f "$f";; esac
done
share=$here/share
rm -f "$share/glib-2.0/schemas/gschemas.compiled"
for f in "$share"/mime/*; do [ "${f##*/}" = packages ] || rm -rf "$f"; done
[ "$1" = --remove ] && exit 0

# "libfoo.so.1 (libc6,x86-64) => /lib64/libfoo.so.1"
have=" $(PATH="$PATH:/sbin:/usr/sbin" ldconfig -p | sed -n 's/^[[:space:]]*\([^ ]*\) (.*x86-64.*/\1/p' | tr '\n' ' ')"
has() { case $have in *" $1 "*) return 0;; esac; return 1; }
# NSS changes its internal interfaces between releases: all of it from the PC or all of it from here.
nss=1; for n in libnss3.so libnssutil3.so libsmime3.so libssl3.so libsoftokn3.so libnspr4.so libplc4.so libplds4.so; do has $n || nss=0; done
for f in "$here"/lib/*; do
  n=${f##*/}
  case $n in
    libnss3.so|libnssutil3.so|libsmime3.so|libssl3.so|libsoftokn3.so|libfreebl3.so|libfreeblpriv3.so|libnspr4.so|libplc4.so|libplds4.so) [ $nss = 1 ] && continue;;
    *) has "$n" && continue;;
  esac
  ln -s "resources/linux/lib/$n" "$app/$n"
done
# GTK's file dialog ends the program without its settings schema and the MIME database; a PC with the GTK package has both.
if ! has libgtk-3.so.0; then
  glib-compile-schemas "$share/glib-2.0/schemas"
  "$here/libexec/update-mime-database" "$share/mime" >/dev/null 2>&1 # its note about the search path does not apply: the app adds the folder
fi
exit 0
