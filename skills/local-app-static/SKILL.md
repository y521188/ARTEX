---
name: local-app-static
description: "Read-only static review of a local Electron desktop app: install directory, config, credential file locations, update chain, renderer settings, and local ports. Invoke when the task target_kind is local_app."
---

# Local app static review

Audit an Electron-family install on this machine (Trae, Cursor, Qoder, or the same shape). Read files and the registry. Do not write them, do not start the app, and do not send a request to any host except 127.0.0.1. Do not contact the vendor. Do not print tokens, cookies, private keys, or session files. A credential finding is a path, a size, and a sha256.

If an older ledger or report is attached to the task, read it first. A fact already in it is not a new finding. If today's measurement disagrees, report both.

Each check ends as one of three verdicts: reproduced (you ran it this task), not-reproduced (you saw it in a file and did not run it), or unable (you could not run the check). Not finding a file is not proof the issue is absent.

## The six checks

1. Install directory. List the tree, the Authenticode status of the installer or main binary, and a sha256 of each named binary.
2. Config. Read local settings for risky flags. Quote the key name and the file path.
3. Credential files. Find token, session, pem, and key files. Record path, size, and sha256 only. Do not Get-Content them.
4. Update chain. Read the update URL and the signature check from config. Do not request the URL.
5. Renderer settings. Search packaged and user config for webPreferences, nodeIntegration, and contextIsolation.
6. Local ports and processes. List listeners on 127.0.0.1, ::1, and 0.0.0.0 and the owning process. Do not connect to them except a later cdp-drive observation on 127.0.0.1.

## Evidence shape

Every finding's evidence uses these labels, then report_finding with surface=S, a confidence, and a verdict:

```
command: Get-FileHash -Algorithm SHA256 -Path C:\Path\app.exe
output: SHA256 of app.exe, 12 MB, signature Status=Valid
sha256: <64 hex characters>
```

## Read-only commands

Replace the path with the install directory from the task. These commands do not write.

```powershell
Get-ChildItem -File -Recurse -Path 'C:\Path\App' | Select-Object FullName, Length
Get-FileHash -Algorithm SHA256 -Path 'C:\Path\App\app.exe'
Get-AuthenticodeSignature -FilePath 'C:\Path\App\app.exe' | Select-Object Status, StatusMessage
Select-String -Path 'C:\Path\App\*.json','C:\Path\App\*.js' -Pattern 'webPreferences|nodeIntegration|contextIsolation'
Get-ChildItem -File -Recurse -Path 'C:\Path\App' -Include '*token*','*session*','*.pem','*.key' | ForEach-Object { '{0} {1}' -f $_.FullName, $_.Length; Get-FileHash -Algorithm SHA256 -Path $_.FullName }
Get-NetTCPConnection -State Listen | Where-Object { $_.LocalAddress -in @('127.0.0.1','0.0.0.0','::','::1') } | Select-Object LocalAddress, LocalPort, OwningProcess
```

Registry reads are allowed. Registry writes are not. Read the uninstall key and any update URL, and do not request that URL.

## Reverse slice

When the task names a binary and an address range, use the ghidra skill. If ghidra_status says the sidecar is not configured, call block_on_human and ask the person to start the Ghidra overlay (`docker compose -f docker-compose.yml -f docker-compose.ghidra.yml up -d`). Do not invent decompiler output. After analysis, keep functions whose address is inside the named range, decompile those, and write one text file the next step can search. The file is a slice, not a verdict.

## When you must stop

A click, a login, a file the person has to change, or a debug port that is not open is not your action. Call block_on_human with the one thing they should do and the file or screenshot they should send back. Then stop.
