# Split

Track shared trip costs and see exactly who pays whom.

**Open the app:** https://mmracho.github.io/trip-cost-splitter/

- Split each expense equally, by shares or by exact amounts, between everyone or only some people.
- Settle up in the fewest payments (for more than 14 open balances, a close approximation).
- Your trip is kept in your browser. Nothing is sent to a server.
- Save a trip file to back it up or move it to another device, or download a spreadsheet. Files saved by the first version still load.
- Changing currency converts the amounts at a rate you enter. The app doesn't look up rates.

## Development

There is no build step. Open `index.html` in a browser.

- `js/calc.js`: money logic, with amounts stored as whole yen or cents
- `js/app.js`: the interface
- `tests/`: run with `node --test` (Node 20 or later)
