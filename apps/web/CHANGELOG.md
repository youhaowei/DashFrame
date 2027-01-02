# @dashframe/web

## 0.4.0

### Minor Changes

- [#643](https://github.com/youhaowei/DashFrame/pull/643) [`90fb99b`](https://github.com/youhaowei/DashFrame/commit/90fb99bf5b70b13651d7302ae9de2fd144862829) Thanks [@youhaowei](https://github.com/youhaowei)! - Import files up to 200 MB, such as an orders table with a few million rows. The page stays usable while a file is read and shows which file is importing.

- [#636](https://github.com/youhaowei/DashFrame/pull/636) [`4567601`](https://github.com/youhaowei/DashFrame/commit/4567601e7685695ab1db809f6ecb348d4a04dd2a) Thanks [@youhaowei](https://github.com/youhaowei)! - Import the files people actually have: Excel workbooks and TSV, semicolon-separated and non-UTF-8 CSV. Money, percentages and local dates such as `$1,240.50` and `03/14/2026` now arrive as numbers and dates instead of text.

- [#626](https://github.com/youhaowei/DashFrame/pull/626) [`3f51621`](https://github.com/youhaowei/DashFrame/commit/3f5162184382155216b246b827b85314163a1632) Thanks [@youhaowei](https://github.com/youhaowei)! - See what a draft does before you publish it

  - Draft review shows each changed chart before and after, the numbers row by row, and the full text of notes.
  - Changes to filters, fields, sorting and axes read as words instead of ids and JSON.
  - Filters an agent writes are now applied. Before, a chart with one could show rows the filter should have left out.

- [#634](https://github.com/youhaowei/DashFrame/pull/634) [`e1c55c8`](https://github.com/youhaowei/DashFrame/commit/e1c55c8316cdd34fb46184fb1fcfbc56338806f0) Thanks [@youhaowei](https://github.com/youhaowei)! - Try DashFrame without your own data

  - Choose **Explore sample data** on the welcome page to open a finished dashboard over a made-up store's orders.
  - A draft that explains the August drop in revenue is waiting for you to review, publish or discard.

### Patch Changes

- [#668](https://github.com/youhaowei/DashFrame/pull/668) [`95b8661`](https://github.com/youhaowei/DashFrame/commit/95b86615b330c75621153bd74925c317773f778e) Thanks [@youhaowei](https://github.com/youhaowei)! - Importing a JSON file keeps every value of a column that mixes types. Before, the first value set the type, so `"N/A"` or `"1,200"` in a number column became empty and `""` became 0. Such a column now arrives as text, and `""` in a number column as empty.

- [#669](https://github.com/youhaowei/DashFrame/pull/669) [`9950f9d`](https://github.com/youhaowei/DashFrame/commit/9950f9de6d143d3144e06e85c7035adfc831e33a) Thanks [@youhaowei](https://github.com/youhaowei)! - Notion accepts newly issued API keys, which start with `ntn_`.

- Updated dependencies [[`a7b98d2`](https://github.com/youhaowei/DashFrame/commit/a7b98d29f040d9a1fff3c30d9766a64a004c97b4), [`9be5dac`](https://github.com/youhaowei/DashFrame/commit/9be5dace5606f2015db0a6994cf5c4d388cfd494), [`95b8661`](https://github.com/youhaowei/DashFrame/commit/95b86615b330c75621153bd74925c317773f778e), [`90fb99b`](https://github.com/youhaowei/DashFrame/commit/90fb99bf5b70b13651d7302ae9de2fd144862829), [`9950f9d`](https://github.com/youhaowei/DashFrame/commit/9950f9de6d143d3144e06e85c7035adfc831e33a), [`4567601`](https://github.com/youhaowei/DashFrame/commit/4567601e7685695ab1db809f6ecb348d4a04dd2a), [`0a4a70d`](https://github.com/youhaowei/DashFrame/commit/0a4a70df7178911985ddc0dbf6014a95d38c8f8b), [`d653854`](https://github.com/youhaowei/DashFrame/commit/d65385471b8994940a243884a0ae337f73fdc2a2)]:
  - @dashframe/app@0.2.0
  - @dashframe/connector-local@0.2.0
  - @dashframe/engine@0.2.0
  - @dashframe/csv@0.2.0
  - @dashframe/types@0.2.0
  - @dashframe/connector-notion@0.1.1
  - @dashframe/visualization@0.1.1
  - @dashframe/ui@0.1.1

## 0.3.0

### Minor Changes

- [#546](https://github.com/youhaowei/DashFrame/pull/546) [`47a47b5`](https://github.com/youhaowei/DashFrame/commit/47a47b502dbce013126133cb4f7aa41e2dcba5be) Thanks [@youhaowei](https://github.com/youhaowei)! - DashFrame 0.3: reports you can build by hand or through an agent

  - Reports are the primary object: the home page lists reports, a report is a canvas of tiles, and charts are edited in tabs inside the report.
  - External agents connect over MCP with a named, revocable credential. They can read and draft; a person reviews the before/after diff and publishes.
  - Google Analytics 4 connector with a Google sign-in that resumes after the browser step, plus streaming imports for GA4 and PostgreSQL.
  - Saved results show which source and definition produced them and when they were last refreshed.
  - Hosted web demo with private, single-owner workspaces.
  - App-wide command palette, a shelf for recent and pinned items, and a settings page.

## 0.2.0

Baseline only. The 0.2 work shipped without a version bump or a tag, so this
entry moves the number to where the product already was. Changes are recorded
from 0.3.0 onward.

## 0.1.0

Initial release of DashFrame web application.
