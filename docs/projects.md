# Projects

Most projects need no configuration. If yours needs more, say it in a `.altrove.json` at the top of the repository, so that everybody who clones it gets the same stations:

```json
{
  "registries": { "@example": "https://npm.example.com" },
  "rules": "station/rules.md",
  "image": "station"
}
```

| Key                                                 | Meaning                                                                             |
| --------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [`registries`](#private-npm-packages)               | Private npm registries, by scope                                                    |
| [`rules`](#rules-for-the-agents)                    | File with rules for the agents                                                      |
| [`image`](#slow-installs)                           | Folder that prepares the stations                                                   |
| `base`                                              | Branch that new work starts from. Without it, the default branch of the remote      |
| `workspace`                                         | Folder of the project on the station. Without it, `/home/ubuntu/code/` and the name |
| [`repos`, `from`](#several-repositories-in-one-job) | For a folder of several repositories                                                |

Every key is optional. `registries`, `rules` and `image` are read from the last commit, so commit the file and what it names before you start a job. `altrove job` refuses if a `.altrove.json` with one of them has uncommitted changes.

Altrove runs nothing of a project on your computer: only on the station, and in a container of the node when it builds an image.

## Private npm packages

`registries` gives the address of the private registry for each scope, such as `@example`. The first job asks for a token in the terminal and keeps it on your computer: in the Keychain on a Mac, on Linux in a file that only you can read. Use a read-only token, because the agents can read it too.

Each station gets only the tokens of the project of its job, and loses them when the job ends. Any project can name any registry, so `altrove` asks before it uses a token for a new project. `altrove login` changes a token. Run it before the first job if you start that from T3 Code or from the menu bar app, where there is no terminal to ask in.

## Rules for the agents

`rules` is a Markdown file with what the agents must know only on a station. What is true everywhere belongs in the `AGENTS.md` of the project. Your own rules, for the stations of every project, go in `~/.config/altrove/rules.md`.

Altrove writes both, between two marks, in the files that Claude Code, Codex and Antigravity read when they start. What you or an agent wrote outside the marks stays.

## Slow installs

`image` is a folder with a `setup.sh`, for what takes minutes to install and is the same for every job, such as system packages, browsers or Docker images. The script runs once, in a clean container, as a normal user that can use `sudo`, with the project in the current folder. The node saves the result, and the stations start from it.

- Each group of stations has an image of its own on each node. The first job waits for it, usually some minutes. When the folder changes, or a lockfile at the top of the repository, the next job still starts from the previous image while the node builds the new one.
- The node also rebuilds it at night when its base image changes, and deletes it when no job has used it for a month.
- A `job.sh` in the same folder runs at the start of every job, again with the project in the current folder, `/opt/station/project`. It must be quick when there is nothing to do. If it fails, the job does not start.

A build has 6 GiB of memory and 20 GiB of disk. To change that, write it like this:

```json
{ "image": { "recipe": "station", "memory": 8, "disk": 40 } }
```

The image is not saved if a key, a token or a `.env` file is found in it. If a build makes keys that can stay, such as for a local certificate, add `"allow"` with a list of regular expressions that match the lines of the error.

## Several repositories in one job

Put a `.altrove.json` in the folder that contains them:

```json
{
  "repos": {
    "api": {},
    "web": { "base": "develop" }
  }
}
```

A job then links all of them, in one folder on your computer. `--only api` links only that one, and can be repeated. `--base web=main` changes where one of them starts. A job takes 50 repositories at most.

If the stations need more, and the folder is not a repository itself, `"from": "api"` takes `registries`, `rules` and `image` from the `.altrove.json` of `api`.
