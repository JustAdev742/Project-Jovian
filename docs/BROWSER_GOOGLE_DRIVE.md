# Google Drive for the browser version

A player can keep the copy of their own game in their own Google Drive. The computer saves it there once; after that any other
device opens Nova's page, connects the same Google account and presses Play. The game goes straight between Google and the
browser, never through Nova, and it is never shared: only the Google account that saved it can open it.

## Setting it up, once

It needs a client id from Google. A client id isn't a secret. It only works on the addresses entered in step 5.

1. Open <https://console.cloud.google.com/projectcreate>, name the project `Project Nova` and press **Create**.
2. Open <https://console.cloud.google.com/apis/library/drive.googleapis.com>, check that the new project is chosen at the top, and press **Enable**.
3. Open <https://console.cloud.google.com/auth/overview> and press **Get started**. App name: `Project Nova`; your own address for both contacts.
4. When it asks for the audience, choose **Personal** if it is offered: only your own account can use it, without a review and without
   the limit of seven days. If it isn't offered, choose **External** and add your own Google address under **Audience → Test users**.
5. Open <https://console.cloud.google.com/auth/clients>, press **Create client**, choose **Web application**, and enter:
   - Authorized JavaScript origins: `https://project-nova-4doh.onrender.com`
   - Authorized redirect URIs: `https://project-nova-4doh.onrender.com/play/page/` (with the slash at the end)
6. Press **Create** and copy the **Client ID**. It ends in `.apps.googleusercontent.com`. The client secret isn't needed: leave it there.

Then set `NOVA_GOOGLE_CLIENT` to that id on the server. Without it the page doesn't mention Google Drive and can't reach Google at all.
Google says that a new client can take from five minutes to a few hours to work.

## How it works

- `browser-cpu/page/drive.mjs`: the sign-in, and the copy as a folder `Project Nova` with `list`, `index` and packs of about 16 MB. The only
  right it asks for is `drive.file`: the files that it made itself. It can't see anything else in the Drive.
- `browser-cpu/page/vault.mjs`: saves (what the game reads first goes first, and it goes on where it stopped) and plays (what the
  game waits for comes first, the rest while it runs).
- The sign-in lasts about an hour. It is only needed while something is loaded or saved; a device that has the whole game doesn't need it.
- It uses Google's sign-in that returns the login in the address (`response_type=token`), because it works without a secret and without
  a script of Google's on the page. Google now recommends the way with a code instead. The page checks that the answer
  belongs to its own question, and removes the login from the address at once.

## Tests

- `browser-cpu/test/drive.mjs` in a browser, against `test/fake-drive.mjs`, a stand-in for Google's server.
- `Main backend/src/services/play/drive.test.ts`: the page may only reach Google when a client id is set.
