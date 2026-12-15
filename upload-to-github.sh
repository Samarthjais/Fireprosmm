#!/usr/bin/env bash
set -euo pipefail

# StarproSMM GitHub Upload Script
# Usage: ./upload-to-github.sh [repo-name] [public|private]

REPO_NAME="${1:-starprosmm}"
VISIBILITY="${2:-public}"

cd "$(dirname "$0")"

if [ ! -d ".git" ]; then
  git init -b main
fi

git add .
if ! git diff --cached --quiet; then
  git commit -m "Initial commit: StarproSMM website and panel"
fi

if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
  gh repo create "$REPO_NAME" "--$VISIBILITY" --source=. --remote=origin --push
else
  echo "Set your GitHub remote URL and push:"
  echo "  git remote add origin https://github.com/YOUR_USERNAME/$REPO_NAME.git"
  echo "  git push -u origin main"
fi
