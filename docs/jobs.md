# Jobs

A job assigns a free station to one branch of a project, until you run `altrove done`.

## Start a job

Run `altrove job <branch>` inside a repository. It takes a free station and creates the branch from the default one of `origin`. On your computer, the branch is in a new worktree next to the repository, such as `my-app.dev-1`. Without a remote called `origin`, the branch starts from the one that you are on. If the branch already exists, on your computer or on `origin`, the job continues it. `--base` starts a new branch from another one.

Stations whose names differ only in the number, such as `work-1` and `work-2`, are the group `work`. If you have several groups, add `--on work`, or the name of one station, the first time you use a project. The project remembers its group, so work for different clients stays apart.

The code comes from your computer, so a station needs no access to GitHub or GitLab. The station keeps a copy of the repository and the caches of package managers, so later jobs only download what is new.

In T3 Code, a job has the same project as on your computer, with the same name. When you start a thread, choose the station in **Run on**. On a Mac you can also [start the job from T3 Code](mac.md#start-a-job-from-t3-code).

### Dependencies

Altrove installs them in the background, based on the files of the project: Node.js, Python, Go, Rust and Ruby. PHP needs an [image](projects.md#slow-installs) with Composer. Tool versions come from [mise](https://mise.jdx.dev). If the project's `t3.json` has a script marked `runOnWorktreeCreate`, it runs in place of these installs, once the tool versions are ready. Containers of a `compose.yaml` don't start by themselves.

`altrove job` does not wait for these installs. If one fails, the background sync sends a notification. `altrove wait` waits for them, and fails with the end of the log if one of them failed.

## Run and open things

To run something on the station yourself, go to the folder of the job on your computer:

```sh
cd ~/code/my-app.dev-1
altrove run pnpm dev
```

The command runs in the matching folder of the station. `altrove done` refuses while the command is running, because what it writes last would be lost. With `--discard` it goes ahead anyway.

To open the page on your computer:

```sh
altrove forward 3000      # port 3000 of the station is at http://localhost:3000
```

If that port is in use on your computer, Altrove takes the next free one and prints the address. It works until the job ends. **Forwarded ports** in T3 Code's command palette does the same, but only by hand, while a script or an agent on your computer can run the command.

To try what an agent built, open its server from the thread's **Servers** list in T3 Code. [Browser on a remote environment](https://t3.codes/docs/remote-access#browser-on-a-remote-environment) says how to use your own browser or your phone. The agent is told to leave the server running and to end its last message with what to try, what it checked and the decision it needs from you.

## End a job

`altrove done` first checks that your computer holds all the work, and refuses if there are changes you have not committed. `--discard` throws those away and leaves a copy in the repository.

- The worktree of the job is removed, with the files in it that Git ignores, such as `node_modules`.
- `.env` files that are not in a commit stop `altrove done`, also with `--discard`: move them first.
- A branch that you already had stays. One that the job created stays if it has commits that no remote has, and so do the other branches that the agent made.
- In T3 Code, the threads of the job are settled, and its project on the station is archived until the next job.

## How the sync works

Work moves with Git: commits, staged content, uncommitted edits and new files. Your version goes to the station about a second after you save, or when the agent's turn ends if one is running. The agent's version comes back when its turn ends.

A message sent right after a save waits until that version has arrived. If your computer goes offline before it does, the agent says so once instead of working on the old version. Send the message again to go on without the edits. This uses the hooks of Claude Code, Codex and Antigravity.

Files ignored by Git never travel, and neither do `.env` files that are not in a commit. Git hooks don't run during a sync.

`altrove sync` syncs now, and `altrove log` shows what the background sync did last.

### Conflicts

If you and the agent changed the same lines, nothing is touched and you get a notification. `altrove sync` shows the files and the command to compare the two versions. Edit your version in the worktree until it is right, then run `altrove resolve`: it keeps your lines where the two collide, and everything else from both sides. If both sides have new commits, yours stay on the branch and the agent's get a branch of their own.

### Signatures

Commits made on a station have the name and email that Git uses for the project on your computer, but they are not signed. `altrove sign` signs the ones on your branch that no remote has yet. Run it in the folder of the job, before `altrove done`. The repository needs at least one branch fetched from a remote.

## Work on a station without a job

To use a station by hand, with `ssh` or from T3 Code, put it on hold first:

```sh
altrove hold dev-1
```

`altrove list` then shows it as `held` on all your computers, and no job takes it. Nothing syncs with your computer: push your work, or copy it. The station must have no job, but you can hold one where you are already working by hand.

`altrove done dev-1` frees the station and empties it. It refuses if the station is off, if an agent is working or has queued messages, or if it finds repositories with work to save, files in the home folder, or containers and volumes that you made. Save or delete them on the station: `--discard` has no effect here.

Without a hold, `altrove list` shows the station as free. A new job still makes the same check, and takes the next free station if this one has work. But the check does not see packages that you installed or files in `/tmp`: they can disappear at any time, because free stations also get new images at night, or still be there in the next job.

## Scripts and agents

An agent on your computer uses the same commands as you. In a terminal `altrove` prints text. In a pipe, which is how agents run it, it prints the same result as data. `--json` gives JSON everywhere, and `altrove <command> --schema` describes the options and the result.

An error has a `code` that stays the same when the message changes, and often the command to run next. The exit code is `3` for a conflict that needs your decision and `1` for any other error.
