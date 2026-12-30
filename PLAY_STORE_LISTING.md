# Google Play listing

The draft app exists in Play Console (Zayed Software LLC, created Dec 28, 2026: free, English US). The store listing, category, contact details, content rating (all ages) and most App content answers are saved. Version 1.4 (1) is uploaded as a draft production release for 178 countries. Still open: sign-in details (Mohammad types the reviewer password), then target audience and the final data safety save, then send for review.

Package name: `com.minigolfscoretracker.app` (Android only; the iPhone app keeps its own ID). **It can never change after the first upload.**
Version 1.4, code 1. Needs Android 7 or newer (Google Play's automatic protection requires it).

## Store listing
- **App name (30 max):** Mini Golf Score Tracker
- **Short description (80 max):** Free mini golf scorecard. Score together, find courses, play 3 daily holes.
- **Category:** Sports. **Email:** support@minigolfscoretracker.com
- **Website:** https://minigolfscoretracker.com  **Privacy:** https://minigolfscoretracker.com/privacy

**Full description**

Keep score without the golf pencil.

Mini Golf Score Tracker is a free scorecard for mini golf, putt-putt, crazy golf and adventure golf. Add everyone playing, tap in each hole, and see who is winning as you go.

SCORE TOGETHER
Share a 6-character code and friends can enter scores from their own phones. Only the host needs an account.

FIND A COURSE
See mini golf courses near you on a map, with directions, and hours when they are listed. Rate a course after you play.

COURSE LEADERBOARDS
Post a round and see the best scores this week and of all time. Nothing is posted unless you choose to.

PLAY 3 NEW HOLES EVERY DAY
A quick putting game with the same three holes for everyone, a daily streak and a result to share. Arcade mode has nine random holes.

MADE FOR THE COURSE
- No account needed to keep score
- Works without a signal
- Any number of players, 1 to 36 holes
- Closed the app mid-game? Pick up where you left off

Course map data from OpenStreetMap contributors.

## Graphics
All in `docs/play-store/`: icon, feature graphic and 4 phone screenshots. The screenshots are the app's own screens at phone size, taken in a browser, not on an Android phone.

## App content answers (check each one before submitting)
- **Ads:** No. Ads are switched off in the Android build. Change this if Android ad units are added.
- **App access:** all features except hosting a shared game, History and Players work without signing in. Google needs a test account for those.
- **Target age:** 13 and over, matching the privacy policy.
- **User content:** leaderboard names can be reported and hidden (Report button on each row, emails support).
- **Data safety, collected:** name, in-app search history, user ID (username), other user content (player names, scores, ratings), app interactions (PostHog), device or other IDs (PostHog ID; random guest rating ID), approximate location (sent rounded to about 1 km to the OpenStreetMap Overpass service to find courses; optional; not kept on our server).
- **Encrypted in transit:** yes. **Account deletion:** in the app under Account Settings, and by email. Web link: https://minigolfscoretracker.com/delete-account

## Before release
- Advertising ID declaration: answer No. The permission is removed in AndroidManifest.xml.
- Privacy policy and landing page only mention iPhone. Add Android when it launches.
- Replace the sample AdMob app id in AndroidManifest.xml if ads are turned on.
