# T3 Code and the Mac

On a Mac you can start a job without a terminal, from T3 Code or from the menu bar app.

## Start a job from T3 Code

The background sync must be running. In T3 Code, open the project's **Run on** menu, choose **Add to another machine** and pick a free station. A window on your Mac asks for the name of the branch. With the menu bar app, you can also choose an existing branch, or where a new one starts. You can write your message while the job starts, and send it when it is ready.

- On the station, the job uses the folder that the dialog shows, such as `~/my-app`. `altrove job` uses `~/code/my-app` there by default.
- The first job of a project ties it to the group of the station that you chose, and the window says so.
- If the project already uses another group of stations, T3 shows an error and nothing starts. To move the project, use `altrove job` with `--on`.
- Uncheck the `.env` files in the dialog unless the agent needs them. `altrove done` refuses to end the job until you move them out of the station.
- If the repository belongs to a [folder of several](projects.md#several-repositories-in-one-job), the job takes only that repository.
- If the job does not start, for example because the station is busy, T3 shows the reason and a **Retry** button.
- If you cancel in T3 while the job is starting, the job ends.
- With several Macs, the window opens on the one that connected to the station last, usually the one that you woke up last. From the others, use the menu bar app or `altrove job`.

If the station has to switch or update its image for the project, its T3 restarts. A notification on your Mac then says when the job is ready, or why it did not start. The files that you selected in the dialog are not copied.

If your Mac is not connected to the station, for example while it sleeps, or if the station is [on hold](jobs.md#work-on-a-station-without-a-job), T3 clones from the remote as on any other machine. That clone is not a job, and nothing syncs.

## The menu bar app

It shows what each station is doing, and its conflicts. You can start and end jobs, open the folder of a job in the Finder or in an editor, and restart the background sync if it stopped. The notifications of Altrove come from the app too.

It needs macOS 14 or later, and the [background sync](../README.md#get-started) on the same Mac. The app is not in the npm package:

1. Download [Altrove.zip](https://github.com/dan5py/altrove/releases/latest/download/Altrove.zip) and open it.
2. Move Altrove to the Applications folder. If you had built it yourself, quit that one and remove it from `~/Applications`.
3. Open it once, so that `altrove` finds it, and allow the notifications.

The app does not update itself. After you update `altrove`, quit the app and repeat these steps. To build it yourself, see [Contributing](../CONTRIBUTING.md#build-the-menu-bar-app).

### What the icon shows

The rock is an outline when no station has a job, and filled when one does. If something needs you, a sign next to the rock shows the most urgent thing:

| Sign                    | Meaning                                                                                                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Orange pause            | The background sync has stopped                                                                                                                                                |
| Orange exclamation mark | A conflict, a failed sync or install, a job interrupted while starting, a failed reset, a station that is not empty and has no job on this Mac, or a node that does not answer |
| Blue speech bubble      | An agent is waiting for an answer or a permission in T3 Code                                                                                                                   |
| Green dot               | The agents have finished, and there are files to commit                                                                                                                        |

Open the panel to see which station it is.

### Start a job from the app

Press **+** next to a free station. Choose the project and the branch, as with `altrove job`. A project of several repositories starts with all of them.

The menu lists the projects tied to the group of the station. **Other projects in T3 Code** has the ones that are tied to no group yet, by folder: their first job ties them to this one. Projects tied to other groups are not listed.
