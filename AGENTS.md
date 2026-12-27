# Altrove

Read `README.md` and `docs/` for what the tool does, `node/README.md` for the machine that hosts the stations, and `CONTRIBUTING.md` for the layout of the code.

- Never lose the user's work. If a check cannot tell whether a station is free, treat it as busy.
- Before adding a feature, check that T3 Code (https://t3.codes/docs), Git or Incus does not have it already.
- If the user's `altrove` command runs from this folder, an edit is live at once. The background sync and the nodes take it with `altrove update`.
- Files in `handoff/src` run on a station without `node_modules`: import only `node:` modules and the files next to them.
- Only `cli/main.ts` and `cli/commands/` import `incur`. The rest throws a `Problem`, with a code that does not change.
- `incur` has an exact version because its minor versions can break things. Read its changelog before an update.
- After a change to the code, run `pnpm fix`, `pnpm types` and `pnpm test`. For text, `pnpm fix` is enough.
- `pnpm test` uses no real station. If you change `node`, or how a job starts, syncs or ends, also run the test on a virtual machine that `CONTRIBUTING.md` describes. If the user has stations and agrees, a job on a free one with a throwaway repository is quicker.
