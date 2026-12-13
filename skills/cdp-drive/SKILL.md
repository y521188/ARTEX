---
name: cdp-drive
description: "Observe a locally started Electron app through the Chrome DevTools port on 127.0.0.1: count dialogs, hash the visible text, and save a screenshot. The person performs every click and file change. Invoke for a local_app dynamic check."
---

# CDP observation

This skill watches a desktop app the person already started with a debug port bound to 127.0.0.1. It does not click, type, navigate, or change the page. It does not connect to any host except 127.0.0.1 or localhost.

The person does the GUI action and any workspace-file change. You only take a before snapshot and an after snapshot, then compare them.

## When the port is closed

Do not hunt for another port and do not add debugging flags yourself. Call block_on_human. Ask the person to start the app with remote debugging on 127.0.0.1 and to reply with the port number. Example of what you ask them to run, which you do not run:

```
app.exe --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1
```

## Snapshots

From the task work directory:

```
node skills/cdp-drive/observe.mjs --port 9222 --out before
```

Ask the person to do the one change under test (for example, save a workspace file). Then:

```
node skills/cdp-drive/observe.mjs --port 9222 --out after
```

Each run writes `<out>.json` and `<out>.png`. The JSON has `dialogs`, `textLength`, and `textHash`. It does not contain the page text.

## How to conclude

Compare the two JSON files and keep both screenshots.

- reproduced: both snapshots succeeded, and the dialog count and text hash say what the goal asked (for example dialogs stayed 0 across the person's file change).
- not-reproduced: the snapshots succeeded and do not show that result.
- unable: the port was closed, the script failed, or the person did not send the change. Say which.

Report with surface=D. Evidence includes the two commands, a one-line output summary, and a sha256 of the screenshot or the JSON file. Do not claim a missing confirmation dialog from a failed connection.
