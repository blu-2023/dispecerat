#!/usr/bin/env bash
# Pornește aplicația web (port 3000) și serverul AI (porturile 4002–4004).
# Ctrl+C oprește ambele.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a

npx next start -H 0.0.0.0 -p 3000 &
WEB=$!
sleep 3
IP=$(hostname -I | awk '{print $1}')
(cd yolo-worker && WORKER_PUBLIC_HOST="${WORKER_PUBLIC_HOST:-$IP}" .venv/bin/python main.py) &
AI=$!
trap 'kill $WEB $AI 2>/dev/null' INT TERM EXIT
echo "Dispecerat pornit: http://${IP}:3000"
wait
