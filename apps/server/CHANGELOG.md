# @dashframe/server

## 0.1.0

### Minor Changes

- [#644](https://github.com/youhaowei/DashFrame/pull/644) [`9be5dac`](https://github.com/youhaowei/DashFrame/commit/9be5dace5606f2015db0a6994cf5c4d388cfd494) Thanks [@youhaowei](https://github.com/youhaowei)! - `dashframe import` lists the sheets of an Excel file that has several, and `--sheet` picks one.

- [#631](https://github.com/youhaowei/DashFrame/pull/631) [`4c16469`](https://github.com/youhaowei/DashFrame/commit/4c1646953b4637fe8f80ef073feb2c63c99173ba) Thanks [@youhaowei](https://github.com/youhaowei)! - Show charts and drafts inside chat clients that support MCP Apps, through the new `show_chart` and `show_draft` tools. Publishing still happens only in DashFrame.

### Patch Changes

- [#651](https://github.com/youhaowei/DashFrame/pull/651) [`30af985`](https://github.com/youhaowei/DashFrame/commit/30af98525ff6b2ab3ec332d584cd0c37ac0ce15e) Thanks [@youhaowei](https://github.com/youhaowei)! - Open large tables about three times faster the first time after DashFrame starts.

- [#654](https://github.com/youhaowei/DashFrame/pull/654) [`d476b6c`](https://github.com/youhaowei/DashFrame/commit/d476b6c0e06dab7b881124d09cd63131eb6300bf) Thanks [@youhaowei](https://github.com/youhaowei)! - An agent can filter by a field id. A filter on an unknown column now fails and names the valid ones, instead of returning unfiltered rows. Agents are also told to say what they need before they wait for you.

- [#668](https://github.com/youhaowei/DashFrame/pull/668) [`95b8661`](https://github.com/youhaowei/DashFrame/commit/95b86615b330c75621153bd74925c317773f778e) Thanks [@youhaowei](https://github.com/youhaowei)! - Importing a JSON file keeps every value of a column that mixes types. Before, the first value set the type, so `"N/A"` or `"1,200"` in a number column became empty and `""` became 0. Such a column now arrives as text, and `""` in a number column as empty.

- [#656](https://github.com/youhaowei/DashFrame/pull/656) [`e158918`](https://github.com/youhaowei/DashFrame/commit/e158918ea959913106ad4ba7c7cccd6e9fba66e9) Thanks [@youhaowei](https://github.com/youhaowei)! - A chart whose filter or metric uses a column the data lost now says so. Before, it left the filter out and drew unfiltered numbers. The update dialog names the charts that would stop working, and a table's Columns view shows which columns agents can read.

- [#657](https://github.com/youhaowei/DashFrame/pull/657) [`fc767f3`](https://github.com/youhaowei/DashFrame/commit/fc767f3d053dcc6c1bccdfbd9cb2e5d4f8f7bef7) Thanks [@youhaowei](https://github.com/youhaowei)! - After you publish or discard a draft, the agent can go on reading the project in the same conversation instead of getting "Draft unavailable".

- [#647](https://github.com/youhaowei/DashFrame/pull/647) [`b4dc658`](https://github.com/youhaowei/DashFrame/commit/b4dc65850cd30ea8fa717898c57961baa171363d) Thanks [@youhaowei](https://github.com/youhaowei)! - An agent that sends a proposal again after losing the connection gets its first draft back instead of making a second one. With more than one project open, `dashframe` commands ask which one to use (`--project`) instead of picking the newest.

- Updated dependencies [[`30af985`](https://github.com/youhaowei/DashFrame/commit/30af98525ff6b2ab3ec332d584cd0c37ac0ce15e), [`9be5dac`](https://github.com/youhaowei/DashFrame/commit/9be5dace5606f2015db0a6994cf5c4d388cfd494), [`95b8661`](https://github.com/youhaowei/DashFrame/commit/95b86615b330c75621153bd74925c317773f778e), [`90fb99b`](https://github.com/youhaowei/DashFrame/commit/90fb99bf5b70b13651d7302ae9de2fd144862829), [`9950f9d`](https://github.com/youhaowei/DashFrame/commit/9950f9de6d143d3144e06e85c7035adfc831e33a), [`4567601`](https://github.com/youhaowei/DashFrame/commit/4567601e7685695ab1db809f6ecb348d4a04dd2a)]:
  - @dashframe/engine-server@0.0.1
  - @dashframe/connector-local@0.2.0
  - @dashframe/engine@0.2.0
  - @dashframe/connector-rest@0.1.1
  - @dashframe/csv@0.2.0
  - @dashframe/types@0.2.0
  - @dashframe/connector-notion@0.1.1
  - @dashframe/assistant@0.1.1
  - @dashframe/connector-bigquery@0.1.1
  - @dashframe/connector-convex@0.1.1
  - @dashframe/connector-ga4@0.1.1
  - @dashframe/connector-postgres@0.1.1
  - @dashframe/convex-backend@0.0.1
