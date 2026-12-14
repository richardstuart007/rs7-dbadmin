# PLAN_rs7-production — rs7-dbadmin

## Title
rs7 production move — production labels and Production notes

## Plan
- [x] Step 2 — connections.json: change only the four production `label` values to match the Local labels (rs7-chess, rs7-chess_masters, rs7-bridgeschool, rs7-bridge-tracker → "<key> Production"). Nothing else changes. Validate the JSON; confirm `git check-ignore connections.json`. List any code/doc that shows or compares these label strings.
- [x] Step 3 — .claude/CLAUDE.md: add a `## Production` section (local only; each key's production host + database name, no secrets; rs7-bridge-tracker prod filled by the "Copy rs7-bridge-tracker: local → prod" button; infostore and bristol-house have no production entry yet).
- [x] Step 4 — STOP: user checks the connection picker shows the new labels and a Local connection still works; wait for #commit.

## Changes
### connections.json (git-ignored, not committed)
- Production labels only: "chess Production" → "rs7-chess Production", "chess masters Production" → "rs7-chess_masters Production", "next-bridgeschool Production" → "rs7-bridgeschool Production", "next-bridge Production" → "rs7-bridge-tracker Production". Each label was replaced once, as text, so the formatting is unchanged. The JSON parses. `git check-ignore connections.json` → still ignored.
- No code or doc compares these label strings. Labels are read from connections.json and shown in the pickers, dialogs and Bridge Tracker → Prod tab, and passed to logging. The promote tab finds its connections by key, not label.

### .claude/CLAUDE.md
- New `## Production` section: local only; each key's production host and database name; the bridge-tracker prod copy button; infostore and bristol-house have no production entry yet.

## Testing
- [ ] Copy Tables: the connection picker shows "rs7-chess Production", "rs7-chess_masters Production", "rs7-bridgeschool Production", "rs7-bridge-tracker Production" (and the Local labels as before)
- [ ] Choose a Local connection (e.g. rs7-chess Local) and confirm its tables load as before
- [ ] Bridge Tracker → Prod tab shows "rs7-bridge-tracker Production" as the target (do not press Check / Copy)
