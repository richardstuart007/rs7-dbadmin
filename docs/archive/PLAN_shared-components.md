# PLAN_shared-components — rs7-dbadmin

## Title
Replace raw native controls with rs7-shared components

## Plan

Update 2026-12-11: rs7-shared is NOT changing (no new checkbox / radio group / selectable list).
Use the components it already has. The #reinstall step is dropped.

| file:line | raw control now | replacement |
|---|---|---|
| src/components/CopyTableConn.tsx:518 | `<input type='checkbox'>` select-all in table header (allSelected / toggleAll) | `MyToggle` (inputName `copy_select_all`) |
| src/components/CopyTableConn.tsx:563 | `<input type='checkbox'>` per table row (selectedTables.has(r.table) / toggleTable) | `MyToggle` (inputName `copy_select_${r.table}`) |
| src/components/SchemaSyncConn.tsx:267 | `<input type='radio' name='compareMode'>` value 'db' | `MyTab variant='pill' active={compareMode === 'db'}` "Target DB" |
| src/components/SchemaSyncConn.tsx:277 | `<input type='radio' name='compareMode'>` value 'file' | `MyTab variant='pill' active={compareMode === 'file'}` "scripts/schema.sql" |
| src/components/CreateSQLConn.tsx:91 | `<button>` "All Tables" row (`__all__`), highlighted when selected | `MyTab variant='pill' active=…` + overrideClass full-width left-aligned row |
| src/components/CreateSQLConn.tsx:100 | `<button>` per table row, highlighted when selected | `MyTab variant='pill' active=…` per row + same overrideClass |

- [x] 1. ~~#reinstall~~ — dropped (rs7-shared not changing)
- [x] 2. Read installed rs7-shared MyTab / MyToggle source for props
- [x] 3. CopyTableConn.tsx: both checkboxes → MyToggle
- [x] 4. SchemaSyncConn.tsx: both radios → MyTab pill
- [x] 5. CreateSQLConn.tsx: picker buttons → MyTab per row
- [x] 6. npx tsc --noEmit clean
- [x] 7. STOP: user tests against a LOCAL connection only — all tests pass (2026-12-11)
- [x] 8. STOP: wait for #commit

Behaviour stays identical; only the controls change.

## Changes
- CopyTableConn.tsx — select-all and per-row `<input type='checkbox'>` → `MyToggle` (inputName `copy_select_all` / `copy_select_${r.table}`; `disabled` passed through on select-all). Toggles use MyToggle's default size (w-11 h-6), so table rows are a little taller.
- SchemaSyncConn.tsx — two `compareMode` radios → two `MyTab variant='pill'` (`isModeDb` / `isModeFile` computed above the JSX), each calling `handleModeChange` as before.
- CreateSQLConn.tsx — "All Tables" + per-table `<button>` rows → `MyTab variant='pill'`; `pillActiveClass`/`pillInactiveClass` set to the rows' previous classes (module constants), `overrideClass` = `w-full truncate hover:bg-blue-50`; `isAllSelected` / `tableRows` computed above the JSX.
- npx tsc --noEmit: clean. Grep of src/ for `<input|<button|<select|<textarea`: none left.

## Testing
Against a LOCAL connection only:
- [x] Copy Tables: Load Tables, then the select-all toggle selects every selectable row and clears them again; it is disabled when no rows are selectable
- [x] Copy Tables: individual row toggles select/deselect one table; the Copy/Backup counts follow; Target Only rows have no toggle
- [x] Schema Sync: "Target DB" pill is active by default and shows the Target picker; Compare Schemas works
- [x] Schema Sync: "scripts/schema.sql" pill switches mode (Target picker hidden, Overwrite schema.sql shown, result cleared); Compare works
- [x] Create SQL: Generate, then "All Tables" shows all DDL and is highlighted; clicking one table shows only its DDL and highlights that row
