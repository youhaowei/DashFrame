# @dashframe/app

## 0.2.0

### Minor Changes

- [#649](https://github.com/youhaowei/DashFrame/pull/649) [`a7b98d2`](https://github.com/youhaowei/DashFrame/commit/a7b98d29f040d9a1fff3c30d9766a64a004c97b4) Thanks [@youhaowei](https://github.com/youhaowei)! - Reviewing a draft shows what its filters leave out and how the dashboard will look, asks before publishing while a comment is unanswered, and opens the published dashboard.

- [#643](https://github.com/youhaowei/DashFrame/pull/643) [`90fb99b`](https://github.com/youhaowei/DashFrame/commit/90fb99bf5b70b13651d7302ae9de2fd144862829) Thanks [@youhaowei](https://github.com/youhaowei)! - Import files up to 200 MB, such as an orders table with a few million rows. The page stays usable while a file is read and shows which file is importing.

- [#636](https://github.com/youhaowei/DashFrame/pull/636) [`4567601`](https://github.com/youhaowei/DashFrame/commit/4567601e7685695ab1db809f6ecb348d4a04dd2a) Thanks [@youhaowei](https://github.com/youhaowei)! - Import the files people actually have: Excel workbooks and TSV, semicolon-separated and non-UTF-8 CSV. Money, percentages and local dates such as `$1,240.50` and `03/14/2026` now arrive as numbers and dates instead of text.

### Patch Changes

- [#655](https://github.com/youhaowei/DashFrame/pull/655) [`0a4a70d`](https://github.com/youhaowei/DashFrame/commit/0a4a70df7178911985ddc0dbf6014a95d38c8f8b) Thanks [@youhaowei](https://github.com/youhaowei)! - In draft review, the numbers under a chart are grouped by the same period as the chart, and a draft says who made it in plain words.

- [#652](https://github.com/youhaowei/DashFrame/pull/652) [`d653854`](https://github.com/youhaowei/DashFrame/commit/d65385471b8994940a243884a0ae337f73fdc2a2) Thanks [@youhaowei](https://github.com/youhaowei)! - A comment written on a draft but not sent stays with that draft, and publishing asks before deleting it.

- Updated dependencies [[`30af985`](https://github.com/youhaowei/DashFrame/commit/30af98525ff6b2ab3ec332d584cd0c37ac0ce15e), [`d476b6c`](https://github.com/youhaowei/DashFrame/commit/d476b6c0e06dab7b881124d09cd63131eb6300bf), [`9be5dac`](https://github.com/youhaowei/DashFrame/commit/9be5dace5606f2015db0a6994cf5c4d388cfd494), [`95b8661`](https://github.com/youhaowei/DashFrame/commit/95b86615b330c75621153bd74925c317773f778e), [`90fb99b`](https://github.com/youhaowei/DashFrame/commit/90fb99bf5b70b13651d7302ae9de2fd144862829), [`e158918`](https://github.com/youhaowei/DashFrame/commit/e158918ea959913106ad4ba7c7cccd6e9fba66e9), [`4c16469`](https://github.com/youhaowei/DashFrame/commit/4c1646953b4637fe8f80ef073feb2c63c99173ba), [`9950f9d`](https://github.com/youhaowei/DashFrame/commit/9950f9de6d143d3144e06e85c7035adfc831e33a), [`fc767f3`](https://github.com/youhaowei/DashFrame/commit/fc767f3d053dcc6c1bccdfbd9cb2e5d4f8f7bef7), [`4567601`](https://github.com/youhaowei/DashFrame/commit/4567601e7685695ab1db809f6ecb348d4a04dd2a), [`b4dc658`](https://github.com/youhaowei/DashFrame/commit/b4dc65850cd30ea8fa717898c57961baa171363d)]:
  - @dashframe/server@0.1.0
  - @dashframe/connector-local@0.2.0
  - @dashframe/engine@0.2.0
  - @dashframe/connector-rest@0.1.1
  - @dashframe/types@0.2.0
  - @dashframe/connector-notion@0.1.1
  - @dashframe/assistant@0.1.1
  - @dashframe/connector-bigquery@0.1.1
  - @dashframe/connector-ga4@0.1.1
  - @dashframe/connector-postgres@0.1.1
  - @dashframe/visualization@0.1.1
  - @dashframe/convex-backend@0.0.1
  - @dashframe/ui@0.1.1
