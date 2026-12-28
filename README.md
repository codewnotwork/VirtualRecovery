# VirtualRecovery

Recovery Bench, a browser game for HVAC/R students to practice refrigerant recovery on a virtual bench.

Play it: https://codewnotwork.github.io/VirtualRecovery/

- `index.html` is the whole game. The `LB_URL` line holds the address of the class Sheet's script.
- `sw.js`, `manifest.webmanifest` and `icons/` let students save the game and play it without internet.
- `apps-script/Code.gs` is the script behind the class leaderboard and saved progress. It runs as a Google Apps Script web app attached to the instructor's Google Sheet. The par times and score rules are at its top.

Development history, tests and older versions are kept in a separate private repository.
