#!/usr/bin/env bash
# Instalare server Dispecerat (Ubuntu 22.04 / 24.04), versiune de test.
# Rulează din folderul aplicației:  bash deploy/instaleaza-server.sh
set -euo pipefail
cd "$(dirname "$0")/.."

need() { command -v "$1" >/dev/null || { echo "Lipsește $1. $2"; exit 1; }; }
need node "Instalează Node.js 20 sau mai nou: https://nodejs.org (sau: sudo apt install nodejs npm)"
need python3 "sudo apt install python3 python3-venv"
need ffmpeg "sudo apt install ffmpeg"
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
[ "$NODE_MAJOR" -ge 20 ] || { echo "Node.js $NODE_MAJOR e prea vechi, trebuie 20+"; exit 1; }

if [ ! -f .env ]; then
  IP=$(hostname -I | awk '{print $1}')
  cat > .env <<ENV
DATABASE_URL="file:./dev.db"
NEXTAUTH_URL="http://${IP}:3000"
NEXTAUTH_SECRET="$(openssl rand -hex 32)"
YOLO_INGEST_TOKEN="$(openssl rand -hex 16)"
WEB_BASE_URL="http://127.0.0.1:3000"
TZ="Europe/Bucharest"
ENV
  echo "Am creat .env (adresa serverului: http://${IP}:3000)."
fi

echo "== Aplicația web =="
npm ci
npx prisma db push
npx prisma generate
npm run seed || true
npm run build

echo "== Serverul AI (YOLO) =="
python3 -m venv yolo-worker/.venv
yolo-worker/.venv/bin/pip install --upgrade pip
if command -v nvidia-smi >/dev/null; then
  echo "Placă NVIDIA găsită: instalez PyTorch cu CUDA."
  yolo-worker/.venv/bin/pip install torch torchvision --index-url https://download.pytorch.org/whl/cu124
fi
yolo-worker/.venv/bin/pip install -r yolo-worker/requirements.txt

echo
echo "Gata. Pornește cu:  bash deploy/porneste-server.sh"
echo "Token-ul pentru PC-uri (YOLO_INGEST_TOKEN) e în .env."
