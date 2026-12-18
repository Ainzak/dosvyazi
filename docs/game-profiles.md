# Game profiles

The Games section of a profile contains two lists and shows the current game when the Windows client detects one. The account menu opens this section directly. Signed-in users can see the card while it is active. Blocking hides game activity and the collection in both directions.

Windows desktop users can enable game detection in this section and link executables to catalog entries. Process names and bindings stay in the local client. The card clears when the process exits or three minutes after the last successful renewal if the client loses its connection. The web client displays the same status.

## Windows gaming mode

Open **Games → Windows game detection** on your own profile. Turn on **Start automatically when a game is detected**. For a game outside the built-in list, select **Link a running game** and match its executable to a game. The setting is off by default and stored locally per account. You can leave **Show my running game** off. Hidden games can still activate local optimizations.

The desktop client checks running games roughly every ten seconds. While a recognized game is running and Dosvyazi is minimized or unfocused, the client pauses interface animations, the microphone meter, game timers and game activity subscriptions. It skips periodic member list refreshes and clears unused game query results. Returning to the window restores live updates. Leaving the last detected game or disabling gaming mode ends these changes.

Quiet mode suppresses other participants’ join and leave sounds while gaming and hides incoming call banners while Dosvyazi is in the background. Calls still ring on the server and can expire before you return. Microphone cues follow the main voice sound setting and can be silenced separately. Voice transport, active streams and global microphone shortcuts keep their normal behavior.

## Rich Presence for Windows games, mods and companion tools

Anyone can implement this local format in a game, a permitted mod or a helper using the game's supported telemetry. No bot installation, account token, server registration or native library is required. Only publish information the player wants to share. Never include player names, join secrets or chat content. Data is self-reported: any program running as the same Windows user can supply it. Do not rely on presence for authorization or competitive results.

1. Enable Windows game detection in Profile → Games. Link the running executable to a catalog game if it is missing. Enable **Match details · Rich Presence** for that game. The existing per-game hide switch takes precedence.
2. Write UTF-8 JSON without a BOM to `%LOCALAPPDATA%\Dosvyazi\Presence\<pid>.json`. Use the running game's decimal Windows process ID. Create the directory if needed. Replace the file atomically, using a temporary file next to it. Use one writer per game process.
3. Refresh every 10 seconds, update on changes and remove the file on exit. The desktop client checks about every 10 seconds. Files older than 30 seconds or older than the process are ignored. If the desktop client itself crashes, the server activity expires within three minutes of the last renewal.

```json
{"version":1,"details":{"mode":"Ranked","map":"Harbor","phase":"In match","partySize":3,"partyMax":5}}
```

The maximum snapshot size is 2,048 bytes. Use at least one label or the party pair. Labels are trimmed, 1–48 characters, with letters, digits, spaces and `-_()+'#`. Use a party size from 1 to the maximum, capped at 100. Optional `startedAt` uses Unix seconds for the start of this match, within the last day. Omit unknown values. Unsupported fields, links and invalid snapshots cause a fallback to basic detection. The protocol reads only snapshots for matched processes. Process identifiers and executable names stay on the device.

The [Node.js example](../scripts/examples/game-presence.mjs) exports `gamePresence(gamePid)` with `update(details)` and `clear()`. Run `node scripts/examples/game-presence.mjs` to simulate a lobby, a match and results. For this demonstration link the running Node executable to a custom demo game. Remove the link after the test because other Node programs use the same executable. Press Ctrl+C to stop the demo. This is a sample publisher, not a game-specific mod.

## Catalog configuration

Apply the normal API migrations before enabling the updated client. The initial local catalog contains a few game names. Custom titles work without an external provider.

Set `GameCatalog__IgdbClientId` and `GameCatalog__IgdbClientSecret` in the API environment to enable IGDB lookup. Keep both values on the server. Title search sends the search term to IGDB. The browser requests artwork from the IGDB image host when a cover is visible. Review the provider terms for your deployment. [IGDB API documentation](https://api-docs.igdb.com/)

For manual imports, set `GameCatalog__Directory` to an absolute directory readable by the API, or mount it into the API container and set the in-container path. Create a file named `games.json` in that directory. Supply the images alongside it. Use PNG or JPEG files of up to 512 KiB with filenames consisting of letters, numbers, underscores or hyphens. Include only artwork you have permission to serve.

```json
[
  {
    "key": "example-game",
    "title": "Example Game",
    "year": 2026,
    "aliases": ["Example"],
    "cover": "example-game.jpg"
  }
]
```

In the configured API runtime, run `dotnet App.Api.dll --import-games` after applying migrations. Entries update in place by key. To add covers to the initial catalog, use the keys `dota-2`, `league-of-legends` and `honkai-star-rail`.
