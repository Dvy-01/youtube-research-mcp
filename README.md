# YouTube Research MCP

Give Claude a set of YouTube research tools. Ask things like:

- "Find videos about **personal finance** from the last 3 months that got 5x more views than the channel usually gets."
- "Break down the hooks of these 3 videos and pull their transcripts."
- "What are people asking for in the comments of this video?"
- "Where is the gap in the **AI tools** niche: old videos, big views, small channels?"
- "How close is my channel to monetization?" (optional, needs a one-time login)

It works with **Claude Desktop** and **Claude Code**, runs on your own computer, and uses **your own free YouTube API key**. It is read-only: it cannot upload, edit, delete or comment on anything.

---

## What you need

- A computer with macOS, Windows or Linux
- **Claude Desktop** (from [claude.ai/download](https://claude.ai/download)) or **Claude Code**
- **Node.js 22 or newer** (free)
- A Google account (for the free API key)

Setup takes about 10 minutes.

---

## Step 1: Install Node.js

Go to [nodejs.org](https://nodejs.org), download the **LTS** version, and install it like any other app.

To check it worked, open **Terminal** (Mac: press Cmd+Space, type "Terminal") or **PowerShell** (Windows: Start menu, type "PowerShell") and run:

```sh
node -v
```

You should see a version like `v22...` or `v24...`.

## Step 2: Get your own YouTube API key (free)

Each person uses their own key. It is free and gives you plenty of daily searches.

1. Go to [console.cloud.google.com](https://console.cloud.google.com/) and sign in with your Google account.
2. At the top, click the project picker, then **New Project**. Name it anything (for example "YouTube Research") and click **Create**. Make sure it is selected.
3. Open [the YouTube Data API v3 page](https://console.cloud.google.com/apis/library/youtube.googleapis.com) and click **Enable**.
4. Go to **APIs & Services → Credentials**, click **+ Create credentials → API key**.
5. Copy the key (it starts with `AIza`). Optional but recommended: click **Edit API key**, under "API restrictions" choose **Restrict key → YouTube Data API v3**, and save.

Keep this key private, like a password. Don't post it or put it in screenshots.

## Step 3: Download this project

**Easiest:** on this page click the green **Code** button → **Download ZIP**, then unzip it somewhere you'll keep it (for example your Documents folder). Don't leave it in Downloads if you clear that folder.

**Or with git:**

```sh
git clone https://github.com/Dvy-01/youtube-research-mcp.git
```

## Step 4: Install and connect it

In Terminal / PowerShell, go into the folder. The easy way: type `cd ` (with a space), drag the folder onto the window, and press Enter. Then run:

```sh
npm install
npm run setup
```

`npm install` downloads what the tool needs (1 to 2 minutes). `npm run setup` will:

1. ask you to paste your API key (it is saved only on your computer, in a file called `.env`),
2. offer to add the tools to **Claude Desktop** for you (it backs up your existing config first),
3. offer to add them to **Claude Code**, if you have it.

## Step 5: Restart Claude and try it

- **Claude Desktop:** quit it completely (Mac: Cmd+Q; Windows: right-click the tray icon → Quit), then open it again. Click the tools/connectors icon in the chat box and you should see **youtube-research** with 10 tools.
- **Claude Code:** start a new session and type `/mcp`. You should see **youtube-research** connected.

Then ask: *"Use youtube-research to find outlier videos about home workouts from the last 90 days."*

---

## The tools

| Tool | What it does |
| --- | --- |
| `find_outliers` | Finds videos that got far more views than their channel normally gets (3x+ by default) for a topic. |
| `channel_profile` | Profiles a channel: upload rhythm, video length, title patterns, top videos. Accepts @handle or channel link. |
| `video_breakdown` | Title, description, tags, chapters, stats and the first ~90 seconds of captions (the hook) for up to 10 videos. |
| `get_transcript` | The full transcript of a video, with timestamps. |
| `search_suggestions` | YouTube's autocomplete suggestions for a topic (costs no quota). |
| `find_gaps` | Scores a topic for opportunity: old top results, big views, small channels. |
| `audience_questions` | Pulls questions and requests out of a video's comments, sorted by likes. |
| `my_channel_report` | *Optional login.* Your channel's views, watch hours, subscribers and top videos. |
| `video_analytics` | *Optional login.* Retention curve, traffic sources and search terms for one of your videos. |
| `ypp_progress` | *Optional login.* Your progress toward the YouTube Partner Program and a projection of when you'll get there. |

The first 7 tools work with just the API key. Full details are in [docs/REFERENCE.md](docs/REFERENCE.md).

---

## Optional: your own channel stats (last 3 tools)

These read your private YouTube Analytics, so they need a one-time Google login. Skip this if you only want research.

1. In the same Google Cloud project, also enable the [YouTube Analytics API](https://console.cloud.google.com/apis/library/youtubeanalytics.googleapis.com).
2. Go to **Google Auth Platform** (or **APIs & Services → OAuth consent screen**) and set it up: app type **External**, add your own email as a **test user**. To stop the login expiring after 7 days, set the publishing status to **In production** (Google will show an "unverified app" warning when you log in; that's expected for your own personal app).
3. Under **Clients** (or **Credentials → Create credentials → OAuth client ID**), create a client with type **Desktop app**. Download its JSON file and put it somewhere safe (not inside a folder you share).
4. Open the `.env` file in this project folder and add a line with the full path to that file:
   ```
   GOOGLE_OAUTH_CLIENT_JSON=/full/path/to/client_secret.json
   ```
5. In Terminal, in this folder, run `npm run auth`. A link appears: open it, pick the Google account **and the channel** you want, and approve the two read-only permissions.
6. Restart Claude. The login is saved in a private folder in your home directory (`.youtube-research-mcp`), never in this project.

---

## Troubleshooting

- **"npm: command not found" / "node is not recognized"**: Node.js isn't installed, or you need to open a new Terminal window after installing it.
- **`npm install` fails mentioning `better-sqlite3`, `gyp` or a compiler**: your Node version is very new or unusual. Install the **LTS** version from nodejs.org and try again. On a Mac you can also run `xcode-select --install` once.
- **Tools don't show up in Claude Desktop**: quit Claude Desktop completely and reopen it. If still missing, run `npm run setup` again; the end of its output shows the exact block to paste into **Settings → Developer → Edit Config**.
- **"Missing YT_API_KEY"** or **"Check YT_API_KEY"**: run `npm run setup` again and paste your key.
- **"quota exhausted"**: the free daily limit resets at midnight Pacific time. Searches are limited to about 100 per day; most other lookups are cheap and cached.
- **"Owner OAuth missing"**: you are using one of the 3 "my channel" tools without the optional login. See the section above.
- **Moved the folder?** Run `npm run setup` again so Claude knows the new location.

## Privacy

Everything runs on your computer. Your API key stays in `.env` in this folder, your login stays in `~/.youtube-research-mcp`, and both are excluded from git. The tool only talks to Google/YouTube.

## For developers

```sh
npm install      # also builds dist/
npm test         # offline unit tests
npm run smoke    # starts the server over stdio and checks all 10 tools
```

## License

MIT. See [LICENSE](LICENSE).
