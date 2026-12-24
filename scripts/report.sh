#!/usr/bin/env bash
# What the review of a declaration reads (job summary of a pull request): the version and
# commit against main's, the actions of actions.yaml with their five facts, the files of the
# archive with their size.
#
#   scripts/report.sh <id> <work dir> <base sha>
set -euo pipefail
id="$1"; work="$2"; base="$3"
dir="$work/out/$id"
echo
echo "### \`$id\`"
before="$(git show "$base:catalog/$id.yaml" 2>/dev/null || true)"
if [ -z "$before" ]; then echo "New in the catalog."; else
  echo "Before:"; echo '```yaml'; echo "$before"; echo '```'
fi
echo "Now:"; echo '```yaml'; cat "catalog/$id.yaml"; echo '```'
echo "Actions (actions.yaml), with their five facts:"
echo '```'
# An action's facts are a flow mapping, on the line of `facts:`, on the next one, or spread
# over several lines up to its closing brace.
awk '
  /^  - id: / { id = $3 }
  /^    facts:/ {
    f = $0; sub(/^ *facts: */, "", f)
    while (f !~ /\}/ && (getline line) > 0) { sub(/^ */, "", line); f = f " " line }
    gsub(/[{}]/, "", f); gsub(/ +/, " ", f); sub(/^ /, "", f); sub(/,? *$/, "", f)
    print id "  " f
  }
' "$dir/actions.yaml"
echo '```'
echo "Files of the archive:"
echo '```'
(cd "$dir" && find . -type f -printf '%s\t%p\n' | sort -k2)
echo '```'
echo "Review actions.yaml, toolActions and parts() of the declared commit: a call whose parts name a read for a write is a refusal, and no credential may ask read-write for tools that only read."
