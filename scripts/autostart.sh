#!/bin/zsh
# Tự chạy TAKI ONE trên máy Mac (LaunchAgent của người dùng, không cần quyền admin):
#  - vn.taki.one.up      : bật khi đăng nhập máy + cứ 120 giây chạy lại up.mjs (hệ nào chết thì bật lại, hệ đang chạy bỏ qua)
#  - vn.taki.one.backup  : 02:00 mỗi ngày sao lưu vào ~/TAKI-ONE-backups (giữ 14 bản)
# Dùng: zsh scripts/autostart.sh install | uninstall | status
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LA="$HOME/Library/LaunchAgents"
NODE="$(command -v node)"
PATHV="$(dirname "$NODE"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/Applications/Docker.app/Contents/Resources/bin"
mkdir -p "$ROOT/.data/logs"
plist() { # $1 label, $2 script, $3 extra xml
cat > "$LA/$1.plist" <<XML
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$1</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$ROOT/scripts/$2</string></array>
  <key>WorkingDirectory</key><string>$ROOT</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$PATHV</string><key>HOME</key><string>$HOME</string></dict>
  <key>StandardOutPath</key><string>$ROOT/.data/logs/$1.log</string>
  <key>StandardErrorPath</key><string>$ROOT/.data/logs/$1.log</string>
  $3
</dict></plist>
XML
}
case "${1:-status}" in
  install)
    mkdir -p "$LA"
    plist vn.taki.one.up up.mjs "<key>RunAtLoad</key><true/><key>StartInterval</key><integer>120</integer>"
    plist vn.taki.one.backup backup.mjs "<key>StartCalendarInterval</key><dict><key>Hour</key><integer>2</integer><key>Minute</key><integer>0</integer></dict>"
    for l in vn.taki.one.up vn.taki.one.backup; do launchctl bootout "gui/$(id -u)/$l" 2>/dev/null || true; launchctl bootstrap "gui/$(id -u)" "$LA/$l.plist"; done
    echo "Đã cài: TAKI ONE tự bật khi đăng nhập, tự cứu mỗi 2 phút, sao lưu 02:00. Gỡ: zsh scripts/autostart.sh uninstall";;
  uninstall)
    for l in vn.taki.one.up vn.taki.one.backup; do launchctl bootout "gui/$(id -u)/$l" 2>/dev/null || true; rm -f "$LA/$l.plist"; done
    echo "Đã gỡ tự chạy (các hệ đang chạy vẫn giữ nguyên; tắt: npm run down).";;
  status)
    for l in vn.taki.one.up vn.taki.one.backup; do launchctl print "gui/$(id -u)/$l" >/dev/null 2>&1 && echo "$l: đang cài" || echo "$l: chưa cài"; done;;
esac
