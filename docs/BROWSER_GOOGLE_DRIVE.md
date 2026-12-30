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
6. Press **Create** and copy the **Client ID**. It ends in `.apps.googleusercontent.com`. The client secret is only needed for a private page (below).

Then set `NOVA_GOOGLE_CLIENT` to that id on the server. Without it the page doesn't mention Google Drive and can't reach Google at all.
Google says that a new client can take from five minutes to a few hours to work.

## Only for your own devices

With `NOVA_PLAY_OWNER` set, `/play` is private: a device that isn't approved gets one page that says so, and nothing else. On an approved
device nobody signs in to anything: it opens the page and presses Play, and the game comes from the owner's Drive.

1. Make a long random key, and set `NOVA_PLAY_OWNER` on the server to its SHA-256 (in hex). The key itself goes on no server.
2. Open `https://project-nova-4doh.onrender.com/play/page/#key=<the key>` on your computer. That computer is the owner's from then on.
   Keep the link to yourself, and use it again if the browser forgets.
3. Set `NOVA_GOOGLE_SECRET` to the client secret from Google. It is needed here, because the server fetches the logins.
4. On that computer: choose the Fortnite folder, **Save a copy to my Google Drive**, connect Google once, and save.
   Keep the window open until it says “It’s saved”. If it was closed too early, choose the same folder again and press **Save it**: what is
   there already stays, and only the rest is sent.
5. **Your devices** shows a code to scan or type on another device. It works once, for ten minutes. There is room for five devices, and
   **Remove** shuts one out again.

While the Google project is in testing, Google ends the connection after seven days, and it has to be connected again on the computer.
**Publish app** under **Audience** ends that limit. Others can't use it for anything: only the owner's computer can connect a Drive here.

- `Main backend/src/services/play/lock.ts`: who may open the page. A device keeps a cookie that scripts can't read; the server only
  keeps a hash of it. Nothing of the launcher, or of the game's own requests, is affected.
- `Main backend/src/services/play/mydrive.ts`: keeps what Google gives for the connection, encrypted with a key made from the client secret,
  and lends approved devices a login that lasts about an hour and only reaches the files that Nova saved.
- `browser-cpu/page/lock.html`: what everybody else sees.

## How it works

- `browser-cpu/page/drive.mjs`: the sign-in, and the copy as a folder `Project Nova` with `list`, `index` and packs of about 16 MB. The only
  right it asks for is `drive.file`: the files that it made itself. It can't see anything else in the Drive.
- `browser-cpu/page/vault.mjs`: saves (what the game reads first goes first, and it goes on where it stopped) and plays (what the
  game waits for comes first, the rest while it runs).
- A half copy of the same game is always continued, also when the folder has a file more or less than before: `index` names the list that
  its numbers belong to, and the pieces get new numbers. Only a copy of another game asks before it is replaced.
- A refusal by Google (400, 404, 410) is tried four times and then shown with its reason. No answer, or "too many requests", is tried until it works.
- Google takes about a second before the first byte of every answer, however small it is. So the page asks few questions, each for much
  (6 at the same time, up to 48 pieces each), hands over every piece as soon as it is there, and keeps separate lines for what the game is waiting for.
- `browser-cpu/page/always.mjs` keeps the page and its programs on an approved device, so it opens while Nova's server is still waking up. It
  never keeps the game or a sign-in, and a device that was removed loses it. `patient.mjs` asks again until the server answers. A device that opens
  the site for the very first time still has to wait for the server.
- 1.10 asks whether to play Battle Royale or Save the World. The page answers that, and closes the first News box when there is no news in it. The server sends 1.x no welcome box.
- `/play/game/` tells the page which version the server has. A browser that shows an old page from its memory loads the new one, once.
- The sign-in lasts about an hour. It is only needed while something is loaded or saved; a device that has the whole game doesn't need it.
- On a page that isn't private it uses Google's sign-in that returns the login in the address (`response_type=token`), because it works without a secret and without
  a script of Google's on the page. Google now recommends the way with a code instead. The page checks that the answer
  belongs to its own question, and removes the login from the address at once.

## Tests

- `browser-cpu/test/drive.mjs` in a browser, against `test/fake-drive.mjs`, a stand-in for Google's server.
- `Main backend/src/services/play/drive.test.ts`: the page may only reach Google when a client id is set.
- `Main backend/src/services/play/lock.test.ts`: strangers get nothing, codes work once, a removed device is out, and logins for Drive.
