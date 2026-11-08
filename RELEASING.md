# Releasing Project Nova

The launcher ships as a single NSIS installer that carries everything a player needs, and updates
itself from GitHub Releases. This is the whole process.

---

## Where updates come from

Already configured — `Launcher/src-tauri/tauri.conf.json`:

```json
"endpoints": ["https://github.com/JustAdev742/Project-Jovian/releases/latest/download/latest.json"]
```

The launcher checks that on startup. If no release exists yet it finds nothing and carries on
quietly; it does not error.

## ⚠ Guard the signing key

The updater keypair lives **outside the project on purpose**, so it can never be committed:

```
C:\Users\Admin\.nova-updater\nova-updater.key       <- PRIVATE. Never share, never commit.
C:\Users\Admin\.nova-updater\nova-updater.key.pub   <- public half, already in tauri.conf.json
```

**Back that private key up somewhere safe.** If you lose it you cannot sign updates any more, and
every existing install will refuse them — the only way out is telling everyone to reinstall by hand.
The public key baked into the app is what makes that refusal happen, and that is the point: nobody
who does not hold your private key can push code to your players.

---

## Cutting a release

### 1. Bump the version

`Launcher/src-tauri/tauri.conf.json` → `package.version`. The updater compares this against the
version in `latest.json`, so **it must go up** or clients will not take the update.

### 2. Refresh the bundled payload

**The backend is scripted — do not do it by hand.**

```bash
node tools/stage-backend.mjs
```

This compiles `Main backend` and replaces `resources/Backend-Coordinator/dist`, then refuses to
finish if an expected module is missing or if a database, log, `.env` or private key has found its
way into the payload.

> **Why it is a script.** This used to be a manual copy step in this table, and between 2026-08-01
> and 2026-09-05 nobody performed it — so releases 1.5.1 through 1.5.9 all shipped a 1 August
> backend. `main.rs` prefers `dist/` over sources, so that stale copy is what an installed launcher
> actually ran. It was missing the whole diagnostics subsystem, the 38 latent client routes, and
> **three P1 security fixes that KNOWN_ISSUES.md recorded as FIXED** (`unauth-route-families`,
> `mcp-unauth-mutation`, `logs-serve-live-bearer-tokens`). They were fixed in source, and live on
> the coordinator — which runs `tsx src/` — but had never reached a player's machine.
>
> Verify before building, and wire this into CI if it ever exists:
> ```bash
> node tools/stage-backend.mjs --check   # exit 1 if the payload is behind the source
> ```

**The doctor is staged too.** Every launcher runs `nova-doctor live` from its own copy under
`resources/doctor/` (1.9.4 and later), so a doctor change only reaches players through this step:

```bash
node tools/stage-doctor.mjs            # copies doctor/{nova-doctor.mjs,lib,modules,rules} (.mjs only)
node tools/stage-doctor.mjs --check    # exit 1 on a MISSING, STALE or EXTRA file
```

`nova-doctor verify` runs all four `--check` gates, and its scanner reports a stale one as a finding.

**Cobalt is scripted too, and for the same reason.**

```bash
cd Launcher/cobalt && ./build.ps1        # produces cobalt/x64/Release/Cobalt.dll
cd ../.. && node tools/stage-cobalt.mjs  # copy it everywhere that actually loads one
```

> **Why it is a script.** `build.ps1 -Deploy` copied the DLL to `target/release` and `target/debug`
> only — **not** to `resources/`, which is what `tauri.conf.json` bundles and what an installed
> launcher loads. And `carter.rs` asks `beside_exe("Cobalt.dll")` FIRST, so the build output is the
> one copy guaranteed *not* to be used.
>
> Measured 2026-09-06: **three different Cobalt builds were live in the tree at once**, and the one a
> dev-tree launcher loaded first was from **25 July** — six weeks stale.
>
> ```
> a62d20cc  2026-09-06  cobalt/x64/Release/         just built, loaded by nobody
> 22c87f01  2026-09-05  src-tauri/resources/        what 1.6.0 shipped
> 84622a61  2026-07-25  src-tauri/target/release/   what a dev launcher actually loaded
> ```
>
> Verify before building:
> ```bash
> node tools/stage-cobalt.mjs --check   # exit 1 if any consumed copy differs from the build
> node tools/stage-cobalt.mjs reboot --check   # the SAME check for Project Reboot.dll
> ```

**Run all three `--check` commands before every release.** They are the only things standing between
"fixed in source" and "fixed on a player's machine", and this project has now been caught by that
gap three times, in three different components: the backend payload, Cobalt, and Project Reboot.
The remaining artefacts are still manual. Copy them into `Launcher/src-tauri/resources/`:

| Goes to | From |
|---|---|
| ~~`resources/Project Reboot.dll`~~ | **scripted: `node tools/stage-cobalt.mjs reboot`** — built from `Project-Reboot-DLL/` in this repo, never the out-of-repo `backends/_extracted` tree (KNOWN_ISSUES `reboot-authoritative-tree-was-not-the-one-referenced`) |
| ~~`resources/Cobalt.dll`~~ | **scripted: `node tools/stage-cobalt.mjs`** |
| ~~`resources/Backend-Coordinator/dist`~~ | **scripted above — do not copy by hand** |
| ~~`resources/nova-proxy/`~~ | **scripted: `node tools/stage-proxy.mjs`** (`--check` before every release). It was the fourth component caught by the gap: on 2026-11-08 the shipped proxy lacked the `diagnostics/local` and `/pending` local routes the source had, so in-game diagnostics went to the coordinator unattributed. node_modules stays installed in the payload (`npm ci` there). |
| `resources/node/node.exe` | your installed Node |

`Backend-Coordinator/node_modules` is a **production-only** install:

```bash
cd Launcher/src-tauri/resources/Backend-Coordinator && npm ci --omit=dev
```

> **Never ship `data/`, `certs/`, `.env` or `*.log`.** `data/nova.db` is a live account database —
> it once made it into a build because a test run created it inside the staging folder. Check with:
> ```bash
> find Launcher/src-tauri/resources -maxdepth 3 \( -name data -o -name "*.db" -o -name .env \)
> ```

### 3. Build, then sign EXPLICITLY

```bash
cd Launcher
npx tauri build --features custom-protocol

# Then sign. Do NOT rely on the environment for this.
npx tauri signer sign -f "C:/Users/Admin/.nova-updater/nova-updater.key" -p ""   "src-tauri/target/release/bundle/nsis/Project Launcher_<ver>_x64-setup.nsis.zip"
```

> **Why the env-var route silently fails on Windows.** The documented form was
> `TAURI_KEY_PASSWORD=""`, and **Windows cannot hold an empty environment variable** — setting a
> variable to an empty string deletes it, in `cmd` and PowerShell alike. The key is an *encrypted*
> rsign key, so with no password variable present the signer cannot decrypt it and the build
> finishes **without producing a `.sig` at all**, with no error anyone notices. That is how 1.6.0
> first came out unsigned, and clients reject an unsigned update.
>
> `signer sign -p ""` passes the empty password as an argument, which has no such problem.

**Always check the `.sig` exists before writing `latest.json`:**

```bash
ls "src-tauri/target/release/bundle/nsis/"*<ver>*.sig
```

**And re-hash the zip after signing.** A second build racing the first once overwrote an
already-signed zip, leaving a signature for a file that no longer existed:

```bash
md5sum "src-tauri/target/release/bundle/nsis/Project Launcher_<ver>_x64-setup.nsis.zip"
```

Out come three files in `Launcher/src-tauri/target/release/bundle/nsis/`:

| File | Purpose |
|---|---|
| `Project Launcher_<ver>_x64-setup.exe` | what a **new** player downloads |
| `Project Launcher_<ver>_x64-setup.nsis.zip` | what **existing** installs download |
| `...nsis.zip.sig` | the signature proving it came from you |

### 4. Write `latest.json`

```json
{
  "version": "1.0.1",
  "notes": "What changed in this release.",
  "pub_date": "2026-07-26T12:00:00Z",
  "platforms": {
    "windows-x86_64": {
      "signature": "<paste the ENTIRE contents of the .sig file>",
      "url": "https://github.com/JustAdev742/Project-Jovian/releases/download/v1.0.1/Project.Launcher_1.0.1_x64-setup.nsis.zip"
    }
  }
}
```

`signature` is the **file contents**, not the path. `version` must match `package.version` exactly.

### 5. Publish

Create a GitHub release tagged `v<version>` and attach:

- `Project Launcher_<ver>_x64-setup.exe`
- `Project Launcher_<ver>_x64-setup.nsis.zip`
- `latest.json`

The endpoint uses `/releases/latest/`, so marking the release **latest** is what actually ships it.
A draft or pre-release will not be picked up.

### 6. Check it

On a machine running the previous version, open the launcher. It checks on startup and offers the
update in a dialog. If nothing happens, in order: is the release marked latest, does `version`
exceed the installed one, does `signature` match that exact zip.

---

## What ends up on a player's machine

```
Project Launcher.exe
resources/
  Project Reboot.dll        game-server DLL, injected when this PC hosts
  Cobalt.dll                redirects the game to the local proxy
  node/node.exe             bundled runtime — no prerequisites for the player
  nova-proxy/               local proxy: game -> coordinator
  Backend-Coordinator/      host agent (compiled JS, production deps only)
  doctor/                   nova-doctor, run in live mode by the launcher (1.9.4+)
```

The launcher looks for each of these beside the exe **and** under `resources/`, so the same build
works installed or run from a dev tree.

**A player needs nothing except a Fortnite 7.40 build.** Node is bundled; the backend ships compiled
so no TypeScript toolchain is needed (that alone saved 34 MB).

---

## Notes

- **NSIS only, no MSI.** WiX cannot handle the bundled `node_modules` (file count and path depth) and
  fails in `light.exe`. NSIS is also the target the Tauri updater uses on Windows, so nothing is lost.
- **Installer ≈ 33 MB** from a ~136 MB payload.
- The updater replaces the whole app, so every update is a full download.
