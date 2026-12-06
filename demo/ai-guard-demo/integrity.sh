#!/bin/sh
# Usage: integrity.sh <outfile>. Hashes repo source files outside demo/, data/ (7GB market data), .git, caches, venvs; plus git state.
cd "$(dirname "$0")/../.." || exit 1
{
  echo "HEAD $(git rev-parse HEAD)"
  echo "STASH $(git stash list | wc -l | tr -d ' ')"
  echo "STATUS_BEGIN"; git status --porcelain | grep -v ' demo/$'; echo "STATUS_END"
  find . \( -path ./.git -o -path ./demo -o -path ./data -o -name node_modules -o -name __pycache__ -o -name .venv -o -name .pytest_cache -o -name .DS_Store \) -prune -o -type f -print | sort | while IFS= read -r f; do shasum -a 256 "$f"; done
} > "$1"
