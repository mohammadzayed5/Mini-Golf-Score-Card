# Connector submission kit (draft, nothing submitted)

Address: `https://minigolfscoretracker.com/mcp`. Sign-in: OAuth 2.1 with PKCE and automatic client registration, no keys to paste.
Code: `api/oauth.py`, `api/mcp_server.py`, `api/mcp_tools.py`, `api/osm_search.py`. Tests: `cd api && python -m unittest discover tests`.

## Before submitting
1. Deploy the API and the website (the routing is in `netlify.toml`).
2. Set `OSM_USER_AGENT` on Render to the app name and website, for example `MiniGolfScoreTracker (minigolfscoretracker.com)`. OpenStreetMap asks for this.
3. The API runs on a paid Render instance (0.5 CPU, 512 MB) since Dec 28, 2026, so it does not sleep. Check `/api/health` before a reviewer tries the connector.
4. Use it once yourself in Claude and ChatGPT.
5. Done Dec 28, 2026: reviewer account `minigolfreviewer` with 3 finished games (Sam, Ana, Leo). Mohammad has the password and types it into the review forms. It is not stored here.

## Listing
- **Name:** Mini Golf Score Tracker
- **One line:** Keep mini golf scores by chatting, look up records and head-to-heads, and find courses near you.
- **Description:** Start a game and say the scores as you play. Ask who wins more, what your toughest hole is, or whether anyone is improving. Send a photo of a paper scorecard to save an old game. Find mini golf near any city, with ratings and leaderboards. It asks before finishing or deleting a game or erasing scores, and it only reaches your own account.
- **Category:** Sports or Lifestyle
- **Website / docs:** https://minigolfscoretracker.com/connect
- **Privacy:** https://minigolfscoretracker.com/privacy  **Terms:** https://minigolfscoretracker.com/terms
- **Support:** support@minigolfscoretracker.com  **Company:** Zayed Software LLC
- **Logo:** `app-view/public/icon-512.png` to upload, or `app-view/public/windmill-logo.svg`. Claude's directory uses Google's saved copy of the site icon.

## Test prompts
| Say | Expect |
|---|---|
| Start 9 holes for Sam and Ana | A new game that also shows in the app |
| Hole 1: Sam 2, Ana 3 | Scores saved, Sam leading |
| Finish the game | A summary first, finished only after you agree |
| Who wins more, Sam or Ana? | Head to head over finished games |
| Find mini golf near Myrtle Beach | Courses with distance and an OpenStreetMap credit |
| Delete that game | A summary first, deleted only after you agree |

## Tools (18)
Read only: get_overview, list_games, get_scorecard, get_player_stats, compare_players, get_records, list_my_courses, get_course_info, find_courses_near
Change something: start_game, enter_scores, share_game, save_course, rate_course
Ask first: finish_game, delete_game, add_past_game, and edit_game or enter_scores when scores would be erased or a finished game would change

## Data answers
- Reads and writes the person's own games, player names, scores, courses and ratings. No email, payment, health or location data.
- The place typed in a course search goes to OpenStreetMap's Nominatim, and a rounded location to Overpass. Results are kept for a day without the account.
- Access keys are stored only as hashes. Access lasts 1 hour and renews; disconnecting ends it at once.
